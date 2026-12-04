/**
 * 快捷输入解析（纯函数）。
 * 不写符号默认支出；收入写作 `+5000`。
 *
 * **输入中的不完整金额也要能解析。** 用户打 "9." 的那一瞬间，正则上
 * 它是合法的十进制前缀，只是还没有小数部分；如果这里返回 null，
 * 预览会整块消失、布局跟着跳一下，输入 "9.9" 又跳回来 —— 肉眼看到的就是抖动。
 * 所以 "9." 按 9.00 处理，`pending` 标记它还没打完，提交按钮据此保持禁用。
 */
import { parseAmountToMinor } from "../domain/money.ts";
import { isVirtualTag, tokenizeQuery } from "../domain/query-syntax.ts";

export interface ParsedQuickEntry {
  /** 带符号的「分」 */
  amountMinor: number;
  isIncome: boolean;
  tags: string[];
  /** 金额还没输完（如尾随小数点）。预览照常显示，但不能提交。 */
  pending: boolean;
}

export function parseTagText(input: string): string[] {
  const seen = new Set<string>();
  return input
    .split(/[\s,，]+/)
    .map((tag) => tag.replace(/^#/, "").trim())
    .filter((tag) => {
      const key = tag.toLowerCase();
      if (!tag || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** 把 "9." / "9.9" 补成 "9.00" / "9.90"。补不出合法金额时返回 null。 */
function normalizeAmountText(text: string): string | null {
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return `${whole}.${(frac + "00").slice(0, 2)}`;
}

/**
 * 单笔金额上限（分）= ¥1,000,000。
 *
 * 超出的一律拒绝：手滑多按几个 0 时，余额会被写成天文数字，
 * 而首页最大的数字就是余额 —— 一眼看去像账本坏了。
 */
export const MAX_ENTRY_MINOR = 100_000_000;

/** 解析不出来返回 null（用于实时预览，不抛错）。 */
export function parseQuickEntry(input: string): ParsedQuickEntry | null {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const raw = tokens[0]!.replace(/,/g, "");
  // 允许尾随小数点与不足两位的小数 —— 那是"正在输入"的中间态
  if (!/^[+-]?\d+(?:\.\d{0,2})?$/.test(raw)) return null;

  const isIncome = raw.startsWith("+");
  const normalized = normalizeAmountText(raw.replace(/^[+-]/, ""));
  if (normalized === null) return null;

  let magnitude: number;
  try {
    magnitude = parseAmountToMinor(normalized);
  } catch {
    return null;
  }
  if (magnitude === 0) return null;
  // 超过上限直接判为无效：预览不显示、提交按钮保持禁用
  if (magnitude > MAX_ENTRY_MINOR) return null;

  // 只有**尾随小数点**才算没打完（"9."）。
  // "9.9" 是合法的 9.90，用户可能就此提交，不该拦着。
  const pending = raw.endsWith(".");

  return {
    amountMinor: isIncome ? magnitude : -magnitude,
    isIncome,
    tags: parseTagText(tokens.slice(1).join(" ")),
    pending,
  };
}

/** 查询串 → 用于展示的 chip 列表。与 parseQuery 使用同一套词法。 */
export function queryChips(query: string): { label: string; excluded: boolean }[] {
  return tokenizeQuery(query)
    .filter((token) => !(!token.quoted && token.sign === "-" && isVirtualTag(token.text)))
    .map((token) => ({
      label: token.quoted ? `"${token.text}"` : token.text,
      excluded: token.sign === "-",
    }));
}
