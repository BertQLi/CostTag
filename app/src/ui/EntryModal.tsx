import { useState } from "react";
import type { EntryView } from "../domain/types.ts";
import { deleteEntry, updateEntry } from "../domain/entry-service.ts";
import { useDb } from "./app-context.tsx";
import { TimePicker } from "./TimePicker.tsx";
import { Amount, Icon } from "./components.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { errorMessage } from "./errors.ts";
import { displayAmount, formatDateTime, localDateTimeValue, timeZone } from "./format.ts";
import { formatMinor, parseAmountToMinor } from "../domain/money.ts";
import { parseTagText } from "./parser.ts";

/**
 * 账单详情 —— 金额、时间、词。就这三样。
 *
 * 三块都可以"点数字就地编辑"，共用同一套状态机。
 */
export function EntryModal({
  entry,
  onClose,
  onDeleted,
  onUpdated,
}: {
  entry: EntryView;
  onClose: () => void;
  /** 传入被删的 id，调用方据此提供撤销窗口。 */
  onDeleted: (entryId: number) => void | Promise<void>;
  onUpdated: (entry: EntryView, message: string) => void | Promise<void>;
}) {
  const db = useDb();
  const [detail, setDetail] = useState<EntryView>(entry);
  const [busy, setBusy] = useState(false);

  const [editingTags, setEditingTags] = useState(false);
  const [tagText, setTagText] = useState(entry.tags.map((tag) => tag.rawText).join(" "));
  const [tagError, setTagError] = useState("");

  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const [editingAmount, setEditingAmount] = useState(false);
  const [amountText, setAmountText] = useState("");
  const [amountError, setAmountError] = useState("");
  const [editingTime, setEditingTime] = useState(false);
  const [occurredText, setOccurredText] = useState("");
  const [timeError, setTimeError] = useState("");

  const tagDraft = parseTagText(tagText);

  const beginTagEdit = () => {
    setTagText(detail.tags.map((tag) => tag.rawText).join(" "));
    setTagError("");
    setEditingTags(true);
  };

  const saveTags = async () => {
    setBusy(true);
    setTagError("");
    try {
      const updated = await updateEntry(db, detail.id, { tags: tagDraft });
      setDetail(updated);
      setTagText(updated.tags.map((tag) => tag.rawText).join(" "));
      setEditingTags(false);
      await onUpdated(updated, "标签已更新");
    } catch (reason) {
      setTagError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const beginAmountEdit = () => {
    // 回填绝对值：方向由"这是花费"决定，让用户只关心数字本身
    setAmountText(formatMinor(Math.abs(detail.amountMinor)));
    setAmountError("");
    setEditingAmount(true);
  };

  const saveAmount = async () => {
    const trimmed = amountText.trim();
    if (!trimmed) {
      setAmountError("请填写金额");
      return;
    }
    let amount: string;
    try {
      const withSign = trimmed.startsWith("-") ? trimmed : `-${trimmed}`;
      const minor = parseAmountToMinor(withSign);
      if (minor === 0) {
        setAmountError("金额不能为零");
        return;
      }
      if (minor > 0) {
        setAmountError("支出金额必须是负数");
        return;
      }
      amount = formatMinor(minor);
    } catch (reason) {
      setAmountError(reason instanceof Error ? reason.message : String(reason));
      return;
    }
    setBusy(true);
    setAmountError("");
    try {
      const updated = await updateEntry(db, detail.id, { amount });
      setDetail(updated);
      setEditingAmount(false);
      await onUpdated(updated, "金额已更新");
    } catch (reason) {
      setAmountError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  /** 兼容旧调用：用当前的 occurredText。 */
  const saveTime = () => saveTimeWith(occurredText);

  const beginTimeEdit = () => {
    setOccurredText(localDateTimeValue(new Date(detail.occurredAtMs)));
    setTimeError("");
    setEditingTime(true);
  };

  /**
   * 保存交易时间。
   *
   * 带参数版本供 TimePicker 用（它直接给出 'YYYY-MM-DDTHH:mm'）；
   * 不带参数时用组件里的 occurredText，保留旧调用方式。
   */
  const saveTimeWith = async (value: string) => {
    const occurredAtMs = new Date(value).getTime();
    if (!value || Number.isNaN(occurredAtMs)) {
      setTimeError("请选择有效的日期和时间");
      return;
    }
    setBusy(true);
    setTimeError("");
    try {
      const updated = await updateEntry(db, detail.id, {
        occurredAtMs,
        timezoneName: timeZone(),
      });
      setDetail(updated);
      setEditingTime(false);
      await onUpdated(updated, "交易时间已更新");
    } catch (reason) {
      setTimeError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await deleteEntry(db, detail.id);
      await onDeleted(entry.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <article className="detail-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <button className="icon-button close-button" onClick={onClose} aria-label="关闭">
          <Icon name="close" />
        </button>
        <p className="eyebrow">账单详情</p>

        {!editingAmount ? (
          <h2>
            <button
              type="button"
              className="inline-edit-value"
              onClick={beginAmountEdit}
              title="点一下修改金额"
              aria-label={`金额 ${displayAmount(detail.amountMinor)} 元，点一下修改`}
            >
              <Amount minor={detail.amountMinor} kind={detail.entryKind} />
            </button>
          </h2>
        ) : (
          <div className="inline-edit-form amount-editor">
            <input
              autoFocus
              inputMode="decimal"
              value={amountText}
              onChange={(event) => setAmountText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void saveAmount();
                if (event.key === "Escape") setEditingAmount(false);
              }}
              aria-label="金额"
            />
            <small>只填数字即可</small>
            {amountError && <p className="form-error">{amountError}</p>}
            <div className="editor-actions">
              <button
                onClick={() => {
                  setEditingAmount(false);
                  setAmountError("");
                }}
                disabled={busy}
              >
                取消
              </button>
              <button className="save-button" onClick={() => void saveAmount()} disabled={busy}>
                {busy ? "保存中…" : "保存金额"}
              </button>
            </div>
          </div>
        )}

        {/* 时间显示：点一下打开滚轮选择器。
            全应用统一用 TimePicker —— 原来的 datetime-local 在 Android 上是
            系统对话框（Material 风格），和记账页的滚轮完全是两个东西。 */}
        <p className="detail-date">
          <button
            type="button"
            className="inline-edit-value"
            onClick={beginTimeEdit}
            title="点一下修改交易时间"
            aria-label={`交易时间 ${formatDateTime(detail.occurredAtMs)}，点一下修改`}
          >
            {formatDateTime(detail.occurredAtMs)}
          </button>
        </p>

        {editingTime && (
          <>
            <TimePicker
              value={occurredText}
              onCancel={() => {
                setEditingTime(false);
                setTimeError("");
              }}
              onConfirm={(next) => {
                setOccurredText(next);
                void saveTimeWith(next);
              }}
            />
            {timeError && <p className="form-error">{timeError}</p>}
            <div className="editor-actions">
              <button
                onClick={() => {
                  setEditingTime(false);
                  setTimeError("");
                }}
                disabled={busy}
              >
                取消
              </button>
              <button className="save-button" onClick={() => void saveTime()} disabled={busy}>
                {busy ? "保存中…" : "保存时间"}
              </button>
            </div>
          </>
        )}

        <div className={`semantic-section ${editingTags ? "editing-section" : ""}`}>
          <span>当时记录</span>
          {!editingTags && (
            <div className="fact-tags">
              <div className="chips">
                {detail.tags.length ? (
                  detail.tags.map((tag) => (
                    <b className="chip explicit" key={tag.id}>
                      {tag.rawText}
                    </b>
                  ))
                ) : (
                  <em>没有标签</em>
                )}
              </div>
              <button className="text-button" onClick={beginTagEdit}>
                编辑标签
              </button>
            </div>
          )}
          {editingTags && (
            <div className="tag-editor">
              <input
                autoFocus
                value={tagText}
                onChange={(event) => setTagText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveTags();
                }}
                placeholder="早餐 麦当劳 学校"
                aria-label="账单标签"
              />
              <div className="chips tag-draft">
                {tagDraft.map((tag) => (
                  <span className="chip explicit" key={tag}>
                    {tag}
                  </span>
                ))}
                {!tagDraft.length && <em>保存后这笔账将没有显式标签</em>}
              </div>
              {tagError && <p className="form-error">{tagError}</p>}
              <div className="editor-actions">
                <button
                  onClick={() => {
                    setEditingTags(false);
                    setTagError("");
                  }}
                  disabled={busy}
                >
                  取消
                </button>
                <button className="save-button" onClick={() => void saveTags()} disabled={busy}>
                  {busy ? "保存中…" : "保存标签"}
                </button>
              </div>
            </div>
          )}
        </div>

        <button className="danger-button" disabled={busy} onClick={() => setConfirmingDelete(true)}>
          {busy ? "删除中…" : "删除这笔"}
        </button>

        {confirmingDelete && (
          <ConfirmDialog
            title="删除这笔记录？"
            detail="它会进入软删除状态：不在流水里显示，但导出包里仍保留这条记录。"
            confirmLabel="删除"
            danger
            busy={busy}
            onCancel={() => setConfirmingDelete(false)}
            onConfirm={() => void remove()}
          />
        )}
      </article>
    </div>
  );
}
