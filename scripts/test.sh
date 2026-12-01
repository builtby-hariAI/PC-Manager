#!/bin/sh
# Built by Hari - MIT License
# Mac test gate. Runs what exists: node tests, shell/python checks, xcodebuild test if XCODE_SCHEME is set.
cd "$(dirname "$0")/.." || exit 1
fail=0
[ -f package.json ] && { npm test || fail=1; }
for f in $(git ls-files '*.py'); do python3 -I -m py_compile "$f" || fail=1; done
for f in $(git ls-files '*.sh'); do sh -n "$f" || fail=1; done
if [ -n "$XCODE_SCHEME" ]; then
  xcodebuild test -scheme "$XCODE_SCHEME" -destination "${XCODE_DEST:-platform=macOS}" || fail=1
  if [ -n "$XCODE_IOS_DEST" ]; then xcodebuild test -scheme "$XCODE_SCHEME" -destination "$XCODE_IOS_DEST" || fail=1; fi
fi
if [ $fail -eq 0 ]; then echo "test OK"; else echo "test FAILED"; exit 1; fi
