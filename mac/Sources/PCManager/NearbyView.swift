// Built by Hari - MIT License
// Nearby share page: drop a file, pick a device, send. Incoming files ask first. The listener runs only while this page is open.

import SwiftUI
import AppKit
import UniformTypeIdentifiers
import Nearby

struct NearbyView: View {
    @StateObject private var model = NearbyModel.shared
    @State private var targeted = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Nearby share",
                       subtitle: "Send files to phones and computers on your network or Tailscale. Works with LocalSend. Listening only while this page is open.")

            if let offer = model.incoming { incomingCard(offer) }

            dropZone.card()
            devicesCard.card()

            VStack(alignment: .leading, spacing: 8) {
                Text(model.status).font(Theme.body).foregroundColor(Theme.text)
                if let p = model.progress { ProgressView(value: p).tint(Theme.accent) }
                if let note = model.tailscaleNote { Text(note).font(Theme.label).foregroundColor(Theme.muted) }
                HStack {
                    Text("Received files are saved in Downloads/Nearby and marked as downloaded from the internet.")
                        .font(Theme.label).foregroundColor(Theme.muted)
                    Spacer()
                    Button("Show folder") { model.revealReceived() }.buttonStyle(HariGhostButtonStyle())
                }
            }
            .card()
        }
        .onAppear { model.start() }
        .onDisappear { model.stop() }
    }

    private var dropZone: some View {
        VStack(spacing: 10) {
            Image(systemName: "square.and.arrow.down.on.square").font(.system(size: 30)).foregroundColor(Theme.accent)
            if model.droppedFiles.isEmpty {
                Text("Drop files here").font(Theme.body).foregroundColor(Theme.text)
            } else {
                Text(model.droppedFiles.map { $0.lastPathComponent }.joined(separator: ", "))
                    .font(Theme.body).foregroundColor(Theme.text).lineLimit(3)
            }
            Button("Choose files...") { model.chooseFiles() }.buttonStyle(HariGhostButtonStyle())
        }
        .frame(maxWidth: .infinity, minHeight: 130)
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(style: StrokeStyle(lineWidth: 1.5, dash: [6]))
            .foregroundColor(targeted ? Theme.accent : Theme.border))
        .onDrop(of: [UTType.fileURL], isTargeted: $targeted) { providers in
            // loadObject calls back on arbitrary queues, so each provider writes only its own slot, under a lock.
            let slots = DropSlots(count: providers.count)
            let group = DispatchGroup()
            for (i, p) in providers.enumerated() {
                group.enter()
                _ = p.loadObject(ofClass: URL.self) { url, _ in
                    if let url, url.isFileURL {
                        var isDir: ObjCBool = false
                        if FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), !isDir.boolValue { slots.set(i, url) }
                    }
                    group.leave()
                }
            }
            group.notify(queue: .main) {
                let urls = slots.urls
                if !urls.isEmpty { model.droppedFiles = urls }
            }
            return true
        }
    }

    private var devicesCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Devices").font(.system(size: 14, weight: .semibold)).foregroundColor(Theme.text)
                Spacer()
                Button("Refresh") { model.refresh() }.buttonStyle(HariGhostButtonStyle()).disabled(!model.running)
            }
            if model.devices.isEmpty {
                Text("No devices yet. Open LocalSend (or PC Manager, HariAI) on the other device. Same Wi-Fi, or both on Tailscale.")
                    .font(Theme.label).foregroundColor(Theme.muted)
            }
            ForEach(model.devices) { d in
                Button { model.selected = d.id } label: {
                    HStack {
                        Image(systemName: model.selected == d.id ? "largecircle.fill.circle" : "circle")
                            .foregroundColor(Theme.accent)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.alias).font(Theme.body).foregroundColor(Theme.text)
                            Text("\(d.source.rawValue) - \(d.address)\(d.model.map { " - " + $0 } ?? "")")
                                .font(Theme.label).foregroundColor(Theme.muted)
                        }
                        Spacer()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            HStack {
                TextField("Add by address (host or host:port)", text: $model.manualAddress)
                    .textFieldStyle(.roundedBorder).frame(maxWidth: 280)
                Button("Add") { model.addManual() }.buttonStyle(HariGhostButtonStyle()).disabled(!model.running)
            }
            HStack {
                SecureField("PIN (only if the other device asks)", text: $model.pin)
                    .textFieldStyle(.roundedBorder).frame(maxWidth: 280)
                Spacer()
                Button("Send") { model.send() }
                    .buttonStyle(HariPrimaryButtonStyle())
                    .disabled(model.selected == nil || model.droppedFiles.isEmpty || !model.running)
            }
        }
    }

    private func incomingCard(_ shown: IncomingOffer) -> some View {
        let o = shown.offer
        return VStack(alignment: .leading, spacing: 8) {
            Text("\(o.from.alias) wants to send you \(o.files.count) file(s)")
                .font(.system(size: 14, weight: .semibold)).foregroundColor(Theme.text)
            Text(o.files.prefix(5).map { "\($0.name) (\(Fmt.bytes($0.size)))" }.joined(separator: ", ")
                 + (o.files.count > 5 ? ", and \(o.files.count - 5) more" : ""))
                .font(Theme.label).foregroundColor(Theme.muted)
            Text("Total \(Fmt.bytes(o.totalSize)) from \(o.from.address). They are saved to Downloads/Nearby. Only accept files you expect.")
                .font(Theme.label).foregroundColor(Theme.muted)
            HStack {
                Button("Accept") { model.answer(shown.id, accept: true) }.buttonStyle(HariPrimaryButtonStyle())
                Button("Decline") { model.answer(shown.id, accept: false) }.buttonStyle(HariGhostButtonStyle())
            }
        }
        .card()
    }
}

/// Results of a drop, one slot per provider, kept in drop order. Written from the providers' callback queues.
final class DropSlots: @unchecked Sendable {
    private let lock = NSLock()
    private var slots: [URL?]
    init(count: Int) { slots = Array(repeating: nil, count: count) }
    func set(_ i: Int, _ url: URL) { lock.lock(); slots[i] = url; lock.unlock() }
    var urls: [URL] { lock.lock(); defer { lock.unlock() }; return slots.compactMap { $0 } }
}
