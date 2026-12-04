/**
 * 文件读写端口。
 *
 * 浏览器用 `<input type=file>` 与 Blob 下载；真机用 Capacitor 的
 * Filesystem + Share 插件。两边实现同一个接口，界面层不感知平台。
 */
export interface SaveResult {
  /** 用户能否看到"已保存"的明确反馈（例如调起了分享面板） */
  completed: boolean;
}

export interface FilePort {
  /** 保存一个文本文件。 */
  saveText(filename: string, text: string): Promise<SaveResult>;
  /** 让用户挑一个文本文件，返回内容。用户取消时返回 null。 */
  pickText(accept?: string): Promise<{ name: string; text: string } | null>;
}
