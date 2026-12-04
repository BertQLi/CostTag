/**
 * 标签详情页 —— **这个标签下的钱都花在哪了**。
 *
 * 产品意图（2026-12-04）：点标签不只是看「用了多少次」，而是要看「具体是哪些消费」。
 * 统计数字是索引，明细才是答案。
 *
 * 为什么不塞进弹窗：弹窗里已经有改名 / 隐藏按钮，再嵌一个可滚动列表，
 * 手机上就变成「弹窗里套滚动条」，很难操作。独立页面能正常滚动、能点开单笔。
 *
 * 为什么不做月份筛选：标签维度通常想看全部历史 ——
 * 「我在晚饭上花了多少」是跨月总量，按月切开反而看不清。
 */
import { useCallback, useEffect, useState } from "react";
import type { TagView } from "../domain/tag-service.ts";
import { deleteTagById, renameTagById } from "../domain/tag-service.ts";
import { queryEntries, type QueryResult } from "../domain/query-service.ts";
import { tagNameToQuery } from "../domain/tag-query.ts";
import type { EntryView } from "../domain/types.ts";
import { useDb } from "./app-context.tsx";
import { EntryRows, Icon } from "./components.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { displayAmount } from "./format.ts";
import { errorMessage } from "./errors.ts";

const PAGE_SIZE = 200;

export function TagDetailView({
  tag,
  onBack,
  onOpenEntry,
  onChanged,
}: {
  tag: TagView;
  onBack: () => void;
  onOpenEntry: (entry: EntryView) => void;
  /** 改名 / 隐藏后让上层重新拉标签列表 */
  onChanged: () => Promise<void>;
}) {
  const db = useDb();
  const [result, setResult] = useState<QueryResult | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(tag.name);
  const [confirmingHide, setConfirmingHide] = useState(false);

  const load = useCallback(async () => {
    try {
      setError("");
      const page = await queryEntries(db, { q: tagNameToQuery(tag.name), limit });
      setResult(page);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, [db, tag.name, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveRename = async () => {
    const next = nameDraft.trim();
    if (!next || next === tag.name) {
      setRenaming(false);
      return;
    }
    setBusy(true);
    try {
      await renameTagById(db, tag.id, next);
      setRenaming(false);
      // 先刷新上层标签列表（tag prop 会带新名字回来），load 由 tag.name 变化触发
      await onChanged();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const hideTag = async () => {
    setBusy(true);
    try {
      await deleteTagById(db, tag.id);
      await onChanged();
      onBack();
    } catch (reason) {
      setError(errorMessage(reason));
      setBusy(false);
    }
  };

  const items = result?.items ?? [];
  const total = result?.total ?? 0;
  const spent = result?.totals.expenseMinor ?? 0;
  const hasMore = items.length < total;

  return (
    <main className="view tag-detail-view">
      <header className="page-header">
        <button className="back-button" onClick={onBack} aria-label="返回标签列表">
          <Icon name="chevron" />
        </button>
        <h1>{tag.name}</h1>
      </header>

      <section className="tag-summary" aria-label="标签汇总">
        <div className="tag-summary-figure">
          <span className="tag-summary-currency">¥</span>
          <span className="tag-summary-amount">{displayAmount(spent)}</span>
        </div>
        <span className="tag-summary-meta">{total} 笔</span>
      </section>

      {renaming ? (
        <div className="tag-rename-form tag-rename-inline">
          <input
            autoFocus
            className="tag-name-input"
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void saveRename();
              if (event.key === "Escape") setRenaming(false);
            }}
            aria-label="标签名"
          />
          <small>改名不影响已经记下的账 —— 流水里显示的仍是当时写下的原文。</small>
          <div className="editor-actions">
            <button onClick={() => setRenaming(false)} disabled={busy}>取消</button>
            <button
              className="save-button"
              onClick={() => void saveRename()}
              disabled={busy || !nameDraft.trim()}
            >
              {busy ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      ) : (
        <div className="tag-detail-actions">
          <button className="text-button" onClick={() => setRenaming(true)} disabled={busy}>
            改名
          </button>
          <button
            className="text-button danger-text"
            onClick={() => setConfirmingHide(true)}
            disabled={busy}
          >
            从列表隐藏
          </button>
        </div>
      )}

      {error && <p className="form-error">{error}</p>}

      {result && (
        <>
          <EntryRows
            items={items}
            onOpen={onOpenEntry}
            emptyTitle="这个词还没有消费记录"
            emptyDetail="记账时在金额后面写上它，就会出现在这里。"
          />
          {hasMore && (
            <button
              className="load-more"
              onClick={() => setLimit((current) => current + PAGE_SIZE)}
              disabled={busy}
            >
              {`加载更多（还有 ${total - items.length} 笔）`}
            </button>
          )}
        </>
      )}

      {confirmingHide && (
        <ConfirmDialog
          title={`隐藏「${tag.name}」？`}
          detail="它不再出现在标签列表里。已经记下的账不受影响，流水里仍显示当时写下的这个词。"
          confirmLabel="隐藏"
          danger
          busy={busy}
          onConfirm={() => void hideTag()}
          onCancel={() => setConfirmingHide(false)}
        />
      )}
    </main>
  );
}
