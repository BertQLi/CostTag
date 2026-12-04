-- =====================================================================
-- 004: 负债账户（credit）
-- =====================================================================
-- 语义（见 docs/database-v1.md 与账户页）：
--   * 负债账户就是普通余额容器，只是余额天然是负数：
--       刷卡消费 = 普通支出关联负债账户（movement 为负）→ 欠款增加
--       还款     = 普通转账，从资产账户转入负债账户（movement 为正）→ 欠款减少
--     所以 entry_kind、转账守恒、双时间轴、消费统计一律不动。
--   * 两个方向都允许（消费为负、还款为正），不做"必须为负"的数据库硬约束：
--     余额是多条 movement 之和，SQLite 的触发器只拦插入，挡不住"删掉一笔旧消费"；
--     硬约束还会让含此类状态的导出包再也导不回来。
--   * account_type 的 CHECK 无法 ALTER，按 002 的做法重建表。
-- =====================================================================

-- account_balance 视图引用本表，先撤掉再重建
DROP VIEW account_balance;
DROP TRIGGER money_account_set_updated_at;

CREATE TABLE money_account_new (
    id                    INTEGER PRIMARY KEY,
    uid                   TEXT    NOT NULL UNIQUE,
    name                  TEXT    NOT NULL CHECK (trim(name) <> ''),
    search_key            TEXT    NOT NULL CHECK (trim(search_key) <> ''),
    account_type          TEXT    NOT NULL DEFAULT 'other'
                          CHECK (account_type IN ('cash', 'bank', 'stored_value', 'credit', 'other')),
    is_default_expense    INTEGER NOT NULL DEFAULT 0 CHECK (is_default_expense IN (0, 1)),
    -- 开户余额只是余额基准，不生成收入流水；负债账户可以填负数（开始记账时已欠 X）
    opening_balance_minor INTEGER NOT NULL DEFAULT 0,
    currency_code         TEXT    NOT NULL DEFAULT 'CNY'
                          CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
    created_at_ms         INTEGER NOT NULL,
    updated_at_ms         INTEGER NOT NULL,
    deleted_at_ms         INTEGER,
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

INSERT INTO money_account_new(id, uid, name, search_key, account_type, is_default_expense,
                              opening_balance_minor, currency_code,
                              created_at_ms, updated_at_ms, deleted_at_ms)
SELECT id, uid, name, search_key, account_type, is_default_expense,
       opening_balance_minor, currency_code,
       created_at_ms, updated_at_ms, deleted_at_ms
  FROM money_account;

DROP TABLE money_account;
ALTER TABLE money_account_new RENAME TO money_account;

CREATE UNIQUE INDEX ux_money_account_active_name
    ON money_account(search_key) WHERE deleted_at_ms IS NULL;
CREATE UNIQUE INDEX ux_money_account_default_expense
    ON money_account(is_default_expense)
    WHERE is_default_expense = 1 AND deleted_at_ms IS NULL;

CREATE TRIGGER money_account_set_updated_at
AFTER UPDATE ON money_account FOR EACH ROW
BEGIN
    UPDATE money_account
       SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
     WHERE id = NEW.id;
END;

CREATE VIEW account_balance AS
SELECT a.id AS account_id,
       a.opening_balance_minor
       + COALESCE(sum(m.amount_minor) FILTER (WHERE e.id IS NOT NULL), 0)
         AS balance_minor
  FROM money_account a
  LEFT JOIN account_movement m ON m.account_id = a.id
  LEFT JOIN ledger_entry e ON e.id = m.entry_id AND e.deleted_at_ms IS NULL
 WHERE a.deleted_at_ms IS NULL
 GROUP BY a.id, a.opening_balance_minor;
