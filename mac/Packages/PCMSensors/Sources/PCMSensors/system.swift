// Built by Hari - MIT License
// CPU load, RAM, disk, network, battery and GPU readers.
// RAM, battery and disk-I/O logic is adapted from exelban/stats Modules/RAM, Modules/Battery, Modules/Disk (MIT).
// Original notice: Copyright (c) 2020 Serhiy Mytrovtsiy. See docs/THIRD-PARTY-MAC.md.

import Foundation
import IOKit
import IOKit.ps

// MARK: - CPU load

struct CPUTicks {
    var user: UInt32
    var system: UInt32
    var idle: UInt32
    var nice: UInt32
}

final class CPULoadReader {
    private var prev: [CPUTicks] = []

    func sample() -> [CPUTicks]? {
        var numCPU: natural_t = 0
        var info: processor_info_array_t? = nil
        var count: mach_msg_type_number_t = 0
        let r = host_processor_info(mach_host_self(), PROCESSOR_CPU_LOAD_INFO, &numCPU, &info, &count)
        guard r == KERN_SUCCESS, let base = info else { return nil }
        var out: [CPUTicks] = []
        let stride = Int(CPU_STATE_MAX)
        for i in 0..<Int(numCPU) {
            let o = stride * i
            out.append(CPUTicks(
                user: UInt32(bitPattern: base[o + Int(CPU_STATE_USER)]),
                system: UInt32(bitPattern: base[o + Int(CPU_STATE_SYSTEM)]),
                idle: UInt32(bitPattern: base[o + Int(CPU_STATE_IDLE)]),
                nice: UInt32(bitPattern: base[o + Int(CPU_STATE_NICE)])))
        }
        let bytes = vm_size_t(count) * vm_size_t(MemoryLayout<integer_t>.stride)
        vm_deallocate(mach_task_self_, vm_address_t(UInt(bitPattern: base)), bytes)
        return out
    }

    func prime() {
        if prev.isEmpty, let s = sample() { prev = s }
    }

    /// Per-core load percent since the previous call (nil when there is no baseline yet).
    func read() -> [Double]? {
        guard let cur = sample() else { return nil }
        let before = prev
        prev = cur
        guard before.count == cur.count, !cur.isEmpty else { return nil }
        var loads: [Double] = []
        for i in 0..<cur.count {
            let u = Double(cur[i].user &- before[i].user)
            let s = Double(cur[i].system &- before[i].system)
            let n = Double(cur[i].nice &- before[i].nice)
            let idle = Double(cur[i].idle &- before[i].idle)
            let total = u + s + n + idle
            loads.append(total > 0 ? (u + s + n) / total * 100 : 0)
        }
        return loads
    }
}

// MARK: - RAM

struct RAMReading {
    var totalGB: Double
    var usedGB: Double
    var availableGB: Double
    var loadPct: Double
    var appGB: Double
    var wiredGB: Double
    var compressedGB: Double
    var swapUsedGB: Double?
    var pressure: String
}

func readRAM() -> RAMReading? {
    guard let total = sysctlInt("hw.memsize"), total > 0 else { return nil }
    var stats = vm_statistics64()
    var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64_data_t>.size / MemoryLayout<integer_t>.size)
    let result: kern_return_t = withUnsafeMutablePointer(to: &stats) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count)
        }
    }
    guard result == KERN_SUCCESS else { return nil }
    var pageSize: vm_size_t = 0
    host_page_size(mach_host_self(), &pageSize)
    let page = Double(pageSize)

    let active = Double(stats.active_count) * page
    let speculative = Double(stats.speculative_count) * page
    let inactive = Double(stats.inactive_count) * page
    let wired = Double(stats.wire_count) * page
    let compressed = Double(stats.compressor_page_count) * page
    let purgeable = Double(stats.purgeable_count) * page
    let external = Double(stats.external_page_count) * page
    let internalPages = Double(stats.internal_page_count) * page
    let totalB = Double(total)

    let used = min(max(active + inactive + speculative + wired + compressed - purgeable - external, 0), totalB)
    let app = max(internalPages - purgeable, 0)

    var level = 0
    if let p = sysctlInt("kern.memorystatus_vm_pressure_level") { level = p }
    let pressure = level == 4 ? "critical" : (level == 2 ? "warn" : "normal")

    var swap = xsw_usage()
    var swapSize = MemoryLayout<xsw_usage>.size
    var swapUsed: Double? = nil
    if sysctlbyname("vm.swapusage", &swap, &swapSize, nil, 0) == 0 {
        swapUsed = Double(swap.xsu_used) / 1_073_741_824
    }

    let gb = 1_073_741_824.0
    return RAMReading(totalGB: totalB / gb, usedGB: used / gb, availableGB: (totalB - used) / gb,
                      loadPct: used / totalB * 100, appGB: app / gb, wiredGB: wired / gb,
                      compressedGB: compressed / gb, swapUsedGB: swapUsed, pressure: pressure)
}

// MARK: - Disks

struct VolumeInfo {
    var name: String
    var mount: String
    var totalGB: Double
    var usedGB: Double
    var freeGB: Double
}

func readVolumes() -> [VolumeInfo] {
    let keys: [URLResourceKey] = [.volumeNameKey, .volumeTotalCapacityKey, .volumeAvailableCapacityForImportantUsageKey,
                                  .volumeAvailableCapacityKey, .volumeIsLocalKey]
    guard let urls = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: keys, options: [.skipHiddenVolumes]) else {
        return []
    }
    var out: [VolumeInfo] = []
    for url in urls {
        let path = url.path
        if path != "/" && !path.hasPrefix("/Volumes/") { continue }
        guard let v = try? url.resourceValues(forKeys: Set(keys)), v.volumeIsLocal == true,
              let total = v.volumeTotalCapacity, total > 0 else { continue }
        var free = 0.0
        if let f = v.volumeAvailableCapacityForImportantUsage { free = Double(f) }
        else if let f = v.volumeAvailableCapacity { free = Double(f) }
        let t = Double(total)
        let gb = 1_000_000_000.0
        out.append(VolumeInfo(name: v.volumeName ?? path, mount: path, totalGB: t / gb, usedGB: max(t - free, 0) / gb, freeGB: free / gb))
    }
    return out
}

/// Total bytes read/written across all block storage drivers (Stats Disk ActivityReader).
func readDiskCounters() -> (read: UInt64, write: UInt64)? {
    var iterator = io_iterator_t()
    guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOBlockStorageDriver"), &iterator) == kIOReturnSuccess else {
        return nil
    }
    defer { IOObjectRelease(iterator) }
    var r: UInt64 = 0
    var w: UInt64 = 0
    var seen = false
    var entry = IOIteratorNext(iterator)
    while entry != 0 {
        if let props = ioProperties(entry), let stats = props["Statistics"] as? [String: Any] {
            if let b = stats["Bytes (Read)"] as? NSNumber { r += b.uint64Value; seen = true }
            if let b = stats["Bytes (Write)"] as? NSNumber { w += b.uint64Value; seen = true }
        }
        IOObjectRelease(entry)
        entry = IOIteratorNext(iterator)
    }
    return seen ? (r, w) : nil
}

// MARK: - Network

func readNetworkCounters() -> (rx: UInt64, tx: UInt64)? {
    var ifap: UnsafeMutablePointer<ifaddrs>? = nil
    guard getifaddrs(&ifap) == 0, let first = ifap else { return nil }
    defer { freeifaddrs(ifap) }
    var rx: UInt64 = 0
    var tx: UInt64 = 0
    var ptr: UnsafeMutablePointer<ifaddrs>? = first
    while let p = ptr {
        let ifa = p.pointee
        let name = String(cString: ifa.ifa_name)
        if let addr = ifa.ifa_addr, addr.pointee.sa_family == UInt8(AF_LINK),
           (ifa.ifa_flags & UInt32(IFF_UP)) != 0, name.hasPrefix("en"), let data = ifa.ifa_data {
            let d = data.assumingMemoryBound(to: if_data.self).pointee
            rx += UInt64(d.ifi_ibytes)
            tx += UInt64(d.ifi_obytes)
        }
        ptr = ifa.ifa_next
    }
    return (rx, tx)
}

// MARK: - Battery

struct BatteryReading {
    var present = false
    var percent: Double? = nil
    var charging: Bool? = nil
    var onAC: Bool? = nil
    var cycles: Int? = nil
    var healthPct: Double? = nil
    var designMAh: Double? = nil
    var maxMAh: Double? = nil
    var tempC: Double? = nil
    var watts: Double? = nil
    var voltage: Double? = nil
    var adapterWatts: Double? = nil
    var timeToEmptyMin: Int? = nil
}

func readBattery() -> BatteryReading {
    var out = BatteryReading()
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AppleSmartBattery"))
    guard service != 0 else { return out }
    defer { IOObjectRelease(service) }
    guard let props = ioProperties(service) else { return out }
    out.present = (props["BatteryInstalled"] as? Bool) ?? true
    if !out.present { return out }

    func number(_ key: String) -> Double? { return (props[key] as? NSNumber)?.doubleValue }
    func signed(_ key: String) -> Double? {
        guard let n = props[key] as? NSNumber else { return nil }
        return Double(n.int64Value)   // Amperage is stored as an unsigned 64-bit two's complement value
    }

    out.charging = props["IsCharging"] as? Bool
    out.onAC = props["ExternalConnected"] as? Bool
    out.cycles = (props["CycleCount"] as? NSNumber)?.intValue
    out.designMAh = number("DesignCapacity")
    let maxRaw = number("AppleRawMaxCapacity") ?? number("NominalChargeCapacity") ?? number("MaxCapacity")
    out.maxMAh = maxRaw
    if let d = out.designMAh, d > 0, let m = maxRaw {
        out.healthPct = min(100, (m / d * 100).rounded())
    }
    if let t = number("Temperature"), t > 0 { out.tempC = t / 100 }
    if let v = number("Voltage") { out.voltage = v / 1000 }
    if let a = signed("Amperage"), let v = out.voltage { out.watts = v * a / 1000 }

    // Percent and time remaining from IOPS (Stats Battery reader).
    let psInfo = IOPSCopyPowerSourcesInfo().takeRetainedValue()
    let psList = IOPSCopyPowerSourcesList(psInfo).takeRetainedValue() as [CFTypeRef]
    let descriptions = psList.compactMap { IOPSGetPowerSourceDescription(psInfo, $0).takeUnretainedValue() as? [String: Any] }
    if let d = descriptions.first(where: { $0[kIOPSTypeKey] as? String == kIOPSInternalBatteryType }) ?? descriptions.first {
        if let p = d[kIOPSCurrentCapacityKey] as? Int { out.percent = Double(p) }
        if let t = d[kIOPSTimeToEmptyKey] as? Int, t >= 0, out.onAC != true { out.timeToEmptyMin = t }
    }
    if out.percent == nil, let cur = number("CurrentCapacity"), let mx = number("MaxCapacity"), mx > 0 {
        out.percent = (cur / mx * 100).rounded()
    }

    if let details = IOPSCopyExternalPowerAdapterDetails(),
       let list = details.takeRetainedValue() as? [String: Any],
       let w = list[kIOPSPowerAdapterWattsKey] as? Int {
        out.adapterWatts = Double(w)
    }
    return out
}

// MARK: - GPU

struct GPUReading {
    var name: String? = nil
    var load: Double? = nil
}

func readGPU() -> GPUReading {
    var out = GPUReading()
    var iterator = io_iterator_t()
    guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &iterator) == kIOReturnSuccess else {
        return out
    }
    defer { IOObjectRelease(iterator) }
    var entry = IOIteratorNext(iterator)
    while entry != 0 {
        if out.load == nil, let props = ioProperties(entry), let stats = props["PerformanceStatistics"] as? [String: Any] {
            if let u = (stats["Device Utilization %"] as? NSNumber) ?? (stats["GPU Activity(%)"] as? NSNumber) {
                out.load = u.doubleValue
            }
            out.name = (props["model"] as? String) ?? (stats["model"] as? String)
        }
        IOObjectRelease(entry)
        entry = IOIteratorNext(iterator)
    }
    return out
}
