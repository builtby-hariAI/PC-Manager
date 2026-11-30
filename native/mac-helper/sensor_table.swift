// Built by Hari - MIT License
// Sensor key table adapted from exelban/stats Modules/Sensors/values.swift (MIT).
// Original notice: Copyright (c) 2020 Serhiy Mytrovtsiy. Key list: https://github.com/acidanthera/VirtualSMC/blob/master/Docs/SMCSensorKeys.txt
// See docs/THIRD-PARTY-MAC.md. Only platform-independent and Intel temperature keys are kept; Apple Silicon uses the HID sensors.

import Foundation

/// (SMC key pattern, display name, group, intelOnly). A "%" in the key/name is replaced with 0-9 / 1-n.
internal let SMCTempTable: [(key: String, name: String, group: String, intelOnly: Bool)] = [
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
internal let HIDCpuPrefixes = ["pACC MTR Temp", "eACC MTR Temp"]
