/**
 * 领域错误。
 *
 * 换库之前，这些错误是数据库抛出来的 HTTP 422/409；现在它们在本进程里抛出，
 * 需要一个稳定的 code 让界面能解释"为什么这笔没记上"。
 */
export type DomainErrorCode =
  | "invalid_amount"
  | "amount_must_not_be_zero"
  | "expense_amount_must_be_negative"
  | "entry_not_found"
  | "tag_not_found"
  | "empty_tag"
  | "tag_name_too_long"
  | "tag_name_exists"
  | "invalid_timezone"
  | "end_date_must_be_after_start_date"
  | "tag_deleted"
  | "integrity_violation"
  | "invalid_export"
  | "ledger_not_empty";

export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message?: string) {
    super(message ?? code);
    this.name = "DomainError";
    this.code = code;
  }
}

export function isDomainError(err: unknown): err is DomainError {
  return err instanceof DomainError;
}

/** 把 SQLite 约束报错翻译成领域错误，让界面能给出有意义的提示。 */
export function translateSqliteError(err: unknown): unknown {
  const message = err instanceof Error ? err.message : String(err);

  // 部分唯一索引在 SQLite 里报的是「表.列」，索引名不一定出现，两种都要认。
  if (
    message.includes("ux_tag_active_search_key") ||
    /UNIQUE constraint failed: tag\.search_key/.test(message)
  ) {
    return new DomainError("tag_name_exists", "已有同名标签");
  }

  if (
    /deleted tags cannot participate in active links/.test(message) ||
    /deleted entries or tags cannot receive active links/.test(message)
  ) {
    return new DomainError("tag_deleted", "标签或流水已被删除");
  }

  return err;
}
