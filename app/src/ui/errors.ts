/** 把领域错误码翻成人话。界面不应该直接把 code 甩给用户。 */
import { isDomainError } from "../domain/errors.ts";

const MESSAGES: Record<string, string> = {
  invalid_amount: "金额格式不对",
  amount_must_not_be_zero: "金额不能为零",
  expense_amount_must_be_negative: "花费金额必须是负数",
  entry_not_found: "这笔流水不存在",
  tag_not_found: "标签不存在或已删除",
  empty_tag: "标签名不能为空",
  tag_name_exists: "已经有同名标签了",
  invalid_timezone: "时区不合法",
  end_date_must_be_after_start_date: "结束日期必须晚于开始日期",
  tag_deleted: "标签或流水已被删除",
  // invalid_export 刻意不在这里映射：领域层为它写了多条精确原因
  // （空文件 / 不是 JSONL / 不是本应用的包 / 缺 footer / 校验和不符 / 版本过高…），
  // 一句"导出文件不合法"会把唯一有诊断价值的信息丢掉。见 errorMessage 的回落逻辑。
  ledger_not_empty: "目标账本不是空的",
  integrity_violation: "账本完整性检查失败",
};

export function errorMessage(err: unknown): string {
  if (isDomainError(err)) {
    // 有固定用户话术的用话术；没有的（如 invalid_export）回落到领域层写的
    // 具体原因 —— 那些 message 本来就是给人看的，且区分了不同失败场景。
    return MESSAGES[err.code] ?? err.message ?? err.code;
  }
  return err instanceof Error ? err.message : "操作失败";
}
