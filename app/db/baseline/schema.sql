-- =====================================================================
-- 全新安装的基线 schema（等价于 001~010 全部迁移的最终结果）
-- =====================================================================
--
-- 为什么需要它：
--   001~010 是数据库的历史。全新安装时把它们逐条跑一遍，
--   有 36 个对象建了又被 DROP 掉（标签等价、账户、归属期……），
--   真机首次启动白等 2 秒。
--
--   这份文件是跑完 010 之后的 sqlite_master 快照，
--   所以全新库直接执行它 + 设 user_version=10 即可，跳过全部历史。
--
--   已有账本的升级路径**完全不变**，仍然逐条跑 001~010。
--
-- 生成方式（改动 schema 后要重新生成）：
--   node --experimental-strip-types scripts/_gen-baseline.ts
--
-- 注意：本文件不含 user_version 设置，由 migrate.ts 负责。
-- =====================================================================

CREATE TABLE entry_tag (
    entry_id        INTEGER NOT NULL REFERENCES ledger_entry(id) ON DELETE RESTRICT,
    tag_id          INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    raw_text        TEXT    NOT NULL CHECK (trim(raw_text) <> ''),
    created_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,
    PRIMARY KEY (entry_id, tag_id),
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE income_entry (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,
    -- 正数 = 收到/充值；负数 = 取出/修正。零没有意义。
    amount_minor    INTEGER NOT NULL CHECK (amount_minor <> 0),

    occurred_at_ms  INTEGER NOT NULL,
    timezone_name   TEXT    NOT NULL CHECK (trim(timezone_name) <> ''),
    -- 与流水同一条规则：写入时算出并冻结，永不重算
    local_date      TEXT    NOT NULL
                    CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),

    currency_code   TEXT    NOT NULL DEFAULT 'CNY'
                    CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),

    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,

    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE "ledger_entry" (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,
    entry_kind      TEXT    NOT NULL DEFAULT 'expense'
                    CHECK (entry_kind = 'expense'),
    -- 流水只记开销，所以必须是负数。收入去 income_entry。
    amount_minor    INTEGER NOT NULL CHECK (amount_minor < 0),

    occurred_at_ms  INTEGER NOT NULL,
    timezone_name   TEXT    NOT NULL CHECK (trim(timezone_name) <> ''),
    local_date      TEXT    NOT NULL
                    CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),

    currency_code   TEXT    NOT NULL DEFAULT 'CNY'
                    CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),

    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,

    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE meta (
    key             TEXT PRIMARY KEY,
    value           TEXT NOT NULL
) STRICT;

CREATE TABLE tag (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,
    name            TEXT    NOT NULL CHECK (trim(name) <> ''),
    search_key      TEXT    NOT NULL CHECK (trim(search_key) <> ''),
    status          TEXT    NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'archived')),
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

CREATE INDEX ix_entry_tag_tag_entry
    ON entry_tag(tag_id, entry_id) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_income_entry_local_date
    ON income_entry(local_date DESC) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_income_entry_occurred
    ON income_entry(occurred_at_ms DESC) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_ledger_entry_local_date
    ON ledger_entry(local_date DESC) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_ledger_entry_occurred
    ON ledger_entry(occurred_at_ms DESC) WHERE deleted_at_ms IS NULL;

CREATE UNIQUE INDEX ux_tag_active_search_key
    ON tag(search_key) WHERE deleted_at_ms IS NULL;

CREATE VIEW integrity_violation AS
SELECT 'active_entry_tag_to_deleted_tag' AS violation,
       et.entry_id AS entry_id,
       'entry ' || et.entry_id || ' 的标签 ' || et.tag_id || ' 已被删除' AS detail
  FROM entry_tag et
  JOIN tag t ON t.id = et.tag_id
 WHERE et.deleted_at_ms IS NULL
   AND t.deleted_at_ms IS NOT NULL;

CREATE TRIGGER entry_tag_guard_insert
BEFORE INSERT ON entry_tag
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'deleted entries or tags cannot receive active fact links')
     WHERE EXISTS (
        SELECT 1 FROM ledger_entry e
         WHERE e.id = NEW.entry_id AND e.deleted_at_ms IS NOT NULL
     ) OR EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id = NEW.tag_id AND t.deleted_at_ms IS NOT NULL
     );
END;

CREATE TRIGGER entry_tag_guard_update
BEFORE UPDATE ON entry_tag
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'deleted entries or tags cannot receive active fact links')
     WHERE EXISTS (
        SELECT 1 FROM ledger_entry e
         WHERE e.id = NEW.entry_id AND e.deleted_at_ms IS NOT NULL
     ) OR EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id = NEW.tag_id AND t.deleted_at_ms IS NOT NULL
     );
END;

CREATE TRIGGER income_entry_set_updated_at
AFTER UPDATE ON income_entry FOR EACH ROW
BEGIN
    UPDATE income_entry
       SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
     WHERE id = NEW.id;
END;

CREATE TRIGGER ledger_entry_set_updated_at
AFTER UPDATE ON ledger_entry FOR EACH ROW
BEGIN
    UPDATE ledger_entry
       SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
     WHERE id = NEW.id;
END;

CREATE TRIGGER tag_set_updated_at
AFTER UPDATE ON tag FOR EACH ROW
BEGIN
    UPDATE tag
       SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
     WHERE id = NEW.id;
END;
