// Built by Hari - MIT License
// pcm-mac-helper: unprivileged macOS sensor reader for HariAI / PC Manager.
//   pcm-mac-helper snapshot            one JSON object, then exit
//   pcm-mac-helper stream --interval 2 newline-delimited JSON; exits when stdin closes or on SIGTERM
//   pcm-mac-helper static              slow-changing facts, once
// Schema: PC-Manager docs/MAC.md section 3. Third-party notices: docs/THIRD-PARTY-MAC.md.

import Foundation

let helperVersion = "1.0.0"

func jsonLine(_ obj: [String: Any], pretty: Bool) -> String {
    var opts: JSONSerialization.WritingOptions = [.sortedKeys]
    if pretty { opts.insert(.prettyPrinted) }
    guard JSONSerialization.isValidJSONObject(obj),
          let data = try? JSONSerialization.data(withJSONObject: obj, options: opts),
          let s = String(data: data, encoding: .utf8) else {
        return "{\"schema\":1,\"platform\":\"darwin\",\"error\":\"json_encode_failed\"}"
    }
    return s
}

func emit(_ s: String) {
    print(s)
    fflush(stdout)
}

// MARK: - CPU topology

struct Topology {
    var logical: Int
    var physical: Int
    var efficiency: Int   // 0 on Intel
    var performance: Int
}

func readTopology() -> Topology {
    let logical = sysctlInt("hw.logicalcpu") ?? ProcessInfo.processInfo.processorCount
    let physical = sysctlInt("hw.physicalcpu") ?? logical
    var eff = 0
    var perf = logical
    if isAppleSilicon, let levels = sysctlInt("hw.nperflevels"), levels >= 2 {
        // Level 0 is the fastest cluster, the last level is the efficiency cluster.
        eff = sysctlInt("hw.perflevel\(levels - 1).logicalcpu") ?? 0
        perf = max(logical - eff, 0)
    }
    return Topology(logical: logical, physical: physical, efficiency: eff, performance: perf)
}

// MARK: - Collector

final class Collector {
    let intervalSec: Double
    private var tick = 0
    private let topo = readTopology()
    private let chipName: String
    private let cpuLoad = CPULoadReader()
    private let sensors = SensorReader()
    private let freqs: FrequencyTables
    private let ioreport: IOReportSampler?
    private var lastNet: (t: Double, rx: UInt64, tx: UInt64)? = nil
    private var lastDisk: (t: Double, r: UInt64, w: UInt64)? = nil

    init(intervalSec: Double) {
        self.intervalSec = intervalSec
        self.chipName = sysctlString("machdep.cpu.brand_string") ?? "Unknown CPU"
        if isAppleSilicon {
            let f = loadFrequencyTables()
            self.freqs = f
            self.ioreport = IOReportSampler(freqs: f)
        } else {
            self.freqs = FrequencyTables()
            self.ioreport = nil
        }
        // Baselines so the first tick already has deltas.
        cpuLoad.prime()
        ioreport?.prime()
        if let n = readNetworkCounters() { lastNet = (monotonicSeconds(), n.rx, n.tx) }
        if let d = readDiskCounters() { lastDisk = (monotonicSeconds(), d.read, d.write) }
    }

    private func avg(_ v: [Double]) -> Double? {
        return v.isEmpty ? nil : v.reduce(0, +) / Double(v.count)
    }

    func collect() -> [String: Any] {
        tick += 1
        let now = Date()
        let t = monotonicSeconds()

        let loads = cpuLoad.read() ?? []
        let ior = ioreport?.read()
        let sens = sensors.read()
        let ram = readRAM()
        let gpu = readGPU()
        let bat = readBattery()

        // CPU
        var cores: [[String: Any]] = []
        let eCount = min(topo.efficiency, loads.count)
        for (i, l) in loads.enumerated() {
            var kind: Any = NSNull()
            if isAppleSilicon && topo.efficiency > 0 { kind = i < eCount ? "E" : "P" }   // E cores are listed first (verify on hardware)
            cores.append(["core": i + 1, "load": num(l), "clockMHz": NSNull(), "kind": kind])
        }
        var clusters: [[String: Any]] = []
        if isAppleSilicon && topo.efficiency > 0 && !loads.isEmpty {
            clusters.append(["name": "E", "load": num(avg(Array(loads.prefix(eCount)))), "clockMHz": num(ior?.eClockMHz, 1)])
            clusters.append(["name": "P", "load": num(avg(Array(loads.dropFirst(eCount)))), "clockMHz": num(ior?.pClockMHz, 1)])
        }
        var clockAvg: Double? = nil
        if isAppleSilicon {
            var weighted = 0.0
            var n = 0.0
            if let e = ior?.eClockMHz, topo.efficiency > 0 { weighted += e * Double(topo.efficiency); n += Double(topo.efficiency) }
            if let p = ior?.pClockMHz, topo.performance > 0 { weighted += p * Double(topo.performance); n += Double(topo.performance) }
            if n > 0 { clockAvg = weighted / n }
        } else if let hz = sysctlInt("hw.cpufrequency") {
            clockAvg = Double(hz) / 1_000_000
        }
        let cpu: [String: Any] = [
            "name": chipName,
            "load": num(avg(loads)),
            "packageTemp": num(sens.cpuTemp),
            "packagePower": num(ior?.cpuW),
            "clockAvgMHz": num(clockAvg, 1),
            "cores": cores,
            "clusters": clusters
        ]

        // GPU
        var gpuName: String? = gpu.name
        if gpuName == nil && isAppleSilicon { gpuName = chipName + " GPU" }
        let gpuDict: [String: Any] = [
            "name": str(gpuName),
            "temp": num(sens.gpuTemp),
            "load": num(gpu.load),
            "coreClockMHz": num(ior?.gpuClockMHz, 1),
            "power": num(ior?.gpuW),
            "vramUsedMB": NSNull(),
            "vramTotalMB": NSNull()
        ]

        // Fans
        var fans: [[String: Any]] = []
        for f in sens.fans {
            var pct: Any = NSNull()
            if let mx = f.maxRpm, mx > 0 { pct = Int(max(0, min(100, (f.rpm / mx * 100).rounded()))) }
            fans.append(["name": f.name, "rpm": num(f.rpm, 1), "pct": pct, "minRpm": num(f.minRpm, 1), "maxRpm": num(f.maxRpm, 1)])
        }

        // Temps
        var temps: [String: Any] = [:]
        for (k, v) in sens.temps { temps[k] = num(v) }

        // RAM
        var ramDict: [String: Any] = [:]
        if let r = ram {
            ramDict = ["usedGB": num(r.usedGB), "availableGB": num(r.availableGB), "totalGB": num(r.totalGB),
                       "loadPct": Int(r.loadPct.rounded()), "app": num(r.appGB), "wired": num(r.wiredGB),
                       "compressed": num(r.compressedGB), "swapUsedGB": num(r.swapUsedGB, 100), "pressure": r.pressure]
        } else {
            ramDict = ["usedGB": NSNull(), "availableGB": NSNull(), "totalGB": NSNull(), "loadPct": NSNull(),
                       "app": NSNull(), "wired": NSNull(), "compressed": NSNull(), "swapUsedGB": NSNull(), "pressure": NSNull()]
        }

        // Disk I/O (total of all physical drives, attached to the first volume)
        var readBps: Double? = nil
        var writeBps: Double? = nil
        if let d = readDiskCounters() {
            if let last = lastDisk, t > last.t {
                readBps = d.read >= last.r ? Double(d.read - last.r) / (t - last.t) : nil
                writeBps = d.write >= last.w ? Double(d.write - last.w) / (t - last.t) : nil
            }
            lastDisk = (t, d.read, d.write)
        }
        var drives: [[String: Any]] = []
        for (i, v) in readVolumes().enumerated() {
            drives.append([
                "name": v.name, "letters": [v.mount],
                "temp": i == 0 ? num(sens.temps["SSD"]) : (NSNull() as Any),
                "totalGB": num(v.totalGB), "usedGB": num(v.usedGB), "freeGB": num(v.freeGB),
                "lifePct": NSNull(),
                "readBps": i == 0 ? num(readBps, 1) : (NSNull() as Any),
                "writeBps": i == 0 ? num(writeBps, 1) : (NSNull() as Any)
            ])
        }

        // Network
        var up: Double? = nil
        var down: Double? = nil
        if let n = readNetworkCounters() {
            if let last = lastNet, t > last.t {
                up = n.tx >= last.tx ? Double(n.tx - last.tx) / (t - last.t) : nil
                down = n.rx >= last.rx ? Double(n.rx - last.rx) / (t - last.t) : nil
            }
            lastNet = (t, n.rx, n.tx)
        }

        // Battery
        let battery: [String: Any] = [
            "present": bat.present, "percent": num(bat.percent, 1), "charging": bool(bat.charging),
            "onAC": bool(bat.onAC), "cycles": int(bat.cycles), "healthPct": num(bat.healthPct, 1),
            "designMAh": num(bat.designMAh, 1), "maxMAh": num(bat.maxMAh, 1), "tempC": num(bat.tempC),
            "watts": num(bat.watts), "voltage": num(bat.voltage), "adapterWatts": num(bat.adapterWatts, 1),
            "timeToEmptyMin": int(bat.timeToEmptyMin)
        ]

        let formatter = ISO8601DateFormatter()
        var out: [String: Any] = [:]
        out["schema"] = 1
        out["platform"] = "darwin"
        out["arch"] = archName
        out["timestamp"] = formatter.string(from: now)
        out["epochMs"] = Int(now.timeIntervalSince1970 * 1000)
        out["uptimeSec"] = Int(ProcessInfo.processInfo.systemUptime)
        var collector: [String: Any] = [:]
        collector["version"] = helperVersion
        collector["pid"] = Int(getpid())
        collector["elevated"] = geteuid() == 0
        collector["source"] = isAppleSilicon ? "iokit+ioreport+hid" : "iokit+smc"
        collector["intervalSec"] = intervalSec
        collector["tick"] = tick
        out["collector"] = collector
        out["cpu"] = cpu
        out["gpu"] = gpuDict
        var ane: [String: Any] = [:]
        ane["power"] = num(ior?.aneW)
        out["ane"] = ane
        out["fans"] = fans
        out["temps"] = temps
        out["ram"] = ramDict
        out["drives"] = drives
        var network: [String: Any] = [:]
        network["upBps"] = num(up, 1)
        network["downBps"] = num(down, 1)
        out["network"] = network
        out["battery"] = battery
        var power: [String: Any] = [:]
        power["systemW"] = num(sens.systemW)
        power["cpuW"] = num(ior?.cpuW)
        power["gpuW"] = num(ior?.gpuW)
        power["aneW"] = num(ior?.aneW)
        power["dramW"] = num(ior?.dramW)
        out["power"] = power
        out["session"] = NSNull()
        return out
    }
}

// MARK: - static

func staticInfo() -> [String: Any] {
    let topo = readTopology()
    let bat = readBattery()
    var vols: [[String: Any]] = []
    for v in readVolumes() {
        vols.append(["name": v.name, "mount": v.mount, "totalGB": num(v.totalGB)])
    }
    let os = ProcessInfo.processInfo.operatingSystemVersion
    let chip = sysctlString("machdep.cpu.brand_string") ?? "Unknown CPU"
    return [
        "schema": 1,
        "platform": "darwin",
        "arch": archName,
        "helperVersion": helperVersion,
        "model": str(sysctlString("hw.model")),
        "chip": chip,
        "osVersion": "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)",
        "cores": ["logical": topo.logical, "physical": topo.physical,
                  "performance": int(isAppleSilicon && topo.efficiency > 0 ? topo.performance : nil),
                  "efficiency": int(isAppleSilicon && topo.efficiency > 0 ? topo.efficiency : nil)] as [String: Any],
        "ramTotalGB": num(sysctlInt("hw.memsize").map { Double($0) / 1_073_741_824 }),
        "gpuName": str(readGPU().name ?? (isAppleSilicon ? chip + " GPU" : nil)),
        "battery": ["present": bat.present, "designMAh": num(bat.designMAh, 1), "cycles": int(bat.cycles)] as [String: Any],
        "disks": vols
    ]
}

// MARK: - CLI

func usage() -> Never {
    FileHandle.standardError.write("usage: pcm-mac-helper snapshot | stream [--interval SECONDS] | static\n".data(using: .utf8)!)
    exit(2)
}

func parseInterval(_ args: [String]) -> Double {
    var value = 2.0
    var i = 0
    while i < args.count {
        let a = args[i]
        if a == "--interval", i + 1 < args.count {
            value = Double(args[i + 1]) ?? value
            i += 1
        } else if a.hasPrefix("--interval=") {
            value = Double(a.dropFirst("--interval=".count)) ?? value
        }
        i += 1
    }
    return min(max(value, 0.5), 3600)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else { usage() }

switch command {
case "snapshot":
    let c = Collector(intervalSec: 0)
    Thread.sleep(forTimeInterval: 0.25)   // IOReport and CPU load need two samples
    emit(jsonLine(c.collect(), pretty: false))
    exit(0)

case "static":
    emit(jsonLine(staticInfo(), pretty: false))
    exit(0)

case "stream":
    let interval = parseInterval(Array(args.dropFirst()))
    // Exit when stdin closes (the parent process died or closed the pipe).
    let watcher = Thread {
        while true {
            let d = FileHandle.standardInput.availableData
            if d.isEmpty { exit(0) }
        }
    }
    watcher.start()
    let c = Collector(intervalSec: interval)
    Thread.sleep(forTimeInterval: 0.3)
    var next = monotonicSeconds()
    while true {
        emit(jsonLine(c.collect(), pretty: false))
        next += interval
        let wait = next - monotonicSeconds()
        if wait > 0 { Thread.sleep(forTimeInterval: wait) } else { next = monotonicSeconds() }
    }

default:
    usage()
}
