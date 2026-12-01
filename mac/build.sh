#!/bin/bash
# Built by Hari - MIT License
# Universal (arm64 + x86_64) build of PC Manager.app with only the Xcode command line tools, then ad-hoc sign, zip and dmg.
#   ./build.sh                 version from $VERSION or 0.1.0
#   VERSION=0.2.0 ./build.sh
# Output in ./dist: PC-Manager-<version>-mac.zip, PC-Manager-<version>-mac.dmg, SHA256SUMS-mac.txt. Nothing is uploaded.
# Needs a Mac (swift, lipo, codesign, ditto, hdiutil) and network for the first Sparkle download.
set -euo pipefail
cd "$(dirname "$0")"

VERSION="${VERSION:-0.1.0}"
MIN_MACOS="13.0"
APP_NAME="PC Manager"
BUNDLE_ID="app.builtbyhari.pcmanager"
BUILD_NUMBER="${BUILD_NUMBER:-$VERSION}"   # Sparkle compares CFBundleVersion: raise it every release
# Stable feed (beta items inside it carry <sparkle:channel>beta</sparkle:channel>).
FEED_URL="${FEED_URL:-https://raw.githubusercontent.com/builtby-hariAI/PC-Manager/main/updates/appcast.xml}"
# TODO(Hari, on the Mac): run Sparkle's generate_keys once and pass the PUBLIC key: ED_KEY=<key> mac/build.sh
# (or replace this default). The private key stays in the login Keychain; never commit it. While this says REPLACE_ME
# the updater stays off and release-mac.sh refuses to continue.
ED_KEY="${ED_KEY:-REPLACE_ME_SPARKLE_PUBLIC_ED_KEY}"
# Free "Apple Development" identity if you have one (same one every time), else ad-hoc.
SIGN_ID="${CODESIGN_IDENTITY:--}"

DIST="${DIST:-dist}"
SCRATCH="${SCRATCH:-.build}"   # SwiftPM scratch path; override to build outside the repo
APP="$DIST/$APP_NAME.app"
rm -rf "$DIST"
mkdir -p "$DIST/arch"

for ARCH in arm64 x86_64; do
  echo "== building $ARCH"
  swift build -c release --scratch-path "$SCRATCH" --arch "$ARCH"
  BIN_DIR="$(swift build -c release --scratch-path "$SCRATCH" --arch "$ARCH" --show-bin-path)"
  cp "$BIN_DIR/PCManager" "$DIST/arch/PCManager-$ARCH"
done

echo "== assembling $APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Frameworks" "$APP/Contents/Resources"
lipo -create "$DIST/arch/PCManager-arm64" "$DIST/arch/PCManager-x86_64" -output "$APP/Contents/MacOS/PCManager"
lipo -info "$APP/Contents/MacOS/PCManager"

SPARKLE="$(find "$SCRATCH" -type d -name Sparkle.framework -path '*macos-arm64_x86_64*' | head -n 1)"
if [ -z "$SPARKLE" ]; then echo "Sparkle.framework not found under .build" >&2; exit 1; fi
ditto "$SPARKLE" "$APP/Contents/Frameworks/Sparkle.framework"

# Sparkle's full LICENSE (lists bundled code too) goes into Resources/Licenses; About shows it. Stop if it is missing.
SPARKLE_LICENSE="${SPARKLE_LICENSE:-$(find "$SCRATCH/checkouts" -maxdepth 2 -type f -name LICENSE -path '*[Ss]parkle*' | head -n 1)}"
if [ -z "$SPARKLE_LICENSE" ] || [ ! -s "$SPARKLE_LICENSE" ]; then echo "Sparkle LICENSE not found; set SPARKLE_LICENSE=<path>" >&2; exit 1; fi
mkdir -p "$APP/Contents/Resources/Licenses"
cp "$SPARKLE_LICENSE" "$APP/Contents/Resources/Licenses/Sparkle-LICENSE.txt"
[ -f ../THIRD-PARTY-NOTICES.txt ] && cp ../THIRD-PARTY-NOTICES.txt "$APP/Contents/Resources/Licenses/" || true

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>PCManager</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$BUILD_NUMBER</string>
  <key>LSMinimumSystemVersion</key><string>$MIN_MACOS</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSHumanReadableCopyright</key><string>Built by Hari - MIT License</string>
  <key>SUFeedURL</key><string>$FEED_URL</string>
  <key>SUPublicEDKey</key><string>$ED_KEY</string>
  <key>SUEnableAutomaticChecks</key><true/>
  <key>SUScheduledCheckInterval</key><integer>86400</integer>
  <key>SUAutomaticallyUpdate</key><true/>
  <key>SUAllowsAutomaticUpdates</key><true/>
  <key>NSLocalNetworkUsageDescription</key><string>Nearby share finds other devices on your network to send and receive files. It listens only while the Nearby share page is open.</string>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist"

echo "== ad-hoc signing (inside out)"
# Sparkle's nested helpers first, then the framework, then the app. No paid Apple identity is used.
while IFS= read -r item; do
  codesign --force -s "$SIGN_ID" "$item"
done < <(find "$APP/Contents/Frameworks/Sparkle.framework" \( -name '*.xpc' -o -name '*.app' -o -name 'Autoupdate' \) -not -path '*/Headers/*' | sort -r)
codesign --force -s "$SIGN_ID" "$APP/Contents/Frameworks/Sparkle.framework"
codesign --force -s "$SIGN_ID" "$APP"
codesign --verify --strict --verbose=2 "$APP"

echo "== packaging"
ZIP="$DIST/PC-Manager-$VERSION-mac.zip"
DMG="$DIST/PC-Manager-$VERSION-mac.dmg"
ditto -c -k --keepParent "$APP" "$ZIP"
STAGE="$DIST/dmg-stage"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/$APP_NAME.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE" "$DIST/arch"

( cd "$DIST" && shasum -a 256 "$(basename "$ZIP")" "$(basename "$DMG")" > SHA256SUMS-mac.txt && cat SHA256SUMS-mac.txt )
echo "OK: $APP"
