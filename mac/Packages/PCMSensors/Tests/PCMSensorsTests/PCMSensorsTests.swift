// Built by Hari - MIT License
// Sensor package tests. The fixture tests run anywhere; the snapshot test needs a real Mac and checks only the schema,
// not sensor values (a VM may have no temperatures).

import XCTest
@testable import PCMSensors

final class PCMSensorsTests: XCTestCase {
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
