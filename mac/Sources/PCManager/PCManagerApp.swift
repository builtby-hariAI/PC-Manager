// Built by Hari - MIT License
// App entry: a menu bar item (NSStatusItem) with a popover, plus a normal window opened on request.
// AppKit owns the status item, popover and window so we get reliable show/hide events: sensors poll fast only while
// the popover or the window is visible.

import SwiftUI
import AppKit
import Combine

@main
struct PCManagerApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        // All UI is created by AppDelegate; SwiftUI just needs one scene.
        Settings { EmptyView() }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate, NSWindowDelegate {
    private let hub = SensorHub.shared
    private let updater = UpdaterModel.shared
    private var statusItem: NSStatusItem? = nil
    private let popover = NSPopover()
    private var window: NSWindow? = nil
    private var cancellables = Set<AnyCancellable>()

    func applicationDidFinishLaunching(_ notification: Notification) {
        AppInfo.registerDefaults()
        NSApp.setActivationPolicy(.accessory)
        applyTheme()
        NotificationCenter.default.addObserver(self, selector: #selector(defaultsChanged),
                                               name: UserDefaults.didChangeNotification, object: nil)

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            button.image = NSImage(systemSymbolName: "chart.line.uptrend.xyaxis", accessibilityDescription: "PC Manager")
            button.imagePosition = .imageLeading
            button.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular)
            button.title = " " + Fmt.menuBarText(nil)
            button.target = self
            button.action = #selector(statusClicked(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        statusItem = item
        showMenuBarHintOnce()

        popover.behavior = .transient
        popover.delegate = self
        popover.contentSize = NSSize(width: 320, height: 250)
        let root = PopoverView(onOpenWindow: { [weak self] in self?.openWindow() },
                               onQuit: { NSApp.terminate(nil) })
            .environmentObject(hub)
        let controller = NSHostingController(rootView: root)
        popover.contentViewController = controller

        hub.$menuSample
            .receive(on: RunLoop.main)
            .sink { [weak self] sample in
                self?.statusItem?.button?.title = " " + Fmt.menuBarText(sample)
            }
            .store(in: &cancellables)

        hub.start()
    }

    // MARK: First-run hint

    /// macOS 26 and later can hide menu-bar items of newly installed apps (System Settings > Menu Bar). Tell the person once where to allow it.
    private func showMenuBarHintOnce() {
        let key = "menuBarHintShown"
        guard !UserDefaults.standard.bool(forKey: key) else { return }
        UserDefaults.standard.set(true, forKey: key)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
            let alert = NSAlert()
            alert.messageText = "Look for PC Manager in the menu bar"
            alert.informativeText = "If you do not see its icon, open System Settings, choose Menu Bar, and turn on PC Manager under \"Allow in the Menu Bar\"."
            alert.addButton(withTitle: "OK")
            NSApp.activate(ignoringOtherApps: true)
            alert.runModal()
        }
    }

    // MARK: Theme

    @objc private func defaultsChanged() {
        applyTheme()
    }

    private func applyTheme() {
        let raw = UserDefaults.standard.string(forKey: SettingsKey.theme) ?? ThemeChoice.system.rawValue
        let choice = ThemeChoice(rawValue: raw) ?? .system
        if NSApp.appearance != choice.appearance {
            NSApp.appearance = choice.appearance
        }
    }

    // MARK: Status item

    @objc private func statusClicked(_ sender: Any?) {
        if NSApp.currentEvent?.type == .rightMouseUp {
            showMenu()
        } else {
            togglePopover()
        }
    }

    private func togglePopover() {
        guard let button = statusItem?.button else { return }
        if popover.isShown {
            popover.performClose(nil)
        } else {
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
        }
    }

    private func showMenu() {
        let menu = NSMenu()
        menu.addItem(withTitle: "Open PC Manager", action: #selector(menuOpenWindow), keyEquivalent: "").target = self
        let update = menu.addItem(withTitle: "Check for Updates...", action: #selector(menuCheckUpdates), keyEquivalent: "")
        update.target = self
        update.isEnabled = updater.isConfigured
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit PC Manager", action: #selector(menuQuit), keyEquivalent: "q").target = self
        statusItem?.menu = menu
        statusItem?.button?.performClick(nil)
        statusItem?.menu = nil   // so left click goes back to the popover
    }

    @objc private func menuOpenWindow() { openWindow() }
    @objc private func menuCheckUpdates() { updater.checkForUpdates() }
    @objc private func menuQuit() { NSApp.terminate(nil) }

    // MARK: Popover visibility

    func popoverWillShow(_ notification: Notification) {
        hub.setPopoverVisible(true)
    }

    func popoverDidClose(_ notification: Notification) {
        hub.setPopoverVisible(false)
    }

    // MARK: Window

    func openWindow() {
        popover.performClose(nil)
        if window == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 680),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable],
                             backing: .buffered, defer: false)
            w.title = "PC Manager"
            w.minSize = NSSize(width: 820, height: 540)
            w.isReleasedWhenClosed = false
            w.delegate = self
            let content = MainView()
                .environmentObject(hub)
                .environmentObject(updater)
            w.contentView = NSHostingView(rootView: content)
            w.center()
            w.setFrameAutosaveName("PCManagerMainWindow")
            window = w
            let nc = NotificationCenter.default
            nc.addObserver(self, selector: #selector(windowVisibilityChanged),
                           name: NSWindow.didChangeOcclusionStateNotification, object: w)
            nc.addObserver(self, selector: #selector(windowVisibilityChanged),
                           name: NSWindow.didMiniaturizeNotification, object: w)
            nc.addObserver(self, selector: #selector(windowVisibilityChanged),
                           name: NSWindow.didDeminiaturizeNotification, object: w)
        }
        NSApp.setActivationPolicy(.regular)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        windowVisibilityChanged()
    }

    @objc private func windowVisibilityChanged() {
        guard let w = window else { return }
        hub.setWindowVisible(w.isVisible && !w.isMiniaturized && w.occlusionState.contains(.visible))
    }

    func windowWillClose(_ notification: Notification) {
        hub.setWindowVisible(false)
        NearbyModel.shared.stop()          // the Nearby listener must not outlive the window
        NSApp.setActivationPolicy(.accessory)
        // Drop the window so the next open builds fresh content (and the Nearby page's onAppear runs again).
        DispatchQueue.main.async { [weak self] in self?.window = nil }
    }

    func applicationWillTerminate(_ notification: Notification) {
        NearbyModel.shared.stop()
    }
}
