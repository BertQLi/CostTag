-- =====================================================================
-- 007: 把标签压平成"自由文本" —— 删除整个本体论机器
-- =====================================================================
-- 产品裁决（2026-11-15）：**tag 即简短的自然语言**。
--
--   一条流水的全部语义 = 金额 + 时间 + 一串词。
--   词与词之间没有"上下位"、没有"同义"、没有闭包、没有空标签。
--   你打什么，什么就是标签；标签之所以存在，只因为它被写在某笔账上。
--
-- 依据真实账本（212 笔 / 2 个月 / 74 个标签）：
--   * 上下位边 6 条、等价边 2 条，涉及 10/75 个标签（13% / 3%）
--   * 却占了 1677 行 migration（全部 migration 的 66%）、1299 行 src
--   * 而"不允许空标签"这条不变量带来的连锁问题（新建标签必须选下级、
--     空账本新建是死路、清理空标签、墓碑链接）全部是自造的
--
-- 本迁移删掉：
--   * tag_edge / tag_equivalence / tag_closure / entry_effective_tag
--   * 9 个 closure 刷新触发器 + 8 个语义守卫触发器
--   * tag.is_empty 概念、"清理空标签"、tag_guard_soft_delete
--
-- 保留：
--   * tag / entry_tag（raw_text 仍是录入时的原文，永不回写）
--   * 软删墓碑（导出/导入依赖它）
--   * 查询按 raw_text 直接匹配
--
-- 注意：tag 表本身保留 —— 它现在只是"这个词被哪些流水用过"的索引，
-- 不再承载任何关系。这样导出格式不必改动（tag / entry_tag 行照常导出）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 视图与触发器：先拆依赖
-- ---------------------------------------------------------------------
DROP VIEW IF EXISTS entry_effective_tag;
DROP VIEW IF EXISTS integrity_violation;

DROP TRIGGER IF EXISTS tag_edge_refresh_closure_insert;
DROP TRIGGER IF EXISTS tag_edge_refresh_closure_update;
DROP TRIGGER IF EXISTS tag_edge_refresh_closure_delete;
DROP TRIGGER IF EXISTS tag_refresh_closure_insert;
DROP TRIGGER IF EXISTS tag_refresh_closure_delete;
DROP TRIGGER IF EXISTS tag_refresh_closure_soft_delete;
DROP TRIGGER IF EXISTS tag_equivalence_refresh_closure_insert;
DROP TRIGGER IF EXISTS tag_equivalence_refresh_closure_update;
DROP TRIGGER IF EXISTS tag_equivalence_refresh_closure_delete;

DROP TRIGGER IF EXISTS tag_edge_guard_insert;
DROP TRIGGER IF EXISTS tag_edge_guard_update;
DROP TRIGGER IF EXISTS tag_equivalence_guard_insert;
DROP TRIGGER IF EXISTS tag_equivalence_guard_update;
DROP TRIGGER IF EXISTS tag_guard_soft_delete;
DROP TRIGGER IF EXISTS entry_tag_guard_insert;
DROP TRIGGER IF EXISTS entry_tag_guard_update;

-- ---------------------------------------------------------------------
-- 2. 删表
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS tag_closure;
DROP TABLE IF EXISTS tag_equivalence;
DROP TABLE IF EXISTS tag_edge;

-- ---------------------------------------------------------------------
-- 3. tag：去掉 status（从来没有代码能把它设成 archived，永远为 'active'）
--    保留 name / search_key / 软删，导出格式不变。
-- ---------------------------------------------------------------------
-- 等价类里的冗余词已经不需要"合并"这个动作了，直接把它们都留成普通标签。
-- （公交 / 公交车 现在就是两个平等的词，查询各自命中各自的账。）

-- ---------------------------------------------------------------------
-- 4. 完整性自检：只剩流水自身的守恒
--    标签不再有"关系"，所以没有任何跨标签的不变量可查。
-- ---------------------------------------------------------------------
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
-- 活跃事实链接不能指向已删标签（软删墓碑仍允许挂在已删流水上）
SELECT 'active_entry_tag_to_deleted_tag', et.entry_id,
       'entry ' || et.entry_id || ' 的标签 ' || et.tag_id || ' 已被删除'
  FROM entry_tag et
  JOIN tag t ON t.id = et.tag_id
 WHERE et.deleted_at_ms IS NULL
   AND t.deleted_at_ms IS NOT NULL;

-- ---------------------------------------------------------------------
-- 5. 事实链接守卫：保留
--    标签压平去掉的是"词与词的关系"，不是"链接必须指向存活对象"。
--    批量导入仍然要临时挂起这两个触发器（见 src/db/bulk.ts），
--    所以它们必须存在。
-- ---------------------------------------------------------------------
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

