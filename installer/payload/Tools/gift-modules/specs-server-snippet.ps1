# PC Manager - exact specs endpoint (add-on module for server.ps1, PowerShell 5.1 compatible).
# Read-only, user level: CIM/WMI, the registry and nvidia-smi. Never changes anything on the PC.
# Writes one file: <app>\specs.json (atomic: .tmp then replace), refreshed at most once a day.
#
# Routes (GET, after the server's token/origin checks):
#   /api/specs              -> specs WITHOUT any serial numbers (safe for snapshots / previews)
#   /api/specs?serials=1    -> adds { serials: {...} } (system, board, gpu, ram sticks, disks)
#   add &refresh=1          -> collect again now (otherwise the cached file is used for 24 h)
#
# Serial numbers live only in the "serials" object, so anything that copies /api/specs
# (for example a preview builder) never sees them unless it explicitly asks for ?serials=1.

function Get-HGSpecsClean($v) {
    if ($null -eq $v) { return $null }
    $s = ("$v" -replace '\s+', ' ').Trim().TrimEnd('.')
    if (-not $s) { return $null }
    if ($s -match '^(0+|N/?A|\[N/A\]|None|Default string|To be filled by O\.?E\.?M\.?|System Serial Number|Not Specified|x\.x|Unknown|0x0+)$') { return $null }
    $s
}

function Invoke-HGSpecsExe([string]$exe, [string]$argLine, [int]$ms = 8000) {
    if (-not (Test-Path -LiteralPath $exe)) { return $null }
    if (Get-Command Invoke-HGCapture -ErrorAction SilentlyContinue) {
        $r = Invoke-HGCapture $exe $argLine $ms
        if ($r.timedOut) { return $null }
        return "$($r.out)"
    }
    try { return ((& $exe ($argLine -split ' ')) -join "`n") } catch { return $null }
}

# ---------- reference data (empty in the generic package; filled per PC by Hari) ----------
# Only values a page states are recorded. Anything a page does not state is left out, and the app shows "Not listed".
# JEDEC JEP106 module maker IDs, as SMBIOS type 17 stores them: low byte = bank (continuation count, parity bit ignored), high byte = code.
function Get-HGSpecsJedecName([int]$bank, [int]$code) {
    $c = $code -band 0x7F
    $t = @{ '1:2C' = 'Micron Technology'; '1:4E' = 'Samsung'; '1:2D' = 'SK hynix'; '2:18' = 'Kingston'; '3:1E' = 'Corsair'; '5:4D' = 'G.Skill'; '5:6F' = 'Team Group Inc.'
        '6:1B' = 'Crucial Technology'; '3:16' = 'Patriot Memory'; '5:05' = 'Apacer Technology'; '7:51' = 'Lexar'; '11:19' = 'ADATA Technology' }
    $k = "{0}:{1:X2}" -f $bank, $c
    if ($t.ContainsKey($k)) { return $t[$k] }
    $null
}
function Get-HGSpecsJedec($m) {
    # Win32_PhysicalMemory.Manufacturer is sometimes a raw hex ID (e.g. 04EF) instead of a name
    if (-not $m) { return $null }
    $k = ($m -replace '^0x', '').Trim().ToUpper()
    if ($k -match '^[0-9A-F]{4}$') { $n = Get-HGSpecsJedecName ((([Convert]::ToInt32($k.Substring(0, 2), 16)) -band 0x7F) + 1) ([Convert]::ToInt32($k.Substring(2, 2), 16)); if ($n) { return $n }; return "JEDEC code $k" }
    $m
}
# SMBIOS type 17 (memory device) straight from the firmware tables: user-level read, no admin.
function Get-HGSpecsSmbiosMem {
    $out = @()
    try {
        $t = Get-CimInstance -Namespace root\wmi -ClassName MSSmBios_RawSMBiosTables -ErrorAction Stop | Select-Object -First 1
        $b = [byte[]]$t.SMBiosData; $i = 0
        while ($i -lt $b.Length - 4) {
            $type = $b[$i]; $len = $b[$i + 1]; if ($len -lt 4) { break }
            $strs = New-Object System.Collections.Generic.List[string]; $sb = New-Object System.Text.StringBuilder; $j = $i + $len
            if ($j + 1 -lt $b.Length -and $b[$j] -eq 0 -and $b[$j + 1] -eq 0) { $j += 2 }
            else {
                while ($j -lt $b.Length - 1) {
                    if ($b[$j] -eq 0) { $strs.Add($sb.ToString()); [void]$sb.Clear(); if ($b[$j + 1] -eq 0) { $j += 2; break } } else { [void]$sb.Append([char]$b[$j]) }
                    $j++
                }
            }
            if ($type -eq 17 -and $len -ge 0x28) {
                $str = { param($n) if ($n -gt 0 -and $n -le $strs.Count) { $strs[$n - 1].Trim() } else { '' } }
                $size = [BitConverter]::ToUInt16($b, $i + 0x0C)
                if ($size -ne 0 -and $size -ne 0xFFFF) {
                    $r = [ordered]@{ locator = (& $str $b[$i + 0x10]); bank = (& $str $b[$i + 0x11]); maker = (& $str $b[$i + 0x17]); part = (& $str $b[$i + 0x1A])
                        configuredMV = [int][BitConverter]::ToUInt16($b, $i + 0x26); jedecId = $null; jedecName = $null }
                    if ($len -ge 0x2E) {
                        $lo = $b[$i + 0x2C]; $hi = $b[$i + 0x2D]
                        if ($lo -or $hi) { $r.jedecId = '{0:X2}{1:X2}' -f $lo, $hi; $r.jedecName = Get-HGSpecsJedecName (($lo -band 0x7F) + 1) $hi }
                    }
                    $out += $r
                }
            }
            if ($type -eq 127) { break }
            $i = $j
        }
    } catch { }
    @($out)
}
function Get-HGSpecsLhmDimms {
    # names the elevated collector (LibreHardwareMonitor) read from each stick's SPD chip, e.g. "RAM module (#1)"
    try {
        $f = Join-Path $State.AppDir 'telemetry\live.json'
        $j = [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) | ConvertFrom-Json
        return @($j.ram.dimms | Where-Object { $_.name } | ForEach-Object { "$($_.name)" })
    } catch { return @() }
}
function Get-HGSpecsRefRam($mfr, $part) {
    # generic package: no reference data for a particular PC
    $null
}
function Get-HGSpecsRefDisk($model) {
    # generic package: no reference data for a particular PC
    $null
}
function Get-HGSpecsListing {
    # generic package: no reference data for a particular PC
    $null
}

function Get-HGSpecsCollect {
    $o = [ordered]@{ ok = $true; schema = 3; generatedAt = (Get-Date).ToString('s'); notes = @() }
    $ser = [ordered]@{ system = $null; board = $null; gpu = $null; ram = [ordered]@{}; disks = [ordered]@{} }

    # ---------- processor ----------
    try {
        $c = Get-CimInstance Win32_Processor -ErrorAction Stop | Select-Object -First 1
        $name = ("$($c.Name)" -replace '\s+', ' ').Trim()
        $cpu = [ordered]@{
            name = $name; vendor = $(if ($c.Manufacturer -match 'AMD') { 'AMD' } elseif ($c.Manufacturer -match 'Intel') { 'Intel' } else { "$($c.Manufacturer)" })
            cores = [int]$c.NumberOfCores; threads = [int]$c.NumberOfLogicalProcessors
            baseGHz = [Math]::Round([double]$c.MaxClockSpeed / 1000, 1); boostGHz = $null
            l2MB = [Math]::Round([double]$c.L2CacheSize / 1024, 1); l3MB = [Math]::Round([double]$c.L3CacheSize / 1024, 1)
            socket = Get-HGSpecsClean $c.SocketDesignation; clockSource = 'Windows'
        }
        # Windows reports the base clock only; the boost clock comes from the maker's spec sheet for known chips.
        $known = @{ '7600X3D' = @(4.1, 4.7); '7800X3D' = @(4.2, 5.0); '9800X3D' = @(4.7, 5.2) }
        foreach ($k in $known.Keys) { if ($name -match $k) { $cpu.baseGHz = $known[$k][0]; $cpu.boostGHz = $known[$k][1]; $cpu.clockSource = 'AMD spec sheet' } }
        $o.cpu = $cpu
    } catch { $o.notes += 'cpu: ' + $_.Exception.Message }

    # ---------- graphics ----------
    try {
        $vc = @(Get-CimInstance Win32_VideoController -ErrorAction Stop | Where-Object { $_.PNPDeviceID -match '^PCI\\' })
        $v = $vc | Where-Object { $_.Name -match 'NVIDIA|Radeon|Arc' } | Select-Object -First 1
        if (-not $v) { $v = $vc | Select-Object -First 1 }
        if ($v) {
            $partners = @{ '19DA' = 'ZOTAC'; '1458' = 'Gigabyte'; '1462' = 'MSI'; '1043' = 'ASUS'; '3842' = 'EVGA'; '10DE' = 'NVIDIA (Founders Edition)'; '1569' = 'Palit'; '196E' = 'PNY'; '1B4C' = 'Galax / KFA2'; '7377' = 'Colorful'; '1682' = 'XFX'; '1849' = 'ASRock'; '1DA2' = 'Sapphire'; '148C' = 'PowerColor'; '174B' = 'PC Partner'; '1ACC' = 'Point of View'; '10B0' = 'Gainward' }
            $sub = $null; $subVen = $null
            if ($v.PNPDeviceID -match 'SUBSYS_([0-9A-F]{4})([0-9A-F]{4})') { $sub = $Matches[1] + $Matches[2]; $subVen = $Matches[2] }
            $g = [ordered]@{ name = ("$($v.Name)").Trim(); partner = $(if ($subVen -and $partners[$subVen]) { $partners[$subVen] } else { $null }); subsystemId = $sub
                vramGB = $null; driver = "$($v.DriverVersion)"; nvidiaDriver = $null; vbios = $null }
            $smi = Join-Path $env:WINDIR 'System32\nvidia-smi.exe'
            $q = Invoke-HGSpecsExe $smi '--query-gpu=name,serial,vbios_version,driver_version,memory.total --format=csv,noheader,nounits'
            if ($q) {
                $f = @(($q -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -First 1) -split ',\s*')
                if ($f.Count -ge 5) {
                    $g.name = $f[0].Trim(); $ser.gpu = Get-HGSpecsClean $f[1]; $g.vbios = Get-HGSpecsClean $f[2]; $g.nvidiaDriver = Get-HGSpecsClean $f[3]
                    $mib = 0; if ([double]::TryParse($f[4].Trim(), [ref]$mib)) { $g.vramGB = [Math]::Round($mib / 1024) }
                }
            }
            if (-not $g.vramGB) {
                # AdapterRAM is capped at 4 GB; the driver's registry value is exact
                try {
                    $cls = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
                    foreach ($k in (Get-ChildItem $cls -ErrorAction SilentlyContinue)) {
                        $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
                        if ($p.'HardwareInformation.qwMemorySize' -and $p.DriverDesc -eq $v.Name) { $g.vramGB = [Math]::Round([double]$p.'HardwareInformation.qwMemorySize' / 1GB) }
                    }
                } catch { }
            }
            $o.gpu = $g
        }
    } catch { $o.notes += 'gpu: ' + $_.Exception.Message }

    # ---------- motherboard + BIOS + system ----------
    try {
        $bb = Get-CimInstance Win32_BaseBoard -ErrorAction Stop | Select-Object -First 1
        $bi = Get-CimInstance Win32_BIOS -ErrorAction Stop | Select-Object -First 1
        $mf = ("$($bb.Manufacturer)" -replace ' Technology Co\., Ltd\.?$', '').Trim()
        $bd = $null; try { $bd = ([datetime]$bi.ReleaseDate).ToString('yyyy-MM-dd') } catch { }
        $o.board = [ordered]@{ manufacturer = $mf; product = Get-HGSpecsClean $bb.Product; revision = Get-HGSpecsClean $bb.Version
            biosVendor = Get-HGSpecsClean $bi.Manufacturer; biosVersion = Get-HGSpecsClean $bi.SMBIOSBIOSVersion; biosDate = $bd }
        $ser.board = Get-HGSpecsClean $bb.SerialNumber
        $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop
        $cp = Get-CimInstance Win32_ComputerSystemProduct -ErrorAction Stop | Select-Object -First 1
        $o.system = [ordered]@{ manufacturer = Get-HGSpecsClean $cs.Manufacturer; brand = Get-HGSpecsClean $cs.SystemFamily; model = Get-HGSpecsClean $cs.Model
            sku = Get-HGSpecsClean $cs.SystemSKUNumber; version = Get-HGSpecsClean $cp.Version }
        $ser.system = Get-HGSpecsClean $bi.SerialNumber
        if (-not $ser.system) { $ser.system = Get-HGSpecsClean $cp.IdentifyingNumber }
    } catch { $o.notes += 'board: ' + $_.Exception.Message }

    # ---------- memory ----------
    try {
        $types = @{ 20 = 'DDR'; 21 = 'DDR2'; 24 = 'DDR3'; 26 = 'DDR4'; 34 = 'DDR5'; 35 = 'LPDDR5' }
        $st = @(); $i = 0
        foreach ($m in @(Get-CimInstance Win32_PhysicalMemory -ErrorAction Stop)) {
            $i++; $id = "ram$i"
            $st += [ordered]@{ id = $id; slot = ("$($m.DeviceLocator)").Trim(); bank = ("$($m.BankLabel)").Trim(); manufacturer = Get-HGSpecsJedec (Get-HGSpecsClean $m.Manufacturer)
                part = Get-HGSpecsClean $m.PartNumber; capacityGB = [Math]::Round([double]$m.Capacity / 1GB)
                ratedMTs = $(if ($m.Speed) { [int]$m.Speed } else { $null }); configuredMTs = $(if ($m.ConfiguredClockSpeed) { [int]$m.ConfiguredClockSpeed } else { $null })
                type = $(if ($types[[int]$m.SMBIOSMemoryType]) { $types[[int]$m.SMBIOSMemoryType] } else { $null }) }
            $ser.ram[$id] = Get-HGSpecsClean $m.SerialNumber
        }
        # match SMBIOS records and the collector's SPD names to the WMI sticks (same order: by channel, then slot)
        $smb = @(Get-HGSpecsSmbiosMem); $lhm = @(Get-HGSpecsLhmDimms)
        $tot = 0; $chan = @{}; $below = $false; $n = 0
        foreach ($s in $st) {
            $tot += $s.capacityGB
            $s.company = $null; $s.companySource = $null; $s.jedecId = $null; $s.voltage = $null; $s.spdName = $null; $s.slotName = $null
            $rec = $smb | Where-Object { $_.bank -eq $s.bank -and $_.locator -eq $s.slot } | Select-Object -First 1
            if ($rec) {
                $s.jedecId = $rec.jedecId
                if ($rec.jedecName) { $s.company = $rec.jedecName; $s.companySource = "JEDEC maker ID $($rec.jedecId) in the memory record" }
                if ($rec.configuredMV) { $s.voltage = [Math]::Round($rec.configuredMV / 1000, 2) }
            }
            if ($n -lt $lhm.Count) { $s.spdName = $lhm[$n] -replace '\s+\(#\d+\)$', '' }
            if (-not $s.company -and $s.spdName -match '^(.+?)\s+-\s+') { $s.company = $Matches[1]; $s.companySource = 'SPD chip on the stick' }
            if (-not $s.company) { $s.company = $s.manufacturer }
            # SMBIOS locators count from 0, so "DIMM 1" in channel A is the second channel A slot (A2)
            if ($s.bank -match 'CHANNEL\s*([A-Z])') {
                $ch = $Matches[1]; $chan[$ch] = 1
                if ($s.slot -match 'DIMM\s*(\d+)') { $s.slotName = $ch + ([int]$Matches[1] + 1) }
            }
            if ($s.ratedMTs -and $s.configuredMTs -and $s.configuredMTs -lt $s.ratedMTs) { $below = $true }
            $s.spec = Get-HGSpecsRefRam $s.manufacturer $s.part
            $n++
        }
        $o.memory = [ordered]@{ totalGB = $tot; channels = @($chan.Keys | Sort-Object); dualChannel = ($chan.Count -ge 2)
            runningAtRated = (-not $below); sticks = @($st) }
    } catch { $o.notes += 'memory: ' + $_.Exception.Message }

    # ---------- storage (internal drives; USB sticks are skipped) ----------
    try {
        $letters = @{}
        foreach ($p in @(Get-Partition -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter })) {
            $L = "$($p.DriveLetter)"; $lab = $null
            try { $lab = (Get-Volume -DriveLetter $L -ErrorAction Stop).FileSystemLabel } catch { }
            if (-not $letters.ContainsKey([int]$p.DiskNumber)) { $letters[[int]$p.DiskNumber] = @() }
            $letters[[int]$p.DiskNumber] += [ordered]@{ letter = $L + ':'; label = $lab }
        }
        $ds = @()
        foreach ($d in @(Get-CimInstance -Namespace root/Microsoft/Windows/Storage MSFT_PhysicalDisk -ErrorAction Stop | Sort-Object { [int]$_.DeviceId })) {
            $bus = [int]$d.CimInstanceProperties['BusType'].Value   # raw number: the Storage module re-types BusType/MediaType as text
            if ($bus -in 7, 12, 13, 14) { continue }   # USB, SD, MMC, virtual
            $media = [int]$d.CimInstanceProperties['MediaType'].Value
            $kind = if ($bus -eq 17) { 'NVMe SSD' } elseif ($media -eq 4 -and $bus -eq 11) { 'SATA SSD' } elseif ($media -eq 4) { 'SSD' } elseif ($media -eq 3) { 'Hard drive (HDD)' } else { 'Drive' }
            $num = [int]$d.DeviceId; $id = "disk$num"
            $ds += [ordered]@{ id = $id; model = Get-HGSpecsClean $d.FriendlyName; type = $kind; bus = $(switch ($bus) { 17 { 'NVMe (PCIe)' } 11 { 'SATA' } 8 { 'RAID' } default { "bus $bus" } })
                capacityGB = [Math]::Round([double]$d.Size / 1e9); firmware = Get-HGSpecsClean $d.FirmwareVersion; letters = @($letters[$num]) }
            $h = "$($d.CimInstanceProperties['HealthStatus'].Value)"
            $ds[-1].health = $(switch ($h) { '0' { 'Healthy' } '1' { 'Warning' } '2' { 'Unhealthy' } default { $null } })
            $ds[-1].wear = $null; $ds[-1].wearNote = 'Wear level needs admin rights, so it is shown after the morning setup.'
            $ds[-1].spec = Get-HGSpecsRefDisk $ds[-1].model
            $sn = Get-HGSpecsClean $d.SerialNumber
            $ds[-1].serialKind = $(if ($sn -match '^[0-9A-F]{4}(_[0-9A-F]{4}){3,}') { 'nvme-id' } else { 'serial' })
            if ($sn) { $sn = ($sn -replace '^(0000_)+', '') }   # NVMe IDs come padded with zero groups
            $ser.disks[$id] = $sn
        }
        $o.storage = @($ds)
    } catch { $o.notes += 'storage: ' + $_.Exception.Message }

    # ---------- network, audio ----------
    try {
        $seen = @{}; $net = @()
        foreach ($a in @(Get-NetAdapter -Physical -ErrorAction Stop)) {
            $m = ("$($a.InterfaceDescription)" -replace '\s+#\d+$', '').Trim()
            if ($seen[$m]) { continue }; $seen[$m] = 1
            $net += [ordered]@{ model = $m; kind = $(if ($a.PhysicalMediaType -match '802\.11|Wireless' -or $m -match 'Wi-?Fi|Wireless') { 'Wi-Fi' } elseif ($m -match 'Bluetooth') { 'Bluetooth' } else { 'Wired (Ethernet)' }) }
        }
        $o.network = @($net)
    } catch { $o.notes += 'network: ' + $_.Exception.Message }
    try {
        $o.audio = @(Get-CimInstance Win32_SoundDevice -ErrorAction Stop | Where-Object { $_.Name -notmatch 'Virtual' } | ForEach-Object { ("$($_.Name)").Trim() } | Select-Object -Unique)
    } catch { $o.notes += 'audio: ' + $_.Exception.Message }

    # ---------- Windows ----------
    try {
        $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
        $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop
        $inst = $null; try { $inst = ([datetime]$os.InstallDate).ToString('yyyy-MM-dd') } catch { }
        $o.windows = [ordered]@{ edition = ("$($os.Caption)" -replace '^Microsoft ', '').Trim(); version = Get-HGSpecsClean $cv.DisplayVersion
            build = "$($cv.CurrentBuild).$($cv.UBR)"; arch = "$($os.OSArchitecture)"; installDate = $inst }
    } catch { $o.notes += 'windows: ' + $_.Exception.Message }

    $o.listing = Get-HGSpecsListing
    $o.serials = $ser
    $o
}

function Get-HGSpecsFile { Join-Path $State.AppDir 'specs.json' }

function Get-HGSpecsData([bool]$force = $false) {
    $file = Get-HGSpecsFile
    $fi = New-Object IO.FileInfo($file)
    if (-not $force -and $fi.Exists -and ((Get-Date) - $fi.LastWriteTime).TotalHours -lt 24) {
        try { $d = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8) | ConvertFrom-Json; if ($d.schema -eq 3) { return $d } } catch { }
    }
    $d = Get-HGSpecsCollect
    try {
        $tmp = $file + '.tmp'
        [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $d -Depth 8), (New-Object Text.UTF8Encoding($false)))
        if ([IO.File]::Exists($file)) { [IO.File]::Replace($tmp, $file, [NullString]::Value) } else { [IO.File]::Move($tmp, $file) }
    } catch { if (Get-Command Write-HGLog -ErrorAction SilentlyContinue) { Write-HGLog "specs: could not save specs.json: $($_.Exception.Message)" } }
    # return the parsed form so cached and fresh answers have the same shape
    try { return (ConvertTo-Json -InputObject $d -Depth 8 | ConvertFrom-Json) } catch { return $d }
}

function Get-HGSpecsPublic($d, [bool]$withSerials) {
    $out = [ordered]@{}
    foreach ($p in $d.PSObject.Properties) { if ($p.Name -ne 'serials') { $out[$p.Name] = $p.Value } }
    if ($withSerials) { $out.serials = $d.serials }
    $out
}

function Invoke-HGExtraRouteSpecs($ctx, $method, $ep, $body) {
    if ($method -ne 'GET' -or $ep -ne 'specs') { return $false }
    $q = $ctx.Request.QueryString
    $force = "$($q['refresh'])" -eq '1'
    $key = 'specs-data'
    if ($force) { $State.Cache.Remove($key) }
    $d = if (Get-Command Get-HGCached -ErrorAction SilentlyContinue) { Get-HGCached $key 3600 { Get-HGSpecsData $force } } else { Get-HGSpecsData $force }
    if (-not $d) { Send-HGJson $ctx @{ ok = $false; message = 'Specs are still being read. Try again in a few seconds.' } 503; return $true }
    Send-HGJson $ctx (Get-HGSpecsPublic $d ("$($q['serials'])" -eq '1'))
    $true
}
