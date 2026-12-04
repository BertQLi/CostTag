/**
 * 把一个标签名转成查询串。
 *
 * 标签名可能包含空格、`+`、`-`、甚至引号，不加引号会被当成查询语法解析成多个词。
 * 这里统一用双引号包起来，并转义内部的双引号与反斜杠 —— 与 query-syntax 的
 * tokenizeQuery 保持同一套规则。
 */
export function tagNameToQuery(name: string): string {
  const escaped = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}
