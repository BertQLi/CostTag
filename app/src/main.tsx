import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createAppFilePort, isNativePlatform, openAppDatabase, seedPreloadedInBackground } from "./boot/database.ts";
import { acquireLedgerLock } from "./browser/ledger-lock.ts";
import { AppProvider } from "./ui/app-context.tsx";
import { App } from "./ui/App.tsx";
import "./ui/styles.css";

const root = createRoot(document.getElementById("root")!);

/** 构建标记，同样由 vite define 注入。 */
declare const __BUILD_STAMP__: string | undefined;

const BUILD_STAMP = typeof __BUILD_STAMP__ === "string" ? __BUILD_STAMP__ : "dev";

/**
 * 启动计时。
 *
 * 真机上没有 Performance 面板可用，所以关键节点自己打点，
 * 出错时能顺着 console.log 看是哪一步慢。
 */
const T0 = performance.now();
/** 启动各阶段耗时。挂在 window 上，调试时可以随时读，不用翻日志。 */
const bootTimings: { label: string; ms: number }[] = [];
(window as unknown as { __bootTimings?: unknown }).__bootTimings = bootTimings;

function mark(label: string): void {
  const ms = Math.round(performance.now() - T0);
  bootTimings.push({ label, ms });
  // 始终保留在 window 上（真机没有 Performance 面板）
  console.info(`[boot] ${label}: ${ms}ms`);
}

/** 另一个标签页正拿着账本时的阻断页。 */
function renderBusy(): void {
  root.render(
    <div className="loading-screen">
      <span className="brand-dot" />
      <p>这个账本已经在另一个标签页里打开了</p>
      <p className="boot-hint">
        同时开两个标签页记账会互相覆盖、丢数据，所以这里先停住。
        请关掉其他标签页，然后刷新。
      </p>
      <button className="secondary-primary" onClick={() => window.location.reload()}>
        重新检查
      </button>
    </div>,
  );
}

async function boot(): Promise<void> {
  try {
    mark("脚本开始");

    // 浏览器版要独占账本：两个标签页各自持有一份内存副本，
    // 后写的一方会整份覆盖前者，且全程无报错（见 browser/ledger-lock.ts）。
    // 真机是单 WebView，不存在这个问题。
    if (!isNativePlatform()) {
      const lock = await acquireLedgerLock();
      if (lock.kind === "busy") {
        renderBusy();
        return;
      }
    }
    mark("账本锁");

    // 网页端是 sql.js（WASM 要现下载现编译），真机是原生插件 —— 两边耗时差一个量级
    const dbPromise = openAppDatabase();
    const filesPromise = createAppFilePort();

    const db = await dbPromise;
    mark("数据库打开（含迁移）");
    const files = await filesPromise;

    root.render(
      <StrictMode>
        <AppProvider db={db} files={files}>
          <App />
        </AppProvider>
      </StrictMode>,
    );
    mark("首屏渲染提交");

    // 内置账本只在原生端、且账本为空时导入。
    // 放到渲染之后 —— 首次启动要插几百行，卡在这里会让用户对着空屏等。
    void seedPreloadedInBackground(db, () => {
      mark("内置账本导入完成");
    });
  } catch (reason) {
    root.render(
      <div className="loading-screen">
        <span className="brand-dot" />
        <p>账本打不开</p>
        {/* 真机上没有 logcat 可看，所以把整段堆栈都显示出来 —— 排查只能靠这一屏 */}
        <pre className="boot-error">
          {`[构建 ${BUILD_STAMP}]\n\n`}
          {reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}
        </pre>
      </div>,
    );
  }
}

void boot();
