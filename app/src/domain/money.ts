/**
 * 金额换算。存储是「分」的整数，对外是两位小数的字符串。
 *
 * **全程走十进制字符串运算，绝不让金额经过二进制浮点。**
 * 这是从 PostgreSQL 版立下的规矩：0.1 + 0.2 在浮点里不等于 0.3，
 * 而账本对不上 1 分钱就是 bug。
 */
import { DomainError } from "./errors.ts";

const MAX_MINOR = Number.MAX_SAFE_INTEGER;

/** "28.50" / "-28.5" / 28.5 → 分。非法格式抛 DomainError。 */
export function parseAmountToMinor(input: string | number): number {
  const text = String(input).trim();
  if (!/^[+-]?\d+(\.\d{1,2})?$/.test(text)) {
    throw new DomainError("invalid_amount", `金额格式不合法：${text}`);
  }
  const negative = text.startsWith("-");
  const digits = text.replace(/^[+-]/, "");
  const [wholePart, fracPart = ""] = digits.split(".");
  const minor = Number(wholePart) * 100 + Number((fracPart + "00").slice(0, 2));
  if (!Number.isSafeInteger(minor)) {
    throw new DomainError("invalid_amount", `金额超出可表示范围：${text}`);
  }
  return negative ? -minor : minor;
}

/** 分 → "1234.50"（不带千分位，用于回填输入框 / 交给领域层解析） */
export function formatMinor(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** 界面输入的金额规范成带符号的「分」。不写符号默认支出（负数）。 */
export function parseQuickAmount(input: string | number): { minor: number; isIncome: boolean } {
  const text = String(input).trim();
  const isIncome = text.startsWith("+");
  const minor = parseAmountToMinor(text.replace(/^\+/, ""));
  if (minor === 0) throw new DomainError("amount_must_not_be_zero", "金额不能为零");
  return { minor: isIncome ? Math.abs(minor) : -Math.abs(minor), isIncome };
}

export { MAX_MINOR };
