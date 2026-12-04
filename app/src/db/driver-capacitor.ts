/**
 * Capacitor 原生 SQLite 驱动 —— 真机（Android / iOS）。
 *
 * 依赖一个最小端口 `CapacitorSqlitePort`，而不是直接依赖插件。这样：
 *   1. 设备适配只有薄薄一层，其余逻辑可以用假端口在 Node 里完整测试
 *   2. 接真机时只写适配器，不改驱动逻辑
 *
 * 事务：走插件自带的 beginTransaction/commitTransaction/rollbackTransaction。
 * 语句切分：自己切、每条压成一行再逐条发送。
 * 失败诊断：真机没有 logcat，每次调用记进环形缓冲，出错时把失败 SQL 拼进错误信息。
 */
import type { RunResult, SqlDriver, SqlParams } from "./driver.ts";
import { assertPluginSafe, collapseToSingleLine, splitStatements } from "./sql-statements.ts";

export interface CapacitorSqlitePort {
  execute(sql: string, transaction?: boolean): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<Record<string, unknown>[]>;
  run(
    sql: string,
    values?: unknown[],
    transaction?: boolean,
  ): Promise<{ changes: number; lastId: number }>;
  beginTransaction(): Promise<void>;
  commitTransaction(): Promise<void>;
  rollbackTransaction(): Promise<void>;
  close(): Promise<void>;
}

const RECENT_LIMIT = 12;

export class CapacitorSqliteDriver implements SqlDriver {
  private readonly port: CapacitorSqlitePort;
  private readonly recent: string[] = [];

  constructor(port: CapacitorSqlitePort) {
    this.port = port;
  }

  async all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    return this.track("query", sql, async () => {
      const rows = await this.port.query(collapseToSingleLine(sql), params ? [...params] : undefined);
      return rows as T[];
    });
  }

  async get<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }

  async run(sql: string, params?: SqlParams): Promise<RunResult> {
    return this.track("run", sql, async () => {
      const single = collapseToSingleLine(sql);
      assertPluginSafe(single);
      const result = await this.port.run(single, params ? [...params] : undefined, false);
      return { changes: result.changes, lastInsertRowid: result.lastId };
    });
  }

  async exec(sql: string): Promise<void> {
    /**
     * 批量发送，而不是逐条。
     *
     * 每次 port.execute() 都是一次 JS→Java 桥接调用，实测约 40ms。
     * 全部迁移有 217 条语句 —— 逐条发就是 9 秒，用户对着空白屏干等。
     *
     * 插件的 getStatementsArray() 会按 ";
" 再切一遍，所以只要我们用
     * ";
" 拼接压平后的语句，插件切回来正好是原来的每一条（已验证 217 条
     * 全部切分一致）。这样 10 条迁移只发 10 次，桥接开销降到 1/20。
     *
     * 触发器体已经由 splitStatements 保证完整，压平后内部不含 ";
"，
     * 插件不会再把它切碎。
     */
    const statements = splitStatements(sql);
    const safe: string[] = [];
    for (const statement of statements) {
      const single = collapseToSingleLine(statement);
      if (!single) continue;
      if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(single)) {
        throw new Error(`事务控制语句不能走 exec：${single.slice(0, 60)}`);
      }
      assertPluginSafe(single);
      safe.push(single);
    }
    if (safe.length === 0) return;

    // 分批发，避免单次 payload 过大（每批最多 50 条）
    const BATCH = 50;
    for (let i = 0; i < safe.length; i += BATCH) {
      const chunk = safe.slice(i, i + BATCH).join(";\n");
      await this.track(
        "execute",
        `批量 ${Math.min(BATCH, safe.length - i)} 条`,
        () => this.port.execute(chunk, false),
      );
    }
  }

  async beginImmediate(): Promise<void> {
    await this.port.beginTransaction();
  }

  async commit(): Promise<void> {
    await this.port.commitTransaction();
  }

  async rollback(): Promise<void> {
    try {
      await this.port.rollbackTransaction();
    } catch {
      /* 没有活动事务时忽略 */
    }
  }

  async close(): Promise<void> {
    await this.port.close();
  }

  /** 把每次调用记进环形缓冲，出错时带上最近几步操作 —— 真机排查只能靠这个。 */
  private async track<T>(kind: string, sql: string, fn: () => Promise<T>): Promise<T> {
    const label = `${kind}: ${sql.replace(/\s+/g, " ").slice(0, 100)}`;
    this.recent.push(label);
    if (this.recent.length > RECENT_LIMIT) this.recent.shift();
    try {
      return await fn();
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      throw new Error(
        `${detail}\n\n失败语句：${label}\n最近操作：\n${this.recent.join("\n")}`,
      );
    }
  }
}
