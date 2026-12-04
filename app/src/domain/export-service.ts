/**
 * 导出 / 导入包 —— 数据所有权的实现。
 *
 * 格式：JSONL（每行一个 JSON 对象），三部分
 *   1. header   格式版本、schema 版本、应用版本、ledger_uid、导出时刻
 *   2. 若干数据行，每行带 `type` 甄别符
 *   3. footer   各表条数 + 对前面所有行的 SHA-256 校验和
 *
 * 设计裁决：
 *   * **只写 uid，不写本地整数 id。** 关系表用 `entry_uid` / `tag_uid` 这类逻辑引用，
 *     导入时再解析成本地 id。这样导出包与数据库的 rowid 完全解耦。
 *   * **软删墓碑照常导出**：否则重新导入会让删掉的东西复活。
 *
 * 格式演进：
 *   v1  tag_alias（有向一跳）
 *   v2  tag_equivalence（无向可传递）
 *   v3  标签压平 + 账户降级成词 + 删除归属期/备注（2026-11-15）
 *       旧包仍可导入：账户名自动转成 tag，转账/充值流水与归属期/备注被安静丢弃。
 *
 * 导入会挂起 entry_tag 守卫，原因见 db/bulk.ts 的说明。
 *
 * `.db` 快照必须用 `VACUUM INTO` 生成，**不能直接复制正在使用的数据库文件** ——
 * 开了 WAL 之后，已提交但尚未 checkpoint 的事务还留在 -wal 里，只复制主库会丢数据。
 */
import type { Db } from "../db/db.ts";
import { nowMs } from "./time.ts";
import { DomainError } from "./errors.ts";
import { schemaVersion } from "../db/migrate.ts";
import { getLedgerUid, setLedgerUid } from "./ledger-identity.ts";
import { withImportTriggersSuspended } from "../db/bulk.ts";
import { assertIntegrity } from "../db/repository/integrity.ts";

export const EXPORT_FORMAT = "cost-tag-export";
/**
 * v4：收入独立成表（income_entry），流水只记开销。v1/v2/v3 文件仍可导入。
 * v3 之前：标签压平、账户降级成词、删除归属期与备注。
 */
export const FORMAT_VERSION = 4;
/** 由构建注入（见 vite.config.ts）。`node --test` 直接跑时没有注入，退回标记值。 */
export const APP_VERSION: string =
  typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0-dev";

declare const __APP_VERSION__: string | undefined;

type Row = Record<string, unknown>;

/** 顺序即 JSONL 顺序，必须满足外键依赖：标签 → 流水 → 链接。 */
const TABLE_EXPORTS: { type: string; sql: string }[] = [
  {
    type: "tag",
    sql: `SELECT uid, name, search_key, status, created_at_ms, updated_at_ms, deleted_at_ms
            FROM tag ORDER BY uid`,
  },
  {
    type: "ledger_entry",
    sql: `SELECT uid, entry_kind, amount_minor, occurred_at_ms, timezone_name, local_date,
                 currency_code, created_at_ms, updated_at_ms, deleted_at_ms
            FROM ledger_entry ORDER BY uid`,
  },
  {
    type: "income_entry",
    sql: `SELECT uid, amount_minor, occurred_at_ms, timezone_name, local_date,
                 currency_code, created_at_ms, updated_at_ms, deleted_at_ms
            FROM income_entry ORDER BY uid`,
  },
  {
    type: "entry_tag",
    sql: `SELECT e.uid AS entry_uid, t.uid AS tag_uid, et.raw_text, et.created_at_ms, et.deleted_at_ms
            FROM entry_tag et
            JOIN ledger_entry e ON e.id = et.entry_id
            JOIN tag t ON t.id = et.tag_id
           ORDER BY e.uid, t.uid`,
  },
];

export interface ExportResult {
  text: string;
  counts: Record<string, number>;
  checksum: string;
}

export interface ParsedExport {
  header: Record<string, unknown>;
  rows: Row[];
  counts: Record<string, number>;
}

export interface ImportResult {
  imported: Record<string, number>;
  ledgerUid: string | null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// --- 导出 -------------------------------------------------------------

export async function serializeLedger(db: Db): Promise<ExportResult> {
  const header = {
    type: "header",
    format: EXPORT_FORMAT,
    format_version: FORMAT_VERSION,
    schema_version: await schemaVersion(db),
    app_version: APP_VERSION,
    ledger_uid: await getLedgerUid(db),
    exported_at_ms: nowMs(),
  };

  const lines: string[] = [JSON.stringify(header)];
  const counts: Record<string, number> = {};
  for (const { type, sql } of TABLE_EXPORTS) {
    const rows = await db.all<Row>(sql);
    counts[type] = rows.length;
    for (const row of rows) lines.push(JSON.stringify({ type, ...row }));
  }

  // 校验和覆盖 header + 全部数据行，不覆盖 footer 自己
  const checksum = await sha256Hex(lines.join("\n"));
  lines.push(JSON.stringify({ type: "footer", counts, checksum: `sha256:${checksum}` }));

  return { text: `${lines.join("\n")}\n`, counts, checksum };
}

/**
 * 生成一致性快照。**不要**用文件复制代替它。
 * 只能在文件库上调用（内存库没有可写出的文件路径）。
 */
export async function exportSnapshot(db: Db, path: string): Promise<void> {
  await db.run(`VACUUM INTO ?`, [path]);
}

// --- 解析 -------------------------------------------------------------

export async function parseExport(text: string): Promise<ParsedExport> {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (lines.length < 2) {
    throw new DomainError("invalid_export", "导出文件为空或已损坏");
  }

  let header: Record<string, unknown>;
  let footer: Record<string, unknown>;
  try {
    header = JSON.parse(lines[0]);
    footer = JSON.parse(lines[lines.length - 1]);
  } catch {
    throw new DomainError("invalid_export", "导出文件不是合法的 JSONL");
  }

  if (header.type !== "header" || header.format !== EXPORT_FORMAT) {
    throw new DomainError("invalid_export", "这不是 Cost & Tag 的导出包");
  }
  const version = Number(header.format_version);
  if (!Number.isInteger(version) || version < 1) {
    throw new DomainError("invalid_export", "导出包的格式版本无效");
  }
  if (version > FORMAT_VERSION) {
    throw new DomainError(
      "invalid_export",
      `导出包格式版本 ${version} 高于本应用支持的 ${FORMAT_VERSION}，请先升级应用`,
    );
  }
  if (footer.type !== "footer") {
    throw new DomainError("invalid_export", "导出包缺少结尾行（文件可能被截断）");
  }

  const bodyLines = lines.slice(0, -1);
  const expected = `sha256:${await sha256Hex(bodyLines.join("\n"))}`;
  if (footer.checksum !== expected) {
    throw new DomainError("invalid_export", "导出包校验和不匹配，文件可能已损坏");
  }

  const rows: Row[] = [];
  for (const line of bodyLines.slice(1)) {
    let parsed: Row;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new DomainError("invalid_export", "导出包中存在无法解析的数据行");
    }
    if (typeof parsed.type !== "string") {
      throw new DomainError("invalid_export", "导出包中存在缺少 type 的数据行");
    }
    rows.push(parsed);
  }

  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.type as string] = (counts[row.type as string] ?? 0) + 1;
  const declared = (footer.counts ?? {}) as Record<string, number>;
  for (const [type, n] of Object.entries(declared)) {
    if ((counts[type] ?? 0) !== Number(n)) {
      throw new DomainError("invalid_export", `导出包中 ${type} 的条数与声明不一致`);
    }
  }

  return { header, rows, counts };
}

// --- 导入 -------------------------------------------------------------

export async function isLedgerEmpty(db: Db): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    `SELECT (SELECT count(*) FROM ledger_entry) + (SELECT count(*) FROM tag) AS n`,
  );
  return Number(row?.n ?? 0) === 0;
}

async function insertRows(db: Db, table: string, columns: string[], rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  const placeholders = columns.map(() => "?").join(", ");
  const sql = `INSERT INTO ${table}(${columns.join(", ")}) VALUES (${placeholders})`;
  for (const row of rows) {
    const params = columns.map((column) => {
      const value = row[column];
      if (value === undefined) {
        throw new DomainError("invalid_export", `导出包缺少字段 ${table}.${column}`);
      }
      return value;
    });
    await db.run(sql, params);
  }
}

async function uidToIdMap(db: Db, table: string): Promise<Map<string, number>> {
  const rows = await db.all<{ id: number; uid: string }>(`SELECT id, uid FROM ${table}`);
  return new Map(rows.map((r) => [r.uid, Number(r.id)]));
}

function resolve(map: Map<string, number>, uid: unknown, what: string): number {
  const id = typeof uid === "string" ? map.get(uid) : undefined;
  if (id === undefined) {
    throw new DomainError("invalid_export", `导出包引用了不存在的${what}：${String(uid)}`);
  }
  return id;
}

const byType = (rows: Row[], type: string): Row[] => rows.filter((r) => r.type === type);

export interface ImportOptions {
  /**
   * `require-empty`（默认）—— 目标非空就拒绝，用于把旧数据迁进新账本。
   * `replace` —— 先清空再导入，用于"从备份恢复"。
   */
  mode?: "require-empty" | "replace";
}

/** 清空顺序：子表在前，父表在后，这样开着外键也能删干净。 */
const CONTENT_TABLES_IN_DELETE_ORDER = ["entry_tag", "ledger_entry", "tag"] as const;

export async function wipeLedger(db: Db): Promise<void> {
  for (const table of CONTENT_TABLES_IN_DELETE_ORDER) {
    await db.exec(`DELETE FROM ${table}`);
  }
}

export async function importLedger(
  db: Db,
  text: string,
  options: ImportOptions = {},
): Promise<ImportResult> {
  // 导入只认下面显式列出的表。旧版本导出包里可能有已移除的表
  // （tag_edge / tag_equivalence / account_movement / 归属期列 / note），
  // 它们会被安静跳过 —— 校验和与 counts 仍然照常比对，所以"文件损坏"依然会被拒绝。
  const parsed = await parseExport(text);
  const mode = options.mode ?? "require-empty";
  if (mode === "require-empty" && !(await isLedgerEmpty(db))) {
    throw new DomainError(
      "ledger_not_empty",
      "目标账本不是空的。要覆盖它，请选择“清空并导入”。",
    );
  }

  const headerLedgerUid =
    typeof parsed.header.ledger_uid === "string" ? parsed.header.ledger_uid : null;

  await db.transaction(async (tx) => {
    await withImportTriggersSuspended(tx, async () => {
      if (mode === "replace") await wipeLedger(tx);

      await insertRows(
        tx,
        "tag",
        ["uid", "name", "search_key", "status", "created_at_ms", "updated_at_ms", "deleted_at_ms"],
        byType(parsed.rows, "tag"),
      );

      // 流水：v4 起只记 expense。旧包里的 adjustment（v3 的"余额调整"）
      // 会被搬到收入表 —— 它本来就是"钱变多了/变少了"，语义上就是收入。
      const v3Adjustments = byType(parsed.rows, "ledger_entry").filter(
        (row) => String(row.entry_kind ?? "") === "adjustment",
      );
      const entryRows = byType(parsed.rows, "ledger_entry")
        .filter((row) => (row.entry_kind ?? "expense") === "expense")
        .map((row) => ({
          uid: row.uid,
          entry_kind: "expense",
          amount_minor: row.amount_minor,
          occurred_at_ms: row.occurred_at_ms,
          timezone_name: row.timezone_name,
          local_date: row.local_date,
          currency_code: row.currency_code ?? "CNY",
          created_at_ms: row.created_at_ms,
          updated_at_ms: row.updated_at_ms,
          deleted_at_ms: row.deleted_at_ms ?? null,
        }));
      await insertRows(
        tx,
        "ledger_entry",
        [
          "uid", "entry_kind", "amount_minor", "occurred_at_ms", "timezone_name", "local_date",
          "currency_code", "created_at_ms", "updated_at_ms", "deleted_at_ms",
        ],
        entryRows,
      );

      // 收入：v4 原生字段 + v3 移过来的 adjustment，都写进 income_entry
      const incomeRows = [
        ...byType(parsed.rows, "income_entry").map((row) => ({
          uid: row.uid,
          amount_minor: row.amount_minor,
          occurred_at_ms: row.occurred_at_ms,
          timezone_name: row.timezone_name,
          local_date: row.local_date,
          currency_code: row.currency_code ?? "CNY",
          created_at_ms: row.created_at_ms,
          updated_at_ms: row.updated_at_ms,
          deleted_at_ms: row.deleted_at_ms ?? null,
        })),
        ...v3Adjustments.map((row) => ({
          uid: row.uid,
          amount_minor: row.amount_minor,
          occurred_at_ms: row.occurred_at_ms,
          timezone_name: row.timezone_name,
          local_date: row.local_date,
          currency_code: row.currency_code ?? "CNY",
          created_at_ms: row.created_at_ms,
          updated_at_ms: row.updated_at_ms,
          deleted_at_ms: row.deleted_at_ms ?? null,
        })),
      ];
      await insertRows(
        tx,
        "income_entry",
        [
          "uid", "amount_minor", "occurred_at_ms", "timezone_name", "local_date",
          "currency_code", "created_at_ms", "updated_at_ms", "deleted_at_ms",
        ],
        incomeRows,
      );

      const tagIds = await uidToIdMap(tx, "tag");
      const entryIds = await uidToIdMap(tx, "ledger_entry");

      // 账户名 → 词：v1/v2 包里的 money_account 行会被转成 tag
      for (const row of byType(parsed.rows, "money_account")) {
        const name = String(row.name ?? "").trim();
        if (!name) continue;
        const searchKey = String(row.search_key ?? name);
        if ([...tagIds.values()].length === 0 || !(await tagExistsByKey(tx, searchKey))) {
          await tx.run(
            `INSERT INTO tag(uid, name, search_key, status, created_at_ms, updated_at_ms, deleted_at_ms)
             VALUES (?, ?, ?, 'active', ?, ?, NULL)`,
            [
              String(row.uid ?? crypto.randomUUID()),
              name,
              searchKey,
              row.created_at_ms ?? nowMs(),
              row.updated_at_ms ?? nowMs(),
            ],
          );
        }
      }

      for (const row of byType(parsed.rows, "entry_tag")) {
        await tx.run(
          `INSERT INTO entry_tag(entry_id, tag_id, raw_text, created_at_ms, deleted_at_ms)
           VALUES (?, ?, ?, ?, ?)`,
          [
            resolve(entryIds, row.entry_uid, "流水"),
            resolve(tagIds, row.tag_uid, "标签"),
            row.raw_text ?? null,
            row.created_at_ms ?? null,
            row.deleted_at_ms ?? null,
          ],
        );
      }

      // 账户变动 → 词：v1/v2 包里的 account_movement 行说明"这笔账用了哪个账户"，
      // 把账户名补成这笔账的一个词。
      const accountById = new Map(
        byType(parsed.rows, "money_account").map((row) => [String(row.uid), row]),
      );
      for (const row of byType(parsed.rows, "account_movement")) {
        const account = accountById.get(String(row.account_uid));
        if (!account) continue;
        const name = String(account.name ?? "").trim();
        if (!name) continue;
        const tagId = await findTagIdByKey(tx, String(account.search_key ?? name));
        if (tagId === null) continue;
        await tx.run(
          `INSERT OR IGNORE INTO entry_tag(entry_id, tag_id, raw_text, created_at_ms)
           VALUES (?, ?, ?, ?)`,
          [
            resolve(entryIds, row.entry_uid, "流水"),
            tagId,
            name,
            row.created_at_ms ?? nowMs(),
          ],
        );
      }
    });

    if (headerLedgerUid) await setLedgerUid(tx, headerLedgerUid);
    await assertIntegrity(tx);
  });

  return { imported: parsed.counts, ledgerUid: headerLedgerUid };
}

async function tagExistsByKey(db: Db, searchKey: string): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    `SELECT count(*) AS n FROM tag WHERE search_key = ? AND deleted_at_ms IS NULL`,
    [searchKey],
  );
  return Number(row?.n ?? 0) > 0;
}

async function findTagIdByKey(db: Db, searchKey: string): Promise<number | null> {
  const row = await db.get<{ id: number }>(
    `SELECT id FROM tag WHERE search_key = ? AND deleted_at_ms IS NULL LIMIT 1`,
    [searchKey],
  );
  return row ? Number(row.id) : null;
}

export interface LedgerSummary {
  ledgerUid: string | null;
  counts: Record<string, number>;
  schemaVersion: number;
}

/** 界面用：当前账本的身份、各表条数与 schema 版本。 */
export async function ledgerSummary(db: Db): Promise<LedgerSummary> {
  const counts: Record<string, number> = {};
  for (const { type, sql } of TABLE_EXPORTS) {
    const row = await db.get<{ n: number }>(
      `SELECT count(*) AS n FROM (${sql.replace(/ORDER BY[\s\S]*$/, "")})`,
    );
    counts[type] = Number(row?.n ?? 0);
  }
  return {
    ledgerUid: await getLedgerUid(db),
    counts,
    schemaVersion: await schemaVersion(db),
  };
}
