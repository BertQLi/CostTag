import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * 版本与构建标记注入。
 *
 * 界面要显示"当前是哪个构建"，而版本号唯一真相是 package.json。
 * 用 define 注入而不是运行时读文件 —— 浏览器与 WebView 里都没有 fs。
 */
const pkg = JSON.parse(readFileSync(join(__dirname, "package.json"), "utf8")) as {
  version: string;
};

/**
 * 开发预览用的初始账本。
 *
 * 从 dev-seed/ 提供，而不是放 public/ —— 后者会被原样打进 APK。
 *   * 无参数      → 只在账本为空时导入 ledger.jsonl
 *   * ?seed=1    → 强制用 ledger.jsonl 覆盖
 *   * ?seed=名字 → 强制用 dev-seed/名字.jsonl 覆盖
 */
function devSeedPlugin() {
  return {
    name: "cost-tag-dev-seed",
    apply: "serve" as const,
    configureServer(server: { middlewares: { use: Function } }) {
      server.middlewares.use(
        (req: { url?: string }, res: any, next: () => void) => {
          const match = /^\/seed\/([A-Za-z0-9_-]+\.jsonl)$/.exec(req.url ?? "");
          if (!match) return next();
          const file = join(__dirname, "dev-seed", match[1]);
          if (!existsSync(file)) {
            res.statusCode = 404;
            return res.end("not found");
          }
          res.setHeader("Content-Type", "application/jsonl");
          res.setHeader("Cache-Control", "no-store");
          res.end(readFileSync(file));
        },
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), devSeedPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_STAMP__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    target: "es2022",
    // 桌面 WebView 与 Android WebView 都支持 ES2022
  },
});
