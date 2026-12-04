/**
 * 加载 sql.js 的 WASM 模块。
 *
 * **必须让 Vite 处理 wasm 的路径**，不能在运行时拼一个绝对路径去 import ——
 * 那样 dev 下是 404、打包后也不会被复制进 dist。
 *
 * 做法：`?url` 后缀让 Vite 把 .wasm 当成静态资源、返回最终 URL；
 * 再用这个 URL 作为 `locateFile` 的返回值，sql.js 就会去取它。
 */
// sql.js 自带类型（@types/sql.js），只需要它的默认导出
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";

export interface SqlJsModule {
  Database: new (data?: Uint8Array) => unknown;
}

let cached: SqlJsModule | null = null;

export async function loadSqlJs(): Promise<SqlJsModule> {
  if (cached) return cached;
  // initSqlJs 的 locateFile 只对 .wasm 请求生效；JS 本体已经由打包器带入。
  cached = (await (initSqlJs as unknown as (config: {
    locateFile: (file: string) => string;
  }) => Promise<SqlJsModule>)({
    locateFile: (file: string) => (file.endsWith(".wasm") ? wasmUrl : file),
  })) as SqlJsModule;
  return cached;
}
