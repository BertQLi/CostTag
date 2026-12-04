/**
 * 收入记录详情。
 *
 * 与 EntryModal 分开写，因为两者能做的事不同：
 *   * 流水（花费）可以改金额、改时间、编辑词
 *   * 收入只有金额和时间，没有词
 *
 * 之前收入行点了没反应 —— 加错了的钱既改不了也删不掉，
 * 只能再补一笔抵消，账本里就多出两条垃圾。
 */
import { useState } from "react";
import { deleteIncome, type IncomeView } from "../domain/income-service.ts";
import { useDb } from "./app-context.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { displayAmount, formatDateTime } from "./format.ts";
import { useSheetA11y } from "./sheet-a11y.ts";

export function IncomeModal({
  income,
  onClose,
  onDeleted,
}: {
  income: IncomeView;
  onClose: () => void;
  onDeleted: () => void | Promise<void>;
}) {
  const db = useDb();
  const sheet = useSheetA11y(onClose);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  const positive = income.amountMinor > 0;

  const remove = async () => {
    setBusy(true);
    try {
      await deleteIncome(db, income.id);
      await onDeleted();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  };

  return (
    <>
      <div className="modal-backdrop" onMouseDown={onClose}>
        <article
          ref={sheet.ref}
          className="modal-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="余额记录详情"
          tabIndex={-1}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <header className="modal-head">
            <h3>余额{positive ? "增加" : "减少"}</h3>
          </header>

          <div className="editor-field">
            <span className={positive ? "income-plus" : "income-minus"}>
              {positive ? "+" : "−"}¥{displayAmount(income.amountMinor)}
            </span>
            <small>{formatDateTime(income.occurredAtMs)}</small>
          </div>

          <p className="editor-hint">
            这是余额的变化记录，不计入当月支出，也不带标签。
          </p>

          {error && <p className="form-error">{error}</p>}

          <div className="editor-actions">
            <button onClick={onClose} disabled={busy}>
              关闭
            </button>
            <button
              className="text-button danger-text"
              onClick={() => setConfirming(true)}
              disabled={busy}
            >
              删除这条
            </button>
          </div>
        </article>
      </div>

      {confirming && (
        <ConfirmDialog
          title="删除这条余额记录？"
          detail="余额会相应减少。这条记录会进入软删除状态，导出包里仍保留。"
          confirmLabel="删除"
          danger
          busy={busy}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
