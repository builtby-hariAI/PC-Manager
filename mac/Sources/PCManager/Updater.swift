// Built by Hari - MIT License
// Sparkle 2 wrapper. The appcast URL and EdDSA public key in Info.plist are placeholders until the first release;
// while they still say REPLACE_ME the updater is not started and the "Check for updates" button is disabled.

import Foundation
import Sparkle

@MainActor
final class UpdaterModel: NSObject, ObservableObject, SPUUpdaterDelegate {
    static let shared = UpdaterModel()

    let isConfigured: Bool
    private var controller: SPUStandardUpdaterController? = nil

    override init() {
        let feed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String ?? ""
        let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String ?? ""
        isConfigured = !feed.isEmpty && !key.isEmpty && !feed.contains("REPLACE_ME") && !key.contains("REPLACE_ME")
        super.init()
        if isConfigured {
            let c = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
            c.startUpdater()
            controller = c
        }
    }

    func checkForUpdates() {
        controller?.checkForUpdates(nil)
    }

    // Beta channel: appcast items tagged <sparkle:channel>beta</sparkle:channel> are offered only when opted in.
    nonisolated func allowedChannels(for updater: SPUUpdater) -> Set<String> {
        return UserDefaults.standard.bool(forKey: SettingsKey.betaChannel) ? ["beta"] : []
    }
}
