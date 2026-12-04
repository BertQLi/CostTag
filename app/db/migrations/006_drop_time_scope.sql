-- =====================================================================
-- 006: 删除 tag_time_scope；去掉 tag_closure.depth
-- =====================================================================
-- 依据 2026-10-31 的数据层审查（真实账本 212 笔 / 2 个月）：
--
--   * tag_time_scope **从未产生过数据**（0 行），界面入口早已移除，但它是
--     entry_effective_tag 视图里的一个 CTE、2 个守卫触发器、1 个索引 ——
--     每次查询都要跑一个永远返回空的子查询。功能不是"暂缓"，是"没有需求"。
--
--   * tag_closure.depth 在混合图（上下位 + 等价双向）里没有意义：等价边对称，
--     "最短深度"退化成 0/1，002 自己也写明"生产查询不依赖"。留一个没有含义的
--     列只会诱人误用（例如用它做层级渲染，遇到等价边就会得出荒谬结果）。
--
-- 本迁移不改导出格式版本：旧包里若含 tag_time_scope 行，导入时会被忽略
-- （见 export-service.ts 的 REMOVED_TABLES）。
-- =====================================================================

DROP VIEW entry_effective_tag;
DROP VIEW integrity_violation;

DROP TRIGGER tag_guard_soft_delete;
DROP TRIGGER tag_time_scope_guard_insert;
DROP TRIGGER tag_time_scope_guard_update;

DROP TABLE tag_time_scope;

-- ---------------------------------------------------------------------
-- 1. closure：只保留可达对
-- ---------------------------------------------------------------------
DROP TRIGGER tag_edge_refresh_closure_insert;
DROP TRIGGER tag_edge_refresh_closure_update;
DROP TRIGGER tag_edge_refresh_closure_delete;
DROP TRIGGER tag_refresh_closure_insert;
DROP TRIGGER tag_refresh_closure_delete;
DROP TRIGGER tag_refresh_closure_soft_delete;
DROP TRIGGER tag_equivalence_refresh_closure_insert;
DROP TRIGGER tag_equivalence_refresh_closure_update;
DROP TRIGGER tag_equivalence_refresh_closure_delete;

DROP TABLE tag_closure;

CREATE TABLE tag_closure (
    ancestor_tag_id   INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    descendant_tag_id INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    PRIMARY KEY (ancestor_tag_id, descendant_tag_id)
) STRICT;

CREATE INDEX ix_tag_closure_descendant
    ON tag_closure(descendant_tag_id, ancestor_tag_id);

-- 六个刷新触发器：同体，事件不同（SQLite 没有语句级触发器）
CREATE TRIGGER tag_edge_refresh_closure_insert
AFTER INSERT ON tag_edge FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

CREATE TRIGGER tag_edge_refresh_closure_update
AFTER UPDATE ON tag_edge FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

CREATE TRIGGER tag_edge_refresh_closure_delete
AFTER DELETE ON tag_edge FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

CREATE TRIGGER tag_refresh_closure_insert
AFTER INSERT ON tag FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

CREATE TRIGGER tag_refresh_closure_delete
AFTER DELETE ON tag FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

CREATE TRIGGER tag_refresh_closure_soft_delete
AFTER UPDATE OF deleted_at_ms ON tag FOR EACH ROW
WHEN NEW.deleted_at_ms IS NOT OLD.deleted_at_ms
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

-- 三个等价边触发器：同体，事件不同
CREATE TRIGGER tag_equivalence_refresh_closure_insert
AFTER INSERT ON tag_equivalence FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

CREATE TRIGGER tag_equivalence_refresh_closure_update
AFTER UPDATE ON tag_equivalence FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

CREATE TRIGGER tag_equivalence_refresh_closure_delete
AFTER DELETE ON tag_equivalence FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
    SELECT ancestor_tag_id, descendant_tag_id
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
              JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
        )
        SELECT ancestor_tag_id, descendant_tag_id FROM paths
      );
END;

-- 建完表后先算一遍，避免新库在第一次写入前 closure 是空的
INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id)
SELECT ancestor_tag_id, descendant_tag_id
  FROM (
    WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
        SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
        UNION
        SELECT p.ancestor_tag_id, e.to_tag_id
          FROM paths p
          JOIN (
              SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                FROM tag_edge WHERE deleted_at_ms IS NULL
              UNION ALL
              SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              UNION ALL
              SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
          ) e ON e.from_tag_id = p.descendant_tag_id
          JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
    )
    SELECT ancestor_tag_id, descendant_tag_id FROM paths
  );

-- ---------------------------------------------------------------------
-- 2. 软删守卫（去掉时间段那一项）
-- ---------------------------------------------------------------------
CREATE TRIGGER tag_guard_soft_delete
BEFORE UPDATE OF deleted_at_ms ON tag
FOR EACH ROW
WHEN NEW.deleted_at_ms IS NOT NULL AND OLD.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'tag with active relations cannot be deleted')
     WHERE EXISTS (
        SELECT 1 FROM entry_tag et
         WHERE et.tag_id = NEW.id AND et.deleted_at_ms IS NULL
     ) OR EXISTS (
        SELECT 1 FROM tag_edge e
         WHERE e.deleted_at_ms IS NULL
           AND (e.parent_tag_id = NEW.id OR e.child_tag_id = NEW.id)
     ) OR EXISTS (
        SELECT 1 FROM tag_equivalence q
         WHERE q.deleted_at_ms IS NULL
           AND (q.a_tag_id = NEW.id OR q.b_tag_id = NEW.id)
     );
END;

-- ---------------------------------------------------------------------
-- 3. 生效标签视图（去掉 temporal_tag）
-- ---------------------------------------------------------------------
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
semantic_with_reach AS (
    SELECT b.entry_id AS entry_id, c.ancestor_tag_id AS tag_id
      FROM explicit_tag b
      JOIN tag_closure c ON c.descendant_tag_id = b.tag_id
)
SELECT entry_id, tag_id FROM explicit_tag
UNION
SELECT entry_id, tag_id FROM semantic_with_reach;

-- ---------------------------------------------------------------------
-- 4. 完整性自检（去掉 active_time_scope_to_deleted_tag）
-- ---------------------------------------------------------------------
CREATE VIEW integrity_violation AS
WITH RECURSIVE
  hreach(ancestor_tag_id, descendant_tag_id) AS (
      SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
      UNION
      SELECT p.ancestor_tag_id, e.child_tag_id
        FROM hreach p
        JOIN tag_edge e
          ON e.parent_tag_id = p.descendant_tag_id
         AND e.deleted_at_ms IS NULL
        JOIN tag child ON child.id = e.child_tag_id AND child.deleted_at_ms IS NULL
  ),
  reach(ancestor_tag_id, descendant_tag_id) AS (
      SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
      UNION
      SELECT p.ancestor_tag_id, e.to_tag_id
        FROM reach p
        JOIN (
            SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
              FROM tag_edge WHERE deleted_at_ms IS NULL
            UNION ALL
            SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
            UNION ALL
            SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
        ) e ON e.from_tag_id = p.descendant_tag_id
        JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
  ),
  eqwalk(start_tag_id, tag_id) AS (
      SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
      UNION
      SELECT w.start_tag_id, e.b_tag_id
        FROM eqwalk w
        JOIN (
            SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
            UNION ALL
            SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
        ) e ON e.a_tag_id = w.tag_id
  )
SELECT 'closure_missing' AS violation,
       r.ancestor_tag_id AS entry_id,
       '可达对 ' || r.ancestor_tag_id || '->' || r.descendant_tag_id || ' 不在 tag_closure 里' AS detail
  FROM reach r
 WHERE NOT EXISTS (
        SELECT 1 FROM tag_closure c
         WHERE c.ancestor_tag_id = r.ancestor_tag_id
           AND c.descendant_tag_id = r.descendant_tag_id
 )
UNION ALL
SELECT 'closure_extra',
       c.ancestor_tag_id,
       'tag_closure 里的 ' || c.ancestor_tag_id || '->' || c.descendant_tag_id || ' 并不可达' AS detail
  FROM tag_closure c
 WHERE NOT EXISTS (
        SELECT 1 FROM reach r
         WHERE r.ancestor_tag_id = c.ancestor_tag_id
           AND r.descendant_tag_id = c.descendant_tag_id
 )
UNION ALL
SELECT 'equivalence_cycle',
       h.ancestor_tag_id,
       '同一等价类里存在上下位路径 ' || h.ancestor_tag_id || '=>' || h.descendant_tag_id AS detail
  FROM hreach h
  JOIN eqwalk w
    ON w.start_tag_id = h.ancestor_tag_id AND w.tag_id = h.descendant_tag_id
 WHERE h.ancestor_tag_id <> h.descendant_tag_id
UNION ALL
-- 活跃边指向已删标签：这是旧版 cleanupEmptyTags 会留下的状态
SELECT 'active_edge_to_deleted_tag',
       e.id,
       'edge ' || e.parent_tag_id || '->' || e.child_tag_id
       || ' 指向已删标签' AS detail
  FROM tag_edge e
  JOIN tag p ON p.id = e.parent_tag_id
  JOIN tag c ON c.id = e.child_tag_id
 WHERE e.deleted_at_ms IS NULL
   AND (p.deleted_at_ms IS NOT NULL OR c.deleted_at_ms IS NOT NULL)
UNION ALL
-- 活跃等价边指向已删标签
SELECT 'active_equivalence_to_deleted_tag',
       q.id,
       'equivalence ' || q.a_tag_id || '=' || q.b_tag_id
       || ' 指向已删标签' AS detail
  FROM tag_equivalence q
  JOIN tag a ON a.id = q.a_tag_id
  JOIN tag b ON b.id = q.b_tag_id
 WHERE q.deleted_at_ms IS NULL
   AND (a.deleted_at_ms IS NOT NULL OR b.deleted_at_ms IS NOT NULL)
UNION ALL
-- 活跃事实链接指向已删标签（指向已删流水是允许的墓碑，不在此列）
SELECT 'active_entry_tag_to_deleted_tag',
       et.entry_id,
       'entry ' || et.entry_id || ' 的标签 ' || et.tag_id
       || ' 已被删除' AS detail
  FROM entry_tag et
  JOIN tag t ON t.id = et.tag_id
 WHERE et.deleted_at_ms IS NULL
   AND t.deleted_at_ms IS NOT NULL
UNION ALL
SELECT 'transfer_leg_count' AS violation,
       e.id AS entry_id,
       'kind=' || e.entry_kind
       || ' legs=' || (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) AS detail
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) <> 2
UNION ALL
SELECT 'transfer_not_balanced', e.id,
       'sum=' || (SELECT COALESCE(sum(m.amount_minor), 0) FROM account_movement m WHERE m.entry_id = e.id) AS detail
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) = 2
   AND (SELECT COALESCE(sum(m.amount_minor), 0) FROM account_movement m WHERE m.entry_id = e.id) <> 0
UNION ALL
SELECT 'transfer_leg_sign', e.id, 'legs must be one positive and one negative' AS detail
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m
         WHERE m.entry_id = e.id AND m.amount_minor < 0) <> 1
UNION ALL
SELECT 'movement_count', e.id,
       'legs=' || (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) AS detail
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind IN ('expense', 'income')
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) > 1
UNION ALL
SELECT 'movement_amount_mismatch', e.id,
       'entry=' || e.amount_minor
       || ' movement=' || (SELECT m.amount_minor FROM account_movement m WHERE m.entry_id = e.id) AS detail
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind IN ('expense', 'income')
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) = 1
   AND (SELECT m.amount_minor FROM account_movement m WHERE m.entry_id = e.id) <> e.amount_minor;
