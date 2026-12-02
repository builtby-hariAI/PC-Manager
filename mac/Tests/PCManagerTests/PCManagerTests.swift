// Built by Hari - MIT License
// App-level tests: Markdown parser, cleanup safety rules, formatting, built-in guides. No UI, no sensors.

import XCTest
import Nearby
@testable import PCManager

final class PCManagerTests: XCTestCase {
    func testNearbyStatusDoesNotClaimVisibilityWithoutDiscovery() {
        let on = NearbyModel.listeningStatus(alias: "Mac", discovery: true)
        let off = NearbyModel.listeningStatus(alias: "Mac", discovery: false)
        XCTAssertTrue(on.contains("can see you"))
        XCTAssertFalse(off.contains("can see you"))
        XCTAssertTrue(off.contains("Automatic discovery is off on this network; add devices by address"))
        XCTAssertTrue(NearbyModel.isListeningStatus(on, alias: "Mac") && NearbyModel.isListeningStatus(off, alias: "Mac"))
        XCTAssertFalse(NearbyModel.isListeningStatus("Sent 1 file(s) to Phone.", alias: "Mac"))
    }

    /// A sender that takes its offer back must not leave its prompt up (which would auto-decline its retry for 60 s).
    @MainActor
    func testWithdrawnOfferClearsThePromptSoARetryIsShown() async throws {
        func offer(_ sid: String) -> NearbyOffer {
            NearbyOffer(sessionId: sid,
                        from: .init(alias: "Phone", deviceModel: nil, deviceType: "mobile", fingerprint: "aa", address: "10.0.0.9", trusted: false),
                        files: [.init(id: "f", name: "a.txt", size: 1, type: "text/plain")], totalSize: 1)
        }
        func accepted(_ v: NearbyVerdict) -> Bool { if case .all = v { return true } else { return false } }
        let model = NearbyModel()
        model.setRunningForTests(true)
        func shown(_ sid: String) async throws {
            for _ in 0..<200 where model.incoming?.offer.sessionId != sid { try await Task.sleep(nanoseconds: 10_000_000) }
            XCTAssertEqual(model.incoming?.offer.sessionId, sid)
        }

        let first = Task { await model.ask(offer("s1")) }
        try await shown("s1")
        // While s1 is on screen, another offer is declined at once and does not replace it.
        let other = await model.ask(offer("other"))
        XCTAssertFalse(accepted(other))
        XCTAssertEqual(model.incoming?.offer.sessionId, "s1")

        model.offerWithdrawn("not-shown")                       // some other session: the prompt stays
        XCTAssertEqual(model.incoming?.offer.sessionId, "s1")
        model.offerWithdrawn("s1")
        XCTAssertNil(model.incoming)
        let firstVerdict = await first.value
        XCTAssertFalse(accepted(firstVerdict), "the withdrawn offer is declined")

        // The retry is shown (not auto-declined) and can be accepted.
        let retry = Task { await model.ask(offer("s2")) }
        try await shown("s2")
        model.answer(try XCTUnwrap(model.incoming).id, accept: true)
        let retryVerdict = await retry.value
        XCTAssertTrue(accepted(retryVerdict))
        XCTAssertNil(model.incoming)
    }

    /// A finished send removes only what the receiver took from the batch that was sent: skipped files and files
    /// added while the transfer ran stay in the list, and the status says the acceptance was partial.
    @MainActor
    func testFinishedSendKeepsSkippedAndLaterFiles() {
        let a = URL(fileURLWithPath: "/tmp/a.txt"), b = URL(fileURLWithPath: "/tmp/b.txt"), c = URL(fileURLWithPath: "/tmp/c.txt")
        let later = URL(fileURLWithPath: "/tmp/later.txt")
        let model = NearbyModel()
        model.droppedFiles = [a, b, c, later]                   // `later` was dropped during the transfer of a, b, c
        model.sendFinished(batch: [a, b, c], sent: ["a.txt", "c.txt"], nothingToDo: false, alias: "Phone")
        XCTAssertEqual(model.droppedFiles, [b, later])
        XCTAssertEqual(model.status, "Sent 2 of 3 to Phone (1 skipped by the receiver).")

        model.sendFinished(batch: [b], sent: ["b.txt"], nothingToDo: false, alias: "Phone")
        XCTAssertEqual(model.droppedFiles, [later])
        XCTAssertEqual(model.status, "Sent 1 file(s) to Phone.")

        model.sendFinished(batch: [later], sent: [], nothingToDo: true, alias: "Phone")   // declined: nothing leaves the list
        XCTAssertEqual(model.droppedFiles, [later])
        XCTAssertEqual(model.status, "Phone declined or took nothing.")
    }

    func testDropSlotsCollectFromManyQueuesInDropOrder() {
        let n = 2000
        let slots = DropSlots(count: n)
        DispatchQueue.concurrentPerform(iterations: n) { i in
            if i % 2 == 0 { slots.set(i, URL(fileURLWithPath: "/tmp/f\(i)")) }
        }
        XCTAssertEqual(slots.urls.map { $0.lastPathComponent }, stride(from: 0, to: n, by: 2).map { "f\($0)" })
    }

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
