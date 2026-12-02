// Built by Hari - MIT License
// Sparkle 2 wrapper (SPUStandardUpdaterController).
//  - Feed: Info.plist SUFeedURL = https://raw.githubusercontent.com/builtby-hariAI/PC-Manager/main/updates/appcast.xml (Stable items).
//  - Beta: appcast items tagged <sparkle:channel>beta</sparkle:channel> are offered only while Settings > "Get beta updates" is on
//    (allowedChannels below, read live from UserDefaults at every check).
//  - Key: Info.plist SUPublicEDKey. TODO(Hari, on the Mac): run Sparkle's generate_keys once, then build with ED_KEY=<public key>
//    (see docs/handoff/mac-nearby-sparkle.md). The private key stays in the Mac login Keychain and is never committed.
//    While the key still says REPLACE_ME the updater is not started and "Check for updates" is disabled.
//  - Cadence: one automatic check a day, update downloaded in the background and installed when the app quits.
//  - No Game Mode gate here: that is a Windows concern; nothing on the Mac needs to skip a check.

import Foundation
import Sparkle

@MainActor
final class UpdaterModel: NSObject, ObservableObject, SPUUpdaterDelegate {
    static let shared = UpdaterModel()

    let isConfigured: Bool
    private var controller: SPUStandardUpdaterController? = nil

    /// Pure check so it can be reasoned about (and tested) without Sparkle: both values present and not placeholders.
    nonisolated static func isConfigured(feed: String, key: String) -> Bool {
        let f = feed.trimmingCharacters(in: .whitespaces), k = key.trimmingCharacters(in: .whitespaces)
        return f.hasPrefix("https://") && !k.isEmpty && !f.contains("REPLACE_ME") && !k.contains("REPLACE_ME")
    }

    override init() {
        let feed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String ?? ""
        let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String ?? ""
        isConfigured = Self.isConfigured(feed: feed, key: key)
        super.init()
        if isConfigured {
            let c = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
            let u = c.updater
            u.automaticallyChecksForUpdates = true
            u.updateCheckInterval = 24 * 60 * 60        // daily
            u.automaticallyDownloadsUpdates = true      // downloads quietly, installs when the app quits
            c.startUpdater()
            controller = c
        }
    }

    func checkForUpdates() {
        controller?.checkForUpdates(nil)
    }

    // Beta channel: Stable items (no channel) are always offered; "beta" items only when opted in.
    nonisolated func allowedChannels(for updater: SPUUpdater) -> Set<String> {
        return UserDefaults.standard.bool(forKey: SettingsKey.betaChannel) ? ["beta"] : []
    }
}
