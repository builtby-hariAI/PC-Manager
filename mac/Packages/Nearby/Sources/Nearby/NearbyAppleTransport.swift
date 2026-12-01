// Built by Hari - MIT License
#if canImport(Security) && canImport(Network)
import Foundation
import Security

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

/// Sender transport: URLSession over HTTPS with our client certificate, pinned to the peer's fingerprint.
/// The default trust evaluation is replaced by "the leaf certificate's SHA-256 equals the fingerprint we know".
final class TaskBox: @unchecked Sendable { var task: URLSessionTask? }

public final class NearbyURLSessionTransport: NSObject, NearbyTransport, URLSessionDataDelegate, @unchecked Sendable {
    private let identity: NearbyIdentity?
    private let lock = NSLock()
    private var expected: [Int: String] = [:]          // task id -> fingerprint to verify (absent = do not verify)
    private var progress: [Int: @Sendable (Int64) -> Void] = [:]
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
    private var replies: [Int: Reply] = [:]            // task id -> answer so far
    // The session keeps a strong reference to its delegate (this object) until it is invalidated, so it is made on
    // first use and shutdown() must be called to let both go. Both fields are guarded by `lock`.
    private var session: URLSession?
    private var closed = false

    static let longTimeout: TimeInterval = 24 * 3600
    /// Timeout for every JSON request except prepare-upload (register, cancel): the peer answers at once or not at all.
    var shortTimeout: TimeInterval = 10
    /// Most bytes of a response body we keep. Past it the task is cancelled and fails with NearbyError.responseTooLarge.
    static let jsonReplyCap = 1024 * 1024       // register, prepare-upload, cancel
    static let uploadReplyCap = 64 * 1024       // upload answers carry at most a short message

    public init(identity: NearbyIdentity) { self.identity = identity }
    /// Tests only: no client certificate, so nothing touches the Keychain.
    init(withoutIdentity: Void) { identity = nil }

    /// Cancels every request in flight and invalidates the session, which also releases this object.
    /// Final: later requests throw NearbyError.cancelled. Make a new transport to send again.
    public func shutdown() {
        lock.lock(); let s = session; session = nil; closed = true; lock.unlock()
        s?.invalidateAndCancel()
    }

    /// Builds a task on the live session, under the lock so it cannot race shutdown() (a task made on an
    /// invalidated session raises), and records the fingerprint to verify and the progress callback for it.
    private func makeTask(for peer: NearbyPeer, progress: (@Sendable (Int64) -> Void)? = nil, replyCap: Int,
                          finish: @escaping Finish, _ build: (URLSession) -> URLSessionTask) throws -> URLSessionTask {
        lock.lock(); defer { lock.unlock() }
        if closed { throw NearbyError.cancelled }
        let s: URLSession
        if let live = session { s = live } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.timeoutIntervalForRequest = Self.longTimeout   // prepare-upload waits for the owner; uploads are long
            cfg.timeoutIntervalForResource = 7 * 24 * 3600
            cfg.waitsForConnectivity = false
            s = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
            session = s
        }
        let t = build(s)
        if peer.proto == "https" && peer.verifyFingerprint { expected[t.taskIdentifier] = nearbyNormFingerprint(peer.fingerprint) }
        if let progress { self.progress[t.taskIdentifier] = progress }
        replies[t.taskIdentifier] = Reply(cap: replyCap, finish: finish)
        return t
    }

    /// Tests only: collect the answer of a task that was not made by makeTask, so the delegate methods can be fed by hand.
    func track(_ task: URLSessionTask, replyCap: Int, finish: @escaping Finish) {
        lock.lock(); replies[task.taskIdentifier] = Reply(cap: replyCap, finish: finish); lock.unlock()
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
        var r = try makeRequest(peer, method, pathAndQuery)
        r.timeoutInterval = pathAndQuery.hasPrefix("\(NearbyProto.api)/prepare-upload") ? Self.longTimeout : shortTimeout
        if let b = body { r.httpBody = try b.serialized(); r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let box = TaskBox()
        let (data, resp) = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (k: CheckedContinuation<(Data, URLResponse?), Error>) in
                do {
                    let t = try makeTask(for: peer, replyCap: Self.jsonReplyCap, finish: { k.resume(with: $0) }) { s in s.dataTask(with: r) }
                    box.task = t; t.resume()
                } catch { k.resume(throwing: error) }
            }
        } onCancel: { box.task?.cancel() }
        return NearbyResponse((resp as? HTTPURLResponse)?.statusCode ?? 0, try? JSONValue.parse(data))
    }

    public func upload(to peer: NearbyPeer, pathAndQuery: String, source: NearbyFileSource, size: Int64, progress: @escaping @Sendable (Int64) -> Void) async throws -> Int {
        var r = try makeRequest(peer, "POST", pathAndQuery)
        r.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        r.setValue(String(size), forHTTPHeaderField: "Content-Length")
        return try await withCheckedThrowingContinuation { (k: CheckedContinuation<Int, Error>) in
            let done: Finish = { k.resume(with: $0.map { ($0.1 as? HTTPURLResponse)?.statusCode ?? 0 }) }
            do {
                let t = try makeTask(for: peer, progress: progress, replyCap: Self.uploadReplyCap, finish: done) { s in
                    switch source {
                    case .file(let u): return s.uploadTask(with: r, fromFile: u)   // streamed from disk
                    case .data(_, let d): return s.uploadTask(with: r, from: d)
                    }
                }
                t.resume()
            } catch { k.resume(throwing: error) }
        }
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
            lock.lock(); let want = expected[task.taskIdentifier]; lock.unlock()
            guard let want = want else { return completionHandler(.useCredential, URLCredential(trust: trust)) }   // register probe: fingerprint unknown
            let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate]
            if let leaf = chain?.first, nearbyFingerprint(ofDER: SecCertificateCopyData(leaf) as Data) == want {
                completionHandler(.useCredential, URLCredential(trust: trust))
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
        lock.lock(); let p = progress[task.taskIdentifier]; lock.unlock()
        p?(totalBytesSent)
    }

    /// The response head: an announced length above the cap is refused before any of the body is read.
    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                           completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock()
        var allow = true
        if var r = replies[dataTask.taskIdentifier] {
            r.response = response
            if response.expectedContentLength > Int64(r.cap) { r.tooLarge = true; r.data = Data(); allow = false }
            replies[dataTask.taskIdentifier] = r
        }
        lock.unlock()
        completionHandler(allow ? .allow : .cancel)
    }

    /// The body, piece by piece (no announced length, or a wrong one): the task is cancelled as soon as it passes the cap.
    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        var cancel = false
        if var r = replies[dataTask.taskIdentifier], !r.tooLarge {
            if r.data.count + data.count > r.cap { r.tooLarge = true; r.data = Data(); cancel = true } else { r.data.append(data) }
            replies[dataTask.taskIdentifier] = r
        }
        lock.unlock()
        if cancel { dataTask.cancel() }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        expected[task.taskIdentifier] = nil; progress[task.taskIdentifier] = nil
        let r = replies.removeValue(forKey: task.taskIdentifier)
        lock.unlock()
        guard let r else { return }
        if r.tooLarge { r.finish(.failure(NearbyError.responseTooLarge)) }
        else if let error { r.finish(.failure(error)) }
        else { r.finish(.success((r.data, r.response ?? task.response))) }
    }
}
#endif
