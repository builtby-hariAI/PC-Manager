// Built by Hari - MIT License
// Sensor key table adapted from exelban/stats Modules/Sensors/values.swift (MIT).
// Original notice: Copyright (c) 2020 Serhiy Mytrovtsiy. Key list: https://github.com/acidanthera/VirtualSMC/blob/master/Docs/SMCSensorKeys.txt
// See docs/THIRD-PARTY-MAC.md. Only platform-independent and Intel temperature keys are kept; Apple Silicon uses the HID sensors.

import Foundation

/// (SMC key pattern, display name, group, intelOnly). A "%" in the key/name is replaced with 0-9 / 1-n.
public let SMCTempTable: [(key: String, name: String, group: String, intelOnly: Bool)] = [
    ("TA%P", "Ambient %", "sensor", false),
    ("Th%H", "Heatpipe %", "sensor", true),
    ("TZ%C", "Thermal zone %", "sensor", false),
    ("TC0D", "CPU diode", "CPU", false),
    ("TC0E", "CPU diode virtual", "CPU", false),
    ("TC0F", "CPU diode filtered", "CPU", false),
    ("TC0H", "CPU heatsink", "CPU", false),
    ("TC0P", "CPU proximity", "CPU", false),
    ("TCAD", "CPU package", "CPU", false),
    ("TCAC", "CPU A core die", "CPU", true),
    ("TCBC", "CPU B core die", "CPU", true),
    ("TCAH", "CPU A heatsink", "CPU", true),
    ("TCBH", "CPU B heatsink", "CPU", true),
    ("TC%c", "CPU core %", "CPU", false),
    ("TC%C", "CPU Core %", "CPU", false),
    ("TCGC", "GPU Intel Graphics", "GPU", false),
    ("TG0D", "GPU diode", "GPU", false),
    ("TGDD", "GPU AMD Radeon", "GPU", false),
    ("TG0H", "GPU heatsink", "GPU", false),
    ("TG0P", "GPU proximity", "GPU", false),
    ("Tm0P", "Mainboard", "system", false),
    ("Tp0P", "Powerboard", "system", true),
    ("TB1T", "Battery", "system", true),
    ("TW0P", "Airport", "system", false),
    ("TL0P", "Display", "system", false),
    ("TI%P", "Thunderbolt %", "system", false),
    ("TH%A", "Disk % (A)", "system", false),
    ("TH%B", "Disk % (B)", "system", false),
    ("TH%C", "Disk % (C)", "system", false),
    ("TTLD", "Thunderbolt left", "system", false),
    ("TTRD", "Thunderbolt right", "system", false),
    ("TN0D", "Northbridge diode", "system", false),
    ("TN0H", "Northbridge heatsink", "system", false),
    ("TN0P", "Northbridge proximity", "system", false),
    ("TMA1", "Memory riser A slot 1", "system", true),
    ("TMA2", "Memory riser A slot 2", "system", true),
    ("TMA3", "Memory riser A slot 3", "system", true),
    ("TMA4", "Memory riser A slot 4", "system", true),
    ("TMB1", "Memory riser B slot 1", "system", true),
    ("TMB2", "Memory riser B slot 2", "system", true),
    ("TMB3", "Memory riser B slot 3", "system", true),
    ("TMB4", "Memory riser B slot 4", "system", true),
    ("TaLP", "Airflow left", "sensor", false),
    ("TaRF", "Airflow right", "sensor", false),
    ("TH0x", "NAND", "system", false),
    ("TB1T", "Battery 1", "system", false),
    ("TB2T", "Battery 2", "system", false),
    ("TW0P", "Airport", "system", false),
]

/// Apple Silicon HID sensor name prefixes (from Stats HIDSensorsList).
public let HIDCpuPrefixes = ["pACC MTR Temp", "eACC MTR Temp"]

/// Apple Silicon GPU die temperature SMC keys per chip family (from Stats Modules/Sensors/values.swift, MIT).
/// Chips from M4 on have no "GPU MTR Temp" HID sensor, so the GPU temperature is the average of these keys.
public let AppleSiliconGPUKeyFamilies: [[String]] = [
    ["Tg05", "Tg0D", "Tg0L", "Tg0T"],                                                  // M1
    ["Tg0f", "Tg0j"],                                                                  // M2
    ["Tf14", "Tf18", "Tf19", "Tf1A", "Tf24", "Tf28", "Tf29", "Tf2A"],                  // M3
    ["Tg0G", "Tg0H", "Tg1U", "Tg1k", "Tg0K", "Tg0L", "Tg0d", "Tg0e", "Tg0j", "Tg0k"],  // M4
    ["Tg0U", "Tg0X", "Tg0d", "Tg0g", "Tg0j", "Tg1Y", "Tg1c", "Tg1g"],                  // M5
    ["Tg1e", "Tg0d", "Tg0c", "Tg0b", "Tg1c", "Tg1d", "Tg07", "Tg1f"],                  // M6
]

/// Maps a CPU brand string ("Apple M4", "Apple M4 Pro", "Apple M3 Max") to its GPU key family. Nil when the chip is unknown.
/// The generation number is parsed in full, so "Apple M1" never matches a later "Apple M10".
public func gpuKeyFamily(brand: String) -> [String]? {
    guard let marker = brand.range(of: "Apple M") else { return nil }
    let digits = brand[marker.upperBound...].prefix { $0.isASCII && $0.isNumber }
    guard let generation = Int(digits), generation >= 1, generation <= AppleSiliconGPUKeyFamilies.count else { return nil }
    return AppleSiliconGPUKeyFamilies[generation - 1]
}

/// Picks the GPU key family that best matches this Mac: the one with the most keys present. Ties go to the newer chip.
public func pickGPUKeys(present: (String) -> Bool) -> [String] {
    var best: [String] = []
    for family in AppleSiliconGPUKeyFamilies {
        let hits = family.filter(present)
        if hits.count >= best.count && !hits.isEmpty { best = hits }
    }
    return best
}

/// Apple Silicon GPU temperature from SMC keys, for chips without a "GPU MTR Temp" HID sensor.
/// With a known chip the key family is fixed and every key is checked on each read, so readings recover by themselves.
/// With an unknown chip the family is guessed from the keys that answer, and guessed again whenever none of the
/// cached keys gives a valid reading.
public struct GPUTempTracker {
    public private(set) var keys: [String]
    public let familyKnown: Bool

    /// `valid` reads one key and returns its temperature only when it is plausible.
    public init(brand: String, valid: (String) -> Double?) {
        if let family = gpuKeyFamily(brand: brand) {
            keys = family; familyKnown = true
        } else {
            keys = pickGPUKeys { valid($0) != nil }; familyKnown = false
        }
    }

    public mutating func read(valid: (String) -> Double?) -> Double? {
        if let t = Self.average(keys.compactMap(valid)) { return t }
        guard !familyKnown else { return nil }
        keys = pickGPUKeys { valid($0) != nil }
        return Self.average(keys.compactMap(valid))
    }

    static func average(_ v: [Double]) -> Double? { v.isEmpty ? nil : v.reduce(0, +) / Double(v.count) }
}
