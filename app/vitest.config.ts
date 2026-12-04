/**
 * vitest 只跑 UI 渲染测试。
 *
 * 领域测试用 node:test（tests/*.test.ts），两者互不干扰 ——
 * 混在一起跑会因为 node:test 的 API 在 vitest 里不存在而整片失败。
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/ui/**/*.test.tsx"],
  },
});
