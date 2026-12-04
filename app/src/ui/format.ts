/**
 * 显示格式化。所有金额都是「分」，所有时间都是 epoch 毫秒。
 *
 * `displayAmount` **只负责千分位与两位小数，不带符号** ——
 * 符号由调用方按语境补（花费是 −，收入是 +，余额为负时也要补）。
 * 之前这里有 bug：负数只变红不显示负号，`-8492.13` 显示成 `8,492.13`。
 */

const money = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** 分 → "8,492.13"（不带符号） */
export function displayAmount(minor: number): string {
  return money.format(Math.abs(minor) / 100);
}

/** 分 → "1234.50"（不带千分位，用于回填输入框 / 交给领域层解析） */
export function plainAmount(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** epoch 毫秒 → "11:26" */
export function formatTime(epochMs: number): string {
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** epoch 毫秒 → "11月15日 19:20" */
export function formatDateTime(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${formatTime(epochMs)}`;
}

/** epoch 毫秒 → "11月15日星期日" */
export function formatMonthDayWeekday(date: Date): string {
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  return `${date.getMonth() + 1}月${date.getDate()}日星期${weekdays[date.getDay()]}`;
}

/** 'YYYY-MM-DD' → "9月1日周二" / "今天" / "昨天" */
export function friendlyDay(day: string): string {
  const today = todayValue();
  if (day === today) return "今天";
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === dateValue(yesterday)) return "昨天";

  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  const thisYear = new Date().getFullYear();
  const prefix = y === thisYear ? "" : `${y}年`;
  return `${prefix}${m}月${d}日周${weekdays[date.getDay()]}`;
}

/** Date → 'YYYY-MM-DD'（本地时区） */
function dateValue(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 今天 'YYYY-MM-DD'（设备本地时区） */
export function todayValue(): string {
  return dateValue(new Date());
}

/** 当前时刻 'YYYY-MM-DDTHH:mm'（datetime-local 的格式） */
export function localDateTimeValue(date = new Date()): string {
  return `${dateValue(date)}T${formatTime(date.getTime())}`;
}

/** 设备时区名（IANA）。拿不到时退回上海。 */
export function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
}
