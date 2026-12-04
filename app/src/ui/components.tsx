/**
 * 通用组件。
 *
 * 这里只放"跨页面复用"的东西。页面专属的一律留在各自文件里 ——
 * 过早抽象比重复更难改。
 */
import type { EntryView } from "../domain/types.ts";
import { displayAmount, formatTime, friendlyDay } from "./format.ts";

/** 图标集。用内联 SVG 而不是图标字体：一条 path 比 20KB 字体便宜，且能跟 currentColor。 */
const PATHS = {
  plus: "M12 5v14M5 12h14",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35",
  tag: "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z M7 7h.01",
  data: "M21 12c0 1.66-4 3-9 3s-9-1.34-9-3M3 5c0-1.66 4-3 9-3s9 1.34 9 3v14c0 1.66-4 3-9 3s-9-1.34-9-3V5z",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2",
  close: "M18 6L6 18M6 6l12 12",
  check: "M20 6L9 17l-5-5",
  chevron: "M9 18l6-6-6-6",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/**
 * 金额。负数（花费）显示 −¥，正数（余额调整）显示 +¥。
 * 符号本身已经把方向说清楚了，不需要再补文字。
 */
export function Amount({
  minor,
  compact = false,
}: {
  minor: number;
  /** 只为兼容旧调用点保留；方向由金额正负决定。 */
  kind?: string;
  compact?: boolean;
}) {
  return (
    <span className={`${minor >= 0 ? "income" : "expense"} ${compact ? "amount-compact" : ""}`}>
      {minor > 0 ? "+" : "−"}¥{displayAmount(minor)}
    </span>
  );
}

export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="empty-state">
      <span className="empty-mark">○</span>
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
    </div>
  );
}

export function tagNames(entry: EntryView): string {
  return entry.tags.map((tag) => tag.rawText).join(" · ") || "未添加标签";
}

/** 按天分组的流水列表。 */
export function EntryRows({
  items,
  onOpen,
  emptyTitle = "还没有记录",
  emptyDetail,
}: {
  items: EntryView[];
  onOpen: (entry: EntryView) => void;
  emptyTitle?: string;
  emptyDetail?: string;
}) {
  const groups: { day: string; items: EntryView[] }[] = [];
  for (const entry of items) {
    let group = groups[groups.length - 1];
    if (!group || group.day !== entry.localDate) {
      group = { day: entry.localDate, items: [] };
      groups.push(group);
    }
    group.items.push(entry);
  }

  if (!items.length) {
    return <EmptyState title={emptyTitle} detail={emptyDetail} />;
  }

  return (
    <div className="timeline-groups">
      {groups.map((group) => (
        <section className="day-group" key={group.day}>
          <h3>{friendlyDay(group.day)}</h3>
          <div className="entry-stack">
            {group.items.map((entry) => (
              <button className="entry-row" key={entry.id} onClick={() => onOpen(entry)}>
                <span className="entry-time">{formatTime(entry.occurredAtMs)}</span>
                <span className="entry-main">
                  <Amount minor={entry.amountMinor} compact />
                  <span className="entry-tags">{tagNames(entry)}</span>
                </span>
                <span className="row-arrow">›</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
