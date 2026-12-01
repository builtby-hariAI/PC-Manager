// Built by Hari - MIT License
#if canImport(Security) && canImport(Network)
import Foundation
import Security

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

/// Sender transport: URLSession over HTTPS with our client certificate, pinned to the peer's fingerprint.
/// The default trust evaluation is replaced by "the leaf certificate's SHA-256 equals the fingerprint we know".
/// The check runs when a connection is made, so connections are never shared between trust policies (see SessionKey).
/// The URLSession task behind one awaited call, so cancelling the Swift Task cancels it. Cancellation can come from any
/// thread, and before the task exists: it is remembered, and the task is cancelled as soon as it is registered.
final class TaskBox: @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionTask?
    private var cancelled = false
    func set(_ t: URLSessionTask) {
        lock.lock(); task = t; let c = cancelled; lock.unlock()
        if c { t.cancel() }
    }
    func cancel() {
        lock.lock(); cancelled = true; let t = task; lock.unlock()
        t?.cancel()
    }
}

/// The certificate an unverified register probe really saw: the SHA-256 of the leaf, as lowercase hex (the same
/// hashing and form the pinning uses). nil until the TLS handshake of the probe has shown one.
final class NearbyProbeCertificate: @unchecked Sendable {
    private let lock = NSLock()
    private var seen: String?
    var fingerprint: String? { lock.lock(); defer { lock.unlock() }; return seen }
    /// false when a different certificate was already seen: one probe is bound to one certificate.
    func record(_ fingerprint: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if let seen { return seen == fingerprint }
        seen = fingerprint; return true
    }
}

public final class NearbyURLSessionTransport: NSObject, NearbyTransport, URLSessionDataDelegate, @unchecked Sendable {
    private let identity: NearbyIdentity?
    private let lock = NSLock()
    /// Which connection pool a request may use. A connection is only ever reused inside one URLSession, and the peer's
    /// certificate is only checked when a connection is made, so every trust policy gets a session of its own: one
    /// per (host, port, expected fingerprint) for pinned traffic, and a fresh one for every unverified probe.
    /// A connection that was opened without a check, or pinned to another fingerprint, can therefore never carry a
    /// pinned request.
    enum SessionKey: Hashable, Sendable {
        case pinned(host: String, port: Int, fingerprint: String)
        case probe
    }
    static func sessionKey(for peer: NearbyPeer) -> SessionKey {
        guard peer.verifyFingerprint else { return .probe }
        return .pinned(host: peer.address.lowercased(), port: peer.port, fingerprint: nearbyNormFingerprint(peer.fingerprint))
    }
    /// What a session accepts as the server certificate. Set when the session is made and never changed.
    enum TrustPolicy: Sendable {
        case pinned(String)                     // only this leaf fingerprint
        case probe(NearbyProbeCertificate)      // any one certificate, which is recorded
    }
    /// Task identifiers are only unique inside one session, so the per-task state is keyed by both.
    private struct TaskKey: Hashable {
        let session: ObjectIdentifier, task: Int
        init(_ s: URLSession, _ t: URLSessionTask) { session = ObjectIdentifier(s); task = t.taskIdentifier }
    }
    private var progress: [TaskKey: @Sendable (Int64) -> Void] = [:]
    /// The answer of one task, collected by the data delegate so it can be capped: a peer must not be able to make
    /// us buffer an endless response. `finish` is called exactly once, when the task completes.
    typealias Finish = @Sendable (Result<(Data, URLResponse?), Error>) -> Void
    private struct Reply {
        var data = Data()
        var response: URLResponse?
        var tooLarge = false
        let cap: Int
        let finish: Finish
    }
    private var replies: [TaskKey: Reply] = [:]        // task -> answer so far
    // A session keeps a strong reference to its delegate (this object) until it is invalidated, so sessions are made
    // on first use and shutdown() must be called to let them and this object go. All fields are guarded by `lock`.
    private var pinned: [SessionKey: URLSession] = [:]             // one pool per (host, port, fingerprint)
    private var pinnedOrder: [SessionKey] = []                     // least recently used first
    private var probes: [ObjectIdentifier: URLSession] = [:]       // one per probe in flight
    /// Pinned sessions evicted from the cache whose running tasks may still finish. Kept until they report being
    /// invalid, so shutdown() can still cancel them.
    private var retired: [ObjectIdentifier: URLSession] = [:]
    private var policies: [ObjectIdentifier: TrustPolicy] = [:]    // session -> what it trusts, until it is invalid
    private var closed = false
    /// Most pinned sessions kept. Past it the least recently used one is retired (its running tasks may finish).
    static let maxPinnedSessions = 32

    static let longTimeout: TimeInterval = 24 * 3600
    /// Timeout for every JSON request except prepare-upload (register, cancel): the peer answers at once or not at all.
    var shortTimeout: TimeInterval = 10
    /// Most bytes of a response body we keep. Past it the task is cancelled and fails with NearbyError.responseTooLarge.
    static let jsonReplyCap = 1024 * 1024       // register, prepare-upload, cancel
    static let uploadReplyCap = 64 * 1024       // upload answers carry at most a short message

    public init(identity: NearbyIdentity) { self.identity = identity }
    /// Tests only: no client certificate, so nothing touches the Keychain.
    init(withoutIdentity: Void) { identity = nil }

    /// Cancels every request in flight and invalidates every session, which also releases this object.
    /// Final: later requests throw NearbyError.cancelled. Make a new transport to send again.
    public func shutdown() {
        lock.lock()
        let all = Array(pinned.values) + Array(probes.values)
        let old = Array(retired.values)
        pinned = [:]; pinnedOrder = []; probes = [:]; retired = [:]; closed = true
        lock.unlock()
        for s in all { s.invalidateAndCancel() }
        // A retired session is already invalidating (finishTasksAndInvalidate), so invalidateAndCancel no longer
        // cancels its tasks: cancel them one by one.
        for s in old { s.getAllTasks { $0.forEach { $0.cancel() } } }
    }

    private func newSession(_ policy: TrustPolicy) -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = Self.longTimeout   // prepare-upload waits for the owner; uploads are long
        cfg.timeoutIntervalForResource = 7 * 24 * 3600
        cfg.waitsForConnectivity = false
        let s = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
        policies[ObjectIdentifier(s)] = policy
        return s
    }

    /// The session a request to this peer must use. Call with `lock` held.
    /// Pinned: the cached session of exactly this (host, port, fingerprint), made on first use. Probe: always a new
    /// session, used for that one request and invalidated when it ends, so nothing it connected to is ever reused.
    private func sessionLocked(for peer: NearbyPeer, probe: NearbyProbeCertificate?) throws -> URLSession {
        if closed { throw NearbyError.cancelled }
        let key = Self.sessionKey(for: peer)
        guard case .pinned(_, _, let fingerprint) = key else {
            let s = newSession(.probe(probe ?? NearbyProbeCertificate()))
            probes[ObjectIdentifier(s)] = s
            return s
        }
        pinnedOrder.removeAll { $0 == key }
        pinnedOrder.append(key)
        if let live = pinned[key] { return live }
        while pinned.count >= Self.maxPinnedSessions, let oldest = pinnedOrder.first {
            pinnedOrder.removeFirst()
            if let old = pinned.removeValue(forKey: oldest) {
                retired[ObjectIdentifier(old)] = old
                old.finishTasksAndInvalidate()
            }
        }
        let s = newSession(.pinned(fingerprint))
        pinned[key] = s
        return s
    }

    /// Tests only: the session a request to this peer would be made on.
    func session(for peer: NearbyPeer, probe: NearbyProbeCertificate? = nil) throws -> URLSession {
        lock.lock(); defer { lock.unlock() }
        return try sessionLocked(for: peer, probe: probe)
    }
    /// Tests only: how many pinned sessions are cached.
    var pinnedSessionCount: Int { lock.lock(); defer { lock.unlock() }; return pinned.count }

    /// Builds a task on the session of the peer's trust policy, under the lock so it cannot race shutdown() (a task
    /// made on an invalidated session raises), and records the progress callback and the answer buffer for it.
    private func makeTask(for peer: NearbyPeer, progress: (@Sendable (Int64) -> Void)? = nil, replyCap: Int,
                          probe: NearbyProbeCertificate? = nil,
                          finish: @escaping Finish, _ build: (URLSession) -> URLSessionTask) throws -> URLSessionTask {
        lock.lock(); defer { lock.unlock() }
        let s = try sessionLocked(for: peer, probe: probe)
        let t = build(s)
        let key = TaskKey(s, t)
        if let progress { self.progress[key] = progress }
        replies[key] = Reply(cap: replyCap, finish: finish)
        return t
    }

    /// Tests only: collect the answer of a task that was not made by makeTask, so the delegate methods can be fed by hand.
    func track(_ task: URLSessionTask, session: URLSession = .shared, replyCap: Int, finish: @escaping Finish) {
        lock.lock(); replies[TaskKey(session, task)] = Reply(cap: replyCap, finish: finish); lock.unlock()
    }

    /// The server-trust decision for one handshake on `session`, given the SHA-256 of the leaf certificate it showed
    /// (nil when there is none). The policy belongs to the session, not the task, so it holds for every connection
    /// the session ever opens. A session we do not know is refused.
    func accepts(leafFingerprint: String?, on session: URLSession) -> Bool {
        lock.lock(); let policy = policies[ObjectIdentifier(session)]; lock.unlock()
        guard let policy, let leaf = leafFingerprint else { return false }
        switch policy {
        case .pinned(let want): return leaf == want
        case .probe(let seen): return seen.record(leaf)
        }
    }

    /// The request URL for a peer. An IPv6 literal (the address contains ":") is put in brackets, as a URL needs.
    static func url(for peer: NearbyPeer, pathAndQuery: String) -> URL? {
        var host = peer.address
        if host.contains(":") && !host.hasPrefix("[") { host = "[\(host)]" }
        var c = URLComponents(); c.scheme = peer.proto; c.host = host; c.port = peer.port
        guard let base = c.url else { return nil }
        return URL(string: pathAndQuery, relativeTo: base)?.absoluteURL
    }

    /// Files and device info only ever go over TLS: a peer entry that says anything but https is refused.
    static func requireHTTPS(_ peer: NearbyPeer) throws {
        if peer.proto != "https" { throw NearbyError.insecurePeer }
    }

    private func makeRequest(_ peer: NearbyPeer, _ method: String, _ pathAndQuery: String) throws -> URLRequest {
        try Self.requireHTTPS(peer)
        guard let url = Self.url(for: peer, pathAndQuery: pathAndQuery) else { throw NearbyError.invalidBody }
        var r = URLRequest(url: url); r.httpMethod = method
        return r
    }

    public func request(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?) async throws -> NearbyResponse {
        try await send(to: peer, method: method, pathAndQuery: pathAndQuery, body: body, probe: nil)
    }

    /// A request to a peer whose fingerprint is not known yet (`verifyFingerprint` false), on a session of its own.
    /// Also returns the fingerprint of the certificate the peer really presented, so the caller can check it against
    /// the one the answer claims before believing anything in that answer.
    func probe(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?) async throws -> (response: NearbyResponse, certificate: String?) {
        let seen = NearbyProbeCertificate()
        let r = try await send(to: peer, method: method, pathAndQuery: pathAndQuery, body: body, probe: seen)
        return (r, seen.fingerprint)
    }

    private func send(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?, probe: NearbyProbeCertificate?) async throws -> NearbyResponse {
        var r = try makeRequest(peer, method, pathAndQuery)
        r.timeoutInterval = pathAndQuery.hasPrefix("\(NearbyProto.api)/prepare-upload") ? Self.longTimeout : shortTimeout
        if let b = body { r.httpBody = try b.serialized(); r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let box = TaskBox()
        let (data, resp) = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (k: CheckedContinuation<(Data, URLResponse?), Error>) in
                do {
                    let t = try makeTask(for: peer, replyCap: Self.jsonReplyCap, probe: probe, finish: { k.resume(with: $0) }) { s in s.dataTask(with: r) }
                    t.resume(); box.set(t)
                } catch { k.resume(throwing: error) }
            }
        } onCancel: { box.cancel() }
        return NearbyResponse((resp as? HTTPURLResponse)?.statusCode ?? 0, try? JSONValue.parse(data))
    }

    public func upload(to peer: NearbyPeer, pathAndQuery: String, source: NearbyFileSource, size: Int64, progress: @escaping @Sendable (Int64) -> Void) async throws -> Int {
        var r = try makeRequest(peer, "POST", pathAndQuery)
        r.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        r.setValue(String(size), forHTTPHeaderField: "Content-Length")
        let box = TaskBox()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (k: CheckedContinuation<Int, Error>) in
                let done: Finish = { k.resume(with: $0.map { ($0.1 as? HTTPURLResponse)?.statusCode ?? 0 }) }
                do {
                    let t = try makeTask(for: peer, progress: progress, replyCap: Self.uploadReplyCap, finish: done) { s in
                        switch source {
                        case .file(let u): return s.uploadTask(with: r, fromFile: u)   // streamed from disk
                        case .data(_, let d): return s.uploadTask(with: r, from: d)
                        }
                    }
                    t.resume(); box.set(t)
                } catch { k.resume(throwing: error) }
            }
        } onCancel: { box.cancel() }   // cancelling the send stops the bytes, not just the wait
    }

    // MARK: delegate

    public func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                           completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        switch challenge.protectionSpace.authenticationMethod {
        case NSURLAuthenticationMethodClientCertificate:
            guard let identity else { return completionHandler(.performDefaultHandling, nil) }
            completionHandler(.useCredential, URLCredential(identity: identity.secIdentity, certificates: nil, persistence: .none))
        case NSURLAuthenticationMethodServerTrust:
            guard let trust = challenge.protectionSpace.serverTrust else { return completionHandler(.cancelAuthenticationChallenge, nil) }
            let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate]
            let leaf = chain?.first.map { nearbyFingerprint(ofDER: SecCertificateCopyData($0) as Data) }
            if accepts(leafFingerprint: leaf, on: session) {
                completionHandler(.useCredential, URLCredential(trust: trust))   // pinned match, or a probe (recorded)
            } else {
                completionHandler(.cancelAuthenticationChallenge, nil)   // fingerprint_mismatch
            }
        default:
            completionHandler(.performDefaultHandling, nil)
        }
    }

    /// No redirect is ever followed. requireHTTPS only checks the first request, and LocalSend never redirects, so a
    /// peer answering 307/308 to an http:// (or any other) URL must not be sent the file or the device info again.
    /// The task ends with the 3xx answer itself, which callers treat as a failed request.
    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        lock.lock(); let p = progress[TaskKey(session, task)]; lock.unlock()
        p?(totalBytesSent)
    }

    /// The response head: an announced length above the cap is refused before any of the body is read.
    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                           completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock()
        let key = TaskKey(session, dataTask)
        var allow = true
        if var r = replies[key] {
            r.response = response
            if response.expectedContentLength > Int64(r.cap) { r.tooLarge = true; r.data = Data(); allow = false }
            replies[key] = r
        }
        lock.unlock()
        completionHandler(allow ? .allow : .cancel)
    }

    /// The body, piece by piece (no announced length, or a wrong one): the task is cancelled as soon as it passes the cap.
    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        let key = TaskKey(session, dataTask)
        var cancel = false
        if var r = replies[key], !r.tooLarge {
            if r.data.count + data.count > r.cap { r.tooLarge = true; r.data = Data(); cancel = true } else { r.data.append(data) }
            replies[key] = r
        }
        lock.unlock()
        if cancel { dataTask.cancel() }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let key = TaskKey(session, task)
        progress[key] = nil
        let r = replies.removeValue(forKey: key)
        let probe = probes.removeValue(forKey: key.session)     // a probe session is used once, then retired
        lock.unlock()
        probe?.finishTasksAndInvalidate()
        guard let r else { return }
        if r.tooLarge { r.finish(.failure(NearbyError.responseTooLarge)) }
        else if let error { r.finish(.failure(error)) }
        else { r.finish(.success((r.data, r.response ?? task.response))) }
    }

    /// The session is gone for good (retired, or shut down): forget its trust policy.
    public func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
        lock.lock(); policies[ObjectIdentifier(session)] = nil; retired[ObjectIdentifier(session)] = nil; lock.unlock()
    }
}
#endif
