import type { EntryView } from "../domain/types.ts";
import type { IncomeView } from "../domain/income-service.ts";
import { TimelineRows } from "./TimelineRows.tsx";
import { mergeTimeline } from "./timeline-merge.ts";
import { PageHeader } from "./PageHeader.tsx";
import { displayAmount } from "./format.ts";
import { formatMonthKey } from "../domain/time.ts";

export interface MonthSummary {
  /** 选中月份的支出笔数 */
  count: number;
  /** 选中月份的支出净额（正数表示花了多少） */
  expenseMinor: number;
}

/**
 * 流水页。
 *
 * 四块：月份切换 → 该月汇总 → 列表 → 加载更多。
 *
 * 「共 N 笔 / 已显示 M 笔」这一行是必要的：列表是分页拉的，
 * 不写清楚用户会以为看到的就是全部（旧版 100 条以上直接静默截断）。
 *
 * 月份切换也是必要的：账本跨月之后，"本月支出 ¥0.00" 会一直挂在首屏，
 * 而下面是几百笔真实流水 —— 用户既看不懂那个 0，也没法看"上个月花了多少"。
 */
export function TimelineView({
  entries,
  total,
  monthSummary,
  monthKey,
  monthOptions,
  loadingMore,
  onShiftMonth,
  onLoadMore,
  onOpen,
  onOpenData,
  incomes,
  onOpenIncome,
}: {
  entries: EntryView[];
  total: number;
  monthSummary: MonthSummary;
  /** 当前选中的月份，'YYYY-MM' */
  monthKey: string;
  /** 有流水的月份（'YYYY-MM'，最近的在前），用来判断还能不能继续往前翻 */
  monthOptions: readonly string[];
  loadingMore?: boolean;
  onShiftMonth: (delta: number) => void;
  onLoadMore: () => void;
  onOpen: (entry: EntryView) => void;
  onOpenData: () => void;
  /** 当月余额变化。它不是流水，单独一块展示。 */
  incomes: IncomeView[];
  onOpenIncome: (income: IncomeView) => void;
}) {
  // 花费与余额变化合成一条时间线。统计仍各算各的（见 monthSummary）。
  const timeline = mergeTimeline(entries, incomes);

  const shown = entries.length;
  const hasMore = shown < total;

  const isThisMonth = monthKey === currentMonthKey();
  // 还有更早的月份才允许往前翻，避免用户点到一片永远空着的月份
  const earliestMonth = monthOptions.length ? monthOptions[monthOptions.length - 1] : monthKey;
  const canGoEarlier = monthKey > earliestMonth;
  // 不允许翻到未来
  const canGoLater = !isThisMonth;

  return (
    <main className="view">
      <PageHeader title="流水" onOpenData={onOpenData} />

      <section className="timeline-summary">
        <div className="month-switcher">
          <button
            type="button"
            className="month-step"
            onClick={() => onShiftMonth(-1)}
            disabled={!canGoEarlier}
            aria-label="上一个月"
            title="上一个月"
          >
            ‹
          </button>
          <div className="month-current">
            <small>{isThisMonth ? "本月支出" : "支出"}</small>
            <strong>¥{displayAmount(monthSummary.expenseMinor)}</strong>
          </div>
          <button
            type="button"
            className="month-step"
            onClick={() => onShiftMonth(1)}
            disabled={!canGoLater}
            aria-label="下一个月"
            title="下一个月"
          >
            ›
          </button>
        </div>
        <div className="timeline-summary-count">
          <small className="month-label">{formatMonthKey(monthKey)}</small>
          <strong>{monthSummary.count}</strong>
          <small>笔</small>
        </div>
      </section>

      {monthSummary.count === 0 && total > 0 && (
        <p className="month-empty-hint">
          {formatMonthKey(monthKey)}没有记账。
          <button type="button" className="inline-link" onClick={() => onShiftMonth(-1)}>
            看上一月
          </button>
        </p>
      )}

      {total > 0 && (
        <p className="list-meta">
          {hasMore ? `共 ${total} 笔 · 已显示最近 ${shown} 笔` : `共 ${total} 笔`}
        </p>
      )}

      {/* 一条时间线：花费和余额变化按时间混排。
          两者数据上分开存（统计互不干扰），只有展示层合流。 */}
      <TimelineRows
        items={timeline}
        onOpenEntry={onOpen}
        onOpenIncome={onOpenIncome}
        emptyDetail="在「记一笔」里输入金额和标签，就能记下第一笔。"
      />

      {hasMore && (
        <button className="load-more" onClick={onLoadMore} disabled={loadingMore}>
          {loadingMore ? "正在加载…" : `加载更多（还有 ${total - shown} 笔）`}
        </button>
      )}
    </main>
  );
}

/** 当前月份键，'YYYY-MM'。与 todayValue() 一样用设备本地时间。 */
function currentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}
