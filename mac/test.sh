#!/bin/bash
# Built by Hari - MIT License
# Local test run for the Mac app (no CI). Needs a Mac with Xcode command line tools.
#   1. PCMSensors package: build, unit tests, then pcm-mac-helper snapshot + static validated against the schema.
#   2. Nearby package: build and unit tests (SwiftPM does not run the test targets of a dependency).
#   3. App: build and unit tests (Markdown parser, cleanup safety rules, formatting).
set -euo pipefail
cd "$(dirname "$0")"

echo "== PCMSensors: build + test"
( cd Packages/PCMSensors
  swift build
  swift test
  OUT="$(mktemp -d)"
  .build/debug/pcm-mac-helper snapshot > "$OUT/snapshot.json"
  .build/debug/pcm-mac-helper static > "$OUT/static.json"
  scripts/validate.sh "$OUT/snapshot.json" "$OUT/static.json"
  rm -rf "$OUT" )

echo "== Nearby: build + test"
( cd Packages/Nearby
  swift build
  swift test )

echo "== PCManager app: build + test"
swift build
swift test

echo "== PASS"
