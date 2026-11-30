#!/bin/sh
# Built by Hari - MIT License
# Mac RAM gate using `footprint`. Usage: scripts/ram-check.sh "path/to/App.app" [seconds=60] [maxMB=200]
# footprint reports the memory the system charges to the process (private + compressed, excluding shared
# frameworks): the closest Mac equivalent of Windows' private working set. Summed over the process tree and gated.
app="$1"; secs="${2:-60}"; max="${3:-200}"
[ -d "$app" ] || { echo "usage: $0 App.app [seconds] [maxMB]"; exit 2; }
open -n "$app"; sleep "$secs"
name=$(defaults read "$app/Contents/Info" CFBundleExecutable)
root=$(pgrep -f "$app/Contents/MacOS/$name" | head -1)
[ -n "$root" ] || { echo "app not running"; exit 1; }
tree="$root"; frontier="$root"
while [ -n "$frontier" ]; do
  next=""
  for p in $frontier; do next="$next $(pgrep -P "$p" | tr '\n' ' ')"; done
  frontier=$(echo $next); tree="$tree $frontier"
done
total=0
for p in $tree; do
  kb=$(footprint -p "$p" 2>/dev/null | awk '/Footprint:/ {v=$(NF-1); u=$NF; if (u ~ /GB/) v*=1048576; else if (u ~ /MB/) v*=1024; print int(v); exit}')
  total=$((total + ${kb:-0}))
done
mb=$((total / 1024))
echo "Footprint over process tree: $mb MB (limit $max MB)"
kill $tree 2>/dev/null
if [ "$mb" -le "$max" ]; then echo "RAM gate OK"; else echo "RAM gate FAILED"; exit 1; fi
