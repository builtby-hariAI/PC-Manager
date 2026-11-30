// Built by Hari - MIT License
// Typed, UI-friendly view of one collector snapshot. Every value is optional: a missing sensor is nil, never an error.

import Foundation

public struct FanSample: Sendable, Equatable, Identifiable {
    public var id: String { name }
    public var name: String
    public var rpm: Double?
    public var maxRpm: Double?
}

public struct LiveSample: Sendable, Equatable {
    public var date: Date = Date()
    public var chip: String = ""
    public var cpuLoad: Double? = nil          // percent
    public var cpuTemp: Double? = nil          // degrees C
    public var cpuPowerW: Double? = nil
    public var gpuLoad: Double? = nil
    public var gpuTemp: Double? = nil
    public var ramUsedGB: Double? = nil
    public var ramTotalGB: Double? = nil
    public var ramLoadPct: Double? = nil
    public var ramPressure: String? = nil      // normal | warn | critical
    public var swapUsedGB: Double? = nil
    public var netDownBps: Double? = nil
    public var netUpBps: Double? = nil
    public var systemW: Double? = nil
    public var batteryPresent: Bool = false
    public var batteryPercent: Double? = nil
    public var batteryCharging: Bool? = nil
    public var batteryHealthPct: Double? = nil
    public var fans: [FanSample] = []
    public var temps: [String: Double] = [:]

    public init() {}

    private static func dbl(_ v: Any?) -> Double? {
        guard let n = v as? NSNumber else { return nil }   // NSNull is not an NSNumber
        let d = n.doubleValue
        return d.isFinite ? d : nil
    }

    /// Builds a sample from the schema-1 dictionary returned by `Collector.collect()`.
    public init(dict: [String: Any]) {
        if let ms = LiveSample.dbl(dict["epochMs"]) { date = Date(timeIntervalSince1970: ms / 1000) }
        let cpu = dict["cpu"] as? [String: Any] ?? [:]
        chip = cpu["name"] as? String ?? ""
        cpuLoad = LiveSample.dbl(cpu["load"])
        cpuTemp = LiveSample.dbl(cpu["packageTemp"])
        cpuPowerW = LiveSample.dbl(cpu["packagePower"])
        let gpu = dict["gpu"] as? [String: Any] ?? [:]
        gpuLoad = LiveSample.dbl(gpu["load"])
        gpuTemp = LiveSample.dbl(gpu["temp"])
        let ram = dict["ram"] as? [String: Any] ?? [:]
        ramUsedGB = LiveSample.dbl(ram["usedGB"])
        ramTotalGB = LiveSample.dbl(ram["totalGB"])
        ramLoadPct = LiveSample.dbl(ram["loadPct"])
        ramPressure = ram["pressure"] as? String
        swapUsedGB = LiveSample.dbl(ram["swapUsedGB"])
        let net = dict["network"] as? [String: Any] ?? [:]
        netDownBps = LiveSample.dbl(net["downBps"])
        netUpBps = LiveSample.dbl(net["upBps"])
        let power = dict["power"] as? [String: Any] ?? [:]
        systemW = LiveSample.dbl(power["systemW"])
        let bat = dict["battery"] as? [String: Any] ?? [:]
        batteryPresent = (bat["present"] as? Bool) ?? false
        batteryPercent = LiveSample.dbl(bat["percent"])
        batteryCharging = bat["charging"] as? Bool
        batteryHealthPct = LiveSample.dbl(bat["healthPct"])
        if let list = dict["fans"] as? [[String: Any]] {
            fans = list.map { f in
                FanSample(name: f["name"] as? String ?? "Fan", rpm: LiveSample.dbl(f["rpm"]), maxRpm: LiveSample.dbl(f["maxRpm"]))
            }
        }
        if let t = dict["temps"] as? [String: Any] {
            for (k, v) in t {
                if let d = LiveSample.dbl(v) { temps[k] = d }
            }
        }
    }
}

/// Owns a `Collector` and returns typed samples. Not thread-safe: call from one serial queue.
public final class SensorSampler: @unchecked Sendable {
    private var collector: Collector? = nil
    private let intervalSec: Double

    public init(intervalSec: Double = 2) {
        self.intervalSec = intervalSec
    }

    /// The first call primes baselines (about 0.3 s); later calls return deltas since the previous call.
    public func sample() -> LiveSample {
        let c: Collector
        if let existing = collector {
            c = existing
        } else {
            c = Collector(intervalSec: intervalSec)
            Thread.sleep(forTimeInterval: 0.3)
            collector = c
        }
        return LiveSample(dict: c.collect())
    }
}
