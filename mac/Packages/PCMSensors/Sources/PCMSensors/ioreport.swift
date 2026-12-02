// Built by Hari - MIT License
// IOReport power and frequency reader, adapted from exelban/stats (MIT):
//   Modules/CPU/readers.swift (FrequencyReader) and Modules/Sensors/readers.swift (Energy Model power).
// Original notice: Copyright (c) 2020 Serhiy Mytrovtsiy.
// Stats credits shank03/StatsBar (MIT, Copyright (c) 2019 Serhiy Mytrovtsiy) for the IOReport approach;
// the GPU frequency part and the delta bookkeeping here are written fresh. See docs/THIRD-PARTY-MAC.md.
// Uses Apple private API (libIOReport). Apple Silicon only; on Intel every value is nil.

import Foundation
import IOKit
import CPCMBridge

struct IOReportReading {
    var cpuW: Double? = nil
    var gpuW: Double? = nil
    var aneW: Double? = nil
    var dramW: Double? = nil
    var eClockMHz: Double? = nil
    var pClockMHz: Double? = nil
    var gpuClockMHz: Double? = nil
}

struct FrequencyTables {
    var e: [Double] = []
    var p: [Double] = []
    var gpu: [Double] = []
}

/// DVFS tables from the IORegistry "pmgr" node (Stats SystemKit.getFrequencies).
func loadFrequencyTables() -> FrequencyTables {
    var tables = FrequencyTables()
    var iterator = io_iterator_t()
    guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceNameMatching("pmgr"), &iterator) == kIOReturnSuccess else {
        return tables
    }
    defer { IOObjectRelease(iterator) }
    var child = IOIteratorNext(iterator)
    while child != 0 {
        if let props = ioProperties(child) {
            if let d = props["voltage-states1-sram"] as? Data { tables.e = decodeFrequencies(d) }
            if let d = props["voltage-states5-sram"] as? Data { tables.p = decodeFrequencies(d) }
            if let d = props["voltage-states9"] as? Data { tables.gpu = decodeFrequencies(d) }
        }
        IOObjectRelease(child)
        child = IOIteratorNext(iterator)
    }
    return tables
}

/// Each table entry is 8 bytes; the first 4 (little endian) are the frequency. Stats divides by 1e6 (Hz) on older
/// chips and 1e3 (kHz) on M4+; here the unit is guessed from the magnitude so no chip list is needed.
func decodeFrequencies(_ data: Data) -> [Double] {
    let bytes = [UInt8](data)
    var out: [Double] = []
    var i = 0
    while i + 4 <= bytes.count {
        let v = UInt32(bytes[i]) | UInt32(bytes[i + 1]) << 8 | UInt32(bytes[i + 2]) << 16 | UInt32(bytes[i + 3]) << 24
        let hz = Double(v)
        out.append(hz >= 10_000_000 ? hz / 1_000_000 : hz / 1_000)
        i += 8
    }
    return out
}

final class IOReportSampler {
    private var channels: CFMutableDictionary? = nil
    private var subscription: IOReportSubscriptionRef? = nil
    private var prev: (samples: CFDictionary, time: Double)? = nil
    private let freqs: FrequencyTables

    var available: Bool { return channels != nil && subscription != nil }

    init(freqs: FrequencyTables) {
        self.freqs = freqs
        self.channels = IOReportSampler.makeChannels()
        if self.channels != nil {
            var dict: Unmanaged<CFMutableDictionary>?
            self.subscription = IOReportCreateSubscription(nil, self.channels, &dict, 0, nil)
            dict?.release()
        }
    }

    private static func makeChannels() -> CFMutableDictionary? {
        let names: [(String, String?)] = [
            ("Energy Model", nil),
            ("CPU Stats", "CPU Complex Performance States"),
            ("CPU Stats", "CPU Core Performance States"),
            ("GPU Stats", "GPU Performance States")
        ]
        var list: [CFDictionary] = []
        for (g, s) in names {
            let ch = IOReportCopyChannelsInGroup(g as CFString?, s as CFString?, 0, 0, 0)
            guard let c = ch?.takeRetainedValue() else { continue }
            list.append(c)
        }
        guard let first = list.first else { return nil }
        if list.count > 1 {
            for i in 1..<list.count {
                IOReportMergeChannels(first, list[i], nil)
            }
        }
        let size = CFDictionaryGetCount(first)
        guard let copy = CFDictionaryCreateMutableCopy(kCFAllocatorDefault, size, first),
              let asDict = copy as? [String: Any], asDict["IOReportChannels"] != nil else {
            return nil
        }
        return copy
    }

    private func takeSample() -> (samples: CFDictionary, time: Double)? {
        guard available, let s = IOReportCreateSamples(self.subscription, self.channels, nil)?.takeRetainedValue() else {
            return nil
        }
        return (s, monotonicSeconds())
    }

    /// Takes the baseline sample (call once at start, then `read()` returns deltas since the previous call).
    func prime() {
        if prev == nil { prev = takeSample() }
    }

    /// Returns readings averaged over the time since the previous call, or nil when no previous sample exists.
    func read() -> IOReportReading? {
        guard let next = takeSample() else { return nil }
        let before = prev
        prev = next
        guard let b = before else { return nil }
        guard let diff = IOReportCreateSamplesDelta(b.samples, next.samples, nil)?.takeRetainedValue() else { return nil }
        let elapsed = max(next.time - b.time, 0.001)
        return parse(diff, elapsed: elapsed)
    }

    static func nonZero(_ value: Double?) -> Double? {
        guard let value, value > 0 else { return nil }
        return value
    }

    private func joules(_ value: Double, unit: String) -> Double {
        switch unit.trimmingCharacters(in: .whitespaces) {
        case "mJ": return value / 1e3
        case "uJ": return value / 1e6
        case "nJ": return value / 1e9
        default: return value
        }
    }

    private func parse(_ data: CFDictionary, elapsed: Double) -> IOReportReading {
        var out = IOReportReading()
        guard let dict = data as? [String: Any], let list = dict["IOReportChannels"] as? NSArray else { return out }
        let items = list as CFArray

        var cpuExact: Double? = nil
        var cpuSum = 0.0
        var cpuSeen = false
        var gpuExact: Double? = nil
        var gpuSum = 0.0
        var gpuSeen = false
        var ane = 0.0
        var aneSeen = false
        var dram = 0.0
        var dramSeen = false
        var eFreq: [Double] = []
        var pFreq: [Double] = []
        var gFreq: [Double] = []

        for i in 0..<CFArrayGetCount(items) {
            let raw = CFArrayGetValueAtIndex(items, i)
            let item = unsafeBitCast(raw, to: CFDictionary.self)
            let group = (IOReportChannelGetGroup(item)?.takeUnretainedValue() ?? ("" as CFString)) as String
            let channel = (IOReportChannelGetChannelName(item)?.takeUnretainedValue() ?? ("" as CFString)) as String
            let unit = (IOReportChannelGetUnitLabel(item)?.takeUnretainedValue() ?? ("" as CFString)) as String

            if group == "Energy Model" {
                let watts = joules(Double(IOReportSimpleGetIntegerValue(item, 0)), unit: unit) / elapsed
                if channel == "CPU Energy" {
                    cpuExact = watts
                } else if channel.hasSuffix("CPU Energy") {
                    cpuSum += watts
                    cpuSeen = true
                } else if channel == "GPU Energy" {
                    gpuExact = watts
                } else if channel.hasSuffix("GPU Energy") {
                    gpuSum += watts
                    gpuSeen = true
                } else if channel.hasPrefix("ANE") {
                    ane += watts
                    aneSeen = true
                } else if channel.hasPrefix("DRAM") {
                    dram += watts
                    dramSeen = true
                }
            } else if group == "CPU Stats" {
                if channel.contains("ECPU") {
                    if let f = frequency(item, table: freqs.e) { eFreq.append(f) }
                } else if channel.contains("PCPU") || channel.contains("MCPU") {
                    if let f = frequency(item, table: freqs.p) { pFreq.append(f) }
                }
            } else if group == "GPU Stats" && channel == "GPUPH" {
                if let f = frequency(item, table: freqs.gpu) { gFreq.append(f) }
            }
        }

        // On M4 with macOS 26+ the CPU and DRAM energy channels still exist but always read 0, even under load
        // (only GPU Energy counts). A running CPU or DRAM never uses exactly 0 J, so report those as unknown (nil)
        // instead of a false 0 W. The ANE can truly be idle, so its 0 is kept.
        out.cpuW = Self.nonZero(cpuExact ?? (cpuSeen ? cpuSum : nil))
        out.gpuW = gpuExact ?? (gpuSeen ? gpuSum : nil)
        out.aneW = aneSeen ? ane : nil
        out.dramW = Self.nonZero(dramSeen ? dram : nil)
        if !eFreq.isEmpty { out.eClockMHz = max(eFreq.reduce(0, +) / Double(eFreq.count), freqs.e.min() ?? 0) }
        if !pFreq.isEmpty { out.pClockMHz = max(pFreq.reduce(0, +) / Double(pFreq.count), freqs.p.min() ?? 0) }
        if !gFreq.isEmpty { out.gpuClockMHz = gFreq.reduce(0, +) / Double(gFreq.count) }
        return out
    }

    /// Residency-weighted average frequency (Stats FrequencyReader.calculateFrequencies).
    private func frequency(_ item: CFDictionary, table: [Double]) -> Double? {
        guard !table.isEmpty else { return nil }
        let count = Int(IOReportStateGetCount(item))
        var names: [String] = []
        var residency: [Int64] = []
        for i in 0..<count {
            let name = IOReportStateGetNameForIndex(item, Int32(i))?.takeUnretainedValue() ?? ("" as CFString)
            names.append(name as String)
            residency.append(IOReportStateGetResidency(item, Int32(i)))
        }
        guard let offset = names.firstIndex(where: { $0 != "IDLE" && $0 != "DOWN" && $0 != "OFF" }),
              names.count - offset == table.count else { return nil }
        var usage = 0.0
        for i in offset..<names.count { usage += Double(residency[i]) }
        var avg = 0.0
        for i in 0..<table.count {
            let share = usage == 0 ? 0 : Double(residency[i + offset]) / usage
            avg += share * table[i]
        }
        return avg
    }
}
