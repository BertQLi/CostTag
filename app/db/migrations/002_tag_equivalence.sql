-- =====================================================================
-- 002: 同等概念 = 无向、可传递的等价边
-- =====================================================================
-- 目标见 docs/tag-model.md。本迁移只做四件事：
--   1. tag_alias（有向、一跳、星型）→ tag_equivalence（无向、可传递）
--   2. 上下位与等价并成一张混合图；closure 求混合可达性
--   3. 环检测改走混合图；同一等价类内部禁止再加父子边
--   4. integrity_violation 补强为「closure 必须等于混合图的传递闭包」
--
-- 关于 depth：混合图里有对称的等价边，"最短深度"不再是有意义的量，
-- 因此 depth 退化为 0（自身）/ 1（可达）。生产查询只用 (ancestor, descendant)，
-- 不依赖 depth；schema 的 CHECK 语义保持不变。
-- =====================================================================

-- 视图依赖 tag_alias，先撤掉
DROP VIEW entry_effective_tag;
DROP VIEW integrity_violation;

-- 引用了 tag_alias 的触发器必须先撤（tag_alias 自己身上的触发器随表一起消失）
DROP TRIGGER tag_edge_guard_insert;
DROP TRIGGER tag_edge_guard_update;
DROP TRIGGER tag_time_scope_guard_insert;
DROP TRIGGER tag_time_scope_guard_update;

-- closure 重建触发器要整批换掉
DROP TRIGGER tag_edge_refresh_closure_insert;
DROP TRIGGER tag_edge_refresh_closure_update;
DROP TRIGGER tag_edge_refresh_closure_delete;
DROP TRIGGER tag_refresh_closure_insert;
DROP TRIGGER tag_refresh_closure_delete;
DROP TRIGGER tag_refresh_closure_soft_delete;

-- ---------------------------------------------------------------------
-- 1. 等价边（a_tag_id < b_tag_id 归一化，无向）
-- ---------------------------------------------------------------------
CREATE TABLE tag_equivalence (
    id              INTEGER PRIMARY KEY,
    uid             TEXT    NOT NULL UNIQUE,
    a_tag_id        INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    b_tag_id        INTEGER NOT NULL REFERENCES tag(id) ON DELETE RESTRICT,
    created_at_ms   INTEGER NOT NULL,
    deleted_at_ms   INTEGER,
    CHECK (a_tag_id < b_tag_id),
    CHECK (deleted_at_ms IS NULL OR deleted_at_ms >= created_at_ms)
) STRICT;

INSERT INTO tag_equivalence(uid, a_tag_id, b_tag_id, created_at_ms, deleted_at_ms)
SELECT uid,
       min(alias_tag_id, canonical_tag_id),
       max(alias_tag_id, canonical_tag_id),
       created_at_ms,
       deleted_at_ms
  FROM tag_alias;

DROP TABLE tag_alias;

CREATE UNIQUE INDEX ux_tag_equivalence_active
    ON tag_equivalence(a_tag_id, b_tag_id) WHERE deleted_at_ms IS NULL;

CREATE INDEX ix_tag_equivalence_b
    ON tag_equivalence(b_tag_id, a_tag_id) WHERE deleted_at_ms IS NULL;

-- ---------------------------------------------------------------------
-- 2. 守卫
-- ---------------------------------------------------------------------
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
END;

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

    -- 同一等价类内部不允许再加父子边
    SELECT RAISE(ABORT, 'equivalent tags cannot have a parent-child edge')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE eq(tag_id) AS (
                SELECT NEW.child_tag_id
                UNION
                SELECT CASE WHEN e.a_tag_id = eq.tag_id THEN e.b_tag_id ELSE e.a_tag_id END
                  FROM eq
                  JOIN tag_equivalence e
                    ON (e.a_tag_id = eq.tag_id OR e.b_tag_id = eq.tag_id)
                   AND e.deleted_at_ms IS NULL
            )
            SELECT tag_id FROM eq
        )
        WHERE tag_id = NEW.parent_tag_id
     );

    -- 混合图（上下位 + 等价双向）里从 child 能否走回 parent
    SELECT RAISE(ABORT, 'tag edge would create a cycle')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE descendants(tag_id) AS (
                SELECT NEW.child_tag_id
                UNION
                SELECT e.to_tag_id
                  FROM descendants d
                  JOIN (
                      SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                        FROM tag_edge
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                      UNION ALL
                      SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                      UNION ALL
                      SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  ) e ON e.from_tag_id = d.tag_id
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

    -- 同一等价类内部不允许再加父子边
    SELECT RAISE(ABORT, 'equivalent tags cannot have a parent-child edge')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE eq(tag_id) AS (
                SELECT NEW.child_tag_id
                UNION
                SELECT CASE WHEN e.a_tag_id = eq.tag_id THEN e.b_tag_id ELSE e.a_tag_id END
                  FROM eq
                  JOIN tag_equivalence e
                    ON (e.a_tag_id = eq.tag_id OR e.b_tag_id = eq.tag_id)
                   AND e.deleted_at_ms IS NULL
            )
            SELECT tag_id FROM eq
        )
        WHERE tag_id = NEW.parent_tag_id
     );

    -- 混合图（上下位 + 等价双向）里从 child 能否走回 parent
    SELECT RAISE(ABORT, 'tag edge would create a cycle')
     WHERE EXISTS (
        SELECT 1 FROM (
            WITH RECURSIVE descendants(tag_id) AS (
                SELECT NEW.child_tag_id
                UNION
                SELECT e.to_tag_id
                  FROM descendants d
                  JOIN (
                      SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                        FROM tag_edge
                       WHERE deleted_at_ms IS NULL AND id <> NEW.id
                      UNION ALL
                      SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                      UNION ALL
                      SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  ) e ON e.from_tag_id = d.tag_id
            )
            SELECT tag_id FROM descendants
        )
        WHERE tag_id = NEW.parent_tag_id
     );
END;

CREATE TRIGGER tag_time_scope_guard_insert
BEFORE INSERT ON tag_time_scope
WHEN NEW.deleted_at_ms IS NULL
BEGIN
    SELECT RAISE(ABORT, 'deleted tags cannot receive active time scopes')
     WHERE EXISTS (
        SELECT 1 FROM tag t WHERE t.id = NEW.tag_id AND t.deleted_at_ms IS NOT NULL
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
-- 3. closure：混合图（上下位 + 等价双向）的可达性
-- ---------------------------------------------------------------------
CREATE TRIGGER tag_edge_refresh_closure_insert
AFTER INSERT ON tag_edge FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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

CREATE TRIGGER tag_equivalence_refresh_closure_insert
AFTER INSERT ON tag_equivalence FOR EACH ROW
BEGIN
    DELETE FROM tag_closure;
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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
    INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
    SELECT ancestor_tag_id, descendant_tag_id,
           CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
      FROM (
        WITH RECURSIVE paths(ancestor_tag_id, descendant_tag_id) AS (
            SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
            UNION
            SELECT p.ancestor_tag_id, e.to_tag_id
              FROM paths p
              JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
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

-- ---------------------------------------------------------------------
-- 4. 视图
-- ---------------------------------------------------------------------
-- Effective Tag（内部查询索引，不是流水展示字段）：
--   显式 Tag ∪ 混合图里能到达它的所有点（等价类 + 上位）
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
    SELECT entry_id, tag_id FROM explicit_tag
    UNION
    SELECT entry_id, tag_id FROM temporal_tag
),
semantic_with_reach AS (
    SELECT b.entry_id AS entry_id, c.ancestor_tag_id AS tag_id
      FROM semantic_base b
      JOIN tag_closure c ON c.descendant_tag_id = b.tag_id
)
SELECT entry_id, tag_id FROM explicit_tag
UNION
SELECT entry_id, tag_id FROM semantic_with_reach;

-- 完整性自检：closure 必须等于混合图的传递闭包
CREATE VIEW integrity_violation AS
WITH RECURSIVE reach(ancestor_tag_id, descendant_tag_id) AS (
    SELECT t.id, t.id FROM tag t WHERE t.deleted_at_ms IS NULL
    UNION
    SELECT p.ancestor_tag_id, e.to_tag_id
      FROM reach p
      JOIN (
                  SELECT parent_tag_id AS from_tag_id, child_tag_id AS to_tag_id
                    FROM tag_edge
                   WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT a_tag_id, b_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
                  UNION ALL
                  SELECT b_tag_id, a_tag_id FROM tag_equivalence WHERE deleted_at_ms IS NULL
              ) e ON e.from_tag_id = p.descendant_tag_id
      JOIN tag child ON child.id = e.to_tag_id AND child.deleted_at_ms IS NULL
)
SELECT 'closure_missing' AS violation,
       r.ancestor_tag_id AS entry_id,
       '可达对 ' || r.ancestor_tag_id || '->' || r.descendant_tag_id || ' 不在 tag_closure 里'
  FROM reach r
 WHERE NOT EXISTS (
        SELECT 1 FROM tag_closure c
         WHERE c.ancestor_tag_id = r.ancestor_tag_id
           AND c.descendant_tag_id = r.descendant_tag_id
 )
UNION ALL
SELECT 'closure_extra',
       c.ancestor_tag_id,
       'tag_closure 里的 ' || c.ancestor_tag_id || '->' || c.descendant_tag_id || ' 并不可达'
  FROM tag_closure c
 WHERE NOT EXISTS (
        SELECT 1 FROM reach r
         WHERE r.ancestor_tag_id = c.ancestor_tag_id
           AND r.descendant_tag_id = c.descendant_tag_id
 )
UNION ALL
SELECT 'transfer_leg_count' AS violation,
       e.id AS entry_id,
       'kind=' || e.entry_kind
       || ' legs=' || (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id)
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) <> 2
UNION ALL
SELECT 'transfer_not_balanced', e.id,
       'sum=' || (SELECT COALESCE(sum(m.amount_minor), 0) FROM account_movement m WHERE m.entry_id = e.id)
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) = 2
   AND (SELECT COALESCE(sum(m.amount_minor), 0) FROM account_movement m WHERE m.entry_id = e.id) <> 0
UNION ALL
SELECT 'transfer_leg_sign', e.id, 'legs must be one positive and one negative'
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind = 'transfer'
   AND (SELECT count(*) FROM account_movement m
         WHERE m.entry_id = e.id AND m.amount_minor < 0) <> 1
UNION ALL
SELECT 'movement_count', e.id,
       'legs=' || (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id)
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind IN ('expense', 'income')
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) > 1
UNION ALL
SELECT 'movement_amount_mismatch', e.id,
       'entry=' || e.amount_minor
       || ' movement=' || (SELECT m.amount_minor FROM account_movement m WHERE m.entry_id = e.id)
  FROM ledger_entry e
 WHERE e.deleted_at_ms IS NULL
   AND e.entry_kind IN ('expense', 'income')
   AND (SELECT count(*) FROM account_movement m WHERE m.entry_id = e.id) = 1
   AND (SELECT m.amount_minor FROM account_movement m WHERE m.entry_id = e.id) <> e.amount_minor;

-- ---------------------------------------------------------------------
-- 5. 迁移本身改变了 closure 的语义（从"只有上下位"变成"上下位 + 等价"），
--    老库里的缓存必须就地按混合图全量重建一次，否则自检会（正确地）报 closure_missing。
-- ---------------------------------------------------------------------
DELETE FROM tag_closure;
INSERT INTO tag_closure(ancestor_tag_id, descendant_tag_id, depth)
SELECT ancestor_tag_id, descendant_tag_id,
       CASE WHEN ancestor_tag_id = descendant_tag_id THEN 0 ELSE 1 END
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
