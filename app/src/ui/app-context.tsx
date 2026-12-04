/**
 * 应用级上下文：数据库与文件端口。
 *
 * 用 Context 而不是全局变量，是为了让「App 拿到了什么 db」这件事显式化 ——
 * 测试里可以直接传内存库，不必 mock 模块。
 */
import { createContext, useContext, type ReactNode } from "react";
import type { Db } from "../db/db.ts";
import type { FilePort } from "./file-io.ts";

interface AppContextValue {
  db: Db;
  files: FilePort;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({
  db,
  files,
  children,
}: {
  db: Db;
  files: FilePort;
  children: ReactNode;
}) {
  return <AppContext.Provider value={{ db, files }}>{children}</AppContext.Provider>;
}

function useAppContext(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("AppProvider 未挂载");
  return value;
}

export function useDb(): Db {
  return useAppContext().db;
}

export function useFiles(): FilePort {
  return useAppContext().files;
}
