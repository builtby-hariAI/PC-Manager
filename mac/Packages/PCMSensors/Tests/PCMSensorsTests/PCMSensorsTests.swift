// Built by Hari - MIT License
// Sensor package tests. The fixture tests run anywhere; the snapshot test needs a real Mac and checks only the schema,
// not sensor values (a VM may have no temperatures).

import XCTest
@testable import PCMSensors

final class PCMSensorsTests: XCTestCase {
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

    func testSnapshotMatchesSchema() throws {
        let c = Collector(intervalSec: 0)
        Thread.sleep(forTimeInterval: 0.3)
        let snap = c.collect()
        for key in ["schema", "platform", "arch", "timestamp", "epochMs", "collector", "cpu", "gpu", "ane", "fans",
                    "temps", "ram", "drives", "network", "battery", "power", "session"] {
            XCTAssertNotNil(snap[key], "missing key \(key)")
        }
        XCTAssertEqual(snap["schema"] as? Int, 1)
        XCTAssertEqual(snap["platform"] as? String, "darwin")
        XCTAssertEqual((snap["collector"] as? [String: Any])?["elevated"] as? Bool, false)
        let line = jsonLine(snap, pretty: false)
        XCTAssertFalse(line.contains("\n"))
        XCTAssertNotNil(try JSONSerialization.jsonObject(with: Data(line.utf8)))
    }

    func testStaticInfoHasCoreFacts() {
        let info = staticInfo()
        XCTAssertEqual(info["schema"] as? Int, 1)
        XCTAssertNotNil(info["chip"])
        XCTAssertNotNil(info["cores"])
    }
}
