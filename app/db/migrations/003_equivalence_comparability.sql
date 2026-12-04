-- =====================================================================
-- 003: 等价关系不得与上下位关系冲突
-- =====================================================================
-- 002 只堵住了「等价类内部再加**直接**父子边」，留了两条按操作顺序逃逸的缝：
--   1. 先建边再加等价：addParent(A,B) 之后 linkEquivalent(A,B) 会被放行
--      （反过来先等价再建边会被 equivalent_tag_edge 拦住）——同一矛盾终态，看顺序。
--   2. 传递型：A→B→C 之后把 A 和 C 判等价，等价类里出现了一条上下位**路径**，
--      商图成环，中间的 B 与 A/C 互相可达，"查下位不带回上位"失效。
--
-- 现在把守卫补成一条完整规则：
--   两个标签只要在混合图（上下位 + 等价双向）里已经可比——一方是另一方的上位/下位——
--   就不允许再判为同等概念。检查用递归 CTE 直接算可达性，**不读 tag_closure**，
--   所以批量导入挂起闭包触发器时依然有效。
--
-- 另外给 integrity_violation 加一条 equivalence_cycle：用「同一等价类里存在上下位路径」
-- 判定商图成环，这样 migration 之前留下的历史脏数据也会被自检报出来（不自动清理）。
-- =====================================================================

DROP TRIGGER tag_equivalence_guard_insert;
DROP TRIGGER tag_equivalence_guard_update;

CREATE TRIGGER tag_equivalence_guard_insert
BEFORE INSERT ON tag_equivalence
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'a tag cannot be equivalent to itself')
     WHERE NEW.a_tag_id = NEW.b_tag_id;

    SELECT RAISE(ABORT, 'deleted tags cannot be equivalent')
     WHERE EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id IN (NEW.a_tag_id, NEW.b_tag_id)
           AND t.deleted_at_ms IS NOT NULL
     );

    -- 已经是同一个等价类（含传递）：不必再连
    SELECT RAISE(ABORT, 'these tags are already equivalent')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE eq(tag_id) AS (
                SELECT NEW.b_tag_id
                UNION
                SELECT CASE WHEN e.a_tag_id = eq.tag_id THEN e.b_tag_id ELSE e.a_tag_id END
                  FROM eq
                  JOIN tag_equivalence e
                    ON (e.a_tag_id = eq.tag_id OR e.b_tag_id = eq.tag_id)
                   AND e.deleted_at_ms IS NULL
                   AND e.id <> NEW.id
            )
            SELECT tag_id FROM eq
        )
        WHERE tag_id = NEW.a_tag_id
     );

    -- a 沿混合图能不能走到 b（a 是 b 的上位或同类）
    SELECT RAISE(ABORT, 'equivalent tags must not be comparable')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE down(tag_id) AS (
                SELECT NEW.a_tag_id
                UNION
                SELECT e.to_tag_id
                  FROM down d
                  JOIN (
                      SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                        FROM tag_edge WHERE deleted_at_ms IS NULL
                      UNION ALL
                      SELECT a_tag_id, b_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                      UNION ALL
                      SELECT b_tag_id, a_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                  ) e ON e.from_tag_id = d.tag_id
            )
            SELECT tag_id FROM down
        )
        WHERE tag_id = NEW.b_tag_id
     );

    -- 反向：b 是不是 a 的上位或同类
    SELECT RAISE(ABORT, 'equivalent tags must not be comparable')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE down(tag_id) AS (
                SELECT NEW.b_tag_id
                UNION
                SELECT e.to_tag_id
                  FROM down d
                  JOIN (
                      SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                        FROM tag_edge WHERE deleted_at_ms IS NULL
                      UNION ALL
                      SELECT a_tag_id, b_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                      UNION ALL
                      SELECT b_tag_id, a_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                  ) e ON e.from_tag_id = d.tag_id
            )
            SELECT tag_id FROM down
        )
        WHERE tag_id = NEW.a_tag_id
     );
END;

CREATE TRIGGER tag_equivalence_guard_update
BEFORE UPDATE ON tag_equivalence
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'a tag cannot be equivalent to itself')
     WHERE NEW.a_tag_id = NEW.b_tag_id;

    SELECT RAISE(ABORT, 'deleted tags cannot be equivalent')
     WHERE EXISTS (
        SELECT 1 FROM tag t
         WHERE t.id IN (NEW.a_tag_id, NEW.b_tag_id)
           AND t.deleted_at_ms IS NOT NULL
     );

    SELECT RAISE(ABORT, 'these tags are already equivalent')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE eq(tag_id) AS (
                SELECT NEW.b_tag_id
                UNION
                SELECT CASE WHEN e.a_tag_id = eq.tag_id THEN e.b_tag_id ELSE e.a_tag_id END
                  FROM eq
                  JOIN tag_equivalence e
                    ON (e.a_tag_id = eq.tag_id OR e.b_tag_id = eq.tag_id)
                   AND e.deleted_at_ms IS NULL
                   AND e.id <> NEW.id
            )
            SELECT tag_id FROM eq
        )
        WHERE tag_id = NEW.a_tag_id
     );

    SELECT RAISE(ABORT, 'equivalent tags must not be comparable')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE down(tag_id) AS (
                SELECT NEW.a_tag_id
                UNION
                SELECT e.to_tag_id
                  FROM down d
                  JOIN (
                      SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                        FROM tag_edge WHERE deleted_at_ms IS NULL
                      UNION ALL
                      SELECT a_tag_id, b_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                      UNION ALL
                      SELECT b_tag_id, a_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                  ) e ON e.from_tag_id = d.tag_id
            )
            SELECT tag_id FROM down
        )
        WHERE tag_id = NEW.b_tag_id
     );

    SELECT RAISE(ABORT, 'equivalent tags must not be comparable')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE down(tag_id) AS (
                SELECT NEW.b_tag_id
                UNION
                SELECT e.to_tag_id
                  FROM down d
                  JOIN (
                      SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                        FROM tag_edge WHERE deleted_at_ms IS NULL
                      UNION ALL
                      SELECT a_tag_id, b_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                      UNION ALL
                      SELECT b_tag_id, a_tag_id FROM tag_equivalence
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                  ) e ON e.from_tag_id = d.tag_id
            )
            SELECT tag_id FROM down
        )
        WHERE tag_id = NEW.a_tag_id
     );
END;

-- ---------------------------------------------------------------------
-- 自检：closure 一致性 + 等价类里不允许存在上下位路径（商图无环）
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
