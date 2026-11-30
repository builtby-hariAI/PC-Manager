// Built by Hari - MIT License
// Pure-logic tests for the Nearby receiver front end: no sockets, no network.
import XCTest
@testable import Nearby

final class ContentLengthTests: XCTestCase {
    func testValid() {
        XCTAssertEqual(NearbyHTTPHead.parseContentLength(nil), 0)
        XCTAssertEqual(NearbyHTTPHead.parseContentLength("0"), 0)
        XCTAssertEqual(NearbyHTTPHead.parseContentLength("1234"), 1234)
    }

    func testRejected() {
        for bad in ["-1", "+1", "abc", "1e3", "", " 5", "5 ", "5, 5", "0x10", "99999999999999999999999999"] {
            XCTAssertNil(NearbyHTTPHead.parseContentLength(bad), "\"\(bad)\" must be rejected")
        }
    }

    private func head(_ lines: [String]) -> NearbyHTTPHead? {
        NearbyHTTPHead.parse(Data((["POST /api/localsend/v2/register HTTP/1.1"] + lines + ["", ""]).joined(separator: "\r\n").utf8))
    }

    func testHeadParsing() {
        XCTAssertEqual(head(["Host: x"])?.contentLength, 0)
        XCTAssertEqual(head(["Content-Length: 42"])?.contentLength, 42)
        XCTAssertNil(head(["Content-Length: -1"]))
        XCTAssertNil(head(["Content-Length: abc"]))
        XCTAssertNil(head(["Content-Length: 1e3"]))
        XCTAssertNil(head(["Content-Length: 99999999999999999999999999"]))
        XCTAssertNil(head(["Content-Length: 5", "content-length: 5"]), "duplicate Content-Length")
        XCTAssertNil(head(["Content-Length: 5", "Content-Length: 6"]), "duplicate Content-Length")
    }

    func testHeadBuiltByHandIsStillChecked() {
        let h = NearbyHTTPHead(method: "POST", path: "/", query: [:], headers: ["content-length": "-1"])
        XCTAssertNil(h.contentLength)
    }
}

final class AddressTests: XCTestCase {
    private func ok(_ s: String, _ host: String, _ port: Int, line: UInt = #line) {
        do {
            let r = try NearbyAddress.parse(s)
            XCTAssertEqual(r.host, host, line: line); XCTAssertEqual(r.port, port, line: line)
        } catch { XCTFail("\"\(s)\" should parse: \(error)", line: line) }
    }
    private func bad(_ s: String, line: UInt = #line) {
        XCTAssertThrowsError(try NearbyAddress.parse(s), "\"\(s)\" must be rejected", line: line) {
            XCTAssertEqual($0 as? NearbyError, .invalidAddress(s), line: line)
        }
    }

    func testAccepted() {
        ok("host", "host", NearbyProto.defaultPort)
        ok("host:53317", "host", 53317)
        ok("  192.168.1.20:1  ", "192.168.1.20", 1)
        ok("host:65535", "host", 65535)
        ok("[::1]:53317", "::1", 53317)
        ok("[fe80::1]:53317", "fe80::1", 53317)
        ok("[::1]", "::1", NearbyProto.defaultPort)
        ok("fe80::1", "fe80::1", NearbyProto.defaultPort)
    }

    func testRejected() {
        bad(":"); bad(""); bad("   "); bad("host:0"); bad("host:70000"); bad("host:"); bad(":53317")
        bad("host:abc"); bad("host:-1"); bad("host:99999999999999999999"); bad("[::1"); bad("[]:53317"); bad("[::1]53317"); bad("[::1]:0")
    }
}

private final class Counter: @unchecked Sendable {
    private let l = NSLock(); private var n = 0
    func bump() { l.lock(); n += 1; l.unlock() }
    var value: Int { l.lock(); defer { l.unlock() }; return n }
}

final class ReceiverStoppedTests: XCTestCase {
    private let me = NearbyInfo(alias: "me", fingerprint: "aa", port: NearbyProto.defaultPort)
    private let them = NearbyInfo(alias: "them", fingerprint: "bb", port: NearbyProto.defaultPort)

    private func makeReceiver(prompts: Counter, seen: Counter) -> NearbyReceiver {
        var cfg = NearbyReceiverConfig(downloadsDir: FileManager.default.temporaryDirectory.appendingPathComponent("nearby-tests-unused"))
        cfg.requireClientCertificate = false
        var hooks = NearbyReceiverHooks(getInfo: { [me] in me }, onIncoming: { _ in prompts.bump(); return .none })
        hooks.onPeerSeen = { _, _ in seen.bump() }
        return NearbyReceiver(config: cfg, hooks: hooks)
    }

    private func prepare() throws -> NearbyRequest {
        let body = try NearbyPrepareUpload.build(info: them, files: [NearbyFileMeta(id: "f1", fileName: "a.txt", size: 3)]).serialized()
        return NearbyRequest(method: "POST", path: "\(NearbyProto.api)/prepare-upload", body: body, ip: "10.0.0.2")
    }

    func testRunningReceiverPromptsAndReportsPeers() async throws {
        let prompts = Counter(), seen = Counter()
        let r = makeReceiver(prompts: prompts, seen: seen)
        let reg = await r.handle(NearbyRequest(method: "POST", path: "\(NearbyProto.api)/register", body: try them.json().serialized(), ip: "10.0.0.2"))
        XCTAssertEqual(reg.status, 200)
        XCTAssertEqual(seen.value, 1, "a validated register is reported through onPeerSeen")
        let resp = await r.handle(try prepare())
        XCTAssertEqual(resp.status, 403)          // the test hook declines
        XCTAssertEqual(prompts.value, 1)
    }

    func testStoppedReceiverRefusesEverything() async throws {
        let prompts = Counter(), seen = Counter()
        let r = makeReceiver(prompts: prompts, seen: seen)
        r.setStopped(true)
        let resp = await r.handle(try prepare())
        XCTAssertEqual(resp.status, 503)
        let reg = await r.handle(NearbyRequest(method: "POST", path: "\(NearbyProto.api)/register", body: try them.json().serialized(), ip: "10.0.0.2"))
        XCTAssertEqual(reg.status, 503)
        if case .success = await r.beginUpload(query: ["sessionId": "x", "fileId": "y", "token": "z"], peerFingerprint: nil, ip: "10.0.0.2") {
            XCTFail("upload must be refused once stopped")
        }
        XCTAssertEqual(prompts.value, 0, "no prompt once stopped")
        XCTAssertEqual(seen.value, 0)
        let count = await r.sessionCount
        XCTAssertEqual(count, 0, "no session once stopped")

        r.setStopped(false)                        // a later start() listens again
        let again = await r.handle(try prepare())
        XCTAssertEqual(again.status, 403)
        XCTAssertEqual(prompts.value, 1)
    }
}

#if canImport(Network) && canImport(Security)
final class TransportURLTests: XCTestCase {
    /// Every address form NearbyAddress accepts must give a usable request URL.
    func testURLForEachAddressForm() throws {
        let cases: [(typed: String, host: String)] = [
            ("192.168.1.20:53317", "192.168.1.20"), ("my-pc.local", "my-pc.local"),
            ("fe80::1", "fe80::1"), ("[::1]:53317", "::1"), ("[fe80::1]", "fe80::1"),
        ]
        for c in cases {
            let a = try NearbyAddress.parse(c.typed)
            let peer = NearbyPeer(info: NearbyInfo(alias: "?", fingerprint: "0", port: a.port), address: a.host, port: a.port)
            let url = NearbyURLSessionTransport.url(for: peer, pathAndQuery: "\(NearbyProto.api)/register?x=1")
            XCTAssertNotNil(url, "no URL for \(c.typed)")
            XCTAssertEqual(url?.scheme, "https")
            XCTAssertEqual(url?.port, 53317, c.typed)
            XCTAssertEqual(url?.path, "\(NearbyProto.api)/register", c.typed)
            XCTAssertEqual(url?.query, "x=1", c.typed)
            XCTAssertEqual(url?.host?.trimmingCharacters(in: CharacterSet(charactersIn: "[]")), c.host, c.typed)
        }
    }
}

final class ReadyWaiterTests: XCTestCase {
    func testAllReady() {
        let w = ReadyWaiter(count: 2); w.ready(); w.ready()
        XCTAssertNil(w.wait(timeout: 1))
    }
    func testFailureWins() {
        let w = ReadyWaiter(count: 2); w.ready(); w.fail("port taken")
        XCTAssertEqual(w.wait(timeout: 1), "port taken")
    }
    func testTimeout() {
        let w = ReadyWaiter(count: 2); w.ready()
        XCTAssertNotNil(w.wait(timeout: 0.05))
    }
}
#endif
