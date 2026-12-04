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
NOTES="../CHANGELOG.md"

# token 优先级：环境变量 > 本地凭据文件（不在仓库内）
TOKEN_FILE="${HOME}/.config/cost-tag/github-token"
if [ -z "${GITHUB_TOKEN:-}" ] && [ -f "$TOKEN_FILE" ]; then
  GITHUB_TOKEN=$(cat "$TOKEN_FILE")
fi

if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "❌ 需要 GITHUB_TOKEN" >&2
  echo "   设环境变量，或写入 $TOKEN_FILE（chmod 600）" >&2
  echo "   https://github.com/settings/tokens → 勾选 repo" >&2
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
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BODY=$(python3 "$SCRIPT_DIR/_release-notes.py" "$NOTES" "$TAG")

echo "🏷️  创建 release ${TAG}…"
RESP=$(curl -s -X POST "$API/releases" -H "$AUTH" -H "Accept: application/vnd.github+json" -d "$BODY")

RELEASE_ID=$(echo "$RESP" | python3 "$SCRIPT_DIR/_json-get.py" id)

if [ -z "$RELEASE_ID" ]; then
  # 已存在则查出来
  echo "   release 可能已存在，查询中…"
  RESP=$(curl -s "$API/releases/tags/$TAG" -H "$AUTH")
  RELEASE_ID=$(echo "$RESP" | python3 "$SCRIPT_DIR/_json-get.py" id)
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

URL=$(echo "$UP" | python3 "$SCRIPT_DIR/_json-get.py" browser_download_url)

if echo "$URL" | grep -q "^https://"; then
  echo
  echo "✅ 发布完成"
  echo "   Release: https://github.com/$REPO/releases/tag/$TAG"
  echo "   APK:     $URL"
else
  echo "❌ 上传失败：$URL" >&2
  exit 1
fi
