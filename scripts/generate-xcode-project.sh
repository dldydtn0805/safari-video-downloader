#!/bin/sh

set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SOURCE_DIR="$ROOT_DIR/extension"
OUTPUT_DIR="$ROOT_DIR/build/SafariFetchVBridge"

mkdir -p "$ROOT_DIR/build"
rm -rf "$OUTPUT_DIR"

xcrun safari-web-extension-converter "$SOURCE_DIR" \
  --project-location "$OUTPUT_DIR" \
  --app-name "SafariFetchVBridge" \
  --bundle-identifier "dev.yongsoolee.SafariFetchVBridge" \
  --macos-only \
  --no-open \
  --no-prompt

APP_DIR="$OUTPUT_DIR/SafariFetchVBridge"
PROJECT_FILE="$APP_DIR/SafariFetchVBridge.xcodeproj/project.pbxproj"
MAIN_HTML="$APP_DIR/SafariFetchVBridge/Resources/Base.lproj/Main.html"
MAIN_SCRIPT="$APP_DIR/SafariFetchVBridge/Resources/Script.js"

perl -pi -e 's/SafariFetchVBridge’s extension/Video Replay Saver/g; s/SafariFetchVBridge Icon/Video Replay Saver Icon/g' "$MAIN_HTML" "$MAIN_SCRIPT"
perl -pi -e 's/INFOPLIST_KEY_CFBundleDisplayName = "SafariFetchVBridge Extension";/INFOPLIST_KEY_CFBundleDisplayName = "Video Replay Saver Extension";/g; s/INFOPLIST_KEY_CFBundleDisplayName = SafariFetchVBridge;/INFOPLIST_KEY_CFBundleDisplayName = "Video Replay Saver";/g' "$PROJECT_FILE"

echo "Created: $OUTPUT_DIR/SafariFetchVBridge/SafariFetchVBridge.xcodeproj"
