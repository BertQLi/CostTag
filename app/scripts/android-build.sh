#!/usr/bin/env bash
#
# 打 release APK。
#
# 输出目录重定向的原因：/Volumes/AndroidTools 是 APFS 镜像，跨文件系统路径下
# Gradle 会生成 ._* 影子文件污染 APK。所以 android/ 放工程，build 输出走镜像内。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

CONTAINER="/Volumes/AndroidTools"
JDK="$CONTAINER/jdk/Contents/Home"
SBK="$CONTAINER/android-sdk"
GRADLE_CACHE="$CONTAINER/gradle"
BUILD_OUT="$CONTAINER/build"

if [ ! -d "$CONTAINER" ]; then
  echo "❌ AndroidTools 卷没挂载。" >&2
  echo "   hdiutil detach disk10 2>/dev/null; hdiutil detach disk9 2>/dev/null" >&2
  echo "   hdiutil attach /Volumes/HardDrive/AndroidTools.sparseimage" >&2
  exit 1
fi

if [ ! -x "$JDK/bin/java" ]; then
  echo "❌ JDK 不存在：$JDK" >&2; exit 1
fi

if [ "${1:-}" = "--bump" ]; then
  node scripts/bump-version.mjs "${2:-patch}"
fi

VERSION=$(node -p "require('./package.json').version")
IFS="." read -r MAJOR MINOR PATCH <<< "$VERSION"
VERSION_CODE=$((MAJOR * 10000 + MINOR * 100 + PATCH))
echo "📦 版本 $VERSION (versionCode $VERSION_CODE)"

# 写进 Android 工程的 build.gradle。
# 独立成脚本：versionCode 与 versionName 要一起写，内联在 shell 里拼引号太容易出错。
node scripts/set-android-version.mjs

KS="$HOME/dshWorkSpace/keystore-backup/cost-tag-release.jks"
if [ ! -f "$KS" ]; then
  echo "❌ 签名密钥不存在：$KS" >&2; exit 1
fi

if [ -z "${COST_TAG_KS_PASSWORD:-}" ]; then
  PW_FILE="$ROOT/.keystore-password"
  if [ -f "$PW_FILE" ]; then
    COST_TAG_KS_PASSWORD=$(cat "$PW_FILE")
  else
    echo "❌ 没找到签名密码" >&2
    echo "   设 COST_TAG_KS_PASSWORD 或写入 .keystore-password" >&2
    exit 1
  fi
fi

export JAVA_HOME="$JDK"
export ANDROID_HOME="$SBK"
export ANDROID_SDK_ROOT="$SBK"
export GRADLE_USER_HOME="$GRADLE_CACHE"
export PATH="$JDK/bin:$SBK/platform-tools:$PATH"

echo "🔨 构建前端..."
npm run build

echo "📲 同步到 Android..."
npx cap sync android

echo "🏗️  Gradle assembleRelease..."
cd android
./gradlew assembleRelease \
  -Pandroid.injected.signing.store.file="$KS" \
  -Pandroid.injected.signing.store.password="$COST_TAG_KS_PASSWORD" \
  -Pandroid.injected.signing.key.alias="cost-tag" \
  -Pandroid.injected.signing.key.password="$COST_TAG_KS_PASSWORD" \
  --no-daemon

cd "$ROOT"

APK=$(find android/app/build/outputs/apk/release -name "app-release*.apk" 2>/dev/null | head -1)
if [ -z "$APK" ]; then
  echo "❌ 没找到 APK" >&2; exit 1
fi

mkdir -p dist-apk
OUT="$ROOT/dist-apk/cost-tag-$VERSION.apk"
cp "$APK" "$OUT"

echo ""
echo "✅ 打包完成"
echo "   $OUT ($(du -h "$OUT" | cut -f1))"
echo "   versionCode $VERSION_CODE"
