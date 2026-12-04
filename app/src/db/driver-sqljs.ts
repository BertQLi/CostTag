/**
 * sql.js（WASM）驱动 —— 浏览器端。
 *
 * 几点必须注意：
 *   1. sql.js 的事务是**手动**的：`BEGIN` 不会自动回滚，得自己 commit/rollback。
 *   2. `export()` 会 close + reopen 数据库，**在事务里调用会回滚事务**。
 *      所以持久化时必须先检查 `inTransaction`（见 browser/database.ts）。
 *   3. 参数绑定不接受 undefined，要转成 null。
 */
import type { RunResult, SqlDriver, SqlParams } from "./driver.ts";

export interface SqlJsStatement {
  all(params?: unknown[]): unknown[];
  get(params?: unknown[]): unknown;
  getAsObject(params?: unknown[]): Record<string, unknown>;
  run(params?: unknown[]): void;
  free(): void;
}

export interface SqlJsDatabase {
  prepare(sql: string): SqlJsStatement;
  run(sql: string, params?: unknown[]): void;
  exec(sql: string): unknown;
  export(): Uint8Array;
  close(): void;
}

export interface SqlJsStatic {
  Database: new (data?: Uint8Array) => SqlJsDatabase;
}

export class SqlJsDriver implements SqlDriver {
  private readonly db: SqlJsDatabase;
  private depth = 0;

  constructor(db: SqlJsDatabase) {
    this.db = db;
  }

  /** 当前是否在事务里。持久化前必须检查：事务中 export() 会回滚。 */
  get inTransaction(): boolean {
    return this.depth > 0;
  }

  async all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    // sql.js 没有 stmt.all()，用 exec 拿到完整结果集再拼成对象数组。
    // （prepare().step() + getAsObject() 也能做，但 exec 一次就能拿全。）
    const bound = this.bindParams(sql, this.normalize(params));
    const result = this.db.exec(bound) as { columns: string[]; values: unknown[][] }[];
    const first = result[0];
    if (!first) return [];
    return first.values.map((values) => {
      const row: Record<string, unknown> = {};
      first.columns.forEach((col, i) => {
        row[col] = values[i];
      });
      return row as T;
    });
  }

  /**
   * sql.js 的 exec 不支持参数绑定，只能把参数内联进 SQL。
   *
   * 这里只做**安全的字面量转义**：数字直出、字符串用单引号并把内部单引号
   * 双写、布尔转 0/1、null 转 NULL。它不是通用的 SQL 拼接器，
   * 但因为所有值都经过转义，不存在注入面。
   */
  private bindParams(sql: string, params: unknown[]): string {
    if (params.length === 0) return sql;
    let index = 0;
    return sql.replace(/\?/g, () => {
      const value = params[index++];
      if (value === null || value === undefined) return "NULL";
      if (typeof value === "number" || typeof value === "bigint") return String(value);
      if (typeof value === "boolean") return value ? "1" : "0";
      return `'${String(value).replace(/'/g, "''")}'`;
    });
  }

  async get<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined> {
    /**
     * **必须传数组给 stmt.get()。**
     *
     * sql.js 的 `stmt.get()` 不带参数时返回 `[]`（空数组），而不是第一行 ——
     * 传 `[]` 才正确绑定零个参数并返回行对象。这个坑极隐蔽：
     * 调用方看到的是"查不到数据"，而不是报错。
     */
    // PRAGMA 走 exec 解析：sql.js 对这类语句的 prepare/get 返回的是值数组
    // 而不是"列名→值"的对象，和普通 SELECT 行为不一致。
    if (!params && /^\s*PRAGMA\b/i.test(sql)) {
      return this.rowFromExec<T>(sql);
    }
    const stmt = this.db.prepare(sql);
    try {
      /**
       * **必须用 getAsObject()。**
       *
       * sql.js 的 `stmt.get()` 返回的是**值数组**（`[1, "a"]`），不是
       * "列名→值" 的对象；`getAsObject()` 才是对象。用错的话调用方拿到的
       * 是 `[1, "a"]`，`row.id` 是 undefined，然后一路 NOT NULL 崩下去。
       *
       * 另外 `get()` 不传参数时返回 `[]`，必须传数组（哪怕是空数组）。
       */
      const row = stmt.getAsObject(this.normalize(params));
      /**
       * 无结果时 sql.js 返回的是**带列名的空对象** `{id: undefined, a: undefined}`，
       * 不是 `{}` —— 所以 `Object.keys().length` 判断是错的。
       * 正确判据：所有值都是 undefined 就是没命中。
       */
      const values = Object.values(row ?? {});
      if (values.length === 0 || values.every((v) => v === undefined)) return undefined;
      return row as T;
    } finally {
      stmt.free();
    }
  }

  /** 用 exec 读单行，把结果集的列名与值拼成对象。 */
  private rowFromExec<T>(sql: string): T | undefined {
    const result = this.db.exec(sql) as { columns: string[]; values: unknown[][] }[];
    const first = result[0];
    if (!first || !first.values.length) return undefined;
    const row: Record<string, unknown> = {};
    first.columns.forEach((col, i) => {
      row[col] = first.values[0]![i];
    });
    return row as T;
  }

  async run(sql: string, params?: SqlParams): Promise<RunResult> {
    // sql.js 不直接返回 changes/lastId；这两个函数走 exec 更可靠
    this.db.run(sql, this.normalize(params));
    const changes = this.rowFromExec<{ c: number }>("SELECT changes() AS c");
    const lastId = this.rowFromExec<{ id: number }>("SELECT last_insert_rowid() AS id");
    return { changes: Number(changes?.c ?? 0), lastInsertRowid: Number(lastId?.id ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async beginImmediate(): Promise<void> {
    this.db.exec("BEGIN IMMEDIATE");
    this.depth += 1;
  }

  async commit(): Promise<void> {
    this.db.exec("COMMIT");
    this.depth = Math.max(0, this.depth - 1);
  }

  async rollback(): Promise<void> {
    try {
      this.db.exec("ROLLBACK");
    } catch {
      /* 没有活动事务时忽略 */
    }
    this.depth = Math.max(0, this.depth - 1);
  }

  async close(): Promise<void> {
    this.db.close();
  }

  /** 导出整份数据库字节（持久化用）。**事务中不要调用。** */
  exportBytes(): Uint8Array {
    return this.db.export();
  }

  /**
   * 归一化参数。
   *
   * **永远返回数组**（哪怕是空数组）—— sql.js 的 `stmt.get()` 传 undefined
   * 时返回 `[]` 而不是第一行，必须传 `[]` 才正确。
   */
  private normalize(params?: SqlParams): unknown[] {
    if (!params) return [];
    return params.map((p) => {
      if (p === undefined) return null;
      if (typeof p === "boolean") return p ? 1 : 0;
      return p;
    });
  }
}
