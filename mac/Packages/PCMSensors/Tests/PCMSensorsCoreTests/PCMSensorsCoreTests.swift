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
}
