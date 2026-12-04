-- =====================================================================
-- 008: 账户降级为词，删除归属期与备注 —— 只剩「金额 + 时间 + 词」
-- =====================================================================
-- 产品裁决（2026-11-15，延续 007）：
--   一条流水的全部语义 = 金额 + 时间 + 一串词。
--
-- 这次动的是最后两块"结构化概念"：
--
--   A. 账户（money_account / account_movement）→ 降级成普通 tag
--      账户名（校园卡/花呗/白条）与标签名是两套平行词汇表，却回答同一个问题：
--      "这笔钱是什么 / 从哪来"。按"一切概念都是 tag"，账户就是 tag。
--
--      连带删除：
--        * entry_kind 的 income / transfer 两种取值（转账、还款、充值）
--          —— 它们不是"花费"，不该存在于一个 cost 追踪应用里
--        * 负债账户、总资产/总负债/净资产三个口径
--        * 转账守恒的全部校验
--
--      **代价（产品已确认接受）**：删掉之后无法再回答"我现在欠花呗多少"。
--      只能回答"我在花呗上花了多少"（查询 tag=花呗）。
--
--   B. 归属期（effective_start_date / effective_end_date）→ 删除
--      4.2% 填充率（9/212）。它是"第二条时间轴"，为了它查询要分两个轴、
--      详情要多一个编辑区、导出格式要多两列、领域层要多一套半开区间校验。
--      在 cost & tag 下，"这笔属于哪段时间"本身就是个词（如「九月」「开学季」）。
--
--   C. 备注（note）→ 删除
--      0.9% 填充率（2/212）。"简短的自然语言"和"一段长文本"是两回事；
--      真要记一句话，打成几个词比一段备注更符合这个模型。
--
-- 导出格式：格式版本升到 3。旧包（v1/v2）仍可导入，账户名会被**自动转成 tag**，
-- 转账/充值流水与归属期/备注会被安静丢弃。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 账户名 → 标签（在删表之前把存量搬过去）
-- ---------------------------------------------------------------------
INSERT INTO tag(uid, name, search_key, status, created_at_ms, updated_at_ms)
SELECT lower(hex(randomblob(16))),
       a.name,
       a.search_key,
       'active',
       a.created_at_ms,
       a.updated_at_ms
  FROM money_account a
 WHERE a.deleted_at_ms IS NULL
   AND NOT EXISTS (
        SELECT 1 FROM tag t
         WHERE t.search_key = a.search_key AND t.deleted_at_ms IS NULL
   );

-- ---------------------------------------------------------------------
-- 2. 把每笔流水关联的账户写成 entry_tag（raw_text = 账户名）
-- ---------------------------------------------------------------------
INSERT INTO entry_tag(entry_id, tag_id, raw_text, created_at_ms)
SELECT DISTINCT
       m.entry_id,
       t.id,
       t.name,
       m.created_at_ms
  FROM account_movement m
  JOIN money_account a ON a.id = m.account_id AND a.deleted_at_ms IS NULL
  JOIN tag t ON t.search_key = a.search_key AND t.deleted_at_ms IS NULL
  JOIN ledger_entry e ON e.id = m.entry_id AND e.deleted_at_ms IS NULL
 WHERE NOT EXISTS (
        SELECT 1 FROM entry_tag x
         WHERE x.entry_id = m.entry_id AND x.tag_id = t.id
   );

-- ---------------------------------------------------------------------
-- 3. 删掉转账与充值流水（它们不是花费）
-- ---------------------------------------------------------------------
DELETE FROM entry_tag
 WHERE entry_id IN (SELECT id FROM ledger_entry WHERE entry_kind <> 'expense');

DELETE FROM account_movement
 WHERE entry_id IN (SELECT id FROM ledger_entry WHERE entry_kind <> 'expense');

DELETE FROM ledger_entry WHERE entry_kind <> 'expense';

-- ---------------------------------------------------------------------
-- 4. 重建 ledger_entry：去掉归属期/备注，entry_kind 只剩 expense
--    （SQLite 的 DROP COLUMN 会被索引与 CHECK 卡住，直接重建更干净）
-- ---------------------------------------------------------------------
DROP VIEW IF EXISTS account_balance;
DROP VIEW IF EXISTS integrity_violation;
DROP TRIGGER IF EXISTS ledger_entry_set_updated_at;
-- 这两个守卫引用 ledger_entry，必须在重建表之前摘掉，重建后再装回
DROP TRIGGER IF EXISTS entry_tag_guard_insert;
DROP TRIGGER IF EXISTS entry_tag_guard_update;

CREATE TABLE ledger_entry_new (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,
    entry_kind      TEXT    NOT NULL DEFAULT 'expense'
                    CHECK (entry_kind = 'expense'),
    amount_minor    INTEGER NOT NULL CHECK (amount_minor < 0),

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

    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

INSERT INTO ledger_entry_new(id, uid, entry_kind, amount_minor, occurred_at_ms,
                             timezone_name, local_date, currency_code,
                             created_at_ms, updated_at_ms, deleted_at_ms)
SELECT id, uid, 'expense', amount_minor, occurred_at_ms,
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

-- ---------------------------------------------------------------------
-- 5. 删账户体系（流水已经不再引用它们）
-- ---------------------------------------------------------------------
DROP INDEX IF EXISTS ux_money_account_active_name;
DROP INDEX IF EXISTS ux_money_account_default_expense;
DROP INDEX IF EXISTS ix_account_movement_account_entry;
DROP TRIGGER IF EXISTS money_account_set_updated_at;

DROP TABLE IF EXISTS account_movement;
DROP TABLE IF EXISTS money_account;

-- ---------------------------------------------------------------------
-- 6. 完整性自检：只剩"事实链接不能指向已删对象"
-- ---------------------------------------------------------------------
-- 只查"活跃链接指向已删标签"。
-- 注意：**活跃链接挂在已删流水上是允许的墓碑**（deleteEntry 只软删流水，
-- 不软删它的 entry_tag），导出/导入依赖这个状态，所以不能算违规。
CREATE VIEW integrity_violation AS
SELECT 'active_entry_tag_to_deleted_tag' AS violation,
       et.entry_id AS entry_id,
       'entry ' || et.entry_id || ' 的标签 ' || et.tag_id || ' 已被删除' AS detail
  FROM entry_tag et
  JOIN tag t ON t.id = et.tag_id
 WHERE et.deleted_at_ms IS NULL
   AND t.deleted_at_ms IS NOT NULL;
