import { useCallback, useEffect, useRef, useState } from "react";
import type { EntryView } from "../domain/types.ts";
import { queryEntries, type QueryResult } from "../domain/query-service.ts";
import { useDb } from "./app-context.tsx";
import { TimePicker } from "./TimePicker.tsx";
import { EntryRows, Icon } from "./components.tsx";
import { PageHeader } from "./PageHeader.tsx";
import { errorMessage } from "./errors.ts";
import { displayAmount, todayValue } from "./format.ts";
import { addDays } from "../domain/time.ts";
import { queryChips } from "./parser.ts";

/**
 * 跨 tab 切换保留上一次的查询条件与结果。
 */
interface SearchSession {
  query: string;
  start: string;
  end: string;
  result: QueryResult | null;
}

/** 每次「加载更多」追加的条数。 */
const QUERY_PAGE_SIZE = 200;

let session: SearchSession = { query: "", start: "", end: "", result: null };

export function SearchView({
  onOpen,
  onOpenData,
}: {
  onOpen: (entry: EntryView) => void;
  onOpenData: () => void;
}) {
  const db = useDb();
  const [query, setQuery] = useState(session.query);
  const [datesOpen, setDatesOpen] = useState(false);
  const [start, setStart] = useState(session.start);
  const [end, setEnd] = useState(session.end);
  const [result, setResult] = useState<QueryResult | null>(session.result);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  /** 正在选哪个日期（null = 没开选择器） */
  const [picking, setPicking] = useState<"start" | "end" | null>(null);
  const requestSerial = useRef(0);
  const firstRun = useRef(true);
  const resultRef = useRef<QueryResult | null>(session.result);

  const run = useCallback(
    async (append = false) => {
      const serial = ++requestSerial.current;
      const previous = append ? resultRef.current : null;
      if (append) setLoadingMore(true);
      else setBusy(true);
      setError("");
      try {
        const next = await queryEntries(db, {
          q: query,
          startDate: start || null,
          endDate: end || null,
          limit: QUERY_PAGE_SIZE,
          offset: previous ? previous.items.length : 0,
        });
        if (serial !== requestSerial.current) return;
        const merged = previous ? { ...next, items: [...previous.items, ...next.items] } : next;
        resultRef.current = merged;
        setResult(merged);
      } catch (reason) {
        if (serial === requestSerial.current) setError(errorMessage(reason));
      } finally {
        if (serial === requestSerial.current) {
          setBusy(false);
          setLoadingMore(false);
        }
      }
    },
    [db, query, start, end],
  );

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      void run();
      return;
    }
    const timer = window.setTimeout(() => void run(), 280);
    return () => window.clearTimeout(timer);
  }, [run]);

  useEffect(() => {
    session = { query, start, end, result };
  }, [query, start, end, result]);

  const chips = queryChips(query);

  const today = todayValue();
  const isToday = query.trim() === "" && start === today && end === addDays(today, 1);
  const toggleToday = () => {
    setQuery("");
    if (isToday) {
      setStart("");
      setEnd("");
      return;
    }
    setStart(today);
    setEnd(addDays(today, 1));
  };

  return (
    <main className="view search-view">
      <PageHeader title="查询" onOpenData={onOpenData} />

      <div className="search-box">
        <Icon name="search" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="早餐 + 周末 -外卖"
          aria-label="搜索标签"
        />
        <button onClick={() => setQuery("")} aria-label="清空搜索词">
          <Icon name="close" />
        </button>
      </div>

      {/* 词 chip：只有真的解析出词时才占据空间。
          空 div 有 min-height，没人输入时它就是一片 45px 的空白。 */}
      {chips.length > 0 && (
        <div className="chips query-chips">
          {chips.map((chip, index) => (
            <span
              className={`chip ${chip.excluded ? "excluded" : "included"}`}
              key={`${chip.label}-${index}`}
            >
              {chip.excluded ? "− " : ""}
              {chip.label}
            </span>
          ))}
        </div>
      )}

      {/* 日期筛选：两个筛选合成一行，不再有独立的控制条容器 */}
      <div className="query-controls">
        <button
          className={`date-toggle${isToday ? " active" : ""}`}
          onClick={toggleToday}
          title={isToday ? "再点一下回到全部" : "只看今天的消费"}
          aria-pressed={isToday}
        >
          今日消费
        </button>
        <button
          className={`date-toggle${datesOpen ? " active" : ""}`}
          onClick={() => setDatesOpen(!datesOpen)}
          aria-expanded={datesOpen}
        >
          日期范围
        </button>
      </div>

      {/* 日期范围：两个按钮各自打开滚轮选择器。
          用同一个 TimePicker（date 模式）—— 和记账页改时间是同一套手感，
          不再是 Android 系统的日期对话框。 */}
      {datesOpen && (
        <div className="date-range">
          <button
            type="button"
            className="date-chip"
            onClick={() => setPicking("start")}
            aria-label={`开始日期 ${start || "未选择"}，点一下修改`}
          >
            {start || "开始"}
          </button>
          <span>至</span>
          <button
            type="button"
            className="date-chip"
            onClick={() => setPicking("end")}
            aria-label={`结束日期 ${end || "未选择"}，点一下修改`}
          >
            {end || "结束"}
          </button>
        </div>
      )}

      {picking && (
        <TimePicker
          mode="date"
          value={picking === "start" ? start || todayValue() : end || todayValue()}
          onCancel={() => setPicking(null)}
          onConfirm={(next) => {
            if (picking === "start") setStart(next);
            else setEnd(next);
            setPicking(null);
          }}
        />
      )}

      {error && <p className="form-error">{error}</p>}

      {result && (
        <>
          <section className="query-summary">
            <div>
              <small>
                {result.items.length < result.total
                  ? `共 ${result.total} 笔 · 已显示 ${result.items.length} 笔`
                  : `共 ${result.total} 笔`}
                {busy ? " · 刷新中…" : ""}
              </small>
              <strong>消费 ¥{displayAmount(result.totals.expenseMinor)}</strong>
            </div>
          </section>
          <EntryRows
            items={result.items}
            onOpen={onOpen}
            emptyTitle="没有匹配的记录"
            emptyDetail="换个标签，或者把日期范围清掉再试。"
          />
          {result.items.length < result.total && (
            <button className="load-more" onClick={() => void run(true)} disabled={loadingMore}>
              {loadingMore
                ? "正在加载…"
                : `加载更多（还有 ${result.total - result.items.length} 笔）`}
            </button>
          )}
        </>
      )}
    </main>
  );
}
