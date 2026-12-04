/**
 * 时间线列表：花费和余额变化按天分组混排。
 *
 * 两者的**读法不同**，所以视觉必须区分：
 *   * 花费：黑色 −¥，带时间与词，可点开
 *   * 余额变化：绿色/红色 +¥，只带日期，行更轻
 *
 * 但它们在同一条时间线上 —— 用户翻账单时不该在两块之间来回跳。
 */
import type { EntryView } from "../domain/types.ts";
import type { IncomeView } from "../domain/income-service.ts";
import { Amount, EmptyState } from "./components.tsx";
import { displayAmount, formatTime, friendlyDay } from "./format.ts";
import type { TimelineItem } from "./timeline-merge.ts";

export function TimelineRows({
  items,
  onOpenEntry,
  onOpenIncome,
  emptyTitle = "还没有记录",
  emptyDetail,
}: {
  items: readonly TimelineItem[];
  onOpenEntry: (entry: EntryView) => void;
  onOpenIncome: (income: IncomeView) => void;
  emptyTitle?: string;
  emptyDetail?: string;
}) {
  if (!items.length) {
    return <EmptyState title={emptyTitle} detail={emptyDetail} />;
  }

  const groups: { day: string; items: TimelineItem[] }[] = [];
  for (const item of items) {
    const day = item.kind === "expense" ? item.entry.localDate : item.income.localDate;
    let group = groups[groups.length - 1];
    if (!group || group.day !== day) {
      group = { day, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }

  return (
    <div className="timeline-groups">
      {groups.map((group) => (
        <section className="day-group" key={group.day}>
          <h3>{friendlyDay(group.day)}</h3>
          <div className="entry-stack">
            {group.items.map((item) =>
              item.kind === "expense" ? (
                <button
                  className="entry-row"
                  key={`e${item.entry.id}`}
                  onClick={() => onOpenEntry(item.entry)}
                >
                  <span className="entry-time">{formatTime(item.entry.occurredAtMs)}</span>
                  <span className="entry-main">
                    <Amount minor={item.entry.amountMinor} compact />
                    <span className="entry-tags">
                      {item.entry.tags.map((tag) => tag.rawText).join(" · ") || "未添加标签"}
                    </span>
                  </span>
                  <span className="row-arrow">›</span>
                </button>
              ) : (
                <button
                  className="entry-row balance-row"
                  key={`i${item.income.id}`}
                  onClick={() => onOpenIncome(item.income)}
                >
                  <span className="entry-time">{formatTime(item.income.occurredAtMs)}</span>
                  <span className="entry-main">
                    <span className={item.income.amountMinor >= 0 ? "income-plus" : "income-minus"}>
                      {item.income.amountMinor > 0 ? "+" : "−"}¥
                      {displayAmount(item.income.amountMinor)}
                    </span>
                    <span className="entry-tags">余额</span>
                  </span>
                  <span className="row-arrow">›</span>
                </button>
              ),
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
