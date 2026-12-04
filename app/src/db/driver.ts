/**
 * SQL 驱动契约。
 *
 * 三个实现：node:sqlite（测试/桌面）、sql.js（浏览器）、Capacitor 插件（真机）。
 * 它们必须行为一致 —— `tests/driver-contract.test.ts` 跑同一套用例。
 */
export type SqlParams = readonly unknown[];

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export { NodeSqliteDriver } from "./driver-node.ts";

export interface SqlDriver {
  /** 查询多行 */
  all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]>;
  /** 查询单行 */
  get<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined>;
  /** 执行单条写语句 */
  run(sql: string, params?: SqlParams): Promise<RunResult>;
  /** 执行多条语句 */
  exec(sql: string): Promise<void>;
  /** 开事务（BEGIN IMMEDIATE） */
  beginImmediate(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
}
