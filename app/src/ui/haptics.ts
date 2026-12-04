/**
 * 触感反馈。
 *
 * 真机上 `navigator.vibrate` 由 WebView 转发给系统；桌面浏览器上是 no-op。
 * 包一层是为了：① 不被无振动能力的环境报错；② 只有一个地方定义"记一笔"的手感。
 */
export function tapFeedback(): void {
  try {
    navigator.vibrate?.(10);
  } catch {
    /* 没有振动能力就静默跳过 */
  }
}

/** 长按 / 更重的操作，用更长的振动。 */
export function pressFeedback(): void {
  try {
    navigator.vibrate?.(18);
  } catch {
    /* 同上 */
  }
}
