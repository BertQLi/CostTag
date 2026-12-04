/**
 * 完整性自检。
 *
 * 唯一规则：**活跃的事实链接不能指向已删的标签**。
 *
 * （曾经还有一条"已删流水挂着活跃标签"，但那是正常墓碑 ——
 * deleteEntry 只软删流水、不软删链接，导出/导入都依赖这个状态。）
 */
import type { Db } from "../db.ts";

export interface IntegrityViolation {
  violation: string;
  entry_id: string;
  detail: string;
}

export async function integrityViolations(db: Db): Promise<IntegrityViolation[]> {
  return db.all<IntegrityViolation>(
    `SELECT violation, entry_id, detail FROM integrity_violation`,
  );
}

export async function assertIntegrity(db: Db): Promise<void> {
  const violations = await integrityViolations(db);
  if (violations.length > 0) {
    throw new Error(
      `账本完整性自检失败（${violations.length} 条）：` +
        violations.map((v) => `${v.violation}#${v.entry_id}(${v.detail})`).join("; "),
    );
  }
}
