/**
 * Capacitor 配置。
 *
 * 几个刻意的选择：
 *   * `appId` / `appName` **一旦发布就不能改** —— 改了等于换了一个应用，手机上的数据不会被继承。
 *   * `webDir: "dist"` 指向 Vite 的构建产物，整个前端（含 sql.js 与 styles）都打进 APK，
 *     所以断网时应用壳子一定能打开。
 *   * `android.allowMixedContent` 保持关闭；我们没有网络请求，不需要放宽。
 */
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.costtag.ledger",
  appName: "Cost & Tag",
  webDir: "dist",
  android: {
    allowMixedContent: false,
  },
};

export default config;
