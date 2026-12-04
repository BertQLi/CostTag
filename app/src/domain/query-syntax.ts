/**
 * 查询串词法。
 *
 * 语法（与旧版兼容）：
 *   吃饭 + 周末 -外卖      → include 吃饭、virtual 周末、exclude 外卖
 *   "ChatGPT-4"            → 字面标签，可含 - / + / 空白
 *   "周末"                  → 字面标签，不是虚拟日期标签
 *   -"外卖"                 → 排除字面标签
 *
 * 未加引号的 token 遇到空白或 + / - 就结束，所以 `ChatGPT-4` 仍按旧行为
 * 解析成 include ChatGPT + exclude 4；要查这个标签本身必须加引号。
 */

export type QuerySign = "+" | "-" | "";

export interface QueryToken {
  sign: QuerySign;
  text: string;
  /** 引号包裹：不参与虚拟标签判定，且可含 + / - / 空白 */
  quoted: boolean;
}

export const VIRTUAL_TAGS = ["周末", "工作日"] as const;
const VIRTUAL_SET = new Set<string>(VIRTUAL_TAGS);

export function isVirtualTag(text: string): boolean {
  return VIRTUAL_SET.has(text);
}

const WHITESPACE = /\s/;

export function tokenizeQuery(input: string): QueryToken[] {
  const source = input ?? "";
  const tokens: QueryToken[] = [];
  let i = 0;

  const skipWhitespace = () => {
    while (i < source.length && WHITESPACE.test(source[i]!)) i += 1;
  };

  while (i < source.length) {
    skipWhitespace();
    if (i >= source.length) break;

    let sign: QuerySign = "";
    if (source[i] === "+" || source[i] === "-") {
      sign = source[i] as QuerySign;
      i += 1;
    }

    if (source[i] === '"') {
      // 引号内：支持 \" 与 \\ 转义
      i += 1;
      let text = "";
      while (i < source.length) {
        const ch = source[i]!;
        if (ch === "\\" && i + 1 < source.length) {
          const next = source[i + 1]!;
          text += next === '"' || next === "\\" ? next : ch + next;
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          break;
        }
        text += ch;
        i += 1;
      }
      if (text) tokens.push({ sign, text, quoted: true });
      continue;
    }

    let text = "";
    while (i < source.length) {
      const ch = source[i]!;
      if (WHITESPACE.test(ch) || ch === "+" || ch === "-") break;
      text += ch;
      i += 1;
    }
    if (text) tokens.push({ sign, text, quoted: false });
  }

  return tokens;
}
