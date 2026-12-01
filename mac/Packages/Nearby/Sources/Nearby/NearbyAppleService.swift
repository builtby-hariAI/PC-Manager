// Built by Hari - MIT License
#if canImport(Network) && canImport(Security)
import Foundation

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

/// Ties the pieces together: identity, receiver, HTTPS server, multicast discovery, sender.
/// Starts only on start(); stop() closes the listeners, the multicast group and any open sessions. No autostart.
public final class NearbyService: @unchecked Sendable {
    public let alias: String
    public private(set) var pin: String?
    public let downloadsDir: URL
    private let identity: NearbyIdentity
    private let receiver: NearbyReceiver
    private let transport: NearbyURLSessionTransport
    private var server: NearbyServer?
    private var multicast: NearbyMulticast?
    private let lock = NSLock()
    private var table = NearbyPeerTable()               // by fingerprint (guarded by `lock`)
    private var replies = NearbyReplyLimiter()          // register replies per announcer address (guarded by `lock`)
    public var onPeersChanged: (@Sendable ([NearbyPeer]) -> Void)?

    /// `onIncoming` is the accept prompt (decline on no answer). `pin: nil` generates a random 6-digit PIN; pass "" to turn the PIN off.
    public init(alias: String, downloadsDir: URL, pin: String? = nil, deviceType: String = "mobile", deviceModel: String? = nil,
                onIncoming: @escaping @Sendable (NearbyOffer) async -> NearbyVerdict,
                onReceived: @escaping @Sendable (String, String, [URL]) -> Void = { _, _, _ in },
                onProgress: @escaping @Sendable (NearbyProgress) -> Void = { _ in },
                isTrusted: @escaping @Sendable (String) -> Bool = { _ in false }) throws {
        self.alias = alias; self.downloadsDir = downloadsDir
        identity = try NearbyIdentityStore.loadOrCreate()
        let thePin = pin == nil ? NearbyPIN.generate() : (pin!.isEmpty ? nil : pin)
        self.pin = thePin
        let info = NearbyInfo(alias: alias, fingerprint: identity.fingerprint, port: NearbyProto.defaultPort, deviceModel: deviceModel, deviceType: deviceType)
        var hooks = NearbyReceiverHooks(getInfo: { info }, onIncoming: onIncoming)
        hooks.onReceived = onReceived; hooks.onProgress = onProgress; hooks.isTrusted = isTrusted
        // Peers that answer our announce by HTTP register (or send to us) are reported here, already checked against
        // their certificate by the receiver. The sink is filled in below, once self exists.
        let seen = peerSeen
        hooks.onPeerSeen = { info, address in seen.call(info, address) }
        receiver = NearbyReceiver(config: NearbyReceiverConfig(downloadsDir: downloadsDir, pin: thePin), hooks: hooks)
        transport = NearbyURLSessionTransport(identity: identity)
        self.myInfo = info
        seen.set { [weak self] peerInfo, address in
            guard let self, !address.isEmpty, peerInfo.fingerprint != info.fingerprint else { return }
            self.add(NearbyPeer(info: peerInfo, address: address), source: .verified)
        }
    }
    private let myInfo: NearbyInfo
    private let peerSeen = PeerSeenSink()
    public var fingerprint: String { identity.fingerprint }

    public var peers: [NearbyPeer] { lock.lock(); defer { lock.unlock() }; return table.peers }
    private func add(_ p: NearbyPeer, source: NearbyPeerTable.Source) {
        lock.lock(); let changed = table.add(p, source: source); lock.unlock()
        if changed { onPeersChanged?(peers) }
    }
    private func mayReply(to address: String) -> Bool { lock.lock(); defer { lock.unlock() }; return replies.allow(address) }

    public func start() throws {
        let s = NearbyServer(identity: identity, receiver: receiver)
        try s.start(addresses: nearbyLocalIPv4Addresses())
        server = s
        let m = NearbyMulticast(getInfo: { [myInfo] in myInfo }, onHeard: { [weak self] heard in
            guard let self else { return }
            self.add(heard.peer, source: .announce)
            // Rate-limited per announcer, so an announce flood cannot make us open a connection per datagram.
            if heard.replyNeeded && self.mayReply(to: heard.peer.address) {
                // Preferred reply: HTTP register to the announcer. Fallback: multicast reply with announce:false.
                Task {
                    var p = heard.peer; p.verifyFingerprint = true
                    let r = try? await self.transport.request(to: p, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: self.myInfo.json())
                    if r?.status != 200 { self.multicast?.announce(false) }
                }
            }
        })
        try? m.start()     // no LAN multicast (or no entitlement): typed addresses still work
        m.announce(true)
        multicast = m
    }

    public func stop() {
        multicast?.stop(); multicast = nil
        server?.stop(); server = nil
    }

    public func refresh() { multicast?.announce(true) }

    /// Add a typed "host[:port]" by registering with it. The fingerprint is learnt from the answer.
    /// Throws NearbyError.invalidAddress when the text is not a usable address.
    public func addPeer(address: String) async throws -> NearbyPeer? {
        let (host, port) = try NearbyAddress.parse(address)
        let probe = NearbyPeer(info: NearbyInfo(alias: "?", fingerprint: "0", port: port), address: host, port: port, verifyFingerprint: false)
        let r = try await transport.request(to: probe, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: myInfo.json())
        guard r.status == 200, var info = NearbyInfo.parse(r.json) else { return nil }
        info.proto = "https"     // it just answered over https; never downgrade on its say-so
        let p = NearbyPeer(info: info, address: host, port: port)
        add(p, source: .typed); return p
    }

    public func send(_ items: [NearbyFileSource], to peer: NearbyPeer, pin: String? = nil,
                     onProgress: @escaping @Sendable (NearbyProgress) -> Void = { _ in }) async throws -> NearbySendResult {
        try await NearbySender(transport: transport, myInfo: myInfo).send(items, to: peer, pin: pin, onProgress: onProgress)
    }
}

/// Late-bound target for the receiver's onPeerSeen hook (the hook is built before the service exists).
private final class PeerSeenSink: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: (@Sendable (NearbyInfo, String) -> Void)?
    func set(_ h: @escaping @Sendable (NearbyInfo, String) -> Void) { lock.lock(); handler = h; lock.unlock() }
    func call(_ info: NearbyInfo, _ address: String) {
        lock.lock(); let h = handler; lock.unlock()
        h?(info, address)
    }
}
#endif
