// Built by Hari - MIT License
// Nearby share state: wraps the vendored LocalSend v2 service (Packages/Nearby). The listener (HTTPS server + multicast)
// runs only between start() and stop(); NearbyView calls them from onAppear/onDisappear and the window delegate calls stop()
// when the window closes. Nothing starts at launch. Received files land in ~/Downloads/Nearby with the quarantine xattr
// (the receiver marks every saved file through NearbyMotW).
// Written on Windows, not compiled there (needs AppKit/Network); see docs/handoff/mac-nearby-sparkle.md.

import Foundation
import AppKit
import Nearby

struct NearbyDevice: Identifiable, Equatable {
    enum Source: String { case localsend = "LocalSend", tailscale = "Tailscale" }
    let id: String            // fingerprint
    let alias: String
    let model: String?
    let address: String
    let source: Source
    let peer: NearbyPeer
}

struct IncomingOffer: Identifiable {
    let id = UUID()
    let offer: NearbyOffer
}

/// Resumes a continuation at most once (accept, decline and the timeout can race).
private final class OneShot: @unchecked Sendable {
    private let lock = NSLock()
    private var cont: CheckedContinuation<NearbyVerdict, Never>?
    init(_ c: CheckedContinuation<NearbyVerdict, Never>) { cont = c }
    func resume(_ v: NearbyVerdict) {
        lock.lock(); let c = cont; cont = nil; lock.unlock()
        c?.resume(returning: v)
    }
}

@MainActor
final class NearbyModel: ObservableObject {
    static let shared = NearbyModel()

    @Published private(set) var running = false
    @Published private(set) var devices: [NearbyDevice] = []
    @Published var selected: String? = nil
    @Published var droppedFiles: [URL] = []
    @Published var incoming: IncomingOffer? = nil
    @Published private(set) var status = "Not listening."
    @Published private(set) var progress: Double? = nil
    @Published private(set) var received: [URL] = []
    @Published var pin = ""
    @Published var manualAddress = ""
    @Published private(set) var tailscaleNote: String? = nil

    private var service: NearbyService? = nil
    private var pending: OneShot? = nil
    private var scanTask: Task<Void, Never>? = nil

    static var downloadsDir: URL {
        FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0].appendingPathComponent("Nearby", isDirectory: true)
    }

    var alias: String { Host.current().localizedName ?? "Mac" }

    // MARK: Listener lifetime

    func start() {
        guard service == nil else { return }
        do {
            try FileManager.default.createDirectory(at: Self.downloadsDir, withIntermediateDirectories: true)
            // pin "" = no PIN: the accept prompt below is the gate for every incoming transfer.
            let s = try NearbyService(
                alias: alias, downloadsDir: Self.downloadsDir, pin: "", deviceType: "desktop", deviceModel: "Mac",
                onIncoming: { [weak self] offer in
                    guard let self else { return .none }
                    return await self.ask(offer)
                },
                onReceived: { [weak self] _, from, files in
                    Task { @MainActor in
                        self?.received = files
                        self?.status = "Received \(files.count) file(s) from \(from) in Downloads/Nearby."
                        self?.progress = nil
                    }
                },
                onProgress: { [weak self] p in
                    Task { @MainActor in self?.progress = p.total > 0 ? Double(p.bytes) / Double(p.total) : nil }
                })
            s.onPeersChanged = { [weak self] peers in
                Task { @MainActor in self?.merge(peers) }
            }
            s.onOfferWithdrawn = { [weak self] sessionId in
                Task { @MainActor in self?.offerWithdrawn(sessionId) }
            }
            s.onDiscoveryChanged = { [weak self, weak s] on in
                Task { @MainActor in
                    // Only while this service is the live one, and only over the listening line (not over a transfer's status).
                    guard let self, let s, self.service === s, Self.isListeningStatus(self.status, alias: self.alias) else { return }
                    self.status = Self.listeningStatus(alias: self.alias, discovery: on)
                }
            }
            try s.start()
            service = s
            running = true
            status = Self.listeningStatus(alias: alias, discovery: s.discoveryAvailable)
            scanTailscale()
        } catch NearbyError.listenFailed(let why) {
            status = "Could not start Nearby share: the listener did not come up. Port 53317 may be in use by another app (\(why))."
            service = nil
            running = false
        } catch {
            status = "Could not start Nearby share: \(error.localizedDescription)"
            service = nil
            running = false
        }
    }

    /// The status line while listening. Without multicast discovery nobody can see this Mac, so it must not say so.
    nonisolated static func listeningStatus(alias: String, discovery: Bool) -> String {
        discovery ? "Listening as \"\(alias)\". Other devices on this network can see you."
                  : "Listening as \"\(alias)\". Automatic discovery is off on this network; add devices by address."
    }
    nonisolated static func isListeningStatus(_ status: String, alias: String) -> Bool {
        status == listeningStatus(alias: alias, discovery: true) || status == listeningStatus(alias: alias, discovery: false)
    }

    func stop() {
        scanTask?.cancel(); scanTask = nil
        pending?.resume(.none); pending = nil
        incoming = nil
        service?.stop(); service = nil
        running = false
        devices = []
        selected = nil
        progress = nil
        status = "Not listening."
    }

    // MARK: Discovery

    func refresh() {
        service?.refresh()
        scanTailscale()
    }

    private func merge(_ peers: [NearbyPeer]) {
        var byId: [String: NearbyDevice] = Dictionary(uniqueKeysWithValues: devices.map { ($0.id, $0) })
        for p in peers {
            let src: NearbyDevice.Source = Tailscale.isTailscaleIP(p.address) ? .tailscale : .localsend
            byId[p.fingerprint] = NearbyDevice(id: p.fingerprint, alias: p.info.alias, model: p.info.deviceModel,
                                               address: p.address, source: src, peer: p)
        }
        devices = byId.values.sorted { $0.alias.localizedCompare($1.alias) == .orderedAscending }
    }

    /// Tailscale peers do not hear multicast, so register with each of the person's own online devices by address.
    /// Only devices that actually answer as a LocalSend peer appear in the list.
    private func scanTailscale() {
        scanTask?.cancel()
        scanTask = Task { [weak self] in
            guard let self else { return }
            let st: TailscaleStatus
            do { st = try await Tailscale.status() } catch {
                self.tailscaleNote = "Tailscale is not running here, so only devices on this network are listed."
                return
            }
            self.tailscaleNote = st.running ? nil : "Tailscale is installed but not connected."
            guard st.running, let service = self.service else { return }
            for d in st.peers {
                if Task.isCancelled { return }
                _ = try? await service.addPeer(address: d.ip)
            }
        }
    }

    func addManual() {
        let a = manualAddress.trimmingCharacters(in: .whitespaces)
        guard !a.isEmpty, let service else { return }
        Task {
            do {
                if try await service.addPeer(address: a) == nil { status = "\(a) did not answer as a Nearby device." }
                else { manualAddress = "" }
            } catch NearbyError.invalidAddress {
                status = "\"\(a)\" is not a valid address. Use host or host:port (port 1 to 65535), for example 192.168.1.20:53317."
            } catch NearbyError.fingerprintMismatch {
                status = "\(a) was not added: the identity it claims does not match its certificate."
            } catch { status = "Could not reach \(a)." }
        }
    }

    // MARK: Receive

    nonisolated func ask(_ offer: NearbyOffer) async -> NearbyVerdict {
        await withCheckedContinuation { (c: CheckedContinuation<NearbyVerdict, Never>) in
            let shot = OneShot(c)
            Task { @MainActor in
                // An offer queued while start-up failed (or after stop) must not pop a prompt: decline it.
                guard self.running else { shot.resume(.none); return }
                // One prompt at a time: a new offer never replaces the one on screen (the owner could accept
                // the wrong sender), so it is declined instead.
                guard self.pending == nil else { shot.resume(.none); return }
                self.pending = shot
                self.incoming = IncomingOffer(offer: offer)
                NSApp?.activate(ignoringOtherApps: true)   // nil only in unit tests (no application object)
                // No answer in 60 s means decline.
                try? await Task.sleep(nanoseconds: 60 * 1_000_000_000)
                if self.pending === shot { self.pending = nil; self.incoming = nil }
                shot.resume(.none)
            }
        }
    }

    /// The sender took its offer back (hung up or cancelled) while the prompt was open: decline and clear that prompt,
    /// so the same sender can offer again at once. A session id that is not the one on screen changes nothing.
    func offerWithdrawn(_ sessionId: String) {
        guard let shown = incoming, shown.offer.sessionId == sessionId else { return }
        pending?.resume(.none)
        pending = nil
        incoming = nil
    }

    /// Tests only: the prompt logic without the listener (which needs the Keychain).
    func setRunningForTests(_ on: Bool) { running = on }

    /// `id` is the offer the buttons were drawn for; an answer for any other offer is ignored.
    func answer(_ id: IncomingOffer.ID, accept: Bool) {
        guard let shown = incoming, shown.id == id else { return }
        pending?.resume(accept ? .all : .none)
        pending = nil
        incoming = nil
    }

    func revealReceived() {
        if received.isEmpty { NSWorkspace.shared.open(Self.downloadsDir) }
        else { NSWorkspace.shared.activateFileViewerSelecting(received) }
    }

    // MARK: Send

    func send() {
        guard let service, let id = selected, let dev = devices.first(where: { $0.id == id }), !droppedFiles.isEmpty else { return }
        let files = droppedFiles
        let pinValue = pin.isEmpty ? nil : pin
        status = "Waiting for \(dev.alias) to accept..."
        progress = 0
        Task {
            do {
                let r = try await service.send(files.map { .file($0) }, to: dev.peer, pin: pinValue, onProgress: { [weak self] p in
                    Task { @MainActor in self?.progress = p.total > 0 ? Double(p.bytes) / Double(p.total) : nil }
                })
                sendFinished(batch: files, sent: r.sent, nothingToDo: r.nothingToDo, alias: dev.alias)
            } catch let e as NearbyError {
                status = Self.describe(e, alias: dev.alias)
            } catch {
                status = "Send failed: \(error.localizedDescription)"
            }
            progress = nil
        }
    }

    /// The end of a send of `batch`: only the files of that batch the receiver really took (`sent`, by file name) leave
    /// the list. Files it skipped stay for another try, and so does anything picked or dropped while the transfer ran.
    /// Not private so the tests can reach it without the listener (which needs the Keychain).
    func sendFinished(batch: [URL], sent: [String], nothingToDo: Bool, alias: String) {
        if nothingToDo { status = "\(alias) declined or took nothing."; return }
        var names = sent
        var done = 0
        for u in batch {
            guard let n = names.firstIndex(of: u.lastPathComponent) else { continue }
            names.remove(at: n)
            done += 1
            if let i = droppedFiles.firstIndex(of: u) { droppedFiles.remove(at: i) }
        }
        let skipped = batch.count - done
        status = skipped == 0 ? "Sent \(done) file(s) to \(alias)."
                              : "Sent \(done) of \(batch.count) to \(alias) (\(skipped) skipped by the receiver)."
    }

    private static func describe(_ e: NearbyError, alias: String) -> String {
        switch e {
        case .pinRequiredOrInvalid: return "\(alias) wants a PIN. Type it above and send again."
        case .rejected: return "\(alias) declined the files."
        case .busy: return "\(alias) is busy with another transfer."
        case .tooManyRequests: return "Too many attempts. Wait a minute."
        case .fingerprintMismatch: return "\(alias) has a different certificate than before. Not sent."
        case .noFiles, .notAFile: return "Choose regular files (not folders)."
        case .insecurePeer: return "\(alias) is not using an encrypted connection. Not sent."
        default: return "Send failed (\(e))."
        }
    }

    func chooseFiles() {
        let p = NSOpenPanel()
        p.canChooseFiles = true; p.canChooseDirectories = false; p.allowsMultipleSelection = true
        if p.runModal() == .OK { droppedFiles = p.urls }
    }
}
