/**
 * 按平台选择数据库实现。
 *
 * * 原生（Android / iOS）→ Capacitor 原生 SQLite 插件
 * * 浏览器            → sql.js（WASM）+ IndexedDB
 *
 * 两边实现同一个 SqlDriver 接口，并且跑同一套驱动契约测试，
 * 所以领域层和界面层对平台毫无察觉。
 */
import { Capacitor } from "@capacitor/core";
import type { Db } from "../db/db.ts";
import { createBrowserFilePort } from "../browser/file-io.ts";
import type { FilePort } from "../ui/file-io.ts";

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function openAppDatabase(): Promise<Db> {
  if (isNativePlatform()) {
    const { openDeviceDatabase } = await import("../device/database.ts");
    return openDeviceDatabase();
  }
  const { openBrowserDatabase } = await import("../browser/database.ts");
  return openBrowserDatabase();
}

/** 按平台选择文件保存实现（导出用）。 */
export async function createAppFilePort(): Promise<FilePort> {
  if (isNativePlatform()) {
    const { createDeviceFilePort } = await import("../device/file-io.ts");
    return createDeviceFilePort();
  }
  return createBrowserFilePort();
}

/**
 * 后台补齐内置账本。
 *
 * 只在原生端有意义。开屏先渲染界面，数据到位了再回调刷新 ——
 * 否则首次启动要等 884 行插入跑完才能看到界面（真机白屏数秒）。
 */
export async function seedPreloadedInBackground(
  db: Db,
  onSeeded: () => void | Promise<void>,
): Promise<void> {
  if (!isNativePlatform()) return;
  const { seedPreloadedLedgerInBackground } = await import("../device/database.ts");
  await seedPreloadedLedgerInBackground(db, onSeeded);
}
