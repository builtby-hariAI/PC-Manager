#!/bin/sh
# Built by Hari - MIT License
# STUB. Mac half of a release: same gates, then add Mac files to the SAME draft Windows created,
# and update the Sparkle appcast. DRY-RUN BY DEFAULT; only PUBLISH=1 runs gh. Not for use yet.
#   scripts/release-mac.sh vX.Y.Z [path/to/App.dmg path/to/App.zip ...]
tag="$1"; shift
[ -n "$tag" ] || { echo "usage: $0 vX.Y.Z files..."; exit 2; }
cd "$(dirname "$0")/.." || exit 1
scripts/test.sh && scripts/scan.sh || exit 1
# TODO: scripts/build-mac.sh (xcodebuild archive, ad-hoc sign, dmg + zip), then scripts/ram-check.sh App.app
for f in "$@"; do shasum -a 256 "$f"; done
echo "PLAN: gh release upload $tag $* --clobber"
echo "PLAN: sign_update <zip> (Sparkle EdDSA key from Keychain), add an <item> for $tag to updates/appcast.xml (Stable or Beta channel tag), commit it"
echo "PLAN: whoever finishes second runs: gh release edit $tag --draft=false"
if [ "$PUBLISH" = "1" ]; then gh release upload "$tag" "$@" --clobber; else echo "DRY RUN: nothing uploaded."; fi
