// Built by Hari - MIT License
// Cheap reader for the menu-bar text while nothing is on screen: two Mach calls (host_statistics CPU ticks, host_statistics64 VM)
// and one sysctl for total RAM. No SMC, no HID, no IOReport, no GPU registry walk, no battery, no volumes.

import Foundation
import PCMSensorsCore

public final class LightSampler: @unchecked Sendable {
    private var prev: HostTicks?
    private var totalBytes: Double = 0

    public init() {
        var v: UInt64 = 0
        var size = MemoryLayout<UInt64>.size
        if sysctlbyname("hw.memsize", &v, &size, nil, 0) == 0 { totalBytes = Double(v) }
    }

    private func ticks() -> HostTicks? {
        var info = host_cpu_load_info()
        var count = mach_msg_type_number_t(MemoryLayout<host_cpu_load_info_data_t>.size / MemoryLayout<integer_t>.size)
        let r: kern_return_t = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, $0, &count) }
        }
        guard r == KERN_SUCCESS else { return nil }
        let t = info.cpu_ticks   // (user, system, idle, nice)
        return HostTicks(user: t.0, system: t.1, idle: t.2, nice: t.3)
    }

    private func ramPct() -> Double? {
        var s = vm_statistics64()
        var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64_data_t>.size / MemoryLayout<integer_t>.size)
        let r: kern_return_t = withUnsafeMutablePointer(to: &s) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count) }
        }
        guard r == KERN_SUCCESS else { return nil }
        var page: vm_size_t = 0
        host_page_size(mach_host_self(), &page)
        return LightMath.ramLoadPct(totalBytes: totalBytes, pageSize: Double(page), active: Double(s.active_count),
                                    inactive: Double(s.inactive_count), speculative: Double(s.speculative_count),
                                    wired: Double(s.wire_count), compressed: Double(s.compressor_page_count),
                                    purgeable: Double(s.purgeable_count), external: Double(s.external_page_count))
    }

    /// CPU load needs a previous snapshot, so the first call returns RAM only. `cachedTemp` is the last value from a full sample.
    public func sample(cachedTemp: Double?) -> LiveSample {
        var out = LiveSample()
        let cur = ticks()
        if let cur, let p = prev { out.cpuLoad = LightMath.cpuLoad(prev: p, cur: cur) }
        if let cur { prev = cur }
        out.ramLoadPct = ramPct()
        out.cpuTemp = cachedTemp
        return out
    }
}
