// Built by Hari - MIT License
// Temperature, fan and power-sensor readers. Logic follows exelban/stats Modules/Sensors/readers.swift (MIT):
// SMC key discovery by probing the key table, fan keys F<n>Ac/Mn/Mx/ID, Apple Silicon HID temperature page.
// Original notice: Copyright (c) 2020 Serhiy Mytrovtsiy. See docs/THIRD-PARTY-MAC.md. Read-only, no fan control.

import Foundation
import CPCMBridge
import PCMSensorsCore

struct FanReading {
    var name: String
    var rpm: Double
    var minRpm: Double?
    var maxRpm: Double?
}

struct SensorReading {
    var temps: [String: Double] = [:]     // raw names -> degrees C
    var cpuTemp: Double? = nil
    var gpuTemp: Double? = nil
    var fans: [FanReading] = []
    var systemW: Double? = nil
}

final class SensorReader {
    private let smc = SMC.shared
    private struct Found {
        let key: String
        let name: String
        let group: String
    }
    private var found: [Found] = []
    /// GPU die key candidates. From the chip's family when the CPU brand is known (fixed, values checked on every read);
    /// otherwise guessed from the keys that answer, and guessed again whenever none of them gives a valid reading.
    private var gpuKeys: [String] = []
    private var gpuFamilyKnown = false
    private var fanCount = 0
    private var fanNames: [String] = []

    init() {
        discoverSMC()
        if isAppleSilicon {
            if let family = gpuKeyFamily(brand: sysctlString("machdep.cpu.brand_string") ?? "") {
                gpuKeys = family
                gpuFamilyKnown = true
            } else {
                gpuKeys = pickGPUKeys { valid(smc.getValue($0)) }
            }
        }
        if let n = smc.getValue("FNum") { fanCount = max(0, min(Int(n), 10)) }
        for i in 0..<fanCount {
            var name = smc.getStringValue("F\(i)ID")
            if name == nil || name!.isEmpty {
                if fanCount == 2 { name = i == 0 ? "Left fan" : "Right fan" } else { name = "Fan #\(i + 1)" }
            }
            fanNames.append(name!)
        }
    }

    private func valid(_ v: Double?) -> Bool {
        guard let v = v else { return false }
        return v > 0 && v <= 110
    }

    /// Probe the key table once; keep only keys that exist and give a plausible temperature (Stats filters 0 and >110).
    private func discoverSMC() {
        for entry in SMCTempTable {
            if entry.intelOnly && isAppleSilicon { continue }
            if entry.key.contains("%") {
                var index = 1
                for i in 0..<10 {
                    let key = entry.key.replacingOccurrences(of: "%", with: "\(i)")
                    if valid(smc.getValue(key)) {
                        found.append(Found(key: key, name: entry.name.replacingOccurrences(of: "%", with: "\(index)"), group: entry.group))
                        index += 1
                    }
                }
            } else if valid(smc.getValue(entry.key)) {
                found.append(Found(key: entry.key, name: entry.name, group: entry.group))
            }
        }
    }

    private func average(_ values: [Double]) -> Double? {
        if values.isEmpty { return nil }
        return values.reduce(0, +) / Double(values.count)
    }

    private func hid(_ prefix: String, _ all: [String: Double]) -> [Double] {
        return all.filter { $0.key.hasPrefix(prefix) && $0.value >= 0 && $0.value < 110 }.map { $0.value }
    }

    func read() -> SensorReading {
        var out = SensorReading()

        var smcCPU: [String: Double] = [:]
        var smcGPU: [String: Double] = [:]
        for f in found {
            guard let v = smc.getValue(f.key), valid(v) else { continue }
            out.temps[f.name] = v
            if f.group == "CPU" { smcCPU[f.key] = v }
            if f.group == "GPU" { smcGPU[f.key] = v }
        }
        for k in ["TCAD", "TC0P", "TC0D", "TC0E", "TC0F"] {
            if let v = smcCPU[k] { out.cpuTemp = v; break }
        }
        if out.cpuTemp == nil { out.cpuTemp = average(Array(smcCPU.values)) }
        for k in ["TGDD", "TG0D", "TCGC", "TG0P", "TG0H"] {
            if let v = smcGPU[k] { out.gpuTemp = v; break }
        }

        #if arch(arm64)
        let raw = (AppleSiliconSensors(0xff00, 0x0005, kIOHIDEventTypeTemperature) as? [String: Any]) ?? [:]
        var hidTemps: [String: Double] = [:]
        for (k, v) in raw {
            if let d = v as? Double { hidTemps[k] = d }
        }
        let cpu = hid("pACC MTR Temp", hidTemps) + hid("eACC MTR Temp", hidTemps)
        if let c = average(cpu) {
            out.cpuTemp = c
        } else if let c = average(hid("PMU tdie", hidTemps)) {
            out.cpuTemp = c
        }
        if let g = average(hid("GPU MTR Temp", hidTemps)) {
            out.gpuTemp = g
        } else {
            var g = average(gpuKeys.compactMap { smc.getValue($0) }.filter { valid($0) })
            if g == nil && !gpuFamilyKnown {
                // Unknown chip and no usable key right now: probe the families again so the reading can recover.
                gpuKeys = pickGPUKeys { valid(smc.getValue($0)) }
                g = average(gpuKeys.compactMap { smc.getValue($0) }.filter { valid($0) })
            }
            out.gpuTemp = g
        }
        if let s = average(hid("SOC MTR Temp", hidTemps)) { out.temps["SoC"] = s }
        if let a = average(hid("ANE MTR Temp", hidTemps)) { out.temps["Neural Engine"] = a }
        if let n = average(hid("NAND CH", hidTemps)) { out.temps["SSD"] = n }
        if let b = hidTemps["gas gauge battery"], b >= 0, b < 110 { out.temps["Battery"] = b }
        #else
        if let t = out.temps["NAND"] { out.temps["SSD"] = t }
        #endif
        if out.temps["Ambient"] == nil, let a = out.temps["Ambient 1"] { out.temps["Ambient"] = a }

        for i in 0..<fanCount {
            let rpm = smc.getValue("F\(i)Ac") ?? 0
            out.fans.append(FanReading(name: fanNames[i], rpm: rpm, minRpm: smc.getValue("F\(i)Mn"), maxRpm: smc.getValue("F\(i)Mx")))
        }

        if let p = smc.getValue("PSTR"), p >= 0, p < 500 { out.systemW = p }
        return out
    }
}
