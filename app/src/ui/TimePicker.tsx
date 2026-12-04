/**
 * 时间选择器。
 *
 * **不用 `<input type="datetime-local">`。** 在 Capacitor 的 WebView 里它交给系统
 * 渲染 —— iOS 是三个大滚轮、Android 是 Material 对话框，两个平台不一样，也都
 * 和这个应用长得毫无关系。用户看到的是"另一个软件弹出来的东西"。
 *
 * 这里用五列滚轮（年月日时分），中间一条高亮带，滚到哪就是哪。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSheetA11y } from "./sheet-a11y.ts";

const ITEM_HEIGHT = 40;
const VISIBLE_ABOVE = 2;
const VISIBLE_BELOW = 2;
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

interface Parts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function parseValue(value: string): Parts {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  const now = new Date();
  if (!match) {
    return {
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour: now.getHours(),
      minute: now.getMinutes(),
    };
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
  };
}

function formatValue(parts: Parts): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/** 一列滚轮。吸附滚动 + 上下留白，滚到哪就停在哪。 */
function Wheel({
  values,
  selected,
  onSelect,
  label,
  format,
}: {
  values: number[];
  selected: number;
  onSelect: (value: number) => void;
  label: string;
  format: (value: number) => string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const index = Math.max(0, values.indexOf(selected));
  const scrolling = useRef(false);
  const settleTimer = useRef<number | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node || scrolling.current) return;
    const target = index * ITEM_HEIGHT;
    if (Math.abs(node.scrollTop - target) > 1) node.scrollTop = target;
  }, [index]);

  const commit = useCallback(
    (nextIndex: number) => {
      const clamped = Math.min(values.length - 1, Math.max(0, nextIndex));
      onSelect(values[clamped]!);
    },
    [onSelect, values],
  );

  const handleScroll = () => {
    const node = ref.current;
    if (!node) return;
    scrolling.current = true;
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      const raw = node.scrollTop / ITEM_HEIGHT;
      const nextIndex = Math.round(raw);
      commit(nextIndex);
      const target = Math.min(values.length - 1, Math.max(0, nextIndex)) * ITEM_HEIGHT;
      node.scrollTo({ top: target, behavior: "smooth" });
      scrolling.current = false;
    }, 90);
  };

  useEffect(() => {
    return () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    };
  }, []);

  return (
    <div className="wheel">
      <div
        ref={ref}
        className="wheel-scroll"
        onScroll={handleScroll}
        role="listbox"
        aria-label={label}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp") {
            event.preventDefault();
            commit(index - 1);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            commit(index + 1);
          }
        }}
        style={{
          paddingTop: ITEM_HEIGHT * VISIBLE_ABOVE,
          paddingBottom: ITEM_HEIGHT * VISIBLE_BELOW,
        }}
      >
        {values.map((value) => (
          <div
            key={value}
            className={`wheel-item${value === selected ? " is-active" : ""}`}
            role="option"
            aria-selected={value === selected}
            onClick={() => onSelect(value)}
          >
            {format(value)}
          </div>
        ))}
      </div>
    </div>
  );
}

export function TimePicker({
  value,
  onConfirm,
  onCancel,
  mode = "datetime",
}: {
  /** 'YYYY-MM-DDTHH:mm'（datetime）或 'YYYY-MM-DD'（date） */
  value: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
  /**
   * `date` 只显示年月日三列。
   *
   * 查询的日期范围用不到时分 —— 显示出来反而让人以为能精确到分钟。
   * 但样式、滚动手感、无障碍属性与记账页完全一致，用户只学一次。
   */
  mode?: "datetime" | "date";
}) {
  const sheet = useSheetA11y(onCancel);
  // 本地暂存：滚动只改这里，按「完成」才写回草稿，所以「取消」是真的不生效
  const [parts, setParts] = useState<Parts>(() => parseValue(value));

  const set = (patch: Partial<Parts>) => {
    setParts((current) => {
      const next = { ...current, ...patch };
      // 换了年月之后日可能越界（1/31 → 2/31），收敛到当月最后一天
      const maxDay = daysInMonth(next.year, next.month);
      if (next.day > maxDay) next.day = maxDay;
      return next;
    });
  };

  const now = new Date();
  const years: number[] = [];
  for (let year = now.getFullYear() - 10; year <= now.getFullYear() + 1; year++) {
    years.push(year);
  }
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const days = Array.from({ length: daysInMonth(parts.year, parts.month) }, (_, i) => i + 1);
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const minutes = Array.from({ length: 60 }, (_, i) => i);
  const weekday = new Date(parts.year, parts.month - 1, parts.day).getDay();

  const jumpToNow = () => {
    const current = new Date();
    setParts({
      year: current.getFullYear(),
      month: current.getMonth() + 1,
      day: current.getDate(),
      hour: current.getHours(),
      minute: current.getMinutes(),
    });
  };

  const dateOnly = mode === "date";
  const emit = (next: Parts) =>
    dateOnly ? formatValue(next).slice(0, 10) : formatValue(next);

  return (
    <div className="modal-backdrop modal-stacked" onMouseDown={onCancel}>
      <article
        ref={sheet.ref}
        className="time-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={dateOnly ? "选择日期" : "修改交易时间"}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="time-sheet-head">
          <div className="time-sheet-date">
            <strong>{formatValue(parts).slice(0, 10).replace(/-/g, " / ")}</strong>
            <small>
              周{WEEKDAYS[weekday]}
              {!dateOnly && ` ${pad2(parts.hour)}:${pad2(parts.minute)}`}
            </small>
          </div>
          <button type="button" className="time-sheet-now" onClick={jumpToNow}>
            {dateOnly ? "今天" : "现在"}
          </button>
        </header>

        <div
          className={`wheel-group${dateOnly ? " is-date-only" : ""}`}
          role="group"
          aria-label={dateOnly ? "年月日" : "年月日时分"}
        >
          <div className="wheel-highlight" aria-hidden="true" />
          <Wheel values={years} selected={parts.year} onSelect={(year) => set({ year })} label="年" format={(y) => `${y}`} />
          <Wheel values={months} selected={parts.month} onSelect={(month) => set({ month })} label="月" format={(m) => `${m} 月`} />
          <Wheel values={days} selected={parts.day} onSelect={(day) => set({ day })} label="日" format={(d) => `${d} 日`} />
          {!dateOnly && (
            <>
              <Wheel values={hours} selected={parts.hour} onSelect={(hour) => set({ hour })} label="时" format={(h) => pad2(h)} />
              <Wheel values={minutes} selected={parts.minute} onSelect={(minute) => set({ minute })} label="分" format={(m) => pad2(m)} />
            </>
          )}
        </div>

        <div className="editor-actions">
          <button onClick={onCancel}>取消</button>
          <button className="save-button" onClick={() => onConfirm(emit(parts))}>
            完成
          </button>
        </div>
      </article>
    </div>
  );
}
