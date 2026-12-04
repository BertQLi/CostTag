#!/usr/bin/env python3
"""从 stdin 的 JSON 里取一个字段并打印。字段不存在则输出空行。"""
import json
import sys

key = sys.argv[1]
try:
    data = json.load(sys.stdin)
except Exception:
    print("")
    sys.exit(0)

value = data.get(key, "")
print(value if value is not None else "")
