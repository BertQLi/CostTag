#!/usr/bin/env node
/**
 * 把 package.json 的版本写进 android/app/build.gradle。
 *
 * 单独成脚本而不是内联在 bash 里：版本号要同时写 versionCode 和 versionName，
 * 在 shell 里拼引号极易出错（曾经漏写过一次，打出了 versionCode=1 的包）。
 */
import { readFileSync, writeFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const [major, minor, patch] = pkg.version.split(".").map(Number);
const versionCode = major * 10000 + minor * 100 + patch;

const path = "android/app/build.gradle";
let src = readFileSync(path, "utf8");

// 先确认两个模式都存在 —— 注意不能用 "内容有无变化" 判断：
// 版本号本来就正确时替换后内容不变，会误报失败。
if (!/versionCode\s+\d+/.test(src) || !/versionName\s+"[^"]*"/.test(src)) {
  console.error("❌ build.gradle 里没找到 versionCode/versionName");
  process.exit(1);
}

src = src.replace(/versionCode\s+\d+/, "versionCode " + versionCode);
src = src.replace(/versionName\s+"[^"]*"/, 'versionName "' + pkg.version + '"');

writeFileSync(path, src);

// 回读确认
const check = readFileSync(path, "utf8");
const vm = /versionCode\s+(\d+)/.exec(check);
const vn = /versionName\s+"([^"]*)"/.exec(check);
console.log("   versionCode " + (vm ? vm[1] : "?") + ", versionName " + (vn ? vn[1] : "?"));

if (!vm || Number(vm[1]) !== versionCode) {
  console.error("❌ versionCode 写入失败");
  process.exit(1);
}
if (!vn || vn[1] !== pkg.version) {
  console.error("❌ versionName 写入失败");
  process.exit(1);
}