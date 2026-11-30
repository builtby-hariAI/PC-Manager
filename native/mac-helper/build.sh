#!/bin/bash
# Built by Hari - MIT License
# Local build for pcm-mac-helper (run on a Mac with Xcode command line tools):
#   ./build.sh            build universal binary into ./build/pcm-mac-helper, sign, run snapshot, validate JSON
# Output: build/pcm-mac-helper (arm64 + x86_64, ad-hoc signed). Nothing is uploaded anywhere.
set -euo pipefail
cd "$(dirname "$0")"

MIN=12.0
OUT=build
SWIFT_FILES=(main.swift util.swift smc.swift sensor_table.swift sensors.swift ioreport.swift system.swift)
rm -rf "$OUT"
mkdir -p "$OUT"

for ARCH in arm64 x86_64; do
  TARGET="$ARCH-apple-macos$MIN"
  echo "== building $ARCH"
  clang -c -O2 -fobjc-arc -target "$TARGET" reader.m -o "$OUT/reader-$ARCH.o"
  swiftc -O -target "$TARGET" -import-objc-header bridge.h \
    "${SWIFT_FILES[@]}" "$OUT/reader-$ARCH.o" \
    -framework IOKit -framework CoreFoundation -framework Foundation -lIOReport \
    -o "$OUT/pcm-mac-helper-$ARCH"
done

lipo -create "$OUT/pcm-mac-helper-arm64" "$OUT/pcm-mac-helper-x86_64" -output "$OUT/pcm-mac-helper"
lipo -info "$OUT/pcm-mac-helper"
codesign --force -s - "$OUT/pcm-mac-helper"
codesign -dv "$OUT/pcm-mac-helper" 2>&1 | head -3

echo "== snapshot"
"$OUT/pcm-mac-helper" snapshot > "$OUT/snapshot.json"
"$OUT/pcm-mac-helper" static > "$OUT/static.json"
./validate.sh "$OUT/snapshot.json" "$OUT/static.json"

echo "== stream (3 ticks, then stdin closes)"
{ ( sleep 3 ) | "$OUT/pcm-mac-helper" stream --interval 1 | head -n 3 | while read -r line; do echo "$line" | head -c 120; echo; done; } || true
echo "OK: $OUT/pcm-mac-helper"
