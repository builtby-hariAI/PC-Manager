// Built by Hari - MIT License
// The popover and the main window shell (sidebar + pages).

import SwiftUI
import AppKit
import PCMSensors

// MARK: - Popover

struct PopoverView: View {
    @EnvironmentObject var hub: SensorHub
    @AppStorage(SettingsKey.showBuiltByHari) private var showBuiltByHari = true
    let onOpenWindow: () -> Void
    let onQuit: () -> Void

    private func meter(_ title: String, _ value: String, _ fraction: Double?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title).font(Theme.label).foregroundColor(Theme.muted)
                Spacer()
                Text(value).font(.system(size: 13, weight: .semibold)).foregroundColor(Theme.text).monospacedDigit()
            }
            UsageBar(fraction: fraction ?? 0)
        }
    }

    var body: some View {
        let s = hub.latest
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("PC Manager").font(Theme.title(16)).foregroundColor(Theme.text)
                Spacer()
                if showBuiltByHari {
                    Text("Built by Hari").font(.system(size: 11, weight: .semibold)).foregroundColor(Theme.accent)
                }
            }
            meter("CPU", Fmt.percent(s?.cpuLoad), (s?.cpuLoad).map { $0 / 100 })
            meter("Memory", Fmt.percent(s?.ramLoadPct), (s?.ramLoadPct).map { $0 / 100 })
            meter("Temperature", Fmt.degrees(s?.cpuTemp ?? s?.gpuTemp), (s?.cpuTemp ?? s?.gpuTemp).map { $0 / 110 })
            HStack {
                Text("Network").font(Theme.label).foregroundColor(Theme.muted)
                Spacer()
                Text("Down \(Fmt.rate(s?.netDownBps))  Up \(Fmt.rate(s?.netUpBps))")
                    .font(.system(size: 12)).foregroundColor(Theme.text).monospacedDigit()
            }
            HStack {
                Button("Open PC Manager") { onOpenWindow() }.buttonStyle(HariPrimaryButtonStyle())
                Spacer()
                Button("Quit") { onQuit() }.buttonStyle(HariGhostButtonStyle())
            }
        }
        .padding(16)
        .frame(width: 320)
        .background(HazeBackground())
    }
}

// MARK: - Main window

enum Page: String, CaseIterable, Identifiable {
    case dashboard, storage, cleanup, loginItems, launchpad, nearby, guides, settings, about
    var id: String { return rawValue }
    var title: String {
        switch self {
        case .dashboard: return "Dashboard"
        case .storage: return "Storage"
        case .cleanup: return "Cleanup"
        case .loginItems: return "Login items"
        case .launchpad: return "Launch pad"
        case .nearby: return "Nearby share"
        case .guides: return "Guides"
        case .settings: return "Settings"
        case .about: return "About"
        }
    }
    var icon: String {
        switch self {
        case .dashboard: return "chart.xyaxis.line"
        case .storage: return "internaldrive"
        case .cleanup: return "trash"
        case .loginItems: return "person.crop.circle.badge.checkmark"
        case .launchpad: return "square.grid.3x3"
        case .nearby: return "dot.radiowaves.left.and.right"
        case .guides: return "book"
        case .settings: return "gearshape"
        case .about: return "info.circle"
        }
    }
}

struct MainView: View {
    @State private var page: Page = .dashboard
    @AppStorage(SettingsKey.showBuiltByHari) private var showBuiltByHari = true

    var body: some View {
        NavigationSplitView {
            VStack(spacing: 0) {
                List(selection: Binding<Page?>(get: { page }, set: { if let p = $0 { page = p } })) {
                    ForEach(Page.allCases) { p in
                        Label(p.title, systemImage: p.icon).tag(p)
                    }
                }
                .listStyle(.sidebar)
                if showBuiltByHari {
                    Text("Built by Hari")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(Theme.accent)
                        .padding(.vertical, 10)
                }
            }
            .navigationSplitViewColumnWidth(min: 170, ideal: 190, max: 240)
        } detail: {
            ScrollView {
                pageView
                    .padding(24)
                    .frame(maxWidth: 1100, alignment: .leading)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
            .background(HazeBackground())
        }
    }

    @ViewBuilder
    private var pageView: some View {
        switch page {
        case .dashboard: DashboardView()
        case .storage: StorageView()
        case .cleanup: CleanupView()
        case .loginItems: LoginItemsView()
        case .launchpad: LaunchpadView()
        case .nearby: NearbyView()
        case .guides: GuidesView()
        case .settings: SettingsView()
        case .about: AboutView()
        }
    }
}
