// Built by Hari - MIT License
// Read-only system facts: volumes, installed apps, login-item related files, plus the Markdown block parser for Guides.

import Foundation
import AppKit
import ServiceManagement

// MARK: - Volumes and folders

struct VolumeStat: Identifiable {
    let id: String
    let name: String
    let total: Int64
    let available: Int64
    var used: Int64 { return max(0, total - available) }
    var usedFraction: Double { return total > 0 ? Double(used) / Double(total) : 0 }
}

enum VolumeReader {
    static func read() -> [VolumeStat] {
        let keys: [URLResourceKey] = [.volumeNameKey, .volumeTotalCapacityKey, .volumeAvailableCapacityForImportantUsageKey,
                                      .volumeIsInternalKey]
        let urls = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: keys, options: [.skipHiddenVolumes]) ?? []
        var out: [VolumeStat] = []
        for url in urls {
            guard let v = try? url.resourceValues(forKeys: Set(keys)),
                  let total = v.volumeTotalCapacity, total > 0 else { continue }
            let available = v.volumeAvailableCapacityForImportantUsage ?? 0
            out.append(VolumeStat(id: url.path, name: v.volumeName ?? url.lastPathComponent,
                                  total: Int64(total), available: available))
        }
        return out
    }

    /// User folders sized on demand (the user presses Scan; sizing Desktop/Documents may ask for folder access).
    static var userFolders: [(String, URL)] {
        let home = FileManager.default.homeDirectoryForCurrentUser
        return ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures", "Library"].map { ($0, home.appendingPathComponent($0)) }
    }
}

// MARK: - Installed apps (Launch pad)

struct AppEntry: Identifiable, Hashable {
    let url: URL
    var id: URL { return url }
    var name: String { return url.deletingPathExtension().lastPathComponent }
}

enum AppCatalog {
    static func scan() -> [AppEntry] {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let dirs = [
            URL(fileURLWithPath: "/Applications"),
            URL(fileURLWithPath: "/Applications/Utilities"),
            home.appendingPathComponent("Applications"),
            URL(fileURLWithPath: "/System/Applications"),
            URL(fileURLWithPath: "/System/Applications/Utilities")
        ]
        var seen = Set<String>()
        var out: [AppEntry] = []
        for dir in dirs {
            let children = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil,
                                                                         options: [.skipsHiddenFiles])) ?? []
            for url in children where url.pathExtension == "app" {
                let entry = AppEntry(url: url)
                if seen.insert(entry.name).inserted { out.append(entry) }
            }
        }
        return out.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }
}

// MARK: - Login items

struct LaunchAgentEntry: Identifiable {
    let url: URL
    let label: String
    let program: String
    let scope: String
    let runAtLoad: Bool
    var id: URL { return url }
}

enum LoginItemsReader {
    /// Read-only list of launchd property lists. We never edit or remove them.
    static func agents() -> [LaunchAgentEntry] {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let dirs: [(URL, String)] = [
            (home.appendingPathComponent("Library/LaunchAgents"), "User"),
            (URL(fileURLWithPath: "/Library/LaunchAgents"), "All users"),
            (URL(fileURLWithPath: "/Library/LaunchDaemons"), "System (daemon)")
        ]
        var out: [LaunchAgentEntry] = []
        for (dir, scope) in dirs {
            let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? []
            for url in files where url.pathExtension == "plist" {
                guard let data = try? Data(contentsOf: url),
                      let obj = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil),
                      let dict = obj as? [String: Any] else { continue }
                let label = dict["Label"] as? String ?? url.deletingPathExtension().lastPathComponent
                let program = dict["Program"] as? String ?? (dict["ProgramArguments"] as? [String])?.first ?? "-"
                let runAtLoad = dict["RunAtLoad"] as? Bool ?? false
                out.append(LaunchAgentEntry(url: url, label: label, program: program, scope: scope, runAtLoad: runAtLoad))
            }
        }
        return out.sorted { $0.label.localizedCaseInsensitiveCompare($1.label) == .orderedAscending }
    }

    static func statusText(_ status: SMAppService.Status) -> String {
        switch status {
        case .enabled: return "Opens at login"
        case .notRegistered: return "Does not open at login"
        case .requiresApproval: return "Waiting for your approval in System Settings"
        case .notFound: return "Not available (run the installed app from Applications)"
        @unknown default: return "Unknown"
        }
    }
}

// MARK: - Markdown blocks (Guides)

enum MarkdownBlock: Equatable {
    case heading(Int, String)
    case bullet(String)
    case numbered(Int, String)
    case paragraph(String)
}

enum MarkdownBlocks {
    /// Tiny block parser: #/##/### headings, "- " bullets, "1. " lists, everything else paragraphs.
    /// Inline styling (bold, italic, code, links) is left to AttributedString(markdown:).
    static func parse(_ text: String) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []
        func flush() {
            if !paragraph.isEmpty {
                blocks.append(.paragraph(paragraph.joined(separator: " ")))
                paragraph = []
            }
        }
        for raw in text.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { flush(); continue }
            if line.hasPrefix("#") {
                flush()
                let level = line.prefix(while: { $0 == "#" }).count
                let title = line.dropFirst(level).trimmingCharacters(in: .whitespaces)
                blocks.append(.heading(min(level, 3), title))
            } else if line.hasPrefix("- ") || line.hasPrefix("* ") {
                flush()
                blocks.append(.bullet(String(line.dropFirst(2))))
            } else if let dot = line.firstIndex(of: "."), let n = Int(line[line.startIndex..<dot]),
                      line.index(after: dot) < line.endIndex, line[line.index(after: dot)] == " " {
                flush()
                blocks.append(.numbered(n, line[line.index(dot, offsetBy: 2)...].trimmingCharacters(in: .whitespaces)))
            } else {
                paragraph.append(line)
            }
        }
        flush()
        return blocks
    }
}
