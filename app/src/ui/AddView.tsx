import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TagView } from "../domain/tag-service.ts";
import { createEntry } from "../domain/entry-service.ts";
import { useDb } from "./app-context.tsx";
import { Amount, Icon } from "./components.tsx";
import { errorMessage } from "./errors.ts";
import { displayAmount, formatMonthDayWeekday, plainAmount, timeZone } from "./format.ts";
import { parseQuickEntry } from "./parser.ts";
import { tapFeedback } from "./haptics.ts";
import { freshEntryDraft, type EntryDraft } from "./draft.ts";
import { TimePicker } from "./TimePicker.tsx";
import { adjustBalance } from "../domain/income-service.ts";
import { parseAmountToMinor } from "../domain/money.ts";
import type { EntryView } from "../domain/types.ts";
import type { IncomeView } from "../domain/income-service.ts";
import type { TimelineItem as RecentItem } from "./timeline-merge.ts";

/**
 * 「记一笔」—— 一屏只有一个输入框。
 *
 * 克制原则：这一页不放任何解释性文字。
 * 格式由 placeholder 示范，反馈由金额预览和 chip 给出，不需要"金额和标签"这种标签。
 */
export function AddView({
  tags,
  draft,
  onDraftChange,
  onCreated,
  onOpenData,
  balanceMinor,
  recentEntries,
  onOpenEntry,
  onOpenIncome,
  onOpenTimeline,
  onBalanceChanged,
}: {
  tags: TagView[];
  draft: EntryDraft;
  onDraftChange: (draft: EntryDraft) => void;
  onCreated: () => void | Promise<void>;
  onOpenData: () => void;
  /** 当前余额（分）= 收入总和 − 开销总和 */
  balanceMinor: number;
  /** 最近几笔（花费 + 余额变化，已按时间混排），填住首页下半屏 */
  recentEntries: RecentItem[];
  onOpenEntry: (entry: EntryView) => void;
  onOpenIncome: (income: IncomeView) => void;
  onOpenTimeline: () => void;
  /** 改完余额后让 App 重新拉数据 */
  onBalanceChanged: () => void | Promise<void>;
}) {
  const db = useDb();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const { quick, occurred, timeEdited } = draft;
  // 时间选择器是弹窗，不再用 inline 折叠区
  const [pickerOpen, setPickerOpen] = useState(false);

  // 余额就地编辑：长按大数字进入，回车/失焦提交，Esc 取消
  const [editingBalance, setEditingBalance] = useState(false);
  const [balanceText, setBalanceText] = useState("");
  const longPressTimer = useRef<number | null>(null);

  const cancelLongPress = useCallback(() => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  /** 长按 500ms 进入编辑。短按什么都不做 —— 这是隐藏入口，不占视觉。 */
  const startLongPress = useCallback(() => {
    cancelLongPress();
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      tapFeedback();
      // 输入框是空白的：这里填的是"加减多少"，不是"改成多少"
      setBalanceText("");
      setEditingBalance(true);
    }, 500);
  }, [cancelLongPress]);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  /**
   * 提交一次余额变动。
   *
   * 输入的是**增减量**（+200 加 200，-200 减 200），不是"改成 200"。
   * 这样每次改动都对应一笔真实的收入记录，能看出是什么时候加的钱。
   */
  const commitBalance = async () => {
    if (!editingBalance) return;
    setEditingBalance(false);
    const trimmed = balanceText.trim();
    if (!trimmed || trimmed === "+" || trimmed === "-") return;
    try {
      // 不写符号默认"加钱"：用户想加 200 时直接打 200 就行
      const delta = trimmed.startsWith("-")
        ? parseAmountToMinor(trimmed)
        : parseAmountToMinor(`+${trimmed.replace(/^\+/, "")}`);
      if (delta === 0) return;
      await adjustBalance(db, delta, { timezoneName: timeZone() });
      await onBalanceChanged();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };
  const update = (patch: Partial<EntryDraft>) => onDraftChange({ ...draft, ...patch });

  const parsed = useMemo(() => parseQuickEntry(quick), [quick]);
  const tokens = quick.trim().split(/\s+/);
  const fragment = tokens.length > 1 ? tokens[tokens.length - 1].replace(/^#/, "") : "";
  const suggestions = tags
    .filter((tag) => fragment && tag.name.includes(fragment) && !parsed?.tags.includes(tag.name))
    .slice(0, 4);
  // 写了正号代表入账 —— 这个应用只记花费
  const isIncome = parsed?.isIncome === true;

  const chooseSuggestion = (name: string) => {
    const parts = quick.trim().split(/\s+/);
    if (parts.length > 1) parts[parts.length - 1] = name;
    else parts.push(name);
    update({ quick: `${parts.join(" ")} ` });
  };

  const submit = async () => {
    if (!parsed || isIncome) return;
    setBusy(true);
    setError("");
    try {
      await createEntry(db, {
        amount: plainAmount(parsed.amountMinor),
        occurredAtMs: new Date(occurred).getTime(),
        timezoneName: timeZone(),
        tags: parsed.tags,
      });
      tapFeedback();
      onDraftChange(freshEntryDraft());
      await onCreated();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="view add-view">
      <header className="hero-header">
        <span className="brand-dot" />
        <span>Cost &amp; Tag</span>
        <small>{formatMonthDayWeekday(new Date())}</small>
        <button
          className="corner-button inline with-label"
          onClick={onOpenData}
          aria-label="数据与备份"
          title="数据与备份"
        >
          <Icon name="data" />
          <span>备份</span>
        </button>
      </header>

      {/* 余额。大数字就是"我现在还有多少"，长按可以改。
          长按是隐藏入口：不加说明文字，但配上震动反馈，摸到一次就记住了。 */}
      <section className="ledger-hero" aria-label="余额">
        {editingBalance ? (
          <form
            className="balance-editor"
            onSubmit={(event) => {
              event.preventDefault();
              void commitBalance();
            }}
          >
            {/* 符号和输入框必须横排：放进独立容器，避免 flex 换行把 ±¥ 挤到上一行 */}
            <span className="balance-editor-prefix">±¥</span>
            <input
              className="balance-input"
              value={balanceText}
              onChange={(event) => setBalanceText(event.target.value)}
              onBlur={() => void commitBalance()}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setEditingBalance(false);
                }
              }}
              inputMode="text"
              placeholder="加多少"
              aria-label="加减余额"
              autoFocus
            />
          </form>
        ) : (
          <button
            type="button"
            className="ledger-hero-figure balance-figure"
            onPointerDown={startLongPress}
            onPointerUp={cancelLongPress}
            onPointerLeave={cancelLongPress}
            onPointerCancel={cancelLongPress}
            onContextMenu={(event) => event.preventDefault()}
            aria-label={`余额 ${displayAmount(balanceMinor)} 元，长按修改`}
          >
            {/* 负号在货币符号前面：显示为 −¥76.30 而不是 ¥−76.30。
                后者看起来像减号运算符，读起来别扭。 */}
            {balanceMinor < 0 && <span className="ledger-hero-sign">−</span>}
            <span className="ledger-hero-currency">¥</span>
            <span className={`ledger-hero-amount${balanceMinor < 0 ? " is-negative" : ""}`}>
              {displayAmount(balanceMinor)}
            </span>
          </button>
        )}
      </section>

      <section className="composer-card">
        {/* 输入框 + 时间按钮同一行：输入框让出右侧，时间收成一个小方块 */}
        <div className="composer-input-row">
          <label className="quick-input-wrap">
            <span className="sr-only">金额和标签</span>
            <input
              value={quick}
              onChange={(event) => update({ quick: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submit();
              }}
              inputMode="text"
              placeholder="28.5  早餐  麦当劳"
              autoComplete="off"
            />
            {/* 金额预览叠在输入框右侧，**不参与布局** ——
                参与布局会让输入第一个数字时整个卡片往下跳 65px。
                它只是把已经打出来的数字放大给你确认，不需要占位置。 */}
            {parsed && !isIncome && (
              <span className="amount-preview" aria-live="polite">
                <Amount minor={parsed.amountMinor} kind="expense" />
              </span>
            )}
          </label>
          <button
            type="button"
            className={`icon-button time-button${timeEdited ? " is-set" : ""}`}
            onClick={() => setPickerOpen(true)}
            aria-label="修改交易时间"
            aria-haspopup="dialog"
            title={timeEdited ? `交易时间 ${occurred.replace("T", " ")}` : "修改交易时间"}
          >
            <Icon name="clock" />
          </button>
        </div>

        {isIncome && <p className="input-hint hint-warn">只记花费</p>}

        {/* 词 chip 和补全区都固定高度：
            它们随输入出现/消失，如果参与布局挤压，提交按钮会上下跳。
            固定一行高度后，最多是"空白→有内容"，而不是"页面重排"。 */}
        <div className="composer-slot composer-slot-chips">
          {!!parsed?.tags.length && (
            <div className="chips preview-chips">
              {parsed.tags.map((tag) => (
                <span className="chip explicit" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {!!suggestions.length && (
          <div className="suggestions">
            {suggestions.map((tag) => (
              <button key={tag.id} onClick={() => chooseSuggestion(tag.name)}>
                <b>{tag.name}</b>
                <small>{tag.usageCount ? `${tag.usageCount} 次` : "新词"}</small>
              </button>
            ))}
          </div>
        )}

        {pickerOpen && (
          <TimePicker
            value={occurred}
            onCancel={() => setPickerOpen(false)}
            onConfirm={(next) => {
              update({ occurred: next, timeEdited: true });
              setPickerOpen(false);
            }}
          />
        )}

        {error && <p className="form-error">{error}</p>}

        <div className="composer-actions">
          <button
            className="primary-button"
            disabled={busy || !parsed || isIncome || parsed.pending}
            onClick={() => void submit()}
          >
            {busy ? "…" : "记下"}
          </button>
        </div>
      </section>

      {/* 最近几笔：首页下半屏不该是一片空白，也顺手给"记完看一眼"一个落点 */}
      {recentEntries.length > 0 && (
        <section className="recent-list">
          <ul>
            {recentEntries.map((item) =>
              item.kind === "income" ? (
                <li key={`i${item.income.id}`}>
                  <button onClick={() => onOpenIncome(item.income)}>
                    <span className="recent-words">余额</span>
                    <span className={item.income.amountMinor > 0 ? "income-plus" : "income-minus"}>
                      {item.income.amountMinor > 0 ? "+" : "−"}
                      {displayAmount(item.income.amountMinor)}
                    </span>
                  </button>
                </li>
              ) : (
                <li key={`e${item.entry.id}`}>
                  <button onClick={() => onOpenEntry(item.entry)}>
                    <span className="recent-words">
                      {item.entry.tags.map((tag) => tag.rawText).join(" ") || "未添加标签"}
                    </span>
                    <span className="recent-amount">
                      −{displayAmount(item.entry.amountMinor)}
                    </span>
                  </button>
                </li>
              ),
            )}
          </ul>
          <button className="recent-more" onClick={onOpenTimeline}>
            全部
          </button>
        </section>
      )}
    </main>
  );
}
