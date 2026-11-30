// Built by Hari - MIT License
// Login items, Launch pad, Guides, Settings and About.

import SwiftUI
import AppKit
import ServiceManagement

// MARK: - Login items

@MainActor
final class LoginItemsModel: ObservableObject {
    @Published var status: SMAppService.Status = SMAppService.mainApp.status
    @Published var agents: [LaunchAgentEntry] = []
    @Published var error: String? = nil

    func refresh() {
        status = SMAppService.mainApp.status
        Task {
            let list = await Task.detached(priority: .utility) { LoginItemsReader.agents() }.value
            self.agents = list
        }
    }

    func setOpenAtLogin(_ on: Bool) {
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        status = SMAppService.mainApp.status
    }
}

struct LoginItemsView: View {
    @StateObject private var model = LoginItemsModel()

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Login items", subtitle: "What opens when you sign in")

            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Open PC Manager at login").font(.system(size: 14, weight: .semibold)).foregroundColor(Theme.text)
                        Text(LoginItemsReader.statusText(model.status)).font(Theme.label).foregroundColor(Theme.muted)
                    }
                    Spacer()
                    Toggle("", isOn: Binding(
                        get: { model.status == .enabled },
                        set: { model.setOpenAtLogin($0) }))
                        .labelsHidden()
                        .toggleStyle(.switch)
                }
                if let e = model.error {
                    Text(e).font(Theme.label).foregroundColor(Theme.down)
                }
                HStack {
                    Button("Open Login Items settings") { SMAppService.openSystemSettingsLoginItems() }
                        .buttonStyle(HariPrimaryButtonStyle())
                    Text("Other apps are turned on or off in System Settings.").font(Theme.label).foregroundColor(Theme.muted)
                }
            }
            .card()

            Text("Background helpers found on this Mac (read only)")
                .font(.system(size: 14, weight: .semibold)).foregroundColor(Theme.text)

            if model.agents.isEmpty {
                Text("No launch agents found.").font(Theme.body).foregroundColor(Theme.muted)
            } else {
                VStack(spacing: 0) {
                    ForEach(model.agents) { a in
                        VStack(spacing: 0) {
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(a.label).foregroundColor(Theme.text).lineLimit(1)
                                    Text(a.program).font(.system(size: 11)).foregroundColor(Theme.muted).lineLimit(1)
                                }
                                Spacer()
                                Pill(text: a.scope, good: a.scope == "User")
                                if a.runAtLoad { Pill(text: "At login", good: true) }
                                Button("Reveal") { NSWorkspace.shared.activateFileViewerSelecting([a.url]) }
                                    .buttonStyle(HariGhostButtonStyle())
                            }
                            .font(Theme.body)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            Divider().overlay(Theme.border)
                        }
                    }
                }
                .card(grid: true, padding: 0)
            }
        }
        .onAppear { model.refresh() }
    }
}

// MARK: - Launch pad

@MainActor
final class LaunchpadModel: ObservableObject {
    @Published var apps: [AppEntry] = []
    @Published var loaded = false

    func load() {
        guard !loaded else { return }
        Task {
            let list = await Task.detached(priority: .utility) { AppCatalog.scan() }.value
            self.apps = list
            self.loaded = true
        }
    }
}

struct LaunchpadView: View {
    @StateObject private var model = LaunchpadModel()
    @State private var query = ""

    private var filtered: [AppEntry] {
        if query.isEmpty { return model.apps }
        return model.apps.filter { $0.name.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Launch pad", subtitle: "\(model.apps.count) installed apps")
            TextField("Search apps", text: $query).textFieldStyle(.roundedBorder).frame(maxWidth: 320)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: Theme.gap)], spacing: Theme.gap) {
                ForEach(filtered) { app in
                    Button {
                        NSWorkspace.shared.open(app.url)
                    } label: {
                        VStack(spacing: 6) {
                            Image(nsImage: NSWorkspace.shared.icon(forFile: app.url.path))
                                .resizable().frame(width: 48, height: 48)
                            Text(app.name).font(.system(size: 12)).foregroundColor(Theme.text)
                                .lineLimit(2).multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(Theme.surface)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).stroke(Theme.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .onAppear { model.load() }
    }
}

// MARK: - Guides

struct GuidesView: View {
    @State private var selection: String = Guides.all.first?.id ?? ""

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Guides", subtitle: "Short how-tos for this Mac")
            ScrollView(.horizontal, showsIndicators: false) {
              HStack(spacing: 6) {
                ForEach(Guides.all) { g in
                    Button(g.title) { selection = g.id }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: selection == g.id ? .semibold : .regular))
                        .foregroundColor(selection == g.id ? Theme.text : Theme.muted)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(selection == g.id ? Theme.accent.opacity(0.16) : Theme.surface)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.buttonRadius, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius, style: .continuous).stroke(Theme.border, lineWidth: 1))
                }
              }
            }
            if let g = Guides.all.first(where: { $0.id == selection }) {
                MarkdownView(text: g.markdown).card()
            }
        }
    }
}

// MARK: - Settings

struct SettingsView: View {
    @AppStorage(SettingsKey.showBuiltByHari) private var showBuiltByHari = true
    @AppStorage(SettingsKey.betaChannel) private var betaChannel = false
    @AppStorage(SettingsKey.theme) private var theme = ThemeChoice.system.rawValue
    @EnvironmentObject var updater: UpdaterModel

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Settings", subtitle: nil)

            VStack(alignment: .leading, spacing: 14) {
                Toggle("Show \"Built by Hari\" in the sidebar and popover", isOn: $showBuiltByHari)
                Text("The About page always says it.").font(Theme.label).foregroundColor(Theme.muted)

                Divider().overlay(Theme.border)

                Toggle("Get beta updates", isOn: $betaChannel)
                Text("Beta builds may be less stable. You can switch back at any time.").font(Theme.label).foregroundColor(Theme.muted)

                Divider().overlay(Theme.border)

                Picker("Theme", selection: $theme) {
                    ForEach(ThemeChoice.allCases) { c in Text(c.title).tag(c.rawValue) }
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 420)

                Divider().overlay(Theme.border)

                HStack {
                    Button("Check for updates") { updater.checkForUpdates() }
                        .buttonStyle(HariPrimaryButtonStyle())
                        .disabled(!updater.isConfigured)
                    if !updater.isConfigured {
                        Text("Updates are not set up in this build yet.").font(Theme.label).foregroundColor(Theme.muted)
                    }
                }
                Text("Sensors are read only while the popover or this window is open. The menu bar text refreshes every 5 seconds.")
                    .font(Theme.label).foregroundColor(Theme.muted)
            }
            .font(Theme.body)
            .foregroundColor(Theme.text)
            .card()
        }
    }
}

// MARK: - About

struct AboutView: View {
    @State private var showLicenses = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "About", subtitle: nil)

            VStack(alignment: .leading, spacing: 8) {
                Image(systemName: "gauge.with.dots.needle.33percent")
                    .font(.system(size: 34)).foregroundColor(Theme.accent).glow()
                Text("PC Manager").font(Theme.title(20)).foregroundColor(Theme.text)
                Text("Built by Hari").font(.system(size: 15, weight: .semibold)).foregroundColor(Theme.accent)
                Text("Version \(AppInfo.version) for macOS. Open source, MIT License.")
                    .font(Theme.body).foregroundColor(Theme.muted)
                Text("A light system monitor and toolbox that lives in your menu bar. It reads sensors without administrator rights and never changes fan speeds.")
                    .font(Theme.body).foregroundColor(Theme.text)
            }
            .card()

            VStack(alignment: .leading, spacing: 8) {
                DisclosureGroup("Licenses", isExpanded: $showLicenses) {
                    VStack(alignment: .leading, spacing: 14) {
                        Text(Licenses.app)
                        Text(Licenses.statsMIT)
                        Text(Licenses.nearby)
                        Text(Licenses.sparkle)
                    }
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundColor(Theme.muted)
                    .textSelection(.enabled)
                    .padding(.top, 8)
                }
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(Theme.text)
            }
            .card()
        }
    }
}
