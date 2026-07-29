#!/bin/sh

set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PROJECT_PATH="$ROOT_DIR/build/SafariFetchVBridge/SafariFetchVBridge/SafariFetchVBridge.xcodeproj"
DERIVED_DATA_PATH="${VIDEO_TRACKER_DERIVED_DATA_PATH:-/tmp/video-link-tracker-derived-data}"
APP_PATH="$DERIVED_DATA_PATH/Build/Products/Debug/SafariFetchVBridge.app"
APPEX_PATH="$APP_PATH/Contents/PlugIns/SafariFetchVBridge Extension.appex"
PACKAGED_MANIFEST="$APPEX_PATH/Contents/Resources/manifest.json"

xcodebuild \
  -project "$PROJECT_PATH" \
  -scheme SafariFetchVBridge \
  -configuration Debug \
  -derivedDataPath "$DERIVED_DATA_PATH" \
  CODE_SIGNING_ALLOWED=NO \
  build

test "$(plutil -extract CFBundleDisplayName raw "$APP_PATH/Contents/Info.plist")" = "Video Replay Saver"
test "$(plutil -extract CFBundleDisplayName raw "$APPEX_PATH/Contents/Info.plist")" = "Video Replay Saver Extension"
test "$(jq -r '.name' "$PACKAGED_MANIFEST")" = "Video Replay Saver"
test "$(jq -r '.version' "$PACKAGED_MANIFEST")" = "0.6.5"
test "$(jq -r '.permissions | index("scripting") != null' "$PACKAGED_MANIFEST")" = "true"
test "$(jq -r '.web_accessible_resources[0].resources | index("page-detector.js") != null' "$PACKAGED_MANIFEST")" = "true"
test "$(jq -r '.web_accessible_resources[0].resources | index("mse-muxer.js") != null' "$PACKAGED_MANIFEST")" = "true"
test "$(jq -r '.web_accessible_resources[0].resources | index("vendor/mp4box-browser.min.js") != null' "$PACKAGED_MANIFEST")" = "true"
test "$(jq -r '.content_scripts[0].world' "$PACKAGED_MANIFEST")" = "MAIN"
test "$(jq -r '.content_scripts[0].run_at' "$PACKAGED_MANIFEST")" = "document_start"
test "$(jq -r '.content_scripts[0].js | join(",")' "$PACKAGED_MANIFEST")" = "vendor/mp4box-browser.min.js,mse-muxer.js,page-detector.js"
test "$(jq -r '.content_scripts[1].js | join(",")' "$PACKAGED_MANIFEST")" = "capture-speed.js,media-detector.js"
test -f "$APPEX_PATH/Contents/Resources/page-detector.js"
test -f "$APPEX_PATH/Contents/Resources/mse-muxer.js"
test -f "$APPEX_PATH/Contents/Resources/player.html"
test -f "$APPEX_PATH/Contents/Resources/capture-progress.js"
test -f "$APPEX_PATH/Contents/Resources/capture-speed.js"
test -f "$APPEX_PATH/Contents/Resources/capture-transfer.js"
test -f "$APPEX_PATH/Contents/Resources/player.js"
test -f "$APPEX_PATH/Contents/Resources/player-core.js"
test -f "$APPEX_PATH/Contents/Resources/player.css"
test -f "$APPEX_PATH/Contents/Resources/download-frame.html"
test -f "$APPEX_PATH/Contents/Resources/download-frame.js"
test -f "$APPEX_PATH/Contents/Resources/vendor/mux-mp4.min.js"
test -f "$APPEX_PATH/Contents/Resources/vendor/MUX_JS_LICENSE.txt"
test -f "$APPEX_PATH/Contents/Resources/vendor/mp4box-browser.min.js"
test -f "$APPEX_PATH/Contents/Resources/vendor/MP4BOX_JS_LICENSE.txt"

if find "$APPEX_PATH" -name "fetchv-bridge.js" -print -quit | grep -q .; then
  echo "fetchv-bridge.js must not be packaged" >&2
  exit 1
fi

if grep -q "tabs.create({ url: response.playerUrl" "$APPEX_PATH/Contents/Resources/popup.js"; then
  echo "Page-scoped Blob URLs must not be opened as Safari tabs" >&2
  exit 1
fi

grep -q "ENSURE_TAB_DETECTOR" "$APPEX_PATH/Contents/Resources/popup.js"
grep -q "ENSURE_TAB_DETECTOR" "$APPEX_PATH/Contents/Resources/background.js"
grep -q "VIDEO_REPLAY_DOWNLOAD" "$APPEX_PATH/Contents/Resources/player.js"
grep -q "VIDEO_REPLAY_DOWNLOAD" "$APPEX_PATH/Contents/Resources/download-frame.js"
grep -q "normalizeSingleMp4Buffer" "$APPEX_PATH/Contents/Resources/mse-muxer.js"
grep -q "normalizeSingleMp4Buffer" "$APPEX_PATH/Contents/Resources/page-detector.js"

echo "Verified Safari app and extension package: $APP_PATH"
