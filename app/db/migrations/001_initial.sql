-- =====================================================================
-- Cost & Tag — SQLite schema V1
-- =====================================================================
-- 语义等价于 backend/db/schema.sql (PostgreSQL V2)。
-- 语义规范见 docs/database-v1.md；本文件只是它的 SQLite 实现。
--
-- 类型约定（全表 STRICT）：
--   * 时间点 = INTEGER，Unix epoch 毫秒（UTC）        列名后缀 _ms
--   * 日期   = TEXT，'YYYY-MM-DD'                     列名后缀 _date
--   * 区间   = 两列 [start, end)，半开                不模拟 PG 的 RANGE 类型
--   * 金额   = INTEGER，最小货币单位（分），有符号
--   * 布尔   = INTEGER 0/1
--
-- 身份约定：
--   * 物理身份 = INTEGER PRIMARY KEY（SQLite rowid 别名，JOIN 最快）
--   * 逻辑身份 = uid TEXT UNIQUE（导出/导入/未来同步用，与本地 rowid 无关）
--   * 只有存在自然键的表才不带 uid：entry_tag(entry,tag)、account_movement(entry,account)
--
-- 相比 PostgreSQL 版**有意的**差异（详见 docs/database-v1.md 迁移章节）：
--   1. 去掉 ledger_book / book_id —— 单账本离线应用，多账本没有需求
--   2. 去掉 calendar_day —— 11 万行只为算周末，改为 TS 计算
--   3. tag.search_key 加唯一索引 —— PG 只靠应用层加锁，这里提升为真实约束
--   4. 转账守恒无法用 SQLite 延迟约束触发器表达 —— 见 integrity_violation 视图
--   5. tag_time_scope 用日期区间而非 TSTZRANGE，命中判定基于 local_date
--   6. 时区名合法性、local_date 与 occurred_at 的一致性改为 TS 不变量
-- =====================================================================

-- ---------------------------------------------------------------------
-- 元信息
-- ---------------------------------------------------------------------
CREATE TABLE meta (
    key             TEXT PRIMARY KEY,
    value           TEXT NOT NULL
) STRICT;

-- ---------------------------------------------------------------------
-- 事实层
-- ---------------------------------------------------------------------
CREATE TABLE ledger_entry (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,

    entry_kind      TEXT    NOT NULL DEFAULT 'expense'
                    CHECK (entry_kind IN ('expense', 'income', 'transfer')),
    amount_minor    INTEGER NOT NULL CHECK (amount_minor <> 0),

    -- 时间轴 A：现金何时实际发生变化
    occurred_at_ms  INTEGER NOT NULL,
    timezone_name   TEXT    NOT NULL CHECK (trim(timezone_name) <> ''),
    -- 由 occurred_at_ms + timezone_name 在写入时算出并冻结，永不重算
    local_date      TEXT    NOT NULL
                    CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),

    -- 时间轴 B：消费客观归属于何时。NULL = 未知/不适用，绝不回退成交易日
    effective_start_date TEXT
                    CHECK (effective_start_date IS NULL
                           OR effective_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    effective_end_date   TEXT
                    CHECK (effective_end_date IS NULL
                           OR effective_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),

    currency_code   TEXT    NOT NULL DEFAULT 'CNY'
                    CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
    note            TEXT,

    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,

    CHECK (
        (entry_kind = 'expense' AND amount_minor < 0)
        OR (entry_kind IN ('income', 'transfer') AND amount_minor > 0)
    ),
    -- 区间的三态：两列要么都有要么都没有（PG 用 DATERANGE 的类型系统做到这点）
    CHECK ((effective_start_date IS NULL) = (effective_end_date IS NULL)),
    -- 半开区间非空
    CHECK (effective_end_date IS NULL OR effective_end_date > effective_start_date),
    -- 转账没有归属期
    CHECK (entry_kind <> 'transfer' OR effective_start_date IS NULL),
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

-- 余额容器：现金、银行卡、校园卡、储值钱包。标签回答"这是什么"，账户回答"钱在哪里"
CREATE TABLE money_account (
    id                    INTEGER PRIMARY KEY,
    uid                   TEXT    NOT NULL UNIQUE,
    name                  TEXT    NOT NULL CHECK (trim(name) <> ''),
    search_key            TEXT    NOT NULL CHECK (trim(search_key) <> ''),
    account_type          TEXT    NOT NULL DEFAULT 'other'
                          CHECK (account_type IN ('cash', 'bank', 'stored_value', 'other')),
    is_default_expense    INTEGER NOT NULL DEFAULT 0 CHECK (is_default_expense IN (0, 1)),
    -- 开户余额只是余额基准，不生成收入流水
    opening_balance_minor INTEGER NOT NULL DEFAULT 0,
    currency_code         TEXT    NOT NULL DEFAULT 'CNY'
                          CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
    created_at_ms         INTEGER NOT NULL,
    updated_at_ms         INTEGER NOT NULL,
    deleted_at_ms         INTEGER,
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

-- 账户变动。普通收支最多一条；转账恰好两条且合计为零（后者由 integrity_violation 兜底）
CREATE TABLE account_movement (
    entry_id        INTEGER NOT NULL REFERENCES ledger_entry(id) ON DELETE RESTRICT,
    account_id      INTEGER NOT NULL REFERENCES money_account(id) ON DELETE RESTRICT,
    amount_minor    INTEGER NOT NULL CHECK (amount_minor <> 0),
    created_at_ms   INTEGER NOT NULL,
    PRIMARY KEY (entry_id, account_id)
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

-- 原始事实链接：raw_text 永远保留录入时的文字
CREATE TABLE entry_tag (
    entry_id        INTEGER NOT NULL REFERENCES ledger_entry(id) ON DELETE RESTRICT,
    tag_id          INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    raw_text        TEXT    NOT NULL CHECK (trim(raw_text) <> ''),
    created_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,
    PRIMARY KEY (entry_id, tag_id),
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

-- ---------------------------------------------------------------------
-- 语义层
-- ---------------------------------------------------------------------
-- 严格 DAG。成环检查由 tag_edge_guard 触发器在**同一条语句内**完成，
-- 因此不需要 PG 那样的 advisory lock：检查与插入不可能被异步操作插入。
CREATE TABLE tag_edge (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,
    parent_tag_id   INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    child_tag_id    INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    created_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,
    CHECK (parent_tag_id <> child_tag_id),
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

-- 别名只允许一跳
CREATE TABLE tag_alias (
    id               INTEGER PRIMARY KEY,
    uid              TEXT    NOT NULL UNIQUE,
    alias_tag_id     INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    canonical_tag_id INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    created_at_ms    INTEGER NOT NULL,
    deleted_at_ms    INTEGER,
    CHECK (alias_tag_id <> canonical_tag_id),
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

-- 同一标签的时间段允许多段，但不能重叠（触发器保证，替代 PG 的 EXCLUDE USING gist）
CREATE TABLE tag_time_scope (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,
    tag_id          INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    start_date      TEXT    NOT NULL
                    CHECK (start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    end_date        TEXT    NOT NULL
                    CHECK (end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    created_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,
    CHECK (end_date > start_date),
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

-- ---------------------------------------------------------------------
-- 计算层（可清空重建，不参与导出）
-- ---------------------------------------------------------------------
CREATE TABLE tag_closure (
    ancestor_tag_id   INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    descendant_tag_id INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    depth             INTEGER NOT NULL CHECK (depth >= 0),
    PRIMARY KEY (ancestor_tag_id, descendant_tag_id),
    CHECK (
        (ancestor_tag_id = descendant_tag_id AND depth = 0)
        OR (ancestor_tag_id <> descendant_tag_id AND depth > 0)
    )
) STRICT;

-- ---------------------------------------------------------------------
-- 索引
-- ---------------------------------------------------------------------
CREATE UNIQUE INDEX ux_money_account_active_name
    ON money_account(search_key) WHERE deleted_at_ms IS NULL;

-- 部分唯一索引落在布尔列上：索引内该列恒为 1，于是"最多一行"
CREATE UNIQUE INDEX ux_money_account_default_expense
    ON money_account(is_default_expense)
    WHERE is_default_expense = 1 AND deleted_at_ms IS NULL;

-- PG 只有普通索引 + 应用层加锁；这里提升为真实的唯一约束
CREATE UNIQUE INDEX ux_tag_active_search_key
    ON tag(search_key) WHERE deleted_at_ms IS NULL;

CREATE UNIQUE INDEX ux_tag_edge_active
    ON tag_edge(parent_tag_id, child_tag_id) WHERE deleted_at_ms IS NULL;

CREATE UNIQUE INDEX ux_tag_alias_active
    ON tag_alias(alias_tag_id) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_ledger_entry_occurred
    ON ledger_entry(occurred_at_ms DESC) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_ledger_entry_local_date
    ON ledger_entry(local_date DESC) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_ledger_entry_effective
    ON ledger_entry(effective_start_date, effective_end_date)
    WHERE effective_start_date IS NOT NULL AND deleted_at_ms IS NULL;

CREATE INDEX ix_account_movement_account_entry
    ON account_movement(account_id, entry_id);

CREATE INDEX ix_entry_tag_tag_entry
    ON entry_tag(tag_id, entry_id) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_tag_edge_child
    ON tag_edge(child_tag_id, parent_tag_id) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_tag_alias_canonical
    ON tag_alias(canonical_tag_id, alias_tag_id) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_tag_time_scope_tag
    ON tag_time_scope(tag_id, start_date, end_date) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_tag_closure_descendant
    ON tag_closure(descendant_tag_id, ancestor_tag_id);

-- ---------------------------------------------------------------------
-- updated_at 维护
-- ---------------------------------------------------------------------
CREATE TRIGGER ledger_entry_set_updated_at
AFTER UPDATE ON ledger_entry FOR EACH ROW
BEGIN
    UPDATE ledger_entry
       SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
     WHERE id = NEW.id;
END;

CREATE TRIGGER money_account_set_updated_at
AFTER UPDATE ON money_account FOR EACH ROW
BEGIN
    UPDATE money_account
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

-- ---------------------------------------------------------------------
-- 语义守卫
-- 这些在 PG 里是 plpgsql 触发器，在 SQLite 里同样能留在数据库层。
-- 关键：检查与写入在同一条语句内完成，因此不需要 advisory lock。
-- ---------------------------------------------------------------------

-- DAG：自环、已删标签、别名标签、成环
CREATE TRIGGER tag_edge_guard_insert
BEFORE INSERT ON tag_edge
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'tag edge cannot point to itself')
     WHERE NEW.parent_tag_id = NEW.child_tag_id;

    SELECT RAISE(ABORT, 'deleted tags cannot participate in active edges')
     WHERE EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id IN (NEW.parent_tag_id, NEW.child_tag_id)
           AND t.deleted_at_ms IS NOT NULL
     );

    SELECT RAISE(ABORT, 'alias tags cannot participate in active edges')
     WHERE EXISTS (
        SELECT 1 FROM tag_alias a
         WHERE a.deleted_at_ms IS NULL
           AND a.alias_tag_id IN (NEW.parent_tag_id, NEW.child_tag_id)
     );

    -- 从 child 出发能否走回 parent
    SELECT RAISE(ABORT, 'tag edge would create a cycle')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE descendants(tag_id) AS (
                SELECT NEW.child_tag_id
                UNION
                SELECT e.child_tag_id
                  FROM descendants d
                  JOIN tag_edge e
                    ON e.parent_tag_id = d.tag_id
                   AND e.deleted_at_ms IS NULL
                   AND e.id <> NEW.id
            )
            SELECT tag_id FROM descendants
        )
        WHERE tag_id = NEW.parent_tag_id
     );
END;

CREATE TRIGGER tag_edge_guard_update
BEFORE UPDATE ON tag_edge
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'tag edge cannot point to itself')
     WHERE NEW.parent_tag_id = NEW.child_tag_id;

    SELECT RAISE(ABORT, 'deleted tags cannot participate in active edges')
     WHERE EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id IN (NEW.parent_tag_id, NEW.child_tag_id)
           AND t.deleted_at_ms IS NOT NULL
     );

    SELECT RAISE(ABORT, 'alias tags cannot participate in active edges')
     WHERE EXISTS (
        SELECT 1 FROM tag_alias a
         WHERE a.deleted_at_ms IS NULL
           AND a.alias_tag_id IN (NEW.parent_tag_id, NEW.child_tag_id)
     );

    SELECT RAISE(ABORT, 'tag edge would create a cycle')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE descendants(tag_id) AS (
                SELECT NEW.child_tag_id
                UNION
                SELECT e.child_tag_id
                  FROM descendants d
                  JOIN tag_edge e
                    ON e.parent_tag_id = d.tag_id
                   AND e.deleted_at_ms IS NULL
                   AND e.id <> NEW.id
            )
            SELECT tag_id FROM descendants
        )
        WHERE tag_id = NEW.parent_tag_id
     );
END;

-- 别名：自指、已删标签、链式别名、别名不能同时持有边或时间段
CREATE TRIGGER tag_alias_guard_insert
BEFORE INSERT ON tag_alias
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'tag cannot alias itself')
     WHERE NEW.alias_tag_id = NEW.canonical_tag_id;

    SELECT RAISE(ABORT, 'deleted tags cannot participate in active aliases')
     WHERE EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id IN (NEW.alias_tag_id, NEW.canonical_tag_id)
           AND t.deleted_at_ms IS NOT NULL
     );

    SELECT RAISE(ABORT, 'alias chains are not allowed')
     WHERE EXISTS (
        SELECT 1 FROM tag_alias a
         WHERE a.deleted_at_ms IS NULL
           AND a.id <> NEW.id
           AND (a.alias_tag_id = NEW.canonical_tag_id
                OR a.canonical_tag_id = NEW.alias_tag_id)
     );

    SELECT RAISE(ABORT, 'a tag with active edges cannot become an alias')
     WHERE EXISTS (
        SELECT 1 FROM tag_edge e
         WHERE e.deleted_at_ms IS NULL
           AND NEW.alias_tag_id IN (e.parent_tag_id, e.child_tag_id)
     );

    SELECT RAISE(ABORT, 'a tag with active time scopes cannot become an alias')
     WHERE EXISTS (
        SELECT 1 FROM tag_time_scope s
         WHERE s.deleted_at_ms IS NULL AND s.tag_id = NEW.alias_tag_id
     );
END;

CREATE TRIGGER tag_alias_guard_update
BEFORE UPDATE ON tag_alias
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'tag cannot alias itself')
     WHERE NEW.alias_tag_id = NEW.canonical_tag_id;

    SELECT RAISE(ABORT, 'deleted tags cannot participate in active aliases')
     WHERE EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id IN (NEW.alias_tag_id, NEW.canonical_tag_id)
           AND t.deleted_at_ms IS NOT NULL
     );

    SELECT RAISE(ABORT, 'alias chains are not allowed')
     WHERE EXISTS (
        SELECT 1 FROM tag_alias a
         WHERE a.deleted_at_ms IS NULL
           AND a.id <> NEW.id
           AND (a.alias_tag_id = NEW.canonical_tag_id
                OR a.canonical_tag_id = NEW.alias_tag_id)
     );

    SELECT RAISE(ABORT, 'a tag with active edges cannot become an alias')
     WHERE EXISTS (
        SELECT 1 FROM tag_edge e
         WHERE e.deleted_at_ms IS NULL
           AND NEW.alias_tag_id IN (e.parent_tag_id, e.child_tag_id)
     );

    SELECT RAISE(ABORT, 'a tag with active time scopes cannot become an alias')
     WHERE EXISTS (
        SELECT 1 FROM tag_time_scope s
         WHERE s.deleted_at_ms IS NULL AND s.tag_id = NEW.alias_tag_id
     );
END;

-- 事实链接：已删的流水或标签不能接收有效链接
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

-- 时间段：已删标签、别名标签、同标签区间重叠（替代 EXCLUDE USING gist）
CREATE TRIGGER tag_time_scope_guard_insert
BEFORE INSERT ON tag_time_scope
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'deleted tags cannot receive active time scopes')
     WHERE EXISTS (
        SELECT 1 FROM tag t WHERE t.id = NEW.tag_id AND t.deleted_at_ms IS NOT NULL
     );

    SELECT RAISE(ABORT, 'alias tags cannot receive active time scopes')
     WHERE EXISTS (
        SELECT 1 FROM tag_alias a
         WHERE a.deleted_at_ms IS NULL AND a.alias_tag_id = NEW.tag_id
     );

    SELECT RAISE(ABORT, 'tag time scopes must not overlap for the same tag')
     WHERE EXISTS (
        SELECT 1 FROM tag_time_scope s
         WHERE s.tag_id = NEW.tag_id
           AND s.deleted_at_ms IS NULL
           AND s.id <> NEW.id
           AND s.start_date < NEW.end_date
           AND s.end_date > NEW.start_date
     );
END;

CREATE TRIGGER tag_time_scope_guard_update
BEFORE UPDATE ON tag_time_scope
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'deleted tags cannot receive active time scopes')
     WHERE EXISTS (
        SELECT 1 FROM tag t WHERE t.id = NEW.tag_id AND t.deleted_at_ms IS NOT NULL
     );

    SELECT RAISE(ABORT, 'alias tags cannot receive active time scopes')
     WHERE EXISTS (
        SELECT 1 FROM tag_alias a
         WHERE a.deleted_at_ms IS NULL AND a.alias_tag_id = NEW.tag_id
     );

    SELECT RAISE(ABORT, 'tag time scopes must not overlap for the same tag')
     WHERE EXISTS (
        SELECT 1 FROM tag_time_scope s
         WHERE s.tag_id = NEW.tag_id
           AND s.deleted_at_ms IS NULL
           AND s.id <> NEW.id
           AND s.start_date < NEW.end_date
           AND s.end_date > NEW.start_date
     );
END;

-- ---------------------------------------------------------------------
-- closure 维护（缓存，可随时全量重建）
-- 注意：触发器体内不允许 `WITH ... INSERT`，因此递归 CTE 必须写成 FROM 子查询。
-- 代价是每次边变化都全量重建：正确优先，个人账本规模下可接受。
-- 批量导入时可临时 DROP 这些触发器，导入后重建一次。
-- ---------------------------------------------------------------------
CREATE TRIGGER tag_edge_refresh_closure_insert
AFTER INSERT ON tag_edge FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id, min(depth) FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id, depth) AS (
            SELECT t.id, t.id, 0 FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION ALL
            SELECT p.ancestor_tag_id, e.child_tag_id, p.depth + 1
              FROM paths p
              JOIN tag_edge e
                ON e.parent_tag_id = p.descendant_tag_id
               AND e.deleted_at_ms IS NULL
              JOIN tag child
                ON child.id = e.child_tag_id
               AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id, depth FROM paths
    )
    GROUP BY ancestor_tag_id, descendant_tag_id;
END;

CREATE TRIGGER tag_edge_refresh_closure_update
AFTER UPDATE ON tag_edge FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id, min(depth) FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id, depth) AS (
            SELECT t.id, t.id, 0 FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION ALL
            SELECT p.ancestor_tag_id, e.child_tag_id, p.depth + 1
              FROM paths p
              JOIN tag_edge e
                ON e.parent_tag_id = p.descendant_tag_id
               AND e.deleted_at_ms IS NULL
              JOIN tag child
                ON child.id = e.child_tag_id
               AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id, depth FROM paths
    )
    GROUP BY ancestor_tag_id, descendant_tag_id;
END;

CREATE TRIGGER tag_edge_refresh_closure_delete
AFTER DELETE ON tag_edge FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id, min(depth) FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id, depth) AS (
            SELECT t.id, t.id, 0 FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION ALL
            SELECT p.ancestor_tag_id, e.child_tag_id, p.depth + 1
              FROM paths p
              JOIN tag_edge e
                ON e.parent_tag_id = p.descendant_tag_id
               AND e.deleted_at_ms IS NULL
              JOIN tag child
                ON child.id = e.child_tag_id
               AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id, depth FROM paths
    )
    GROUP BY ancestor_tag_id, descendant_tag_id;
END;

CREATE TRIGGER tag_refresh_closure_insert
AFTER INSERT ON tag FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id, min(depth) FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id, depth) AS (
            SELECT t.id, t.id, 0 FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION ALL
            SELECT p.ancestor_tag_id, e.child_tag_id, p.depth + 1
              FROM paths p
              JOIN tag_edge e
                ON e.parent_tag_id = p.descendant_tag_id
               AND e.deleted_at_ms IS NULL
              JOIN tag child
                ON child.id = e.child_tag_id
               AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id, depth FROM paths
    )
    GROUP BY ancestor_tag_id, descendant_tag_id;
END;

CREATE TRIGGER tag_refresh_closure_delete
AFTER DELETE ON tag FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id, min(depth) FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id, depth) AS (
            SELECT t.id, t.id, 0 FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION ALL
            SELECT p.ancestor_tag_id, e.child_tag_id, p.depth + 1
              FROM paths p
              JOIN tag_edge e
                ON e.parent_tag_id = p.descendant_tag_id
               AND e.deleted_at_ms IS NULL
              JOIN tag child
                ON child.id = e.child_tag_id
               AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id, depth FROM paths
    )
    GROUP BY ancestor_tag_id, descendant_tag_id;
END;

CREATE TRIGGER tag_refresh_closure_soft_delete
AFTER UPDATE OF deleted_at_ms ON tag FOR EACH ROW
WHEN NEW.deleted_at_ms IS NOT OLD.deleted_at_ms
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id, min(depth) FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id, depth) AS (
            SELECT t.id, t.id, 0 FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION ALL
            SELECT p.ancestor_tag_id, e.child_tag_id, p.depth + 1
              FROM paths p
              JOIN tag_edge e
                ON e.parent_tag_id = p.descendant_tag_id
               AND e.deleted_at_ms IS NULL
              JOIN tag child
                ON child.id = e.child_tag_id
               AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id, depth FROM paths
    )
    GROUP BY ancestor_tag_id, descendant_tag_id;
END;

-- ---------------------------------------------------------------------
-- 视图
-- ---------------------------------------------------------------------
-- Effective Tag = 显式原始 Tag
--               ∪ Alias 的 canonical Tag
--               ∪ 上述 canonical 的 ancestors
--               ∪ 命中时间段的 Tag
--               ∪ 时间 Tag 的 ancestors
-- 日期维度（年/月/季/ISO 周/周末）刻意不在这里，由 TS 的 QueryService 计算。
CREATE VIEW entry_effective_tag AS
WITH explicit_tag AS (
    SELECT et.entry_id AS entry_id, et.tag_id AS tag_id
      FROM ledger_entry e
      JOIN entry_tag et
        ON et.entry_id = e.id
       AND et.deleted_at_ms IS NULL
      JOIN tag t
        ON t.id = et.tag_id
       AND t.deleted_at_ms IS NULL
     WHERE e.deleted_at_ms IS NULL
),
resolved_explicit AS (
    SELECT x.entry_id AS entry_id,
           COALESCE(a.canonical_tag_id, x.tag_id) AS tag_id
      FROM explicit_tag x
      LEFT JOIN tag_alias a
        ON a.alias_tag_id = x.tag_id
       AND a.deleted_at_ms IS NULL
),
temporal_tag AS (
    SELECT e.id AS entry_id, s.tag_id AS tag_id
      FROM ledger_entry e
      JOIN tag_time_scope s
        ON s.deleted_at_ms IS NULL
       AND e.local_date >= s.start_date
       AND e.local_date < s.end_date
      JOIN tag t
        ON t.id = s.tag_id
       AND t.deleted_at_ms IS NULL
     WHERE e.deleted_at_ms IS NULL
),
semantic_base AS (
    SELECT entry_id, tag_id FROM resolved_explicit
    UNION
    SELECT entry_id, tag_id FROM temporal_tag
),
semantic_with_ancestors AS (
    SELECT b.entry_id AS entry_id, c.ancestor_tag_id AS tag_id
      FROM semantic_base b
      JOIN tag_closure c ON c.descendant_tag_id = b.tag_id
)
SELECT entry_id, tag_id FROM explicit_tag
UNION
SELECT entry_id, tag_id FROM semantic_with_ancestors;

-- 账户余额：开户余额是基准，软删流水的变动自动退出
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

-- ---------------------------------------------------------------------
-- 完整性自检
-- ---------------------------------------------------------------------
-- SQLite 没有可延迟的约束触发器，无法在提交前校验"转账恰好两条腿、合计为零"。
-- 这条不变量改由领域层在事务内保证，并用这个视图兜底：
-- 测试、导入口、以及每次迁移之后都应该 `SELECT * FROM integrity_violation` 并断言为空。
CREATE VIEW integrity_violation AS
-- 转账必须恰好两条腿
SELECT 'transfer_leg_count' AS violation,
       e.id AS entry_id,
       'kind=' || e.entry_kind
       || ' legs=' || (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id)
       AS detail
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) <> 2

UNION ALL
-- 转账两条腿必须合计为零
SELECT 'transfer_not_balanced', e.id,
       'sum=' || (SELECT COALESCE(sum(m.amount_minor), 0) FROM account_movement m WHERE m.entry_id = e.id)
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) = 2
   AND (SELECT COALESCE(sum(m.amount_minor), 0) FROM account_movement m WHERE m.entry_id = e.id) <> 0

UNION ALL
-- 转账两条腿必须一正一负
SELECT 'transfer_leg_sign', e.id, 'legs must be one positive and one negative'
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m
         WHERE m.entry_id = e.id AND m.amount_minor < 0) <> 1

UNION ALL
-- 普通收支最多一条腿
SELECT 'movement_count', e.id,
       'legs=' || (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id)
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind IN ('expense', 'income')
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) > 1

UNION ALL
-- 普通收支的那条腿金额必须等于流水金额
SELECT 'movement_amount_mismatch', e.id,
       'entry=' || e.amount_minor
       || ' movement=' || (SELECT m.amount_minor FROM account_movement m WHERE m.entry_id = e.id)
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind IN ('expense', 'income')
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) = 1
   AND (SELECT m.amount_minor FROM account_movement m WHERE m.entry_id = e.id) <> e.amount_minor

UNION ALL
-- closure 缓存必须与标签图一致：未删标签必须有 depth 0 自反行
SELECT 'closure_missing_self', t.id, 'tag has no depth-0 self row'
  FROM tag t
 WHERE t.deleted_at_ms IS NULL
   AND NOT EXISTS (
        SELECT 1 FROM tag_closure c
         WHERE c.ancestor_tag_id = t.id
           AND c.descendant_tag_id = t.id
           AND c.depth = 0
   )

UNION ALL
-- closure 不能残留已删标签
SELECT 'closure_references_deleted_tag', c.ancestor_tag_id, 'deleted tag still in closure'
  FROM tag_closure c
  JOIN tag t ON t.id = c.ancestor_tag_id
 WHERE t.deleted_at_ms IS NOT NULL;
