// Built by Hari - MIT License
// UserDefaults keys and theme choice.

import Foundation
import AppKit

enum SettingsKey {
    static let showBuiltByHari = "showBuiltByHari"
    static let betaChannel = "betaChannel"
    static let theme = "theme"
}

enum ThemeChoice: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var title: String {
        switch self {
        case .system: return "Match system"
        case .light: return "Light (Shore)"
        case .dark: return "Dark (Dusk)"
        }
    }
    var appearance: NSAppearance? {
        switch self {
        case .system: return nil
        case .light: return NSAppearance(named: .aqua)
        case .dark: return NSAppearance(named: .darkAqua)
        }
    }
}

enum AppInfo {
    static var version: String {
        return Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
    }
    static func registerDefaults() {
        UserDefaults.standard.register(defaults: [
            SettingsKey.showBuiltByHari: true,
            SettingsKey.betaChannel: false,
            SettingsKey.theme: ThemeChoice.system.rawValue
        ])
    }
}
