// Built by Hari - MIT License
// Portable tests (run on Windows, Linux and macOS): sensor table, LiveSample parsing, JSON encoding.

import XCTest
@testable import PCMSensorsCore

final class PCMSensorsCoreTests: XCTestCase {
    func testLiveSampleParsesFixtureAndNulls() {
        let dict: [String: Any] = [
            "epochMs": 1_700_000_000_000,
            "cpu": ["name": "Apple M4", "load": 14.5, "packageTemp": NSNull(), "packagePower": 3.2] as [String: Any],
            "gpu": ["load": 8.0, "temp": 41.0] as [String: Any],
            "ram": ["usedGB": 9.1, "totalGB": 16.0, "loadPct": 57, "pressure": "normal", "swapUsedGB": 0.3] as [String: Any],
            "network": ["downBps": 1000.0, "upBps": NSNull()] as [String: Any],
            "power": ["systemW": 9.8] as [String: Any],
            "battery": ["present": true, "percent": 81.0, "charging": false, "healthPct": 91.0] as [String: Any],
            "fans": [["name": "Left", "rpm": 1200.0, "maxRpm": 5800.0] as [String: Any]],
            "temps": ["SSD": 33.0, "Bad": NSNull()] as [String: Any]
        ]
        let s = LiveSample(dict: dict)
        XCTAssertEqual(s.chip, "Apple M4")
        XCTAssertEqual(s.cpuLoad, 14.5)
        XCTAssertNil(s.cpuTemp)
        XCTAssertNil(s.netUpBps)
        XCTAssertEqual(s.ramLoadPct, 57)
        XCTAssertTrue(s.batteryPresent)
        XCTAssertEqual(s.fans.count, 1)
        XCTAssertEqual(s.temps["SSD"], 33.0)
        XCTAssertNil(s.temps["Bad"])
    }

    func testEmptyDictionaryGivesEmptySample() {
        let s = LiveSample(dict: [:])
        XCTAssertNil(s.cpuLoad)
        XCTAssertTrue(s.fans.isEmpty)
    }

    func testJSONLineIsSingleLineSortedAndRoundTrips() throws {
        let obj: [String: Any] = ["schema": 1, "platform": "darwin", "cpu": ["load": 12.5] as [String: Any], "fans": [] as [Any]]
        let line = jsonLine(obj, pretty: false)
        XCTAssertFalse(line.contains("\n"))
        XCTAssertTrue(line.hasPrefix("{\"cpu\""))   // sortedKeys
        let back = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
        XCTAssertEqual(back?["schema"] as? Int, 1)
    }

    func testJSONLineFallsBackOnInvalidObject() {
        let line = jsonLine(["bad": Double.nan], pretty: false)
        XCTAssertTrue(line.contains("json_encode_failed"))
    }

    func testSensorTableIsWellFormed() {
        XCTAssertFalse(SMCTempTable.isEmpty)
        for e in SMCTempTable {
            XCTAssertEqual(e.key.count, 4, "SMC keys are 4 characters: \(e.key)")
            XCTAssertFalse(e.name.isEmpty)
            XCTAssertTrue(["CPU", "GPU", "sensor", "system"].contains(e.group), e.group)
        }
        XCTAssertTrue(SMCTempTable.contains { $0.key == "TC0P" })
    }

    func testPickGPUKeysChoosesM4FamilyOnBaseM4() {
        // Keys seen on a base M4 Mac mini: M4 GPU keys plus some that also belong to the M1 and M5 lists.
        let present: Set<String> = ["Tg0C", "Tg0D", "Tg0G", "Tg0H", "Tg0K", "Tg0L", "Tg0U", "Tg0X", "Tg0d", "Tg0e", "Tg0j", "Tg0k"]
        XCTAssertEqual(pickGPUKeys { present.contains($0) }, ["Tg0G", "Tg0H", "Tg0K", "Tg0L", "Tg0d", "Tg0e", "Tg0j", "Tg0k"])
    }

    func testGPUKeyFamilyFromBrand() {
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M1"), AppleSiliconGPUKeyFamilies[0])
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M2"), AppleSiliconGPUKeyFamilies[1])
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M3 Max"), AppleSiliconGPUKeyFamilies[2])
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M4"), AppleSiliconGPUKeyFamilies[3])
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M4 Pro"), AppleSiliconGPUKeyFamilies[3])
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M5"), AppleSiliconGPUKeyFamilies[4])
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M6 Ultra"), AppleSiliconGPUKeyFamilies[5])
        XCTAssertEqual(gpuKeyFamily(brand: "Apple M4")?.first, "Tg0G")
    }

    func testGPUKeyFamilyNilForUnknownBrand() {
        XCTAssertNil(gpuKeyFamily(brand: "Intel(R) Core(TM) i9-9880H CPU @ 2.30GHz"))
        XCTAssertNil(gpuKeyFamily(brand: "Apple M9"))
        XCTAssertNil(gpuKeyFamily(brand: "Apple M10"), "M1 must not match M10")
        XCTAssertNil(gpuKeyFamily(brand: "Apple M0"))
        XCTAssertNil(gpuKeyFamily(brand: "Apple M"))
        XCTAssertNil(gpuKeyFamily(brand: ""))
    }

    func testPickGPUKeysEmptyWhenNothingPresent() {
        XCTAssertEqual(pickGPUKeys { _ in false }, [])
    }
}

final class LightMathTests: XCTestCase {
    func testCpuLoadFromTickDeltas() {
        let a = HostTicks(user: 100, system: 50, idle: 800, nice: 0)
        let b = HostTicks(user: 150, system: 70, idle: 880, nice: 0)   // 70 busy, 80 idle
        XCTAssertEqual(LightMath.cpuLoad(prev: a, cur: b)!, 70.0 / 150.0 * 100, accuracy: 0.001)
        XCTAssertNil(LightMath.cpuLoad(prev: a, cur: a))
    }

    func testCpuLoadSurvivesCounterWrap() {
        let a = HostTicks(user: UInt32.max - 10, system: 0, idle: 0, nice: 0)
        let b = HostTicks(user: 10, system: 0, idle: 21, nice: 0)      // 21 busy, 21 idle
        XCTAssertEqual(LightMath.cpuLoad(prev: a, cur: b)!, 50, accuracy: 0.001)
    }

    func testRamPercentClamps() {
        let p = LightMath.ramLoadPct(totalBytes: 1000, pageSize: 1, active: 300, inactive: 100, speculative: 0, wired: 100,
                                     compressed: 100, purgeable: 50, external: 50)
        XCTAssertEqual(p!, 50, accuracy: 0.001)
        XCTAssertEqual(LightMath.ramLoadPct(totalBytes: 100, pageSize: 1, active: 900, inactive: 0, speculative: 0, wired: 0,
                                            compressed: 0, purgeable: 0, external: 0)!, 100)
        XCTAssertNil(LightMath.ramLoadPct(totalBytes: 0, pageSize: 1, active: 1, inactive: 0, speculative: 0, wired: 0,
                                          compressed: 0, purgeable: 0, external: 0))
    }

    func testGPUTrackerKnownChipRecoversWhenKeysComeBack() {
        var values: [String: Double] = [:]          // nothing answers at start-up
        var t = GPUTempTracker(brand: "Apple M4", valid: { values[$0] })
        XCTAssertTrue(t.familyKnown)
        XCTAssertNil(t.read(valid: { values[$0] }))
        values = ["Tg0G": 40, "Tg0H": 44]
        XCTAssertEqual(t.read(valid: { values[$0] }), 42)
    }

    func testGPUTrackerUnknownChipReprobesWhenCachedKeysGoQuiet() {
        var values: [String: Double] = ["Tg0G": 40]  // only one M4 key answers at start-up
        var t = GPUTempTracker(brand: "", valid: { values[$0] })
        XCTAssertFalse(t.familyKnown)
        XCTAssertEqual(t.read(valid: { values[$0] }), 40)
        values = ["Tg0H": 50]                        // the cached key goes quiet, another answers
        XCTAssertEqual(t.read(valid: { values[$0] }), 50)
    }

    func testGPUTrackerUnknownChipEmptyAtStartRecovers() {
        var values: [String: Double] = [:]
        var t = GPUTempTracker(brand: "Intel", valid: { values[$0] })
        XCTAssertNil(t.read(valid: { values[$0] }))
        values = ["Tf14": 30, "Tf18": 34]           // M3 keys appear later
        XCTAssertEqual(t.read(valid: { values[$0] }), 32)
    }
}
