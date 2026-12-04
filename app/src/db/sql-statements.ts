/**
 * SQL 语句切分与安全检查。
 *
 * 为什么需要它：Capacitor 的插件用 `split(";\n")` 切分语句，再靠一个脆弱的
 * `dealWithTriggers` 把被切碎的 `END` 拼回去。我们的触发器体里有多条语句，
 * 那个拼接逻辑并不可靠 —— 所以在这里**自己切好**，一条一条送进去。
 *
 * 关键：**必须在 BEGIN...END 块内部保持不切分**。触发器体里的分号不是
 * 语句分隔符，如果在那里切开，送进去的就是半条 CREATE TRIGGER，
 * 真机会报 `incomplete input ... while compiling: CREATE TRIGGER`。
 */

/**
 * 把一段可能有多条语句的 SQL 切成单条。
 *
 * 会跳过：
 *   * 字符串字面量里的分号
 *   * 行注释与块注释
 *   * BEGIN...END 块内部的分号（触发器体）
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  let i = 0;
  /** >0 表示在 BEGIN...END 块内部，此时分号不结束语句 */
  let depth = 0;

  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    // 行注释 -- ...
    if (ch === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      current += " ";
      continue;
    }

    // 块注释 /* ... */
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i);
      i = end === -1 ? sql.length : end + 2;
      current += " ";
      continue;
    }

    // 字符串字面量 '...'（SQLite 用 '' 转义单引号）
    if (ch === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      current += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }

    // 识别关键字 BEGIN / END，维护块深度。
    // 这里只看"完整单词"，避免把 e.g. BEGINS 或 ENDING 当成关键字。
    if (/[A-Za-z_]/.test(ch) && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? " ")) {
      const rest = sql.slice(i);
      const openMatch = /^(BEGIN|CASE)\b/i.exec(rest);
      const closeMatch = /^END\b/i.exec(rest);
      if (openMatch) {
        depth += 1;
        current += openMatch[0];
        i += openMatch[0].length;
        continue;
      }
      if (closeMatch) {
        depth = Math.max(0, depth - 1);
        current += closeMatch[0];
        i += closeMatch[0].length;
        continue;
      }
    }

    // 分号 = 语句结束，但**块内部的分号不算**
    if (ch === ";") {
      if (depth > 0) {
        current += ch;
        i += 1;
        continue;
      }
      const statement = current.trim();
      if (statement) out.push(statement);
      current = "";
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  const tail = current.trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * 把一条语句压成单行。
 *
 * 插件的 `getStatementsArray` 按 `;\n` 切分 —— 只要不出现"分号+换行"，
 * 它就不会把这条语句切开。触发器体压平后由我们的切分器保证完整。
 */
export function collapseToSingleLine(sql: string): string {
  return sql.replace(/\s*\n\s*/g, " ").trim();
}

/** 断言这条语句不会被插件切碎。 */
export function assertPluginSafe(sql: string): void {
  if (/;\s*\n/.test(sql)) {
    throw new Error(`语句含有"分号+换行"，插件会把它切碎：${sql.slice(0, 80)}`);
  }
}
