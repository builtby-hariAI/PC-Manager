// Built by Hari - MIT License
// Storage (volumes + folder sizes on demand) and Cleanup (list first, Trash only).

import SwiftUI
import AppKit

// MARK: - Storage

struct FolderRow: Identifiable {
    let id: String
    let name: String
    let url: URL
    var size: Int64? = nil
}

@MainActor
final class StorageModel: ObservableObject {
    @Published var volumes: [VolumeStat] = VolumeReader.read()
    @Published var folders: [FolderRow] = VolumeReader.userFolders.map { FolderRow(id: $0.0, name: $0.0, url: $0.1) }
    @Published var scanning = false

    func refreshVolumes() {
        volumes = VolumeReader.read()
    }

    func scanFolders() {
        guard !scanning else { return }
        scanning = true
        for i in folders.indices { folders[i].size = nil }
        let targets = folders.map { ($0.id, $0.url) }
        Task {
            for (id, url) in targets {
                let size = await Task.detached(priority: .utility) { DirSize.size(of: url) }.value
                if let idx = self.folders.firstIndex(where: { $0.id == id }) {
                    self.folders[idx].size = size
                }
            }
            self.scanning = false
        }
    }
}

struct StorageView: View {
    @StateObject private var model = StorageModel()

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Storage", subtitle: "Disk space and the biggest user folders")

            ForEach(model.volumes) { v in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(v.name).font(.system(size: 14, weight: .semibold)).foregroundColor(Theme.text)
                        Spacer()
                        Text("\(Fmt.bytes(v.available)) free of \(Fmt.bytes(v.total))")
                            .font(Theme.label).foregroundColor(Theme.muted)
                    }
                    UsageBar(fraction: v.usedFraction)
                }
                .card()
            }

            HStack {
                Text("Folders").font(.system(size: 14, weight: .semibold)).foregroundColor(Theme.text)
                Spacer()
                Button(model.scanning ? "Scanning..." : "Scan folders") { model.scanFolders() }
                    .buttonStyle(HariPrimaryButtonStyle())
                    .disabled(model.scanning)
            }
            Text("Sizing Desktop, Documents and Downloads may ask macOS for permission to access those folders.")
                .font(Theme.label).foregroundColor(Theme.muted)

            VStack(spacing: 0) {
                ForEach(model.folders) { f in
                    VStack(spacing: 0) {
                        HStack {
                            Image(systemName: "folder").foregroundColor(Theme.accent)
                            Text(f.name).foregroundColor(Theme.text)
                            Spacer()
                            Text(f.size.map { Fmt.bytes($0) } ?? (model.scanning ? "..." : "-"))
                                .foregroundColor(Theme.muted).monospacedDigit()
                        }
                        .font(Theme.body)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        Divider().overlay(Theme.border)
                    }
                }
            }
            .card(grid: true, padding: 0)
        }
        .onAppear { model.refreshVolumes() }
    }
}

// MARK: - Cleanup

@MainActor
final class CleanupModel: ObservableObject {
    @Published var items: [CleanupItem] = []
    @Published var selected: Set<URL> = []
    @Published var scanning = false
    @Published var scanned = false
    @Published var includeBigFiles = false
    @Published var message: String? = nil

    var selectedItems: [CleanupItem] { return items.filter { selected.contains($0.id) } }
    var selectedBytes: Int64 { return selectedItems.reduce(0) { $0 + $1.size } }

    func scan() {
        guard !scanning else { return }
        scanning = true
        message = nil
        let big = includeBigFiles
        Task {
            let result = await Task.detached(priority: .utility) { CleanupScanner.scan(includeBigFiles: big) }.value
            self.items = result
            self.selected = []
            self.scanned = true
            self.scanning = false
        }
    }

    /// Asks first, then moves the chosen items to the Trash. Never deletes permanently.
    func trashSelected() {
        let chosen = selectedItems.filter { CleanupSafety.isAllowed($0.url) }
        guard !chosen.isEmpty else { return }
        let total = chosen.reduce(0) { $0 + $1.size }
        let alert = NSAlert()
        alert.messageText = "Move \(chosen.count) item\(chosen.count == 1 ? "" : "s") to the Trash?"
        alert.informativeText = "\(Fmt.bytes(total)) will go to the Trash. Nothing is deleted permanently, and you can put items back from the Trash."
        alert.addButton(withTitle: "Move to Trash")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }

        var moved = Set<URL>()
        var failed = 0
        for item in chosen {
            do {
                try FileManager.default.trashItem(at: item.url, resultingItemURL: nil)
                moved.insert(item.id)
            } catch {
                failed += 1
            }
        }
        items.removeAll { moved.contains($0.id) }
        selected.subtract(moved)
        var text = "Moved \(moved.count) item\(moved.count == 1 ? "" : "s") to the Trash."
        if failed > 0 { text += " \(failed) could not be moved (in use or protected)." }
        message = text
    }
}

struct CleanupView: View {
    @StateObject private var model = CleanupModel()

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Cleanup", subtitle: "Caches, logs and big files. You see the list first; items only go to the Trash.")

            HStack(spacing: 10) {
                Button(model.scanning ? "Scanning..." : "Scan") { model.scan() }
                    .buttonStyle(HariPrimaryButtonStyle())
                    .disabled(model.scanning)
                Toggle("Also look for big files (Downloads, Movies, Desktop, Documents)", isOn: $model.includeBigFiles)
                    .toggleStyle(.checkbox)
                    .foregroundColor(Theme.muted)
                Spacer()
            }

            if let m = model.message {
                Text(m).font(Theme.body).foregroundColor(Theme.up)
            }

            if model.scanning {
                ProgressView().controlSize(.small)
            } else if model.scanned && model.items.isEmpty {
                Text("Nothing big enough to list. Your caches are small.").font(Theme.body).foregroundColor(Theme.muted)
            } else if !model.items.isEmpty {
                VStack(spacing: 0) {
                    ForEach(model.items) { item in
                        VStack(spacing: 0) {
                            HStack(spacing: 10) {
                                Toggle("", isOn: Binding(
                                    get: { model.selected.contains(item.id) },
                                    set: { on in
                                        if on { model.selected.insert(item.id) } else { model.selected.remove(item.id) }
                                    }))
                                    .toggleStyle(.checkbox)
                                    .labelsHidden()
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(item.name).foregroundColor(Theme.text).lineLimit(1)
                                    Text(item.shortPath).font(.system(size: 11)).foregroundColor(Theme.muted).lineLimit(1)
                                }
                                Spacer()
                                Pill(text: item.kind.rawValue, good: item.kind != .bigFile)
                                Text(Fmt.bytes(item.size)).foregroundColor(Theme.muted).monospacedDigit()
                                    .frame(minWidth: 72, alignment: .trailing)
                            }
                            .font(Theme.body)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            Divider().overlay(Theme.border)
                        }
                    }
                }
                .card(grid: true, padding: 0)

                HStack {
                    Text("\(model.selectedItems.count) selected, \(Fmt.bytes(model.selectedBytes))")
                        .font(Theme.body).foregroundColor(Theme.muted)
                    Spacer()
                    Button("Reveal") {
                        let urls = model.selectedItems.map { $0.url }
                        if !urls.isEmpty { NSWorkspace.shared.activateFileViewerSelecting(urls) }
                    }
                    .buttonStyle(HariGhostButtonStyle())
                    .disabled(model.selected.isEmpty)
                    Button("Move to Trash...") { model.trashSelected() }
                        .buttonStyle(HariPrimaryButtonStyle())
                        .disabled(model.selected.isEmpty)
                }
            }
        }
    }
}
