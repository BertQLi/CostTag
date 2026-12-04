import { useCallback, useEffect, useRef, useState } from "react";
import { listTagViews, type TagView } from "../domain/tag-service.ts";
import { listEntryMonths, listEntryViews, undoDeleteEntry } from "../domain/entry-service.ts";
import { ledgerTotals, queryEntries, type LedgerTotals } from "../domain/query-service.ts";
import { listIncomeViews, type IncomeView } from "../domain/income-service.ts";
import { IncomeModal } from "./IncomeModal.tsx";
import { mergeTimeline } from "./timeline-merge.ts";
import { monthKeyNextStart, monthKeyOf, monthKeyStart, shiftMonth as shiftMonthKey } from "../domain/time.ts";
import type { EntryView } from "../domain/types.ts";
import { isNativePlatform } from "../boot/database.ts";
import { useDb } from "./app-context.tsx";
import { DataView } from "./DataView.tsx";
import { AddView } from "./AddView.tsx";
import { Icon } from "./components.tsx";
import { freshEntryDraft, type EntryDraft } from "./draft.ts";
import { EntryModal } from "./EntryModal.tsx";
import { errorMessage } from "./errors.ts";
import { todayValue } from "./format.ts";
import { useKeyboardVisible } from "./keyboard.ts";
import { SearchView } from "./SearchView.tsx";
import { TagsView } from "./TagsView.tsx";
import { TagDetailView } from "./TagDetailView.tsx";
import { TimelineView, type MonthSummary } from "./TimelineView.tsx";

export type Tab = "add" | "timeline" | "search" | "tags";

/** 「加载更多」的页大小。 */
const ENTRY_PAGE_SIZE = 100;

/**
 * 首页只要最近几条。
 *
 * 首页只显示「最近 4 笔」，没必要拉满一页 —— 每条流水都要单独过一次桥接查询，
 * 真机开屏会明显变慢。流水页才需要整页。
 */
const HOME_RECENT_LIMIT = 4;

const TABS: readonly [Tab, "plus" | "list" | "search" | "tag", string][] = [
  ["add", "plus", "记一笔"],
  ["timeline", "list", "流水"],
  ["search", "search", "查询"],
  ["tags", "tag", "标签"],
];

export function BottomNav({ tab, onChange }: { tab: Tab; onChange: (tab: Tab) => void }) {
  return (
    <nav className="bottom-nav">
      {TABS.map(([id, icon, label]) => (
        <button key={id} className={tab === id ? "active" : ""} onClick={() => onChange(id)}>
          <Icon name={icon} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

export function App() {
  const db = useDb();
  const [tab, setTab] = useState<Tab>("add");
  // 键盘弹出时藏起底部导航：它固定在视口底部，会把「记下」整个盖住
  const keyboardVisible = useKeyboardVisible();
  // 「数据」是二级页面，不占底部 tab
  const [dataOpen, setDataOpen] = useState(false);
  const [draft, setDraft] = useState<EntryDraft>(() => freshEntryDraft());
  const [entries, setEntries] = useState<EntryView[]>([]);
  /** 全账本最近几笔（首页用）。和 entries 不同：entries 是"当月流水页"的数据。 */
  const [recentEntries, setRecentEntries] = useState<
    ReturnType<typeof mergeTimeline>
  >([]);
  const [entryTotal, setEntryTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [monthSummary, setMonthSummary] = useState<MonthSummary>({ count: 0, expenseMinor: 0 });
  // 流水页当前看的月份。默认本月；账本跨月后用户可以往前翻。
  const [monthKey, setMonthKey] = useState<string>(() => monthKeyOf(todayValue()));
  const [monthOptions, setMonthOptions] = useState<string[]>([]);
  const [tags, setTags] = useState<TagView[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<EntryView | null>(null);
  /** 正在查看的余额记录。之前这个入口是空的，收入行点了没反应。 */
  const [selectedIncome, setSelectedIncome] = useState<IncomeView | null>(null);
  /** 刚被删掉的流水 id。非 null 时底部显示撤销条。 */
  const [undoTarget, setUndoTarget] = useState<number | null>(null);
  /**
   * 正在查看的标签 id（点标签进来）。
   *
   * **只存 id 不存对象** —— 存储对象会在改名后留下快照：
   * reload() 更新了 tags 数组，但详情页拿的还是旧引用，标题不会变。
   * 存 id、渲染时从最新的 tags 里查，永远是最新值。
   */
  const [openedTagId, setOpenedTagId] = useState<number | null>(null);
  const openedTag = tags.find((tag) => tag.id === openedTagId) ?? null;
  const [toast, setToast] = useState("");
  const [ready, setReady] = useState(false);
  const [fatal, setFatal] = useState("");
  // 当月的余额变化（收入记录）。它不是流水，单独一组。
  const [monthIncomes, setMonthIncomes] = useState<IncomeView[]>([]);
  // 累计总账：余额 = 收入总和 − 开销总和
  const [ledgerTotalsData, setLedgerTotalsData] = useState<LedgerTotals>({
    balanceMinor: 0,
    incomeMinor: 0,
    expenseMinor: 0,
    count: 0,
    incomeCount: 0,
    firstDate: null,
    lastDate: null,
  });

  /**
   * 重新读一遍账本。
   *
   * `limit` 决定拉多少条流水：首页只要最近 4 条（它也只显示 4 条），
   * 流水页才需要整页。拉多了每条都要过一次 JS→Java 桥接，真机开屏会慢。
   */
  /**
   * 当前页大小。
   *
   * 首页只要 4 条，流水页要整页。翻月份 / 记完刷新时都得记住当前在哪一页 ——
   * 否则从流水页翻一个月就被打回 4 条，用户会以为数据丢了。
   */
  const pageSizeRef = useRef(HOME_RECENT_LIMIT);

  const reload = useCallback(async (limit: number = pageSizeRef.current) => {
    pageSizeRef.current = limit;
    const t0 = performance.now();
    // 流水列表必须和月份切换器看的是同一个月
    const [entryPage, tagList, month, months, lifetime, incomes, recent] = await Promise.all([
      queryEntries(db, {
        startDate: monthKeyStart(monthKey),
        endDate: monthKeyNextStart(monthKey),
        limit,
      }),
      listTagViews(db),
      queryEntries(db, {
        startDate: monthKeyStart(monthKey),
        endDate: monthKeyNextStart(monthKey),
        limit: 1,
      }),
      listEntryMonths(db),
      ledgerTotals(db),
      listIncomeViews(db, { monthKey }),
      // 首页的"最近几笔"必须跨月 —— 不然 12 月没记账时首页下半屏就是一片空白
      queryEntries(db, { limit: HOME_RECENT_LIMIT }),
    ]);
    setEntries(entryPage.items);
    setEntryTotal(entryPage.total);
    setMonthSummary({ count: month.total, expenseMinor: month.totals.expenseMinor });
    setTags(tagList);
    setMonthOptions(months);
    setLedgerTotalsData(lifetime);
    setMonthIncomes(incomes.items);

    /**
     * 首页「最近」要包含余额变化。
     *
     * 只查流水表会让"我刚加了 100"这件事在首页看不见 ——
     * 余额变了但列表没变，用户会怀疑操作是否生效。
     * 用和流水页同一个 mergeTimeline，保证两处口径一致。
     */
    const lifetimeIncomes = await listIncomeViews(db, { limit: HOME_RECENT_LIMIT });
    setRecentEntries(
      mergeTimeline(recent.items, lifetimeIncomes.items).slice(0, HOME_RECENT_LIMIT),
    );
    // 首屏这批查询在真机上要过 7 次桥接，值得盯住
    const timings = (window as unknown as { __reloadTimings?: unknown[] }).__reloadTimings ?? [];
    timings.push({ limit, ms: Math.round(performance.now() - t0) });
    (window as unknown as { __reloadTimings?: unknown[] }).__reloadTimings = timings;
  }, [db, monthKey]);

  /** 切到相邻月份。不往未来翻。 */
  const goToMonth = useCallback(
    (delta: number) => {
      const target = shiftMonthKey(monthKey, delta);
      if (target > monthKeyOf(todayValue())) return;
      setMonthKey(target);
    },
    [monthKey],
  );

  /** 追加下一页。 */
  const loadMoreEntries = useCallback(async () => {
    setLoadingMore(true);
    try {
      const page = await listEntryViews(db, {
        limit: ENTRY_PAGE_SIZE,
        offset: entries.length,
      });
      setEntries((current) => [...current, ...page.items]);
      setEntryTotal(page.total);
    } catch (reason) {
      setToast(errorMessage(reason));
      window.setTimeout(() => setToast(""), 1800);
    } finally {
      setLoadingMore(false);
    }
  }, [db, entries.length]);

  useEffect(() => {
    reload()
      .catch((reason: unknown) => setFatal(errorMessage(reason)))
      .finally(() => setReady(true));
  }, [reload]);

  /**
   * 切 tab。切到流水页时把页大小切到整页。
   *
   * 首屏只拉了最近 4 条（首页只显示这么多），流水页需要一整页。
   * 放在这里而不是 effect 里：能直接看到 next，不用等状态更新后再判断。
   */
  const changeTab = (next: Tab) => {
    setTab(next);
    if (next === "timeline" && pageSizeRef.current < ENTRY_PAGE_SIZE) {
      void reload(ENTRY_PAGE_SIZE).catch((reason: unknown) => setToast(errorMessage(reason)));
    }
  };

  /**
   * Android 返回键的层级：关弹窗 → 退二级页 → 回首页 → 才退出应用。
   */
  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    // 标签详情页 → 先退回标签列表
    if (openedTagId !== null) {
      setOpenedTagId(null);
      return true;
    }
    if (selectedIncome) {
      setSelectedIncome(null);
      return true;
    }
    if (selectedEntry) {
      setSelectedEntry(null);
      return true;
    }
    if (dataOpen) {
      setDataOpen(false);
      return true;
    }
    if (tab !== "add") {
      changeTab("add");
      return true;
    }
    return false;
  };

  useEffect(() => {
    if (!isNativePlatform()) return;
    let remove: (() => Promise<void>) | undefined;
    void (async () => {
      const { App: NativeApp } = await import("@capacitor/app");
      const handle = await NativeApp.addListener("backButton", () => {
        if (!backRef.current()) void NativeApp.exitApp();
      });
      remove = () => handle.remove();
    })();
    return () => {
      void remove?.();
    };
  }, []);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 1800);
  };

  const created = async () => {
    await reload();
    notify("记下了");
  };
  /**
   * 删除一笔流水，并给出 6 秒撤销窗口。
   *
   * 删除是软删，所以撤销就是把 deleted_at_ms 清掉（见 undoDeleteEntry）。
   * 之前删了就没入口恢复 —— 数据其实还在，只是用户点不回去。
   */
  const deleted = async (entryId: number) => {
    setSelectedEntry(null);
    await reload();
    // 撤销窗口：删除是软删，点撤销就是把标记清掉，数据一直都在
    window.setTimeout(() => setUndoTarget(null), 6000);
    setUndoTarget(entryId);
  };

  /** 撤销刚才那次删除。 */
  const undoDelete = async () => {
    if (undoTarget === null) return;
    const id = undoTarget;
    setUndoTarget(null);
    try {
      await undoDeleteEntry(db, id);
      await reload();
      notify("已撤销");
    } catch (reason) {
      setToast(errorMessage(reason));
      window.setTimeout(() => setToast(""), 1800);
    }
  };
  const updated = async (entry: EntryView, message: string) => {
    setSelectedEntry(entry);
    await reload();
    notify(message);
  };

  return (
    <div className={keyboardVisible ? "app-shell keyboard-open" : "app-shell"}>
      {!ready && (
        <div className="loading-screen">
          <span className="brand-dot" />
          <p>正在打开账本…</p>
        </div>
      )}

      {ready && fatal && (
        <div className="loading-screen">
          <span className="brand-dot" />
          <p>账本打不开</p>
          <p className="form-error">{fatal}</p>
        </div>
      )}

      {ready && !fatal && (
        <>
          {!dataOpen && tab === "add" && (
            <AddView
              tags={tags}
              draft={draft}
              onDraftChange={setDraft}
              onCreated={created}
              onOpenData={() => setDataOpen(true)}
              balanceMinor={ledgerTotalsData.balanceMinor}
              recentEntries={recentEntries}
              onOpenEntry={setSelectedEntry}
              onOpenIncome={setSelectedIncome}
              onOpenTimeline={() => changeTab("timeline")}
              onBalanceChanged={reload}
            />
          )}
          {!dataOpen && tab === "timeline" && (
            <TimelineView
              entries={entries}
              total={entryTotal}
              monthSummary={monthSummary}
              monthKey={monthKey}
              monthOptions={monthOptions}
              loadingMore={loadingMore}
              onShiftMonth={goToMonth}
              onLoadMore={() => void loadMoreEntries()}
              onOpen={setSelectedEntry}
              onOpenData={() => setDataOpen(true)}
              incomes={monthIncomes}
              onOpenIncome={setSelectedIncome}
            />
          )}
          {!dataOpen && tab === "search" && (
            <SearchView onOpen={setSelectedEntry} onOpenData={() => setDataOpen(true)} />
          )}
          {!dataOpen && tab === "tags" && openedTagId === null && (
            <TagsView
              tags={tags}
              onOpenTag={(tag) => setOpenedTagId(tag.id)}
              onOpenData={() => setDataOpen(true)}
            />
          )}
          {!dataOpen && tab === "tags" && openedTag && (
            <TagDetailView
              tag={openedTag}
              onBack={() => setOpenedTagId(null)}
              onOpenEntry={setSelectedEntry}
              onChanged={reload}
            />
          )}
          {dataOpen && <DataView reload={reload} onClose={() => setDataOpen(false)} />}

          {!dataOpen && !keyboardVisible && <BottomNav tab={tab} onChange={changeTab} />}
        </>
      )}

      {selectedEntry && (
        <EntryModal
          entry={selectedEntry}
          onClose={() => setSelectedEntry(null)}
          onDeleted={deleted}
          onUpdated={updated}
        />
      )}

      {selectedIncome && (
        <IncomeModal
          income={selectedIncome}
          onClose={() => setSelectedIncome(null)}
          onDeleted={async () => {
            setSelectedIncome(null);
            await reload();
            notify("已删除");
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}

      {/* 撤销条：删除后 6 秒内可恢复。比"确认框里点两次"更有用 —— 删错了能回头 */}
      {undoTarget !== null && (
        <div className="undo-bar" role="status">
          <span>已删除</span>
          <button onClick={() => void undoDelete()}>撤销</button>
        </div>
      )}
    </div>
  );
}
