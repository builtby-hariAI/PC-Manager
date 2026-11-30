#!/bin/bash
# Built by Hari - MIT License
# Validate pcm-mac-helper output: required keys, schema 1, finite numbers. Usage: validate.sh snapshot.json [static.json]
set -euo pipefail
/usr/bin/python3 - "$@" <<'PY'
import json, sys, math

snap = json.load(open(sys.argv[1]))
need = ["schema","platform","arch","timestamp","epochMs","uptimeSec","collector","cpu","gpu","ane","fans","temps",
        "ram","drives","network","battery","power","session"]
missing = [k for k in need if k not in snap]
assert not missing, "missing keys: %s" % missing
assert snap["schema"] == 1 and snap["platform"] == "darwin", "bad schema/platform"
assert snap["arch"] in ("arm64", "x86_64"), "bad arch"
for k in ("version","pid","elevated","source","intervalSec","tick"):
    assert k in snap["collector"], "collector." + k
assert snap["collector"]["elevated"] is False, "helper must run unprivileged"
for k in ("name","load","packageTemp","packagePower","clockAvgMHz","cores","clusters"):
    assert k in snap["cpu"], "cpu." + k
for k in ("name","temp","load","coreClockMHz","power","vramUsedMB","vramTotalMB"):
    assert k in snap["gpu"], "gpu." + k
for k in ("usedGB","availableGB","totalGB","loadPct","app","wired","compressed","swapUsedGB","pressure"):
    assert k in snap["ram"], "ram." + k
for k in ("present","percent","charging","onAC","cycles","healthPct","designMAh","maxMAh","tempC","watts","voltage","adapterWatts","timeToEmptyMin"):
    assert k in snap["battery"], "battery." + k
for k in ("systemW","cpuW","gpuW","aneW","dramW"):
    assert k in snap["power"], "power." + k
for k in ("upBps","downBps"):
    assert k in snap["network"], "network." + k
assert snap["ram"]["totalGB"] and snap["ram"]["totalGB"] > 0, "RAM total missing"
assert isinstance(snap["drives"], list), "drives not a list"
assert snap["cpu"]["cores"], "no cpu cores"

def walk(o, path=""):
    if isinstance(o, float):
        assert math.isfinite(o), "non-finite at " + path
    elif isinstance(o, dict):
        for k, v in o.items(): walk(v, path + "." + k)
    elif isinstance(o, list):
        for i, v in enumerate(o): walk(v, "%s[%d]" % (path, i))
walk(snap)

if len(sys.argv) > 2:
    st = json.load(open(sys.argv[2]))
    for k in ("schema","platform","arch","model","chip","osVersion","cores","ramTotalGB","battery","disks"):
        assert k in st, "static." + k

nulls = [k for k in ("packageTemp","packagePower","clockAvgMHz") if snap["cpu"][k] is None]
print("validate: OK (cpu nulls: %s; fans: %d; temps: %d; drives: %d)" % (nulls or "none", len(snap["fans"]), len(snap["temps"]), len(snap["drives"])))
PY
