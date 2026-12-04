/**
 * 浏览器端账本持久化：IndexedDB 存一整份 sql.js 导出的字节。
 *
 * 为什么整份存而不是逐条写：sql.js 是内存数据库，没有增量落盘能力。
 * 它的 `export()` 导出的是完整文件，所以持久化粒度就是"整份快照"。
 * 配合 debounce（见 database.ts），一次记账只落一次盘。
 */
const DB_NAME = "cost-tag";
const STORE = "sqlite";
const KEY = "ledger";

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadLedgerBytes(): Promise<Uint8Array | null> {
  const db = await openIdb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).get(KEY);
      request.onsuccess = () => {
        const value = request.result;
        resolve(value instanceof Uint8Array ? value : null);
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function saveLedgerBytes(bytes: Uint8Array): Promise<void> {
  const db = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(bytes, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
