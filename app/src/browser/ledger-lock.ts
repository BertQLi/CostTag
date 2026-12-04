/**
 * 多标签页保护。
 *
 * 浏览器版把整个 sql.js 内存库序列化后**整份覆盖**写入 IndexedDB。
 * 两个标签页各自持有一份内存副本时，后写的一方会整份盖掉前者 —— 典型的 lost update，
 * 而且全程没有任何报错：A 记了两笔，B 记了一笔，刷新 A 只剩两笔，A 的第二笔无声消失。
 *
 * 做法：用 Web Locks API 拿一把**独占锁**，拿不到就说明别的标签页正在用这个账本。
 * 拿到锁的页面正常工作；拿不到的页面显示一个明确的阻断页，而不是悄悄写坏数据。
 *
 * 为什么不用 BroadcastChannel 同步：那需要每个标签页在收到广播后重新加载整个数据库，
 * 而 sql.js 是内存库，"重新加载"意味着丢掉当前所有未落盘的改动。单写者更简单也更安全。
 *
 * 浏览器不支持 Web Locks（旧版 Safari）时退化成"不做保护"，行为与改动前一致。
 */
export type LedgerLockState =
  | { kind: "acquired" }
  | { kind: "busy" }
  | { kind: "unsupported" };

const LOCK_NAME = "cost-tag-ledger";

/**
 * 尝试独占这个账本。
 *
 * 注意 `ifAvailable: true`：拿不到立刻返回 null，而不是排队等待 ——
 * 排队会让第二个标签页看起来"卡住了"，不如直接告诉用户。
 */
export async function acquireLedgerLock(): Promise<LedgerLockState> {
  const locks = navigator.locks;
  if (!locks) return { kind: "unsupported" };

  // 锁必须在页面整个生命周期里持有，所以这里不释放它：
  // 把 resolve 出来的 lock 挂到 window 上，页面关闭时浏览器自动释放。
  const acquired = await new Promise<boolean>((resolve) => {
    void locks
      .request(LOCK_NAME, { mode: "exclusive", ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        // 返回一个永不 resolve 的 promise，把锁一直攥在手里
        return new Promise<void>(() => {});
      })
      .catch(() => resolve(false));
  });

  return acquired ? { kind: "acquired" } : { kind: "busy" };
}
