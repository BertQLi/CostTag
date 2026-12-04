/**
 * 输入法（软键盘）是否弹出。
 *
 * 为什么需要它：真机上点开输入框后，可视区域会被键盘吃掉一大块（844px 只剩约 420px），
 * 底部导航固定在视口底部，会把页面底部的「记下」按钮整个盖住 —— 首页唯一的提交按钮就点不到了。
 *
 * 两个信号取并集，因为 Android 的 windowSoftInputMode 有两种：
 *   * `adjustResize`（Capacitor 默认）：整个 WebView 被压扁，`innerHeight` 和
 *     `visualViewport.height` 一起变小 —— 布局自适应，按钮靠 sticky 就能留在视野内。
 *   * `adjustPan`：WebView 不变，键盘盖在上面 —— 只有 `visualViewport` 会缩小。
 *     这种才是真正"点不到"的场景，必须把底部导航藏掉。
 *
 * 没有 visualViewport 的旧 WebView 上退化成"只看焦点"，行为仍然安全。
 */
import { useEffect, useState } from "react";

/** 可视区缩到窗口高度的这个比例以下，就认为键盘弹出了。 */
const KEYBOARD_RATIO = 0.75;

function isTextInputFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  if (el instanceof HTMLInputElement) {
    // 按钮类 input 不会弹键盘
    return !["button", "submit", "reset", "checkbox", "radio", "file", "range", "color"].includes(
      el.type,
    );
  }
  return el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable === true;
}

export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let raf = 0;

    const measureViewport = (): boolean => {
      const vv = window.visualViewport;
      if (!vv) return false;
      // 键盘盖住的高度。offsetTop 也要算：adjustPan 下页面会被推上去。
      const covered = window.innerHeight - vv.height - vv.offsetTop;
      return vv.height < window.innerHeight * KEYBOARD_RATIO || covered > 120;
    };

    const update = () => {
      // 焦点信号是最可靠的：只有输入类控件聚焦时才可能弹键盘。
      // 但**不能只靠它** —— 用户收起键盘后焦点仍在输入框里。
      // 所以：视口确实变小 = 一定在弹；视口没变小但聚焦了 = 保守地认为在弹
      // （宁可短暂藏一下导航，也不要按钮被盖住点不到）。
      setVisible(measureViewport() || isTextInputFocused());
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };

    update();

    const vv = window.visualViewport;
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    window.addEventListener("resize", schedule);

    return () => {
      cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  return visible;
}
