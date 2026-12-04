#!/usr/bin/env bash
#
# 把 1.9.0 的 APK 发到 GitHub Release。
#
# 用法：
#   GITHUB_TOKEN=ghp_xxx bash scripts/publish-release.sh
#
# token 需要 repo 权限（classic）或 Contents: Read and write（fine-grained）。
set -euo pipefail

VERSION="1.9.0"
TAG="v$VERSION"
REPO="BertQLi/CostTag"
APK="dist-apk/cost-tag-$VERSION.apk"
NOTES="CHANGELOG.md"

if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "❌ 需要 GITHUB_TOKEN" >&2
  echo "   https://github.com/settings/tokens → 勾选 repo → 复制" >&2
  exit 1
fi

if [ ! -f "$APK" ]; then
  echo "❌ APK 不存在：$APK" >&2
  exit 1
fi

API="https://api.github.com/repos/$REPO"
AUTH="Authorization: Bearer $GITHUB_TOKEN"

echo "📦 版本 $VERSION"

# ---------- 1. 创建（或复用）release ----------
BODY=$(python3 -c "
import json, re, sys
text = open(sys.argv[1], encoding="utf-8").read()
# 取 1.9.0 那一节
m = re.search(r"## 1\.9\.0[^\n]*\n(.*?)(?=\n## |\Z)", text, re.S)
body = m.group(1).strip() if m else "见 CHANGELOG.md"
print(json.dumps({"tag_name": sys.argv[2], "name": sys.argv[2], "body": body, "draft": False, "prerelease": False}))
" "$NOTES" "$TAG")

echo "🏷️  创建 release $TAG…"
RESP=$(curl -s -X POST "$API/releases" -H "$AUTH" -H "Accept: application/vnd.github+json" -d "$BODY")

RELEASE_ID=$(echo "$RESP" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get("id",""))")

if [ -z "$RELEASE_ID" ]; then
  # 已存在则查出来
  echo "   release 可能已存在，查询中…"
  RESP=$(curl -s "$API/releases/tags/$TAG" -H "$AUTH")
  RELEASE_ID=$(echo "$RESP" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get("id",""))")
fi

if [ -z "$RELEASE_ID" ]; then
  echo "❌ 创建失败：" >&2
  echo "$RESP" | head -c 400 >&2
  exit 1
fi
echo "   release id: $RELEASE_ID"

# ---------- 2. 上传 APK ----------
SIZE=$(du -h "$APK" | cut -f1)
echo "⬆️  上传 $APK ($SIZE)…"

UPLOAD_URL="https://uploads.github.com/repos/$REPO/releases/$RELEASE_ID/assets?name=cost-tag-$VERSION.apk"
UP=$(curl -s -X POST "$UPLOAD_URL" \
  -H "$AUTH" \
  -H "Content-Type: application/vnd.android.package-archive" \
  --data-binary "@$APK")

URL=$(echo "$UP" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get("browser_download_url") or d.get("message",""))")

if echo "$URL" | grep -q "^https://"; then
  echo
  echo "✅ 发布完成"
  echo "   Release: https://github.com/$REPO/releases/tag/$TAG"
  echo "   APK:     $URL"
else
  echo "❌ 上传失败：$URL" >&2
  exit 1
fi
