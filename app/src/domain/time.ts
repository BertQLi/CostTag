/**
 * 时间与时区。
 *
 * 两条铁律：
 *   1. `local_date` 由 `occurred_at_ms` + `timezone_name` 在**写入时**算出并冻结，
 *      永不重算 —— 否则用户换时区后历史日期会整体漂移。
 *   2. 日期的加减一律走字符串（'YYYY-MM-DD'），不经过 Date 对象，
 *      避免时区与夏令时把计算搅乱。
 */

const MS_PER_DAY = 86_400_000;

export function nowMs(): number {
  return Date.now();
}

export function newUid(): string {
  return crypto.randomUUID();
}

/** IANA 时区名是否被当前运行时认识。 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * 把 epoch 毫秒按指定时区转成 'YYYY-MM-DD'。
 *
 * 用 `en-CA` 是因为它的日期格式恰好是 ISO 的 YYYY-MM-DD；
 * 直接截 ISO 字符串会得到 UTC 日期，那是错的。
 */
export function localDateInZone(epochMs: number, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = fmt.formatToParts(new Date(epochMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** 'YYYY-MM-DD' 加减天数。纯字符串运算，不经过 Date。 */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = Date.UTC(y, m - 1, d) + days * MS_PER_DAY;
  const dt = new Date(t);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/** 'YYYY-MM' + 位移月数。 */
export function shiftMonth(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number) as [number, number];
  const total = y * 12 + (m - 1) + delta;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** 'YYYY-MM-DD' → 'YYYY-MM' */
export function monthKeyOf(date: string): string {
  return date.slice(0, 7);
}

/** 该月第一天，'YYYY-MM-DD' */
export function monthKeyStart(monthKey: string): string {
  return `${monthKey}-01`;
}

/** 下个月第一天，'YYYY-MM-DD'（半开区间的右端） */
export function monthKeyNextStart(monthKey: string): string {
  return `${shiftMonth(monthKey, 1)}-01`;
}

/** 'YYYY-MM' → '2026年11月' */
export function formatMonthKey(monthKey: string): string {
  const [y, m] = monthKey.split("-");
  return `${y}年${Number(m)}月`;
}
