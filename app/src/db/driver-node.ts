/**
 * Node 驱动：node:sqlite（Node 22+ 内置）。
 *
 * 测试与桌面上跑的就是它。真机不用 —— Android WebView 里没有 node:sqlite。
 */
import { DatabaseSync } from "node:sqlite";
import type { RunResult, SqlDriver, SqlParams } from "./driver.ts";

export class NodeSqliteDriver implements SqlDriver {
  private readonly db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
  }

  async all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    const args = this.normalize(params);
    return this.db.prepare(sql).all(...(args as never[])) as T[];
  }

  async get<T = Record<string, unknown>>(
    sql: string,
    params?: SqlParams,
  ): Promise<T | undefined> {
    const args = this.normalize(params);
    const stmt = this.db.prepare(sql);
    return (args.length > 0 ? stmt.get(...(args as never[])) : stmt.get()) as T | undefined;
  }

  async run(sql: string, params?: SqlParams): Promise<RunResult> {
    const args = this.normalize(params);
    const stmt = this.db.prepare(sql);
    const result = args.length > 0 ? stmt.run(...(args as never[])) : stmt.run();
    return {
      changes: Number(result.changes ?? 0),
      lastInsertRowid: Number(result.lastInsertRowid ?? 0),
    };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async beginImmediate(): Promise<void> {
    this.db.exec("BEGIN IMMEDIATE");
  }

  async commit(): Promise<void> {
    this.db.exec("COMMIT");
  }

  async rollback(): Promise<void> {
    try {
      this.db.exec("ROLLBACK");
    } catch {
      /* 没有活动事务时忽略 */
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }

  /** node:sqlite 只接受 null/number/string/bigint/Uint8Array，布尔要转成 0/1。 */
  private normalize(params?: SqlParams): unknown[] {
    if (!params) return [];
    return params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p));
  }
}
