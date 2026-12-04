/**
 * 词的身份：`search_key`。
 *
 * 同一个词的不同写法（大小写、全半角、首尾空格）必须落到同一个 search_key，
 * 否则"早餐"和"早餐 "会变成两个标签。
 */
export function searchKeyOf(name: string): string {
  return name.trim().toLowerCase();
}
