/**
 * 数据页：把"数据是你自己的"这件事做成可操作的按钮。
 *
 * 三个动作：
 *   1. 导出账本（JSONL）—— 跨版本、可读、带校验和的长期格式
 *   2. 导出数据库快照（.db）—— 能直接打开的快照（仅文件库提供）
 *   3. 导入账本 —— 先校验再问，确认后才覆盖
 *   4. 清除已删除的记录 —— 把软删的行真正从库里删掉
 */
import { Fragment, useCallback, useEffect, useState } from "react";
import {
  importLedger,
  ledgerSummary,
  parseExport,
  serializeLedger,
  type ExportResult,
  type LedgerSummary,
  type ParsedExport,
} from "../domain/export-service.ts";
import { integrityViolations, type IntegrityViolation } from "../db/repository/integrity.ts";
import { Icon } from "./components.tsx";
import { countDeletedRows, purgeDeleted } from "../domain/maintenance-service.ts";
import { useDb, useFiles } from "./app-context.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { errorMessage } from "./errors.ts";

/** 表名 → 界面用词。技术名不该直接甩给用户。 */
const COUNT_LABELS: Record<string, string> = {
  tag: "标签",
  ledger_entry: "流水",
  entry_tag: "标签关联",
  income_entry: "收入",
};

type PendingImport = {
  name: string;
  text: string;
  parsed: ParsedExport;
};

export function DataView({ onClose }: { onClose: () => void; reload: () => Promise<void> }) {
  const db = useDb();
  const files = useFiles();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [deletedCount, setDeletedCount] = useState(0);
  const [confirmingPurge, setConfirmingPurge] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [violations, setViolations] = useState<IntegrityViolation[]>([]);

  const refresh = useCallback(async () => {
    try {
      const [deleted, info, bad] = await Promise.all([
        countDeletedRows(db),
        ledgerSummary(db),
        integrityViolations(db),
      ]);
      setDeletedCount(deleted);
      setSummary(info);
      setViolations(bad);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, [db]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const timestamp = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  };

  const onExport = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result: ExportResult = await serializeLedger(db);
      const name = `cost-tag-${timestamp()}.jsonl`;
      const bytes = new Blob([result.text]).size;
      await files.saveText(name, result.text);
      setMessage(
        `已生成 ${name}（${Math.round(bytes / 1024)} KB）。` +
          `如果没有弹出保存对话框，请检查浏览器的下载设置。`,
      );
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const onPickImport = async () => {
    setError("");
    setMessage("");
    try {
      const picked = await files.pickText();
      if (!picked) return;
      const parsed = await parseExport(picked.text);
      setPendingImport({ name: picked.name, text: picked.text, parsed });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const runImport = async (mode: "require-empty" | "replace") => {
    if (!pendingImport) return;
    setBusy(true);
    try {
      const result = await importLedger(db, pendingImport.text, { mode });
      setMessage(`已从 ${pendingImport.name} 导入 ${result.imported.ledger_entry ?? 0} 笔流水`);
      setPendingImport(null);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const onPurge = async () => {
    setBusy(true);
    try {
      const result = await purgeDeleted(db);
      setConfirmingPurge(false);
      const total = Object.values(result.removed).reduce((sum, n) => sum + n, 0);
      setMessage(total > 0 ? `已清除 ${total} 条记录` : "没有需要清除的记录");
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="view data-view">
      <header className="page-header">
        <h1>数据</h1>
        <button
          className="corner-button"
          onClick={onClose}
          aria-label="返回"
          title="返回"
        >
          <Icon name="close" />
        </button>
      </header>

      <section className="data-notice">
        <strong>账本只存在这台设备上</strong>
        <p className="data-notice-sub">
          没有云端副本，也没有账号。卸载应用或换手机之前，请先导出一份备份。
        </p>
      </section>

      <div className="data-actions">
        <button className="secondary-primary" onClick={onExport} disabled={busy}>
          导出账本（.jsonl）
        </button>
        <small>生成一个 .jsonl 文件，存到网盘或电脑上。这是唯一的备份通道。</small>

        <button className="secondary-primary" onClick={onPickImport} disabled={busy}>
          导入账本…
        </button>
        <small>导入会清空当前账本。</small>
      </div>

      {deletedCount > 0 && (
        <div className="data-actions">
          <button className="text-button danger-text" onClick={() => setConfirmingPurge(true)}>
            清除已删除的记录
          </button>
          <small>把之前删掉的流水、标签从库里彻底移除，不能撤销。</small>
        </div>
      )}

      {/* 账本详情：默认收起。技术信息不该占首屏，但排查问题时要能看到。 */}
      {/* 账本详情：默认收起。技术信息不该占首屏，但排查问题时要能看到。
          结构始终渲染（SSR / 静态渲染下也能看到），值在数据到齐后填充。 */}
      <details className="ledger-details">
        <summary>账本详情</summary>
        <dl>
          <dt>账本身份</dt>
          <dd>{summary?.ledgerUid ?? "未知"}</dd>
          <dt>schema 版本</dt>
          <dd>{summary?.schemaVersion ?? "—"}</dd>
          {Object.entries(summary?.counts ?? COUNT_LABELS).map(([table, n]) => (
            <Fragment key={table}>
              <dt>{COUNT_LABELS[table] ?? table}</dt>
              <dd>{n}</dd>
            </Fragment>
          ))}
        </dl>
        {violations.length > 0 ? (
          <ul className="violation-list">
            {violations.map((v, i) => (
              <li key={i}>
                {v.violation}#{v.entry_id}：{v.detail}
              </li>
            ))}
          </ul>
        ) : (
          <p className="data-message">运行完整性自检：通过</p>
        )}
      </details>

      {message && <p className="data-message">{message}</p>}
      {error && <p className="form-error">{error}</p>}

      {confirmingPurge && (
        <ConfirmDialog
          title="清除已删除的记录？"
          detail={`把 ${deletedCount} 条已经删掉的记录从数据库里彻底移除（物理删除），` +
            `不会动现有的流水和标签。此操作不能撤销，建议先导出一份账本。`}
          confirmLabel="清除"
          danger
          busy={busy}
          onConfirm={() => void onPurge()}
          onCancel={() => setConfirmingPurge(false)}
        />
      )}

      {pendingImport && (
        <ConfirmDialog
          title="这会清空当前账本"
          detail={`${pendingImport.name} 里有 ${pendingImport.parsed.counts.ledger_entry ?? 0} 笔流水，` +
            `${pendingImport.parsed.counts.tag ?? 0} 个词。导入后当前账本会被完全替换。`}
          confirmLabel="清空并导入"
          danger
          busy={busy}
          onConfirm={() => void runImport("replace")}
          onCancel={() => setPendingImport(null)}
        />
      )}
    </main>
  );
}
