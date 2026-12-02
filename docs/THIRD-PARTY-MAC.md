<!-- Built by Hari - MIT License -->
# Third-party notices (macOS build)

`pcm-mac-helper` (`native/mac-helper/`) contains code adapted from the projects below. The "Stats" name and icon are not used.

## Stats (exelban/stats), MIT

Adapted into `smc.swift` (SMC access, read-only), `sensor_table.swift` (sensor key table), `sensors.swift`, `ioreport.swift`
(IOReport power and CPU frequency residency), `system.swift` (RAM, battery, disk I/O logic) and `bridge.h` (private API prototypes).
Each adapted file keeps Stats' copyright notice in its header.

- Source: https://github.com/exelban/stats (checked at `master`, v3.1.x)
- Copyright (c) 2019 Serhiy Mytrovtsiy

```
MIT License

Copyright (c) 2019 Serhiy Mytrovtsiy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## StatsBar (shank03/StatsBar), MIT

Stats' IOReport frequency reader is "inspired by" StatsBar's `IOReport.swift`, and `ioreport.swift` follows the same approach.
StatsBar's license was checked (GitHub reports MIT), so porting is compatible. No StatsBar file is copied verbatim; the notice is
reproduced here because the approach is derived from it.

- Source: https://github.com/shank03/StatsBar
- Copyright (c) 2019 Serhiy Mytrovtsiy (as printed in its LICENSE file)

```
MIT License

Copyright (c) 2019 Serhiy Mytrovtsiy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Not ported, written fresh

- `reader.m` (Apple Silicon HID temperatures): Stats' `Modules/Sensors/reader.m` says it is "Based on" yujitach/MenuMeters, which is
  **GPL-2.0** (with parts BSD-3-Clause from freedomtan/sensors). To avoid any GPL question, this file was written from scratch against
  the same private API prototypes and shares no code with Stats' or MenuMeters' version.
- GPU frequency (the `voltage-states9` table and `GPUPH` residency channel) and the IOReport delta bookkeeping are written fresh.
- Everything else (CLI, JSON assembly, CPU load, network) is original to this project.

## Apple private APIs

IOReport (`libIOReport`) and `IOHIDEventSystemClient` are undocumented Apple interfaces. They work on current macOS but may change
in a major release, and are not allowed in App Store apps. This app ships outside the App Store.
