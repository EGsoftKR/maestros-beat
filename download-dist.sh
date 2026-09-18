#!/usr/bin/env bash
# LINKBEAT - 최신 빌드 아티팩트 다운로드 스크립트
# GitHub Releases에서 최신 바이너리(macOS dmg, Windows zip, Android apk)를 dist/ 디렉토리로 다운로드합니다.

set -e

REPO="yunch0315/linkbeat"
DIST_DIR="$(cd "$(dirname "$0")" && pwd)/dist"

mkdir -p "$DIST_DIR"

echo "=== LINKBEAT 최신 릴리스 다운로드 중... ==="

if command -v gh &> /dev/null; then
  echo "GitHub CLI(gh)를 사용하여 다운로드합니다..."
  gh release download --repo "$REPO" --dir "$DIST_DIR" --clobber
else
  echo "GitHub Releases API를 통해 직접 다운로드합니다..."
  LATEST_TAG=$(curl -s "https://api.github.com/repos/${REPO}/releases/latest" | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
  if [ -z "$LATEST_TAG" ]; then
    echo "오류: 최신 릴리스 태그를 찾을 수 없습니다."
    exit 1
  fi
  echo "최신 버전: $LATEST_TAG"

  FILES=("LINKBEAT-mac-arm64.dmg" "LINKBEAT-win-x64-portable.zip" "LINKBEAT.apk")
  for file in "${FILES[@]}"; do
    URL="https://github.com/${REPO}/releases/download/${LATEST_TAG}/${file}"
    echo "다운로드 중: ${file} ..."
    curl -L -o "${DIST_DIR}/${file}" "${URL}"
  done
fi

echo ""
echo "=== 다운로드 완료 ==="
ls -lh "$DIST_DIR"
