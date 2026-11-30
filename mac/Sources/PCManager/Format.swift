// Built by Hari - MIT License
// Number and text formatting. Missing values always show "-".

import Foundation
import PCMSensors

enum Fmt {
    static func percent(_ v: Double?) -> String {
        guard let v = v, v.isFinite else { return "-" }
        return String(format: "%.0f%%", v)
    }

    static func degrees(_ v: Double?) -> String {
        guard let v = v, v.isFinite else { return "-" }
        return String(format: "%.0f\u{00B0}C", v)
    }

    static func gigabytes(_ v: Double?) -> String {
        guard let v = v, v.isFinite else { return "-" }
        return String(format: "%.1f GB", v)
    }

    static func watts(_ v: Double?) -> String {
        guard let v = v, v.isFinite else { return "n/a" }   // power is not exposed on every Mac or macOS version; never show 0 W
        return String(format: "%.1f W", v)
    }

    static func bytes(_ n: Int64) -> String {
        return ByteCountFormatter.string(fromByteCount: max(0, n), countStyle: .file)
    }

    static func rate(_ bps: Double?) -> String {
        guard let b = bps, b.isFinite else { return "-" }
        return bytes(Int64(max(0, min(b, 1e15)))) + "/s"
    }

    /// Text shown next to the menu bar icon, for example "CPU 12%  RAM 57%  48\u{00B0}C".
    static func menuBarText(_ s: LiveSample?) -> String {
        guard let s = s else { return "PC Manager" }
        var parts: [String] = []
        if let c = s.cpuLoad, c.isFinite { parts.append(String(format: "CPU %.0f%%", c)) }
        if let r = s.ramLoadPct, r.isFinite { parts.append(String(format: "RAM %.0f%%", r)) }
        if let t = s.cpuTemp ?? s.gpuTemp, t.isFinite { parts.append(String(format: "%.0f\u{00B0}C", t)) }
        return parts.isEmpty ? "PC Manager" : parts.joined(separator: "  ")
    }
}
