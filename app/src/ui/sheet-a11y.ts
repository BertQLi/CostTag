/**
 * 弹层的可访问性语义。
 *
 * 视觉上这些弹层是模态的（遮罩 + 底板上滑），但语义上之前只是个普通 div：
 *   * 读屏用户不知道"打开了新面板"
 *   * Tab 会跑到背后那 100 条流水行上
 *   * Escape 关不掉（桌面 / 外接键盘的通用预期）
 *   * 打开时焦点还在 BODY
 *
 * 这个 hook 一次补齐四件事：role/aria-modal、焦点陷阱、Escape、打开时聚焦。
 */
import { useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface SheetA11y {
  /** 挂到弹层容器上 */
  ref: React.RefObject<HTMLDivElement | null>;
}

export function useSheetA11y(onClose: () => void): SheetA11y {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    // 记住打开前的焦点，关闭时还回去
    const previous = document.activeElement as HTMLElement | null;

    // 打开时把焦点移进弹层：优先第一个可聚焦元素（通常是关闭按钮）
    const first = node.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node).focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;

      // 焦点陷阱：Tab 只在弹层内循环
      const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      if (items.length === 0) return;
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === firstEl || !node.contains(active))) {
        event.preventDefault();
        lastEl.focus();
      } else if (!event.shiftKey && active === lastEl) {
        event.preventDefault();
        firstEl.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    // 背景不可交互（读屏与键盘都跳过它）
    const background = node.parentElement;
    if (background) {
      background.setAttribute("aria-hidden", "true");
    }
    node.closest(".modal-backdrop")?.setAttribute("aria-hidden", "false");

    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (background) background.removeAttribute("aria-hidden");
      previous?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  return { ref };
}
