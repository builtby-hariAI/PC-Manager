// Built by Hari - MIT License
// App-level tests: Markdown parser, cleanup safety rules, formatting, built-in guides. No UI, no sensors.

import XCTest
@testable import PCManager

final class PCManagerTests: XCTestCase {
    func testMarkdownBlocks() {
        let text = "# Title\n\nFirst line\nsecond line\n\n- one\n- two\n\n1. step a\n2. step b\n\n## Sub"
        let blocks = MarkdownBlocks.parse(text)
        XCTAssertEqual(blocks, [
            .heading(1, "Title"),
            .paragraph("First line second line"),
            .bullet("one"),
            .bullet("two"),
            .numbered(1, "step a"),
            .numbered(2, "step b"),
            .heading(2, "Sub")
        ])
    }

    func testGuidesAreNotEmpty() {
        XCTAssertFalse(Guides.all.isEmpty)
        for g in Guides.all {
            XCTAssertFalse(MarkdownBlocks.parse(g.markdown).isEmpty, g.id)
        }
    }

    func testLicensesCreditStats() {
        XCTAssertTrue(Licenses.statsMIT.contains("Serhiy Mytrovtsiy"))
        XCTAssertTrue(Licenses.statsMIT.contains("MIT License"))
    }

    func testCleanupSafetyOnlyAllowsInsideAllowedFolders() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent("pcm-test-home-\(UUID().uuidString)")
        let cache = home.appendingPathComponent("Library/Caches/com.example.app")
        let prefs = home.appendingPathComponent("Library/Preferences")
        try fm.createDirectory(at: cache, withIntermediateDirectories: true)
        try fm.createDirectory(at: prefs, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: home) }

        XCTAssertTrue(CleanupSafety.isAllowed(cache, home: home))
        XCTAssertFalse(CleanupSafety.isAllowed(home.appendingPathComponent("Library/Caches"), home: home), "the root itself is not selectable")
        XCTAssertFalse(CleanupSafety.isAllowed(prefs, home: home))
        XCTAssertFalse(CleanupSafety.isAllowed(home, home: home))
        XCTAssertFalse(CleanupSafety.isAllowed(URL(fileURLWithPath: "/System/Library/Caches/x"), home: home))
        XCTAssertFalse(CleanupSafety.isAllowed(URL(fileURLWithPath: "/usr/bin/true"), home: home))
        XCTAssertFalse(CleanupSafety.isAllowed(cache.appendingPathComponent("../../Preferences"), home: home))
    }

    func testCleanupScanFindsNothingInEmptyHome() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent("pcm-test-empty-\(UUID().uuidString)")
        try fm.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: home) }
        XCTAssertTrue(CleanupScanner.scan(includeBigFiles: true, home: home).isEmpty)
    }

    func testFormatting() {
        XCTAssertEqual(Fmt.percent(nil), "-")
        XCTAssertEqual(Fmt.percent(12.4), "12%")
        XCTAssertEqual(Fmt.degrees(48.2), "48\u{00B0}C")
        XCTAssertEqual(Fmt.menuBarText(nil), "PC Manager")
        var s = LiveSampleFixture.make(cpu: 12, ram: 57, temp: 48)
        XCTAssertEqual(Fmt.menuBarText(s), "CPU 12%  RAM 57%  48\u{00B0}C")
        s.cpuTemp = nil
        XCTAssertEqual(Fmt.menuBarText(s), "CPU 12%  RAM 57%")
    }
}

final class UpdaterConfigTests: XCTestCase {
    func testPlaceholdersKeepUpdaterOff() {
        let feed = "https://raw.githubusercontent.com/builtby-hariAI/PC-Manager/main/updates/appcast.xml"
        XCTAssertFalse(UpdaterModel.isConfigured(feed: feed, key: "REPLACE_ME_SPARKLE_PUBLIC_ED_KEY"))
        XCTAssertFalse(UpdaterModel.isConfigured(feed: feed, key: ""))
        XCTAssertFalse(UpdaterModel.isConfigured(feed: "http://insecure/appcast.xml", key: "abc="))
        XCTAssertTrue(UpdaterModel.isConfigured(feed: feed, key: "abc123="))
    }
}
