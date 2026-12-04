/**
 * 时间线合并。
 *
 * 流水（花费）和余额变化（收入）**存在两张表里**，语义也不同：
 *   * expense 回答"我花在了什么地方"，带词、计入当月支出
 *   * income  回答"钱什么时候变多的"，不带词、不计入支出
 *
 * 但用户翻账单时想看到的是**一条时间线**。所以这里只做展示层的合并：
 * 按时间倒序混排，各自保留自己的类型，统计、查询、标签一概不受影响。
 */
import type { EntryView } from "../domain/types.ts";
import type { IncomeView } from "../domain/income-service.ts";

export type TimelineItem =
  | { kind: "expense"; at: number; entry: EntryView }
  | { kind: "income"; at: number; income: IncomeView };

/** 把两类记录合并成一条按时间倒序的时间线。 */
export function mergeTimeline(
  entries: readonly EntryView[],
  incomes: readonly IncomeView[],
): TimelineItem[] {
  const items: TimelineItem[] = [
    ...entries.map((entry) => ({ kind: "expense" as const, at: entry.occurredAtMs, entry })),
    ...incomes.map((income) => ({ kind: "income" as const, at: income.occurredAtMs, income })),
  ];
  // 同一毫秒时收入排前面：先看到"钱进来了"，再看到"花出去了"，读起来更顺
  items.sort((a, b) => b.at - a.at || (a.kind === "income" ? -1 : 1));
  return items;
}
