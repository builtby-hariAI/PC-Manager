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

final class PeerTableTests: XCTestCase {
    private func peer(_ fp: String, _ address: String, port: Int = 53317, proto: String = "https") -> NearbyPeer {
        NearbyPeer(info: NearbyInfo(alias: fp, fingerprint: fp, port: port, proto: proto), address: address, port: port)
    }

    func testMulticastDecodeForcesHTTPS() throws {
        let announced = NearbyInfo(alias: "x", fingerprint: "bb", port: 53317, proto: "http", announce: true)
        XCTAssertEqual(announced.proto, "http")
        let heard = NearbyDiscovery.decode(NearbyDiscovery.encode(announced, announce: true), ownFingerprint: "aa", from: "10.0.0.9")
        XCTAssertEqual(heard?.peer.proto, "https", "an announce must not be able to ask for plain http")
        XCTAssertEqual(heard?.peer.address, "10.0.0.9")
        XCTAssertEqual(heard?.replyNeeded, true)
    }

    func testAnnounceDoesNotOverwriteKnownFingerprint() {
        var t = NearbyPeerTable()
        XCTAssertTrue(t.add(peer("bb", "10.0.0.2"), source: .announce))
        XCTAssertFalse(t.add(peer("bb", "10.0.0.66", port: 1234, proto: "http"), source: .announce), "a later announce is ignored")
        XCTAssertEqual(t.peers, [peer("bb", "10.0.0.2")])
        // a certificate-checked sighting or a typed address may still move it
        XCTAssertTrue(t.add(peer("bb", "10.0.0.3"), source: .verified))
        XCTAssertEqual(t.peers.first?.address, "10.0.0.3")
        XCTAssertTrue(t.add(peer("bb", "10.0.0.4"), source: .typed))
        XCTAssertEqual(t.peers.first?.address, "10.0.0.4")
        XCTAssertFalse(t.add(peer("bb", "10.0.0.66"), source: .announce))
        XCTAssertEqual(t.peers.first?.address, "10.0.0.4")
    }

    func testEveryEntryIsHTTPS() {
        var t = NearbyPeerTable()
        t.add(peer("bb", "10.0.0.2", proto: "http"), source: .verified)
        t.add(peer("cc", "10.0.0.3", proto: "http"), source: .typed)
        XCTAssertTrue(t.peers.allSatisfy { $0.proto == "https" })
    }

    func testPeerCap() {
        var t = NearbyPeerTable(cap: 3)
        for i in 0..<10 { t.add(peer("fp\(i)", "10.0.0.\(i)"), source: .announce) }
        XCTAssertEqual(t.peers.count, 3)
        XCTAssertFalse(t.add(peer("new", "10.0.1.1"), source: .verified), "unknown fingerprints are dropped when full")
        XCTAssertTrue(t.add(peer("fp0", "10.0.1.2"), source: .verified), "known ones can still be updated")
        XCTAssertTrue(t.add(peer("typed", "10.0.1.3"), source: .typed), "an address the owner typed is always kept")
        XCTAssertEqual(t.peers.count, 4)
        XCTAssertEqual(NearbyPeerTable().cap, 64)
    }

    func testReplyLimiter() {
        var l = NearbyReplyLimiter(interval: 5, maxTracked: 2)
        let t0 = Date(timeIntervalSince1970: 1000)
        XCTAssertTrue(l.allow("10.0.0.2", now: t0))
        XCTAssertFalse(l.allow("10.0.0.2", now: t0.addingTimeInterval(4.9)))
        XCTAssertTrue(l.allow("10.0.0.3", now: t0.addingTimeInterval(1)))
        XCTAssertFalse(l.allow("10.0.0.4", now: t0.addingTimeInterval(2)), "memory is bounded: no reply to more addresses than tracked")
        XCTAssertTrue(l.allow("10.0.0.2", now: t0.addingTimeInterval(5)))
        XCTAssertTrue(l.allow("10.0.0.4", now: t0.addingTimeInterval(7)), "expired entries make room")
    }
}

/// A typed or probed address is only believed when the fingerprint its register answer claims is the certificate the
/// probe connection really showed. Pure logic: the observed fingerprint is passed in, no TLS and no Keychain.
final class ProbedPeerTests: XCTestCase {
    private let certA = String(repeating: "a1", count: 32), certB = String(repeating: "b2", count: 32)
    private func answer(_ fp: String, proto: String = "https") -> NearbyInfo { NearbyInfo(alias: "Phone", fingerprint: fp, port: 53317, proto: proto) }

    func testClaimedFingerprintThatIsNotTheCertificateIsRejected() {
        // The impostor presents certificate A and claims the known device's fingerprint B.
        XCTAssertThrowsError(try NearbyPeer.probed(answer(certB), certificate: certA, address: "100.64.0.9", port: 53317)) {
            XCTAssertEqual($0 as? NearbyError, .fingerprintMismatch)
        }
        // No certificate was seen, or the claim has no hex digits at all: never accepted.
        XCTAssertThrowsError(try NearbyPeer.probed(answer(certB), certificate: nil, address: "100.64.0.9", port: 53317))
        XCTAssertThrowsError(try NearbyPeer.probed(answer("zz"), certificate: "", address: "100.64.0.9", port: 53317))
        XCTAssertThrowsError(try NearbyPeer.probed(answer(certA + "00"), certificate: certA, address: "100.64.0.9", port: 53317))
    }

    func testMatchingFingerprintIsAccepted() throws {
        let p = try NearbyPeer.probed(answer(certA.uppercased(), proto: "http"), certificate: certA, address: "100.64.0.9", port: 4000)
        XCTAssertEqual(p.address, "100.64.0.9"); XCTAssertEqual(p.port, 4000)
        XCTAssertEqual(p.proto, "https", "never downgraded on the answer's say-so")
        XCTAssertTrue(p.verifyFingerprint, "later requests to it are pinned")
        XCTAssertEqual(nearbyNormFingerprint(p.fingerprint), certA)
    }

    /// The attack end to end at the table: the real device B is known; an impostor answering a typed address with
    /// certificate A cannot replace B's entry, and a peer that proves its own certificate only touches its own entry.
    func testImpostorCannotReplaceAKnownEntry() throws {
        var t = NearbyPeerTable()
        let real = NearbyPeer(info: answer(certB), address: "10.0.0.2", port: 53317)
        t.add(real, source: .verified)
        XCTAssertThrowsError(try t.add(NearbyPeer.probed(answer(certB), certificate: certA, address: "100.64.0.66", port: 53317), source: .typed))
        XCTAssertEqual(t.peers, [real])
        t.add(try NearbyPeer.probed(answer(certA), certificate: certA, address: "100.64.0.66", port: 53317), source: .typed)
        XCTAssertEqual(t.peers.count, 2)
        XCTAssertEqual(t.map[certB], real, "the entry of another fingerprint is untouched")
        // The real B answering at a new address (its certificate matches its claim) may move its own entry.
        t.add(try NearbyPeer.probed(answer(certB), certificate: certB, address: "100.64.0.2", port: 53317), source: .typed)
        XCTAssertEqual(t.map[certB]?.address, "100.64.0.2")
    }
}

/// Answers prepare-upload with a token for every file; the upload cancels the calling task and still reports 200,
/// like a transfer that was cancelled just as its last file went through.
private struct CancelDuringUploadTransport: NearbyTransport {
    let cancelNotices = Counter()
    final class Counter: @unchecked Sendable {
        private let lock = NSLock(); private var n = 0
        var value: Int { lock.lock(); defer { lock.unlock() }; return n }
        func bump() { lock.lock(); n += 1; lock.unlock() }
    }
    func request(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?) async throws -> NearbyResponse {
        if pathAndQuery.hasPrefix("\(NearbyProto.api)/cancel") { cancelNotices.bump(); return NearbyResponse(200, nil) }
        var tokens: [String: JSONValue] = [:]
        for id in (body?["files"]?.object ?? [:]).keys { tokens[id] = .string("t") }
        return NearbyResponse(200, .object(["sessionId": .string("s"), "files": .object(tokens)]))
    }
    func upload(to peer: NearbyPeer, pathAndQuery: String, source: NearbyFileSource, size: Int64, progress: @escaping @Sendable (Int64) -> Void) async throws -> Int {
        withUnsafeCurrentTask { $0?.cancel() }
        return 200
    }
}

final class SenderCancellationTests: XCTestCase {
    /// A send cancelled during its (last) upload throws instead of reporting the file as sent, and still tells the receiver.
    func testACancelledSendThrowsEvenWhenTheUploadAnswered200() async {
        let transport = CancelDuringUploadTransport()
        let sender = NearbySender(transport: transport, myInfo: NearbyInfo(alias: "me", fingerprint: "aa", port: 1))
        let peer = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 1), address: "127.0.0.1", port: 1)
        let result = await Task { try await sender.send([.data(name: "a.txt", Data([1]))], to: peer) }.result
        switch result {
        case .success: XCTFail("a cancelled send must not report success")
        case .failure(let error): XCTAssertTrue(error is CancellationError, "\(error)")
        }
        XCTAssertEqual(transport.cancelNotices.value, 1, "the receiver is told, so it removes partial files")
    }
}

#if canImport(Network) && canImport(Security)
import Network

/// One URLSession (one connection pool) per trust policy. Sessions are made but no request is ever sent, and the
/// trust decision is fed leaf fingerprints by hand: a real TLS handshake needs an identity from the Keychain, which
/// tests must not touch. What is not covered here is URLSession itself calling the delegate for a new connection.
final class TransportSessionIsolationTests: XCTestCase {
    private let fpA = String(repeating: "a1", count: 32), fpB = String(repeating: "b2", count: 32)
    private func peer(_ fp: String, _ address: String = "10.0.0.9", port: Int = 53317, verify: Bool = true) -> NearbyPeer {
        NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: fp, port: port), address: address, port: port, verifyFingerprint: verify)
    }

    func testSessionKeySeparatesPolicies() {
        typealias T = NearbyURLSessionTransport
        XCTAssertEqual(T.sessionKey(for: peer(fpA)), .pinned(host: "10.0.0.9", port: 53317, fingerprint: fpA))
        XCTAssertEqual(T.sessionKey(for: peer(fpA)), T.sessionKey(for: peer(fpA.uppercased())), "same fingerprint, written differently")
        XCTAssertNotEqual(T.sessionKey(for: peer(fpA)), T.sessionKey(for: peer(fpB)), "same host, other fingerprint")
        XCTAssertNotEqual(T.sessionKey(for: peer(fpA)), T.sessionKey(for: peer(fpA, port: 4000)))
        XCTAssertNotEqual(T.sessionKey(for: peer(fpA)), T.sessionKey(for: peer(fpA, "10.0.0.10")))
        XCTAssertEqual(T.sessionKey(for: peer("0", verify: false)), .probe)
        XCTAssertEqual(T.sessionKey(for: peer(fpA, verify: false)), .probe, "unverified is a probe whatever fingerprint it carries")
    }

    func testPinnedSessionsAreSharedOnlyForTheSamePolicy() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ()); defer { t.shutdown() }
        let a = try t.session(for: peer(fpA))
        XCTAssertTrue(a === (try t.session(for: peer(fpA))), "same host, port and fingerprint: same pool")
        let b = try t.session(for: peer(fpB))
        XCTAssertFalse(a === b, "same host with another fingerprint must not share connections")
        XCTAssertFalse(a === (try t.session(for: peer(fpA, port: 4000))))
        XCTAssertFalse(a === (try t.session(for: peer(fpA, "10.0.0.10"))))
    }

    func testProbeSessionIsNeverUsedForPinnedWork() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ()); defer { t.shutdown() }
        let probe1 = try t.session(for: peer("0", verify: false))
        let pinned = try t.session(for: peer(fpB))             // the fingerprint the probed host then claims
        let probe2 = try t.session(for: peer("0", verify: false))
        XCTAssertFalse(probe1 === pinned); XCTAssertFalse(probe2 === pinned)
        XCTAssertFalse(probe1 === probe2, "every probe gets a session of its own")
        XCTAssertTrue(pinned === (try t.session(for: peer(fpB))), "pinned work keeps its own session after probes")
        XCTAssertEqual(t.pinnedSessionCount, 1, "probe sessions are not cached")
    }

    func testTrustDecisionBelongsToTheSession() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ()); defer { t.shutdown() }
        let pinnedB = try t.session(for: peer(fpB))
        XCTAssertTrue(t.accepts(leafFingerprint: fpB, on: pinnedB))
        XCTAssertFalse(t.accepts(leafFingerprint: fpA, on: pinnedB), "a session pinned to B never accepts the impostor's certificate A")
        XCTAssertFalse(t.accepts(leafFingerprint: nil, on: pinnedB))
        XCTAssertFalse(t.accepts(leafFingerprint: fpB, on: URLSession.shared), "a session without a policy is refused")

        let seen = NearbyProbeCertificate()
        let probe = try t.session(for: peer("0", verify: false), probe: seen)
        XCTAssertNil(seen.fingerprint)
        XCTAssertTrue(t.accepts(leafFingerprint: fpA, on: probe), "a probe accepts the unknown certificate")
        XCTAssertEqual(seen.fingerprint, fpA, "and records what it saw")
        XCTAssertTrue(t.accepts(leafFingerprint: fpA, on: probe))
        XCTAssertFalse(t.accepts(leafFingerprint: fpB, on: probe), "one probe is bound to one certificate")
        XCTAssertEqual(seen.fingerprint, fpA)
        XCTAssertFalse(t.accepts(leafFingerprint: nil, on: probe))
    }

    func testPinnedSessionsAreBoundedAndTheOldestIsRetired() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ()); defer { t.shutdown() }
        let cap = NearbyURLSessionTransport.maxPinnedSessions
        XCTAssertEqual(cap, 32)
        let first = try t.session(for: peer(fpA, "10.0.1.0"))
        for i in 1..<cap { _ = try t.session(for: peer(fpA, "10.0.1.\(i)")) }
        XCTAssertEqual(t.pinnedSessionCount, cap)
        XCTAssertTrue(first === (try t.session(for: peer(fpA, "10.0.1.0"))), "still cached, and now the most recently used")
        _ = try t.session(for: peer(fpA, "10.0.2.0"))          // one too many: 10.0.1.1 is the least recently used
        XCTAssertEqual(t.pinnedSessionCount, cap)
        XCTAssertTrue(first === (try t.session(for: peer(fpA, "10.0.1.0"))), "the recently used one was kept")
        _ = try t.session(for: peer(fpA, "10.0.1.1"))          // was retired: a new session, still within the cap
        XCTAssertEqual(t.pinnedSessionCount, cap)
    }

    func testShutdownInvalidatesEverySession() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let pinned = try t.session(for: peer(fpA))
        let probe = try t.session(for: peer("0", verify: false))
        t.shutdown()
        XCTAssertEqual(t.pinnedSessionCount, 0)
        XCTAssertThrowsError(try t.session(for: peer(fpA))) { XCTAssertEqual($0 as? NearbyError, .cancelled) }
        XCTAssertThrowsError(try t.session(for: peer("0", verify: false))) { XCTAssertEqual($0 as? NearbyError, .cancelled) }
        // Both sessions report being invalid, after which their policies are forgotten (nothing is trusted on them).
        let gone = expectation(description: "policies forgotten")
        DispatchQueue.global().async {
            for _ in 0..<200 where t.accepts(leafFingerprint: self.fpA, on: pinned) || t.accepts(leafFingerprint: self.fpA, on: probe) { usleep(10_000) }
            gone.fulfill()
        }
        wait(for: [gone], timeout: 5)
        XCTAssertFalse(t.accepts(leafFingerprint: fpA, on: pinned))
        XCTAssertFalse(t.accepts(leafFingerprint: fpA, on: probe))
    }
}

final class TransportRefusesHTTPTests: XCTestCase {
    func testPlainHTTPPeerIsRefused() {
        let http = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 53317, proto: "http"), address: "10.0.0.9")
        XCTAssertThrowsError(try NearbyURLSessionTransport.requireHTTPS(http)) { XCTAssertEqual($0 as? NearbyError, .insecurePeer) }
        let https = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 53317), address: "10.0.0.9")
        XCTAssertNoThrow(try NearbyURLSessionTransport.requireHTTPS(https))
    }
}

final class TransportRedirectTests: XCTestCase {
    /// A peer that answers 307/308 must not be followed anywhere (least of all to http://): the delegate refuses.
    func testEveryRedirectIsRefused() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let from = try XCTUnwrap(URL(string: "https://10.0.0.9:53317/api/localsend/v2/upload?sessionId=s&fileId=f&token=t"))
        let task = URLSession.shared.dataTask(with: from)      // never resumed
        defer { task.cancel() }
        for (status, target) in [(307, "http://10.0.0.9:53317/steal"), (308, "http://evil.example/steal"), (302, "https://10.0.0.9:53317/other")] {
            let resp = try XCTUnwrap(HTTPURLResponse(url: from, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Location": target]))
            var answered = false
            var followed: URLRequest? = nil
            t.urlSession(URLSession.shared, task: task, willPerformHTTPRedirection: resp, newRequest: URLRequest(url: try XCTUnwrap(URL(string: target)))) {
                answered = true; followed = $0
            }
            XCTAssertTrue(answered, "\(status): the completion handler must be called")
            XCTAssertNil(followed, "\(status) to \(target) must not be followed")
        }
    }
}

/// The answer of a peer is collected by the data delegate and capped. The delegate methods are fed by hand: no network.
final class TransportReplyCapTests: XCTestCase {
    private final class Outcome: @unchecked Sendable {
        private let l = NSLock(); private var v: Result<(Data, URLResponse?), Error>?
        func set(_ r: Result<(Data, URLResponse?), Error>) { l.lock(); XCTAssertNil(v, "finish must be called once"); v = r; l.unlock() }
        var value: Result<(Data, URLResponse?), Error>? { l.lock(); defer { l.unlock() }; return v }
    }
    private let url = URL(string: "https://10.0.0.9:53317/api/localsend/v2/register")!
    /// A real task that is never resumed, tracked by the transport with the given cap.
    private func tracked(_ t: NearbyURLSessionTransport, cap: Int) -> (URLSessionDataTask, Outcome) {
        let task = URLSession.shared.dataTask(with: url)
        let out = Outcome()
        t.track(task, replyCap: cap, finish: { out.set($0) })
        return (task, out)
    }
    private func head(length: Int?) throws -> HTTPURLResponse {
        try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: length.map { ["Content-Length": String($0)] } ?? [:]))
    }

    func testCapsAreSmall() {
        XCTAssertEqual(NearbyURLSessionTransport.jsonReplyCap, 1024 * 1024)
        XCTAssertEqual(NearbyURLSessionTransport.uploadReplyCap, 64 * 1024)
    }

    func testOversizedContentLengthIsRefusedBeforeTheBody() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let (task, out) = tracked(t, cap: 16)
        var disposition: URLSession.ResponseDisposition?
        t.urlSession(URLSession.shared, dataTask: task, didReceive: try head(length: 17)) { disposition = $0 }
        XCTAssertEqual(disposition, .cancel)
        XCTAssertNil(out.value, "the task ends in didCompleteWithError")
        t.urlSession(URLSession.shared, task: task, didCompleteWithError: URLError(.cancelled))
        guard case .failure(let e)? = out.value else { return XCTFail("must fail") }
        XCTAssertEqual(e as? NearbyError, .responseTooLarge)
    }

    func testBodyWithoutLengthIsCancelledOnceOverTheCap() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let (task, out) = tracked(t, cap: 16)
        var disposition: URLSession.ResponseDisposition?
        t.urlSession(URLSession.shared, dataTask: task, didReceive: try head(length: nil)) { disposition = $0 }
        XCTAssertEqual(disposition, .allow)
        t.urlSession(URLSession.shared, dataTask: task, didReceive: Data(repeating: 1, count: 10))
        XCTAssertEqual(task.state, .suspended, "under the cap: still open")
        t.urlSession(URLSession.shared, dataTask: task, didReceive: Data(repeating: 2, count: 7))    // 17 > 16
        XCTAssertNotEqual(task.state, .suspended, "over the cap: the task is cancelled")
        t.urlSession(URLSession.shared, dataTask: task, didReceive: Data(repeating: 3, count: 1000)) // late chunks are dropped
        t.urlSession(URLSession.shared, task: task, didCompleteWithError: URLError(.cancelled))
        guard case .failure(let e)? = out.value else { return XCTFail("must fail") }
        XCTAssertEqual(e as? NearbyError, .responseTooLarge)
    }

    func testSmallBodyComesBackIntact() throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let (task, out) = tracked(t, cap: 16)
        defer { task.cancel() }
        let body = Data(#"{"alias":"x"}"#.utf8)       // 13 bytes, in two pieces; exactly the cap is allowed too
        t.urlSession(URLSession.shared, dataTask: task, didReceive: try head(length: 16)) { XCTAssertEqual($0, .allow) }
        t.urlSession(URLSession.shared, dataTask: task, didReceive: body.prefix(5))
        t.urlSession(URLSession.shared, dataTask: task, didReceive: body.dropFirst(5) + Data("   ".utf8))
        t.urlSession(URLSession.shared, task: task, didCompleteWithError: nil)
        guard case .success(let (data, resp))? = out.value else { return XCTFail("must succeed") }
        XCTAssertEqual(data, body + Data("   ".utf8))
        XCTAssertEqual((resp as? HTTPURLResponse)?.statusCode, 200)
        XCTAssertEqual(try JSONValue.parse(data)["alias"]?.string, "x")
    }

    func testTransportErrorIsPassedOnAndUntrackedTasksAreIgnored() {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let (task, out) = tracked(t, cap: 16)
        defer { task.cancel() }
        t.urlSession(URLSession.shared, task: task, didCompleteWithError: URLError(.timedOut))
        guard case .failure(let e)? = out.value else { return XCTFail("must fail") }
        XCTAssertEqual((e as? URLError)?.code, .timedOut)
        t.urlSession(URLSession.shared, task: task, didCompleteWithError: nil)      // already finished: nothing happens (Outcome asserts once)
        t.urlSession(URLSession.shared, dataTask: task, didReceive: Data([1]))
    }
}

/// A sender that hangs up or cancels while its offer is pending is reported, so the accept prompt can be closed.
final class OfferWithdrawnTests: XCTestCase {
    private final class Ids: @unchecked Sendable {
        private let l = NSLock(); private var v: [String] = []
        func add(_ s: String) { l.lock(); v.append(s); l.unlock() }
        var all: [String] { l.lock(); defer { l.unlock() }; return v }
    }
    private let sender = NearbyInfo(alias: "Phone", fingerprint: "aa", port: 53317)

    func testOnlyAbandonAndCancelCount() {
        XCTAssertEqual(NearbyEvent.offerAbandoned(sessionId: "s").withdrawnSessionId, "s")
        XCTAssertEqual(NearbyEvent.cancelled(sessionId: "s").withdrawnSessionId, "s")
        for e in [NearbyEvent.accepted(sessionId: "s", files: 1), .declined(sessionId: "s"), .sessionTimeout(sessionId: "s"),
                  .closed(sessionId: "s"), .received(sessionId: "s", files: 1), .peerRegistered(alias: "a", address: "b")] {
            XCTAssertNil(e.withdrawnSessionId)
        }
    }

    /// Hang-up and /cancel during a pending prompt both report the session, and the sender may offer again at once.
    func testPendingOfferTakenBackIsReportedAndTheSenderCanRetry() async throws {
        var cfg = NearbyReceiverConfig(downloadsDir: FileManager.default.temporaryDirectory.appendingPathComponent("nearby-tests-unused"))
        cfg.requireClientCertificate = false
        let withdrawn = Ids(), offered = Ids()
        let me = NearbyInfo(alias: "me", fingerprint: "ff", port: 53317)
        var hooks = NearbyReceiverHooks(getInfo: { me }, onIncoming: { offer in
            offered.add(offer.sessionId)
            try? await Task.sleep(nanoseconds: 30 * 1_000_000_000)     // the owner never answers
            return .none
        })
        hooks.onEvent = { if let id = $0.withdrawnSessionId { withdrawn.add(id) } }
        let r = NearbyReceiver(config: cfg, hooks: hooks)
        let body = try NearbyPrepareUpload.build(info: sender, files: [NearbyFileMeta(id: "f", fileName: "a.txt", size: 1)]).serialized()
        let prepare = NearbyRequest(method: "POST", path: "\(NearbyProto.api)/prepare-upload", body: body, ip: "10.0.0.9")

        for round in 0..<2 {
            let first = Task { await r.handle(prepare) }
            for _ in 0..<200 where offered.all.count <= round { try await Task.sleep(nanoseconds: 10_000_000) }
            let sid = try XCTUnwrap(offered.all.count == round + 1 ? offered.all[round] : nil, "the offer must reach the prompt")
            if round == 0 { await r.abandonOffer(sessionId: sid) } else {
                let c = await r.handle(NearbyRequest(method: "POST", path: "\(NearbyProto.api)/cancel", query: ["sessionId": sid], ip: "10.0.0.9"))
                XCTAssertEqual(c.status, 200)
            }
            XCTAssertEqual(withdrawn.all.last, sid)
            XCTAssertEqual(withdrawn.all.count, round + 1)
            let count = await r.sessionCount
            XCTAssertEqual(count, 0, "the session is gone, so the same sender is not blocked (409)")
            first.cancel()
        }
    }
}

final class TransportShutdownTests: XCTestCase {
    private let peer = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 1), address: "127.0.0.1", port: 1)

    func testRequestsFailCleanlyAfterShutdown() async {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        t.shutdown()
        t.shutdown()                                           // twice is harmless
        do {
            _ = try await t.request(to: peer, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: nil)
            XCTFail("a shut down transport must not send")
        } catch { XCTAssertEqual(error as? NearbyError, .cancelled) }
        do {
            _ = try await t.upload(to: peer, pathAndQuery: "\(NearbyProto.api)/upload", source: .data(name: "a", Data([1])), size: 1, progress: { _ in })
            XCTFail("a shut down transport must not upload")
        } catch { XCTAssertEqual(error as? NearbyError, .cancelled) }
    }

    /// A request in flight (here: a peer that never answers) ends when the transport is shut down, well before its timeout.
    func testShutdownEndsARequestInFlight() async {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let silent = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 53317), address: "10.255.255.1", port: 53317)
        let started = Date()
        let req = Task { try await t.request(to: silent, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: nil) }
        try? await Task.sleep(nanoseconds: 200_000_000)
        t.shutdown()
        let result = await req.result
        if case .success = result { XCTFail("nothing answers there") }
        XCTAssertLessThan(Date().timeIntervalSince(started), 5, "shutdown must not wait for the 10 s timeout")
    }

    /// An upload in flight (a peer that never answers) ends when the Swift Task running it is cancelled, well before its timeout.
    func testCancellingTheTaskEndsAnUploadInFlight() async {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        defer { t.shutdown() }
        let silent = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 53317), address: "10.255.255.1", port: 53317)
        let started = Date()
        let up = Task { try await t.upload(to: silent, pathAndQuery: "\(NearbyProto.api)/upload", source: .data(name: "a", Data(count: 1 << 20)), size: 1 << 20, progress: { _ in }) }
        try? await Task.sleep(nanoseconds: 200_000_000)
        up.cancel()
        let result = await up.result
        if case .success = result { XCTFail("a cancelled upload must throw") }
        XCTAssertLessThan(Date().timeIntervalSince(started), 5, "cancelling must not wait for the timeout")
    }

    /// A Task cancelled before the upload even starts never leaves it running: the URLSession task is cancelled as soon as it exists.
    func testAnUploadStartedInACancelledTaskEndsAtOnce() async {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        defer { t.shutdown() }
        let silent = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 53317), address: "10.255.255.1", port: 53317)
        let started = Date()
        let up = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await t.upload(to: silent, pathAndQuery: "\(NearbyProto.api)/upload", source: .data(name: "a", Data([1])), size: 1, progress: { _ in })
        }
        let result = await up.result
        if case .success = result { XCTFail("a cancelled upload must throw") }
        XCTAssertLessThan(Date().timeIntervalSince(started), 5, "cancelling must not wait for the timeout")
    }

    /// A request whose session was evicted from the pinned cache (more than 32 other peers since) still ends at shutdown.
    func testShutdownEndsARequestOnAnEvictedSession() async throws {
        let t = NearbyURLSessionTransport(withoutIdentity: ())
        let silent = NearbyPeer(info: NearbyInfo(alias: "x", fingerprint: "bb", port: 53317), address: "10.255.255.1", port: 53317)
        let started = Date()
        let req = Task { try await t.request(to: silent, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: nil) }
        try? await Task.sleep(nanoseconds: 200_000_000)
        for i in 0..<NearbyURLSessionTransport.maxPinnedSessions {
            let other = NearbyPeer(info: NearbyInfo(alias: "o", fingerprint: "cc", port: 53317), address: "10.0.3.\(i)", port: 53317)
            _ = try t.session(for: other)
        }
        t.shutdown()
        let result = await req.result
        if case .success = result { XCTFail("nothing answers there") }
        XCTAssertLessThan(Date().timeIntervalSince(started), 5, "an evicted session must still be cancelled by shutdown")
    }

    /// The session holds its delegate (the transport) until it is invalidated: after shutdown() the transport is freed.
    func testShutdownReleasesTheTransport() async {
        weak var gone: NearbyURLSessionTransport?
        do {
            let t = NearbyURLSessionTransport(withoutIdentity: ())
            gone = t
            _ = try? await t.request(to: peer, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: nil)   // makes the session; nothing listens on port 1
            t.shutdown()
        }
        for _ in 0..<100 where gone != nil { try? await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertNil(gone, "the invalidated session must let go of its delegate")
    }

    /// Without shutdown() the session keeps the transport alive: this is the leak the call in NearbyService.stop() closes.
    func testSessionKeepsTheTransportUntilShutdown() async {
        weak var kept: NearbyURLSessionTransport?
        do {
            let t = NearbyURLSessionTransport(withoutIdentity: ())
            kept = t
            _ = try? await t.request(to: peer, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: nil)
        }
        try? await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertNotNil(kept)
        kept?.shutdown()
    }
}

final class ConnectionLimiterTests: XCTestCase {
    func testCaps() {
        var l = NearbyConnectionLimiter(maxTotal: 3, maxPerHost: 2)
        XCTAssertTrue(l.admit("10.0.0.2"))
        XCTAssertTrue(l.admit("10.0.0.2"))
        XCTAssertFalse(l.admit("10.0.0.2"), "per-host cap")
        XCTAssertTrue(l.admit("10.0.0.3"))
        XCTAssertFalse(l.admit("10.0.0.4"), "total cap")
        l.release("10.0.0.2")
        XCTAssertTrue(l.admit("10.0.0.4"))
        l.release("10.0.0.9")                        // unknown host: no effect
        XCTAssertEqual(l.total, 3)
        let d = NearbyServerLimits()
        XCTAssertEqual(d.maxConnections, 32); XCTAssertEqual(d.maxPerHost, 8)
        XCTAssertEqual(d.headDeadline, 10); XCTAssertEqual(d.bodyIdle, 45)
    }
}

/// Real loopback TCP (no TLS): a client that connects and then stalls must be dropped by the server side.
final class ConnectionDeadlineTests: XCTestCase {
    private let queue = DispatchQueue(label: "nearby.tests.deadline")

    private func receiver() -> NearbyReceiver {
        var cfg = NearbyReceiverConfig(downloadsDir: FileManager.default.temporaryDirectory.appendingPathComponent("nearby-tests-unused"))
        cfg.requireClientCertificate = false
        let me = NearbyInfo(alias: "me", fingerprint: "aa", port: NearbyProto.defaultPort)
        return NearbyReceiver(config: cfg, hooks: NearbyReceiverHooks(getInfo: { me }, onIncoming: { _ in .none }))
    }

    /// Serves each accepted connection with NearbyConnection under `limits`; the client sends `sent` and then nothing.
    /// Returns how long the server took to close the connection.
    private func timeToClose(limits: NearbyServerLimits, sent: Data?) throws -> TimeInterval {
        let p = NWParameters.tcp
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: p)
        let r = receiver(), q = queue
        listener.newConnectionHandler = { c in
            c.start(queue: q)
            Task { await NearbyConnection(c, queue: q, limits: limits).serve(r); c.cancel() }
        }
        let ready = expectation(description: "listening")
        listener.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        listener.start(queue: queue)
        defer { listener.cancel() }
        wait(for: [ready], timeout: 5)

        let client = NWConnection(host: "127.0.0.1", port: try XCTUnwrap(listener.port), using: .tcp)
        defer { client.cancel() }
        let closed = expectation(description: "closed by the server")
        let start = Date()
        client.stateUpdateHandler = { state in
            guard case .ready = state else { return }
            if let sent { client.send(content: sent, completion: .contentProcessed { _ in }) }
            client.receive(minimumIncompleteLength: 1, maximumLength: 1024) { data, _, isComplete, error in
                if data == nil && (isComplete || error != nil) { closed.fulfill() }
            }
        }
        client.start(queue: queue)
        wait(for: [closed], timeout: 5)
        return Date().timeIntervalSince(start)
    }

    func testSilentConnectionIsClosedAtHeadDeadline() throws {
        var l = NearbyServerLimits(); l.headDeadline = 0.2
        let t = try timeToClose(limits: l, sent: nil)
        XCTAssertGreaterThanOrEqual(t, 0.15); XCTAssertLessThan(t, 3)
    }

    func testPartialHeadIsClosedAtHeadDeadline() throws {
        var l = NearbyServerLimits(); l.headDeadline = 0.2
        let t = try timeToClose(limits: l, sent: Data("POST /api/localsend/v2/register HTTP/1.1\r\nHost: x\r\n".utf8))
        XCTAssertGreaterThanOrEqual(t, 0.15); XCTAssertLessThan(t, 3)
    }

    func testStalledBodyIsClosedAtIdleTimeout() throws {
        var l = NearbyServerLimits(); l.headDeadline = 5; l.bodyIdle = 0.2
        let t = try timeToClose(limits: l, sent: Data("POST /api/localsend/v2/register HTTP/1.1\r\nContent-Length: 100\r\n\r\n{".utf8))
        XCTAssertGreaterThanOrEqual(t, 0.15); XCTAssertLessThan(t, 3)
    }
}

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
