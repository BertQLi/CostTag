#!/usr/bin/env python3
"""从 CHANGELOG 里取出某个版本的段落，输出成 GitHub Release 的 JSON body。"""
import json
import re
import sys

changelog_path, tag = sys.argv[1], sys.argv[2]
version = tag.lstrip("v")

text = open(changelog_path, encoding="utf-8").read()

# 匹配 ## 1.9.0 — 日期  这一节，直到下一个 ## 或文件结尾
pattern = r"## " + re.escape(version) + r"[^\n]*\n(.*?)(?=\n## |\Z)"
match = re.search(pattern, text, re.S)
body = match.group(1).strip() if match else "见 CHANGELOG.md"

print(json.dumps({
    "tag_name": tag,
    "name": tag,
    "body": body,
    "draft": False,
    "prerelease": False,
}, ensure_ascii=False))
