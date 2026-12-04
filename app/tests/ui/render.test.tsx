/**
 * UI 渲染测试。
 *
 * 用真实数据把每个视图渲染成 HTML：数据由领域服务写入真实的 SQLite，
 * 视图拿到的就是线上会拿到的 `EntryView` / `TagView`。
 * 能抓到的是：组件引用错、props 不匹配、空值解引用、格式化错误。
 */
import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

import { NodeSqliteDriver } from "../../src/db/driver.ts";
import { openDatabase } from "../../src/db/open.ts";
import type { Db } from "../../src/db/db.ts";
import { createEntry, listEntryViews } from "../../src/domain/entry-service.ts";
import { createTag, listTagViews } from "../../src/domain/tag-service.ts";
import { AppProvider } from "../../src/ui/app-context.tsx";
import { AddView } from "../../src/ui/AddView.tsx";
import { DataView } from "../../src/ui/DataView.tsx";
import { App, BottomNav } from "../../src/ui/App.tsx";
import { EntryModal } from "../../src/ui/EntryModal.tsx";
import { freshEntryDraft } from "../../src/ui/draft.ts";
import { SearchView } from "../../src/ui/SearchView.tsx";
import { TagsView } from "../../src/ui/TagsView.tsx";
import { TimelineView } from "../../src/ui/TimelineView.tsx";
import { EntryRows } from "../../src/ui/components.tsx";

const AT = Date.parse("2026-09-21T08:30:00+08:00");

/** TimelineView 的默认「月份汇总」，与账本内容无关的用例用它占位。 */
const NO_MONTH = { count: 0, expenseMinor: 0 };

/** 月份切换的固定 props。写死一个月，避免测试随系统日期漂移。 */
const MONTH_PROPS = {
  monthKey: "2026-09",
  monthOptions: ["2026-09"] as readonly string[],
  onShiftMonth: () => {},
};

const NO_FILES = {
  saveText: async () => ({ completed: true }),
  pickText: async () => null,
};

function render(db: Db, node: ReactElement): string {
  return renderToStaticMarkup(
    <AppProvider db={db} files={NO_FILES}>
      {node}
    </AppProvider>,
  );
}

async function buildLedger() {
  const db = await openDatabase(new NodeSqliteDriver());

  await createTag(db, "吃饭");
  await createTag(db, "早餐");

  const breakfastEntry = await createEntry(db, {
    amount: "-28.50",
    occurredAtMs: AT,
    tags: ["早餐", "麦当劳"],
  });
  await createEntry(db, { amount: "-12.00", occurredAtMs: AT, tags: ["午餐"] });
  return { db, breakfastEntry };
}

test("AddView：金额预览、标签 chip", async () => {
  const { db } = await buildLedger();
  const draft = { ...freshEntryDraft(), quick: "28.5 早餐 麦当劳" };
  const html = render(
    db,
    <AddView
      tags={await listTagViews(db)}
      draft={draft}
      onDraftChange={() => {}}
      onCreated={() => {}}
      onOpenData={() => {}}
      balanceMinor={0}
      recentEntries={[]}
      onOpenEntry={() => {}}
      onOpenIncome={() => {}}
      onOpenTimeline={() => {}}
      onBalanceChanged={() => {}}
    />,
  );

  expect(html).toContain("28.50");
  expect(html).toContain("早餐");
  expect(html).toContain("麦当劳");
  expect(html).toContain("记下");
  // 账户、归属期、备注都不该出现在这个页面
  for (const gone of ["资金账户", "归属期", "备注"]) {
    expect(html).not.toContain(gone);
  }
});

test("AddView：收入被明确拒绝", async () => {
  const { db } = await buildLedger();
  const html = render(
    db,
    <AddView
      tags={[]}
      draft={{ ...freshEntryDraft(), quick: "+5000 工资" }}
      onDraftChange={() => {}}
      onCreated={() => {}}
      onOpenData={() => {}}
      balanceMinor={0}
      recentEntries={[]}
      onOpenEntry={() => {}}
      onOpenIncome={() => {}}
      onOpenTimeline={() => {}}
      onBalanceChanged={() => {}}
    />,
  );
  expect(html).toContain("只记花费");
  expect(html).not.toContain("5,000.00");
});

test("AddView：不能自动聚焦（一进应用就弹输入法会顶掉半屏）", async () => {
  const { db } = await buildLedger();
  const html = render(
    db,
    <AddView
      tags={[]}
      draft={freshEntryDraft()}
      onDraftChange={() => {}}
      onCreated={() => {}}
      onOpenData={() => {}}
      balanceMinor={0}
      recentEntries={[]}
      onOpenEntry={() => {}}
      onOpenIncome={() => {}}
      onOpenTimeline={() => {}}
      onBalanceChanged={() => {}}
    />,
  );
  expect(html).toContain("quick-input-wrap");
  expect(html).not.toMatch(/autofocus/i);
});

test("TimelineView：按天分组，显示时间、金额与显式标签", async () => {
  const { db } = await buildLedger();
  const page = await listEntryViews(db, { limit: 100 });
  const html = render(
    db,
    <TimelineView
      entries={page.items}
      total={page.total}
      monthSummary={NO_MONTH}
      {...MONTH_PROPS}
      onLoadMore={() => {}}
      onOpen={() => {}}
      onOpenData={() => {}}
      incomes={[]}
      onOpenIncome={() => {}}
    />,
  );

  expect(html).toContain("08:30");
  expect(html).toContain("早餐 · 麦当劳");
  expect(html).toContain("28.50");
  expect(page.items.every((entry) => entry.entryKind === "expense")).toBe(true);
});

test("TimelineView：空态", async () => {
  const db = await openDatabase(new NodeSqliteDriver());
  const html = render(
    db,
    <TimelineView
      entries={[]}
      total={0}
      monthSummary={NO_MONTH}
      {...MONTH_PROPS}
      onLoadMore={() => {}}
      onOpen={() => {}}
      onOpenData={() => {}}
      incomes={[]}
      onOpenIncome={() => {}}
    />,
  );
  expect(html).toContain("还没有记录");
  expect(html).not.toContain("共 0 笔");
});

test("TimelineView：月份汇总 + 截断提示 + 加载更多", async () => {
  const { db } = await buildLedger();
  const page = await listEntryViews(db, { limit: 100 });
  const html = render(
    db,
    <TimelineView
      entries={page.items}
      total={125}
      monthSummary={{ count: 32, expenseMinor: 123456 }}
      {...MONTH_PROPS}
      onLoadMore={() => {}}
      onOpen={() => {}}
      onOpenData={() => {}}
      incomes={[]}
      onOpenIncome={() => {}}
    />,
  );

  expect(html).toContain("支出");
  expect(html).toContain("2026年9月");
  expect(html).toContain("1,234.56");
  expect(html).toContain("共 125 笔");
  expect(html).toContain("已显示最近 2 笔");
  expect(html).toContain("加载更多（还有 123 笔）");
});

test("TimelineView：全部加载完后不再显示「加载更多」", async () => {
  const { db } = await buildLedger();
  const page = await listEntryViews(db, { limit: 100 });
  const html = render(
    db,
    <TimelineView
      entries={page.items}
      total={page.items.length}
      monthSummary={NO_MONTH}
      {...MONTH_PROPS}
      onLoadMore={() => {}}
      onOpen={() => {}}
      onOpenData={() => {}}
      incomes={[]}
      onOpenIncome={() => {}}
    />,
  );
  expect(html).toContain("共 2 笔");
  expect(html).not.toContain("已显示");
  expect(html).not.toContain("加载更多");
});

test("EntryModal：只展示当时真实记录的标签", async () => {
  const { db, breakfastEntry } = await buildLedger();
  const html = render(
    db,
    <EntryModal
      entry={breakfastEntry}
      onClose={() => {}}
      onDeleted={() => {}}
      onUpdated={() => {}}
    />,
  );

  expect(html).toContain("当时记录");
  expect(html).toContain("28.50");
  expect(html).not.toContain("系统理解");
  // 压平后没有派生标签，也没有账户/归属期/备注
  expect(html).not.toContain("吃饭");
  for (const gone of ["资金账户", "消费归属时间", "备注"]) {
    expect(html).not.toContain(gone);
  }
  // 金额与时间都可点编辑
  expect(html).toContain("inline-edit-value");
});

test("TagsView：只是一个词表", async () => {
  const { db } = await buildLedger();
  const html = render(db, <TagsView tags={await listTagViews(db)} onOpenTag={() => {}} onOpenData={() => {}} />);
  expect(html).toContain("早餐");
  // 本体论词汇必须全部消失
  for (const gone of ["也叫", "清理空标签", "新建标签", "父标签", "同义标签", "待归类", "属于 "]) {
    expect(html).not.toContain(gone);
  }
  expect(html).toContain("个词");
  expect(html).toContain("搜索标签");
});

test("TagsView：每个词只报自己的笔数与金额", async () => {
  const db = await openDatabase(new NodeSqliteDriver());
  await createTag(db, "吃饭");
  await createTag(db, "早餐");

  await createEntry(db, { amount: "-10.00", occurredAtMs: AT, tags: ["早餐"] });
  await createEntry(db, { amount: "-20.00", occurredAtMs: AT, tags: ["早餐"] });
  await createEntry(db, { amount: "-5.00", occurredAtMs: AT, tags: ["吃饭"] });

  const html = render(db, <TagsView tags={await listTagViews(db)} onOpenTag={() => {}} onOpenData={() => {}} />);

  expect(html).toContain("2 个词");
  expect(html).toContain("¥30.00");
  expect(html).toContain("2 笔");
  expect(html).toContain("¥5.00");
  expect(html).not.toContain("<details");
});

test("SearchView：搜索框 + 今日消费 + 日期范围", async () => {
  const { db } = await buildLedger();
  const html = render(db, <SearchView onOpen={() => {}} onOpenData={() => {}} />);
  expect(html).toContain("今日消费");
  expect(html).toContain('aria-pressed="false"');
  expect(html).toContain("早餐 + 周末 -外卖");
  // 归属时间轴已随 008 删除
  expect(html).not.toContain("归属时间");
});

test("App：数据加载完成前渲染加载态", async () => {
  const { db } = await buildLedger();
  const html = render(db, <App />);
  expect(html).toContain("正在打开账本…");
});

test("DataView：账本身份、条数区与动作", async () => {
  const { db } = await buildLedger();
  const html = render(db, <DataView reload={async () => {}} onClose={() => {}} />);

  expect(html).toContain("账本身份");
  expect(html).toContain("schema 版本");
  expect(html).toContain("导出账本（.jsonl）");
  expect(html).toContain("导入账本…");
  expect(html).toContain("运行完整性自检");
  expect(html).toContain("流水");
  expect(html).toContain("标签");
  // 账户体系已删除
  expect(html).not.toContain("资金账户");
});

test("BottomNav：四个 tab，没有「账户」", async () => {
  const { db } = await buildLedger();
  const html = render(db, <BottomNav tab="tags" onChange={() => {}} />);
  for (const label of ["记一笔", "流水", "查询", "标签"]) {
    expect(html).toContain(label);
  }
  expect(html).not.toContain("账户");
  expect(html).not.toContain("数据");
  expect(html).toContain("bottom-nav");
});

test("「数据」的入口在各自主页面的右上角，数据页有返回按钮", async () => {
  const { db } = await buildLedger();
  const timeline = render(
    db,
    <TimelineView
      entries={[]}
      total={0}
      monthSummary={NO_MONTH}
      {...MONTH_PROPS}
      onLoadMore={() => {}}
      onOpen={() => {}}
      onOpenData={() => {}}
      incomes={[]}
      onOpenIncome={() => {}}
    />,
  );
  expect(timeline).toContain("corner-button");
  expect(timeline).toContain('aria-label="数据与备份"');

  const data = render(db, <DataView reload={async () => {}} onClose={() => {}} />);
  expect(data).toContain('aria-label="返回"');
});

test("EntryRows：空态文案按场景区分", async () => {
  const { db } = await buildLedger();
  const html = render(
    db,
    <EntryRows
      items={[]}
      onOpen={() => {}}
      emptyTitle="没有匹配的记录"
      emptyDetail="换个标签，或者把日期范围清掉再试。"
    />,
  );
  expect(html).toContain("没有匹配的记录");
  expect(html).not.toContain("还没有记录");
});
