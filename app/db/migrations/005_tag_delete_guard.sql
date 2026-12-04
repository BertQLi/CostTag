-- =====================================================================
-- 005: 空标签定义收紧 + 标签软删守卫 + 悬挂关系自检
-- =====================================================================
-- 背景（见 docs/audit-2026-10-29.md 的 H1）：
--   cleanupEmptyTags 过去只软删 tag，不处理仍指向它的活跃关系。
--   一个“下位”叶子标签或带时间段的标签会被当成空标签删掉，但
--   tag_edge / tag_time_scope 仍然是 active；导出包在导入时会被
--   tag_edge_guard / tag_time_scope_guard 拒绝，而 integrity_violation
--   当时查不出这种状态。
--
-- 本迁移做四件事：
--   1. 修复旧版本留下的悬挂关系（软删它们）；
--   2. 数据库层拒绝“仍有活跃关系”的标签软删（触发器兜底）；
--   3. 重建 integrity_violation，补上 dangling 检查；
--   4. 不改表结构，不改导出格式。
--
-- “空标签”的新定义（与 src/db/repository/tags.ts 的 IS_EMPTY_SQL /
-- emptyTagIds 保持一致）：
--   没有活跃 entry_tag，且不参与任何活跃 tag_edge（上位或下位）、
--   tag_equivalence、tag_time_scope。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 修复旧版本留下的悬挂关系
-- ---------------------------------------------------------------------
-- 旧版 cleanupEmptyTags 会软删“仍是下位”的叶子标签或“只有时间段”的标签，
-- 但把 tag_edge / tag_time_scope 留成 active。这些关系已经指向已删标签，
-- 语义上失效；升级时统一软删，避免用户升级后仍然导出无法恢复的包。
-- 用 max(created_at_ms, now) 防止时钟回拨触发 deleted_at_ms >= created_at_ms。
UPDATE tag_edge
   SET deleted_at_ms = max(created_at_ms, CAST(unixepoch('subsec') * 1000 AS INTEGER))
 WHERE deleted_at_ms IS NULL
   AND (parent_tag_id IN (SELECT id FROM tag WHERE deleted_at_ms IS NOT NULL)
        OR child_tag_id IN (SELECT id FROM tag WHERE deleted_at_ms IS NOT NULL));

UPDATE tag_equivalence
   SET deleted_at_ms = max(created_at_ms, CAST(unixepoch('subsec') * 1000 AS INTEGER))
 WHERE deleted_at_ms IS NULL
   AND (a_tag_id IN (SELECT id FROM tag WHERE deleted_at_ms IS NOT NULL)
        OR b_tag_id IN (SELECT id FROM tag WHERE deleted_at_ms IS NOT NULL));

UPDATE tag_time_scope
   SET deleted_at_ms = max(created_at_ms, CAST(unixepoch('subsec') * 1000 AS INTEGER))
 WHERE deleted_at_ms IS NULL
   AND tag_id IN (SELECT id FROM tag WHERE deleted_at_ms IS NOT NULL);

UPDATE entry_tag
   SET deleted_at_ms = max(created_at_ms, CAST(unixepoch('subsec') * 1000 AS INTEGER))
 WHERE deleted_at_ms IS NULL
   AND tag_id IN (SELECT id FROM tag WHERE deleted_at_ms IS NOT NULL);

-- ---------------------------------------------------------------------
-- 2. 软删守卫：标签只要还有活跃关系，就不允许写 deleted_at_ms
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
     ) OR EXISTS (
        SELECT 1 FROM tag_time_scope s
         WHERE s.deleted_at_ms IS NULL AND s.tag_id = NEW.id
     );
END;

-- ---------------------------------------------------------------------
-- 3. 完整性自检：原有检查 + dangling 检查
-- ---------------------------------------------------------------------
DROP VIEW integrity_violation;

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
-- 活跃时间段指向已删标签
SELECT 'active_time_scope_to_deleted_tag',
       s.id,
       'scope ' || s.tag_id || ' [' || s.start_date || ',' || s.end_date
       || ') 指向已删标签' AS detail
  FROM tag_time_scope s
  JOIN tag t ON t.id = s.tag_id
 WHERE s.deleted_at_ms IS NULL
   AND t.deleted_at_ms IS NOT NULL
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
