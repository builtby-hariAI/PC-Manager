// Built by Hari - MIT License
#if canImport(Network) && canImport(Security)
import Foundation
import Network
import Security

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

/// Abuse limits for the listener: how many connections it holds and how long a silent one may stay open.
public struct NearbyServerLimits: Sendable {
    public var maxConnections = 32          // live connections in total
    public var maxPerHost = 8               // live connections from one remote address
    public var headDeadline: TimeInterval = 10   // TLS handshake + full request head
    public var bodyIdle: TimeInterval = 45       // longest gap between body chunks
    public init() {}
}

/// Counts live connections in total and per remote host. Pure logic; the server guards it with its lock.
struct NearbyConnectionLimiter: Sendable {
    let maxTotal: Int, maxPerHost: Int
    private(set) var total = 0
    private var perHost: [String: Int] = [:]
    init(maxTotal: Int, maxPerHost: Int) { self.maxTotal = maxTotal; self.maxPerHost = maxPerHost }

    mutating func admit(_ host: String) -> Bool {
        if total >= maxTotal || perHost[host, default: 0] >= maxPerHost { return false }
        total += 1; perHost[host, default: 0] += 1
        return true
    }
    mutating func release(_ host: String) {
        guard let n = perHost[host] else { return }
        total -= 1
        perHost[host] = n > 1 ? n - 1 : nil
    }
}

/// HTTPS listener (Network.framework) with mutual TLS. One NWListener per allowed local address, never a wildcard.
/// It only parses HTTP and hands requests, with the client-certificate fingerprint, to NearbyReceiver.
public final class NearbyServer: @unchecked Sendable {
    private let identity: NearbyIdentity
    private let receiver: NearbyReceiver
    private let queue = DispatchQueue(label: "hari.nearby.server")
    private var listeners: [NWListener] = []
    public private(set) var port: UInt16 = 0
    // accepted connections and their serving tasks, so stop() can cancel them (guarded by `lock`)
    private let lock = NSLock()
    private var live: [ObjectIdentifier: (c: NWConnection, task: Task<Void, Never>, host: String)] = [:]
    private var limiter: NearbyConnectionLimiter
    private let limits: NearbyServerLimits
    private var stopped = false
    /// How long start() waits for every listener to report .ready.
    public static let readyTimeout: TimeInterval = 5

    public init(identity: NearbyIdentity, receiver: NearbyReceiver, limits: NearbyServerLimits = NearbyServerLimits()) {
        self.identity = identity; self.receiver = receiver; self.limits = limits
        limiter = NearbyConnectionLimiter(maxTotal: limits.maxConnections, maxPerHost: limits.maxPerHost)
    }

    private func tlsParameters() -> NWParameters {
        let tls = NWProtocolTLS.Options()
        let o = tls.securityProtocolOptions
        sec_protocol_options_set_local_identity(o, sec_identity_create(identity.secIdentity)!)
        sec_protocol_options_set_min_tls_protocol_version(o, .TLSv12)
        // Ask the client for its certificate (mutual TLS). Trust is by fingerprint at the application layer, so accept any here.
        sec_protocol_options_set_peer_authentication_required(o, true)
        sec_protocol_options_set_verify_block(o, { _, _, complete in complete(true) }, queue)
        return NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
    }

    /// Listen on every allowed address (see NearbyBind). Throws if none is allowed, or if any listener fails or is not
    /// ready within `readyTimeout` (for example the port is taken); nothing is left listening in that case.
    /// Blocks the calling thread until the listeners are ready: normally a few milliseconds, at worst `readyTimeout` (5 s).
    public func start(addresses: [String], port: UInt16 = UInt16(NearbyProto.defaultPort)) throws {
        let bind = NearbyBind.chosen(from: addresses)
        if bind.isEmpty { throw NearbyError.rejected }
        lock.lock(); stopped = false; lock.unlock()
        receiver.setStopped(false)
        let waiter = ReadyWaiter(count: bind.count)
        do {
            for a in bind {
                let p = tlsParameters()
                p.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(a), port: NWEndpoint.Port(rawValue: port)!)
                p.allowLocalEndpointReuse = true
                let l = try NWListener(using: p)
                l.newConnectionHandler = { [weak self] c in self?.accept(c) }
                l.stateUpdateHandler = { state in
                    switch state {
                    case .ready: waiter.ready()
                    case .failed(let e): waiter.fail("\(a):\(port): \(e)")
                    default: break
                    }
                }
                listeners.append(l)
                l.start(queue: queue)
            }
            if let why = waiter.wait(timeout: Self.readyTimeout) { throw NearbyError.listenFailed(why) }
        } catch {
            // Full shutdown, not just the listeners: another listener may already have accepted a connection.
            for l in listeners { l.stateUpdateHandler = nil }
            stop()
            throw error
        }
        self.port = port
    }

    /// Close the listeners and every accepted connection, and make the receiver refuse anything still in flight.
    public func stop() {
        receiver.setStopped(true)
        for l in listeners { l.cancel() }
        listeners.removeAll()
        lock.lock()
        stopped = true
        let open = Array(live.values)
        live.removeAll()
        for o in open { limiter.release(o.host) }
        lock.unlock()
        for o in open { o.task.cancel(); o.c.cancel() }
        Task { await receiver.closeAll() }
    }

    // MARK: connection

    private func accept(_ c: NWConnection) {
        let id = ObjectIdentifier(c)
        lock.lock()
        // Over the cap (in total, or from this remote address): refuse by closing, before any TLS work.
        let host = NearbyConnection.host(of: c.endpoint)
        if stopped || !limiter.admit(host) { lock.unlock(); c.cancel(); return }
        // The lock is held until the entry is stored, so the task cannot remove it first.
        let task = Task { [receiver, queue, limits, weak self] in
            let h = NearbyConnection(c, queue: queue, limits: limits)
            await h.serve(receiver)
            c.cancel()
            self?.forget(id)
        }
        live[id] = (c, task, host)
        lock.unlock()
        c.start(queue: queue)
    }

    private func forget(_ id: ObjectIdentifier) {
        lock.lock()
        if let e = live.removeValue(forKey: id) { limiter.release(e.host) }   // stop() may already have released it
        lock.unlock()
    }
}

/// Collects the first state of each listener: all ready, or the first failure.
final class ReadyWaiter: @unchecked Sendable {
    private let lock = NSLock()
    private let sem = DispatchSemaphore(value: 0)
    private var remaining: Int
    private var failure: String?
    private var signalled = false
    init(count: Int) { remaining = count }

    func ready() {
        lock.lock(); remaining -= 1
        let fire = remaining <= 0 && !signalled
        if fire { signalled = true }
        lock.unlock()
        if fire { sem.signal() }
    }
    func fail(_ why: String) {
        lock.lock()
        let fire = !signalled
        if fire { signalled = true; failure = why }
        lock.unlock()
        if fire { sem.signal() }
    }
    /// nil when every listener is ready; otherwise the reason (a failure, or the timeout).
    func wait(timeout: TimeInterval) -> String? {
        if sem.wait(timeout: .now() + timeout) == .timedOut {
            lock.lock(); defer { lock.unlock() }
            if signalled { return failure }
            signalled = true
            return "not ready after \(Int(timeout)) s"
        }
        lock.lock(); defer { lock.unlock() }
        return failure
    }
}

final class NearbyConnection: @unchecked Sendable {
    let c: NWConnection
    let queue: DispatchQueue
    let limits: NearbyServerLimits
    var buffer = Data()
    init(_ c: NWConnection, queue: DispatchQueue, limits: NearbyServerLimits = NearbyServerLimits()) { self.c = c; self.queue = queue; self.limits = limits }

    static func host(of endpoint: NWEndpoint) -> String {
        if case .hostPort(let h, _) = endpoint { return "\(h)".split(separator: "%").first.map(String.init) ?? "\(h)" }
        return ""
    }

    /// Closes the connection after `seconds` unless the returned item is cancelled first. Closing makes a waiting recv() return nil.
    private func deadline(_ seconds: TimeInterval) -> DispatchWorkItem {
        let w = DispatchWorkItem { [c] in c.cancel() }
        queue.asyncAfter(deadline: .now() + seconds, execute: w)
        return w
    }

    /// recv() that gives up (and closes the connection) when nothing arrives for `bodyIdle`.
    func recvBody() async -> Data? {
        let t = deadline(limits.bodyIdle); defer { t.cancel() }
        return await recv()
    }

    func recv() async -> Data? {
        await withCheckedContinuation { (k: CheckedContinuation<Data?, Never>) in
            c.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { data, _, isComplete, error in
                k.resume(returning: (error != nil || (data == nil && isComplete)) ? nil : (data ?? Data()))
            }
        }
    }
    func send(_ d: Data) async {
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in c.send(content: d, completion: .contentProcessed { _ in k.resume() }) }
    }

    /// SHA-256 fingerprint of the certificate the client presented in the handshake (nil if it sent none).
    func peerFingerprint() -> String? {
        guard let md = c.metadata(definition: NWProtocolTLS.definition) as? NWProtocolTLS.Metadata else { return nil }
        var der: Data?
        sec_protocol_metadata_access_peer_certificate_chain(md.securityProtocolMetadata) { cert in
            if der == nil { der = SecCertificateCopyData(sec_certificate_copy_ref(cert).takeRetainedValue()) as Data }
        }
        return der.map { nearbyFingerprint(ofDER: $0) }
    }

    func remoteIP() -> String {
        if case .hostPort(let h, _)? = c.currentPath?.remoteEndpoint {
            return "\(h)".split(separator: "%").first.map(String.init) ?? "\(h)"
        }
        return ""
    }

    func serve(_ receiver: NearbyReceiver) async {
        // read the head
        var headEnd: Int?
        do {
            // One deadline for the TLS handshake and the whole head, so a silent or trickling client cannot hold the slot.
            let t = deadline(limits.headDeadline); defer { t.cancel() }
            while headEnd == nil {
                if buffer.count > NearbyHTTPHead.maxHead { await send(NearbyHTTPHead.response(.init(400))); return }
                guard let d = await recv() else { return }
                buffer.append(d)
                headEnd = NearbyHTTPHead.headEnd(in: buffer)
            }
        }
        guard let end = headEnd, let head = NearbyHTTPHead.parse(buffer.prefix(end)) else { await send(NearbyHTTPHead.response(.init(400))); return }
        var rest = Data(buffer.dropFirst(end))
        let fp = peerFingerprint(), ip = remoteIP()

        // A malformed Content-Length is refused before anything is read, written or prompted.
        guard let want = head.contentLength else { await send(NearbyHTTPHead.response(.msg(400, "Invalid Content-Length"))); return }

        if head.method == "POST" && head.path == "\(NearbyProto.api)/upload" {
            switch await receiver.beginUpload(query: head.query, peerFingerprint: fp, ip: ip) {
            case .failure(let r): await send(NearbyHTTPHead.response(r)); return
            case .success(let ticket):
                var got = 0
                while true {
                    if !rest.isEmpty {
                        // never read past the declared length; extra bytes are a size error (413)
                        got += rest.count
                        if let bad = await receiver.writeChunk(ticket, rest) { await send(NearbyHTTPHead.response(bad)); return }
                        rest = Data()
                    }
                    if got >= want { break }
                    guard let d = await recvBody() else { await receiver.abortUpload(ticket); return }
                    rest = d
                }
                await send(NearbyHTTPHead.response(await receiver.finishUpload(ticket)))
            }
            return
        }

        // small JSON bodies: read fully (4 MB cap)
        if want > 4 * 1024 * 1024 { await send(NearbyHTTPHead.response(.msg(413, "Too big"))); return }
        while rest.count < want {
            guard let d = await recvBody() else { return }
            rest.append(d)
        }
        let req = NearbyRequest(method: head.method, path: head.path, query: head.query, body: Data(rest.prefix(want)), peerFingerprint: fp, ip: ip)
        // The owner may hold the offer open for a while: if the sender hangs up meanwhile, drop the offer.
        let pendingId = PendingBox()
        let watcher = Task { [self] in
            _ = await recv()
            if !Task.isCancelled, let sid = pendingId.get() { await receiver.abandonOffer(sessionId: sid) }
        }
        let resp = await receiver.handle(req, onSession: { pendingId.set($0) })
        watcher.cancel()
        await send(NearbyHTTPHead.response(resp))
    }
}

final class PendingBox: @unchecked Sendable {
    private let l = NSLock(); private var v: String?
    func set(_ s: String) { l.lock(); v = s; l.unlock() }
    func get() -> String? { l.lock(); defer { l.unlock() }; return v }
}
#endif
