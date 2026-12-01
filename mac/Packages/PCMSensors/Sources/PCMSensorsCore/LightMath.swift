// Built by Hari - MIT License
// Pure math for the lightweight menu-bar reader (portable, tested on Windows): CPU tick deltas and RAM percent.

import Foundation

public struct HostTicks: Sendable, Equatable {
    public var user: UInt32, system: UInt32, idle: UInt32, nice: UInt32
    public init(user: UInt32, system: UInt32, idle: UInt32, nice: UInt32) {
        self.user = user; self.system = system; self.idle = idle; self.nice = nice
    }
}

public enum LightMath {
    /// Whole-machine CPU load percent between two tick snapshots (counters wrap at 32 bits). nil when no time passed.
    public static func cpuLoad(prev: HostTicks, cur: HostTicks) -> Double? {
        let u = Double(cur.user &- prev.user), s = Double(cur.system &- prev.system)
        let n = Double(cur.nice &- prev.nice), i = Double(cur.idle &- prev.idle)
        let total = u + s + n + i
        guard total > 0 else { return nil }
        return min(max((u + s + n) / total * 100, 0), 100)
    }

    /// Used RAM percent from page counts, same formula as the full collector
    /// (active + inactive + speculative + wired + compressed - purgeable - external).
    public static func ramLoadPct(totalBytes: Double, pageSize: Double, active: Double, inactive: Double, speculative: Double,
                                  wired: Double, compressed: Double, purgeable: Double, external: Double) -> Double? {
        guard totalBytes > 0 else { return nil }
        let used = (active + inactive + speculative + wired + compressed - purgeable - external) * pageSize
        return min(max(used, 0), totalBytes) / totalBytes * 100
    }
}
