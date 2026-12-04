/** 未提交的记账草稿。放在 App 层持有，这样切页面不会丢。 */
import { localDateTimeValue } from "./format.ts";

export interface EntryDraft {
  quick: string;
  occurred: string;
  /**
   * 用户是否**亲手**改过时间。
   *
   * 不能用"与现在相差多少"来判断：草稿在打开页面那一刻生成，
   * 页面放着不动几分钟后差值就超过阈值，于是明明什么都没做，
   * 界面上却冒出「已改时间」。必须显式记录这个动作。
   */
  timeEdited: boolean;
}

export function freshEntryDraft(): EntryDraft {
  return {
    quick: "",
    occurred: localDateTimeValue(),
    timeEdited: false,
  };
}
