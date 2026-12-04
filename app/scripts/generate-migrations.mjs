/**
 * 把 SQL 文件生成成 TypeScript 模块。
 *
 * 为什么不运行时读文件：Android WebView 里没有 fs，也不会把 .sql 打进 assets。
 * 编译进 TS 模块是最可靠的 —— 三种驱动、三个平台都用同一份。
 *
 * 生成两份：
 *   * MIGRATIONS     —— 逐条历史迁移（已有账本升级用）
 *   * BASELINE_SCHEMA —— 最终 schema 快照（全新安装用，跳过全部历史）
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = "db/migrations";
const BASELINE = "db/baseline/schema.sql";
const OUT = "src/db/migrations.generated.ts";

const files = readdirSync(DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const migrations = files.map((file) => {
  const match = /^(\d+)_(.+)\.sql$/.exec(file);
  if (!match) throw new Error(`迁移文件名不合规：${file}`);
  return {
    version: Number(match[1]),
    name: match[2],
    sql: readFileSync(join(DIR, file), "utf8"),
  };
});

const baselineSql = readFileSync(BASELINE, "utf8");
const latestVersion = migrations.length ? migrations[migrations.length - 1].version : 0;

const body = migrations
  .map(
    (m) =>
      `  {\n    version: ${m.version},\n    name: ${JSON.stringify(m.name)},\n    sql: ${JSON.stringify(m.sql)},\n  },`,
  )
  .join("\n");

const out = `/**
 * 构建时生成，请勿手改。
 *
 * 由 scripts/generate-migrations.mjs 生成。
 */
import type { Migration } from "./migrate.ts";

/** 历史迁移。已有账本按 user_version 逐条升级。 */
export const MIGRATIONS: readonly Migration[] = [
${body}
];

/**
 * 全新安装的基线 schema —— 等价于跑完上面全部迁移的最终结果。
 *
 * 全新库直接执行它，然后 user_version 设成 LATEST_VERSION，
 * 跳过 001~010 里那 36 个"建了又删"的对象。
 */
export const BASELINE_SCHEMA: string = ${JSON.stringify(baselineSql)};

/** 基线 schema 对应的版本号。 */
export const LATEST_VERSION = ${latestVersion};
`;

writeFileSync(OUT, out);
console.log(`✅ 生成 ${migrations.length} 条迁移 + 基线 schema (version ${latestVersion})`);
console.log(`   迁移: ${migrations.map((m) => m.version + "_" + m.name).join(", ")}`);
