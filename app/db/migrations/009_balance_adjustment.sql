-- ---------------------------------------------------------------------
-- 009  余额：引入 adjustment 流水
--
-- 产品裁决（2026-11-15）：不分账户之后，用户仍然需要一个"我现在还有多少"
-- 的数字。它不能是存下来的字段 —— 存下来就会和流水打架。所以：
--
--   * expense     一笔真实花费。必须为负，必须有词。
--   * adjustment  余额调整。可正可负，不带词。
--
-- 余额 = sum(amount_minor)，一次查询就能算出来，永远不会和明细对不上。
-- "增加余额"就是写一条正的 adjustment；"改错了"就是写一条负的。
-- 两者都是流水，都能在流水页看见、都能删 —— 删掉就等于撤销。
--
-- CHECK 无法 ALTER，只能重建表。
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
                    CHECK (entry_kind IN ('expense', 'adjustment')),
    -- 花费必为负、调整可正可负；两种都不许为零（零金额没有意义）
    amount_minor    INTEGER NOT NULL CHECK (amount_minor <> 0),

    occurred_at_ms  INTEGER NOT NULL,
    timezone_name   TEXT    NOT NULL CHECK (trim(timezone_name) <> ''),
    -- 由 occurred_at_ms + timezone_name 在写入时算出并冻结，永不重算
    local_date      TEXT    NOT NULL
                    CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),

    currency_code   TEXT    NOT NULL DEFAULT 'CNY'
                    CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),

    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,

    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms),

    -- 花费必须是负的：一条"花费"为正等于凭空生钱，那是 adjustment 的活
    CHECK (entry_kind <> 'expense' OR amount_minor < 0)
) STRICT;

INSERT INTO ledger_entry_new(id, uid, entry_kind, amount_minor, occurred_at_ms,
                             timezone_name, local_date, currency_code,
                             created_at_ms, updated_at_ms, deleted_at_ms)
SELECT id, uid, entry_kind, amount_minor, occurred_at_ms,
       timezone_name, local_date, currency_code,
       created_at_ms, updated_at_ms, deleted_at_ms
  FROM ledger_entry;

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

-- 完整性自检：调整流水不该挂词（挂了也不会算错，只是语义上说不通）
-- 完整性自检：在 008 那条规则之外，再加一条"调整流水不该挂词"。
-- 列名保持 violation / entry_id / detail，否则所有读这个视图的地方都得改。
CREATE VIEW integrity_violation AS
SELECT 'active_entry_tag_to_deleted_tag' AS violation,
       et.entry_id AS entry_id,
       'entry ' || et.entry_id || ' 的标签 ' || et.tag_id || ' 已被删除' AS detail
  FROM entry_tag et
  JOIN tag t ON t.id = et.tag_id
 WHERE et.deleted_at_ms IS NULL
   AND t.deleted_at_ms IS NOT NULL

UNION ALL
-- 调整流水不该挂词：挂了不会算错，但语义上说不通（调整不是"花在什么地方"）
SELECT 'adjustment_with_tags', e.id,
       'adjustment ' || e.id || ' 不该有标签'
  FROM ledger_entry e
  JOIN entry_tag et ON et.entry_id = e.id AND et.deleted_at_ms IS NULL
 WHERE e.entry_kind = 'adjustment'
   AND e.deleted_at_ms IS NULL;
