/**
 * 测试用的 sql.js 加载器（Node 侧）。
 *
 * 生产代码里 `browser/sqljs-loader.ts` 从 dist/vendor 加载 WASM，
 * 但测试直接 import npm 包 —— 不需要浏览器环境。
 */
import initSqlJs from "sql.js";
import type { SqlJsStatic } from "../src/db/driver-sqljs.ts";

let cached: SqlJsStatic | null = null;

export async function loadSqlJs(): Promise<SqlJsStatic> {
  if (cached) return cached;
  cached = (await initSqlJs()) as unknown as SqlJsStatic;
  return cached;
}
