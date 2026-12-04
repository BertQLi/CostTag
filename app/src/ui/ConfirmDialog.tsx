/**
 * 应用内确认框。
 *
 * **刻意不用 `window.confirm`。** 在 Capacitor 的 WebView 里它由原生 AlertDialog
 * 渲染 —— 系统字体、系统圆角、系统配色，跟这个应用完全两回事，用户看到的是
 * "另一个软件弹出来的东西"。破坏性操作（删记录、覆盖账本）恰恰最需要用户看清，
 * 所以这里用和详情弹窗同一套外壳自己画。
 */
import { useSheetA11y } from "./sheet-a11y.ts";

export function ConfirmDialog({
  title,
  detail,
  confirmLabel = "确认",
  cancelLabel = "取消", // 传 null = 只有确认按钮（纯提示）
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string | null;
  /** 破坏性操作用红色确认按钮 */
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const sheet = useSheetA11y(onCancel);
  return (
    <div className="modal-backdrop modal-stacked" onMouseDown={onCancel}>
      <article
        ref={sheet.ref}
        className="confirm-sheet"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h3>{title}</h3>
        {detail && <p>{detail}</p>}
        <div className="editor-actions">
          {cancelLabel !== null && (
            <button onClick={onCancel} disabled={busy}>
              {cancelLabel}
            </button>
          )}
          <button
            className={danger ? "danger-confirm" : "save-button"}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </article>
    </div>
  );
}
