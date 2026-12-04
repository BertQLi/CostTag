/**
 * 写队列：把并发写串成一条链。
 *
 * SQLite 单写者。两个 async 事务同时 BEGIN IMMEDIATE 时，第二个会拿到
 * SQLITE_BUSY。用一条 promise 链把它们排开，比在业务层到处加锁干净。
 */
export class WriteQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private count = 0;

  get pending(): number {
    return this.count;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    this.count += 1;
    const next = this.tail.then(task, task);
    // 链尾不能因为某次失败而断掉
    this.tail = next.catch(() => undefined).finally(() => {
      this.count -= 1;
    });
    return next;
  }
}
