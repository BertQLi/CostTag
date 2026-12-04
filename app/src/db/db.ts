/**
 * 数据库门面：所有领域代码只认这个接口，不认具体驱动。
 *
 * 三种驱动（node:sqlite / sql.js / Capacitor 插件）实现同一个 `SqlDriver`，
 * 这个类在其上加了**事务**和**写队列**。
 *
 * 事务边界规则：只有公开方法调用 `transaction()`。
 */
import type { SqlDriver } from "./driver.ts";
import { WriteQueue } from "./write-queue.ts";

export class Db {
  readonly driver: SqlDriver;
  private readonly queue: WriteQueue;

  constructor(driver: SqlDriver) {
    this.driver = driver;
    this.queue = new WriteQueue();
  }

  get pendingWrites(): number {
    return this.queue.pending;
  }

  /** 查询多行。 */
  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]> {
    return this.driver.all<T>(sql, params);
  }

  /** 查询单行。 */
  get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T | undefined> {
    return this.driver.get<T>(sql, params);
  }

  /** 执行单条写语句。 */
  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number; lastInsertRowid: number }> {
    return this.driver.run(sql, params);
  }

  /** 执行多条语句（DDL 用）。 */
  exec(sql: string): Promise<void> {
    return this.driver.exec(sql);
  }

  /**
   * 事务。
   *
   * 写操作串行化：SQLite 只有一个写者，并发写会撞 BUSY。
   * 队列在事务外层排队，事务内部直接走驱动。
   */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.queue.run(async () => {
      await this.driver.beginImmediate();
      try {
        const result = await fn(this);
        await this.driver.commit();
        return result;
      } catch (error) {
        try {
          await this.driver.rollback();
        } catch {
          /* 回滚失败不掩盖原始错误 */
        }
        throw error;
      }
    });
  }
}
