-- =====================================================================
-- 010: 收入独立成表，流水只记开销
-- =====================================================================
-- 产品裁决（2026-11-16）：
--
--   流水 = 我花了多少（一律为负，只记开销）
--   收入 = 我收到多少（单独一张表，每次加入都留一条）
--   台前显示 = 收入总和 − 开销总和（还剩多少）
--
-- 为什么把 009 的 adjustment 拆掉：
--   adjustment 是"余额调整"，语义上既不是开销也不是收入，是个补丁。
--   用户真正的心智模型是：收到的钱记一笔、花掉的钱记一笔，
--   余额是这两者的差。所以 009 那条"塞进流水表的调整"应该退场。
--
--   旧 adjustment 全部搬进 income_entry：
--   正数（如期初余额）= 初始资金，负数 = 取出/修正，都说得通。
--
-- 改余额的交互随之变成"输入增减量"：
--   输入 200 → 记一条 +200 收入，余额 +200
--   输入 -200 → 记一条 -200 收入，余额 -200
--   首次设置就是从 0 加上去，不需要"设为绝对值"这种模式。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 收入表
-- ---------------------------------------------------------------------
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

CREATE INDEX ix_income_entry_occurred
    ON income_entry(occurred_at_ms DESC) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_income_entry_local_date
    ON income_entry(local_date DESC) WHERE deleted_at_ms IS NULL;

CREATE TRIGGER income_entry_set_updated_at
AFTER UPDATE ON income_entry FOR EACH ROW
BEGIN
    UPDATE income_entry
       SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
     WHERE id = NEW.id;
END;

-- 旧 adjustment 搬过去（uid 保留，导出/导入的身份不变）
INSERT INTO income_entry(uid, amount_minor, occurred_at_ms, timezone_name,
                         local_date, currency_code,
                         created_at_ms, updated_at_ms, deleted_at_ms)
SELECT uid, amount_minor, occurred_at_ms, timezone_name,
       local_date, currency_code,
       created_at_ms, updated_at_ms, deleted_at_ms
  FROM ledger_entry
 WHERE entry_kind = 'adjustment';

-- ---------------------------------------------------------------------
-- 2. 重建 ledger_entry：只允许 expense，且必须为负
-- ---------------------------------------------------------------------
DROP TRIGGER IF EXISTS ledger_entry_set_updated_at;
-- 这两个守卫引用 ledger_entry，重建前必须摘掉
DROP TRIGGER IF EXISTS entry_tag_guard_insert;
DROP TRIGGER IF EXISTS entry_tag_guard_update;
DROP VIEW IF EXISTS integrity_violation;

CREATE TABLE ledger_entry_new (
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

INSERT INTO ledger_entry_new(id, uid, entry_kind, amount_minor, occurred_at_ms,
                             timezone_name, local_date, currency_code,
                             created_at_ms, updated_at_ms, deleted_at_ms)
SELECT id, uid, 'expense', amount_minor, occurred_at_ms,
       timezone_name, local_date, currency_code,
       created_at_ms, updated_at_ms, deleted_at_ms
  FROM ledger_entry
 WHERE entry_kind = 'expense';

DROP TABLE ledger_entry;
ALTER TABLE ledger_entry_new RENAME TO ledger_entry;

CREATE INDEX ix_ledger_entry_occurred
    ON ledger_entry(occurred_at_ms DESC) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_ledger_entry_local_date
    ON ledger_entry(local_date DESC) WHERE deleted_at_ms IS NULL;

CREATE TRIGGER ledger_entry_set_updated_at
AFTER UPDATE ON ledger_entry FOR EACH ROW
BEGIN
    UPDATE ledger_entry
       SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
     WHERE id = NEW.id;
END;

-- 事实链接守卫：装回去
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

-- ---------------------------------------------------------------------
-- 3. 完整性自检：adjustment 没了，"调整不该挂词"那条规则一起退场
-- ---------------------------------------------------------------------
CREATE VIEW integrity_violation AS
SELECT 'active_entry_tag_to_deleted_tag' AS violation,
       et.entry_id AS entry_id,
       'entry ' || et.entry_id || ' 的标签 ' || et.tag_id || ' 已被删除' AS detail
  FROM entry_tag et
  JOIN tag t ON t.id = et.tag_id
 WHERE et.deleted_at_ms IS NULL
   AND t.deleted_at_ms IS NOT NULL;
