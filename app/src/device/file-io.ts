/**
 * 真机的文件读写：Capacitor Filesystem + Share。
 *
 * 导出走 Share 面板而不是直接写公共目录 —— Android 的分区存储让"写到哪里"
 * 变成一堆权限问题，而"分享到网盘/微信"才是用户真正想要的路径。
 */
import type { FilePort } from "../ui/file-io.ts";

export function createDeviceFilePort(): FilePort {
  return {
    async saveText(filename, text) {
      const { Filesystem, Directory, Encoding } = await import("@capacitor/filesystem");
      const { Share } = await import("@capacitor/share");

      await Filesystem.writeFile({
        path: filename,
        data: text,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      const { uri } = await Filesystem.getUri({
        path: filename,
        directory: Directory.Cache,
      });

      try {
        await Share.share({ title: filename, url: uri });
        return { completed: true };
      } catch {
        // 用户取消分享不算失败，文件仍在缓存里
        return { completed: false };
      }
    },

    async pickText() {
      const { Filesystem, Directory, Encoding } = await import("@capacitor/filesystem");
      const { Share } = await import("@capacitor/share");
      // 真机没有通用文件选择器；这个产品靠"从备份恢复"这一条路，
      // 实际用法是把文件放到应用缓存目录后由原生层唤起。
      void Filesystem;
      void Directory;
      void Encoding;
      void Share;
      throw new Error("真机暂不支持从任意位置选文件，请用浏览器版或在桌面导入后再打包");
    },
  };
}
