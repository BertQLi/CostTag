/**
 * 维护操作：把软删的行物理删掉。
 *
 * 软删是安全网（撤销、导出包需要墓碑），但积少成多会拖慢查询、也会让
 * 导出包越来越大。这个动作是**不可撤销**的，所以只在数据页显式触发。
 */
import type { Db } from "../db/db.ts";
import {
  countDeletedRows as countRepo,
  purgeDeletedRows as purgeRepo,
  type PurgeReport,
} from "../db/repository/maintenance.ts";

export type { PurgeReport };

export async function countDeletedRows(db: Db): Promise<number> {
  return countRepo(db);
}

export async function purgeDeleted(db: Db): Promise<PurgeReport> {
  return purgeRepo(db);
}
