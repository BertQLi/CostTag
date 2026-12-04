/**
 * 浏览器端的文件读写。
 *
 * 导出：造 Blob → `<a download>`。注意浏览器可能在无用户手势时静默拒绝下载，
 * 所以调用方要把"已生成"和"已保存"分开说（见 DataView 的提示文案）。
 *
 * 导入：`<input type=file>`。必须由用户点击触发，脚本不能代劳。
 */
import type { FilePort } from "../ui/file-io.ts";

export function createBrowserFilePort(): FilePort {
  return {
    async saveText(filename, text) {
      const blob = new Blob([text], { type: "application/jsonl;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      // 立即 revoke 会让部分浏览器来不及取数据
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return { completed: true };
    },

    pickText(accept = ".jsonl,.txt,application/json") {
      return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = accept;
        input.style.display = "none";

        const cleanup = () => {
          input.remove();
        };

        input.onchange = async () => {
          const file = input.files?.[0];
          if (!file) {
            cleanup();
            resolve(null);
            return;
          }
          try {
            const text = await file.text();
            cleanup();
            resolve({ name: file.name, text });
          } catch {
            cleanup();
            resolve(null);
          }
        };

        // 用户取消时不会触发 change，靠 focus 回来兜底
        input.oncancel = () => {
          cleanup();
          resolve(null);
        };

        document.body.appendChild(input);
        input.click();
      });
    },
  };
}
