#!/usr/bin/env node
/**
 * 版本号自增。
 *
 * versionCode = major*10000 + minor*100 + patch
 * 每次发版必须递增，否则 Android 拒绝覆盖安装。
 */
import { readFileSync, writeFileSync } from "node:fs";

const kind = process.argv[2] ?? "patch";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));

const parts = pkg.version.split(".").map(Number);
const [major, minor, patch] = parts;
let next;
if (kind === "major") next = [major + 1, 0, 0];
else if (kind === "minor") next = [major, minor + 1, 0];
else next = [major, minor, patch + 1];

pkg.version = next.join(".");
writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");

const code = next[0] * 10000 + next[1] * 100 + next[2];
console.log("版本 " + next.join(".") + " (versionCode " + code + ")");