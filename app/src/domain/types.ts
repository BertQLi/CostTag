/** 读模型。金额一律是「分」的整数，时间一律是 epoch 毫秒。 */

/**
 * 流水上的标签 —— **就是当时写下的那个词**。
 * `rawText` 是录入时的原始文字，永不回写。
 */
export interface EntryTagView {
  id: number;
  /** 录入时的原始文字，永不回写 */
  rawText: string;
}

/**
 * 一条流水 = 金额 + 时间 + 一串词。
 *
 * 没有账户、没有归属期、没有备注、没有收入/转账 —— 那些都是
 * 2026-11-15 的"一切概念都是 tag"裁决里被删掉的结构化概念。
 */
export interface EntryView {
  id: number;
  /** 逻辑身份：导出/导入与跨实现比对都用它，而不是本地 rowid */
  uid: string;
  entryKind: "expense";
  amountMinor: number;
  occurredAtMs: number;
  timezoneName: string;
  localDate: string;
  currencyCode: string;
  /** 当时写下的词 */
  tags: EntryTagView[];
  createdAtMs: number;
  updatedAtMs: number;
}
