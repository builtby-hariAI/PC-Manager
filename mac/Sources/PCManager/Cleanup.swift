// Built by Hari - MIT License
// Cleanup logic: find candidates, never delete. The UI lists everything first and only ever moves items to the Trash.
// Only paths strictly inside a small allow-list of folders under the user's home can be selected; /System and
// everything else outside home is refused.

import Foundation

enum DirSize {
    /// Allocated size in bytes of a file or a whole folder tree. Call from a background task; stops early if cancelled.
    static func size(of url: URL) -> Int64 {
        let fm = FileManager.default
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { return 0 }
        let keys: [URLResourceKey] = [.totalFileAllocatedSizeKey, .isRegularFileKey]
        if !isDir.boolValue {
            let v = try? url.resourceValues(forKeys: Set(keys))
            return Int64(v?.totalFileAllocatedSize ?? 0)
        }
        guard let e = fm.enumerator(at: url, includingPropertiesForKeys: keys, options: [], errorHandler: { _, _ in true }) else {
            return 0
        }
        var total: Int64 = 0
        while let obj = e.nextObject() {
            if Task.isCancelled { break }
            guard let u = obj as? URL,
                  let v = try? u.resourceValues(forKeys: Set(keys)),
                  v.isRegularFile == true else { continue }
            total += Int64(v.totalFileAllocatedSize ?? 0)
        }
        return total
    }
}

struct CleanupItem: Identifiable, Hashable {
    enum Kind: String {
        case cache = "Cache"
        case log = "Log"
        case developer = "Developer"
        case bigFile = "Big file"
    }
    let url: URL
    let size: Int64
    let kind: Kind
    var id: URL { return url }
    var name: String { return url.lastPathComponent }
    var shortPath: String { return (url.path as NSString).abbreviatingWithTildeInPath }
}

enum CleanupSafety {
    /// Folders (relative to home) whose contents may be listed and trashed.
    static let allowedRelativeRoots = [
        "Library/Caches", "Library/Logs", "Library/Developer/Xcode/DerivedData", ".npm",
        "Downloads", "Documents", "Desktop", "Movies"
    ]

    /// True only for a path strictly inside an allowed folder under `home` (symlinks resolved, so links cannot escape).
    static func isAllowed(_ url: URL, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> Bool {
        let path = url.standardizedFileURL.resolvingSymlinksInPath().path
        let homePath = home.standardizedFileURL.resolvingSymlinksInPath().path
        if path.hasPrefix("/System") { return false }
        for rel in allowedRelativeRoots {
            let root = homePath + "/" + rel + "/"
            if path.hasPrefix(root) && path.count > root.count { return true }
        }
        return false
    }
}

enum CleanupScanner {
    static let minimumBytes: Int64 = 5 * 1_048_576
    static let bigFileBytes: Int64 = 500 * 1_048_576
    static let maxItems = 100

    /// Synchronous scan; run it off the main thread. Returns items sorted by size, largest first.
    static func scan(includeBigFiles: Bool, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> [CleanupItem] {
        var items: [CleanupItem] = []
        let groups: [(String, CleanupItem.Kind)] = [
            ("Library/Caches", .cache),
            ("Library/Logs", .log),
            ("Library/Developer/Xcode/DerivedData", .developer)
        ]
        let fm = FileManager.default
        for (rel, kind) in groups {
            let dir = home.appendingPathComponent(rel)
            let children = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil, options: [])) ?? []
            for child in children {
                if Task.isCancelled { return finish(items) }
                let size = DirSize.size(of: child)
                if size >= minimumBytes && CleanupSafety.isAllowed(child, home: home) {
                    items.append(CleanupItem(url: child, size: size, kind: kind))
                }
            }
        }
        let npm = home.appendingPathComponent(".npm/_cacache")
        if fm.fileExists(atPath: npm.path) {
            let size = DirSize.size(of: npm)
            if size >= minimumBytes && CleanupSafety.isAllowed(npm, home: home) {
                items.append(CleanupItem(url: npm, size: size, kind: .cache))
            }
        }
        if includeBigFiles {
            for rel in ["Downloads", "Movies", "Desktop", "Documents"] {
                items.append(contentsOf: bigFiles(in: home.appendingPathComponent(rel), home: home))
            }
        }
        return finish(items)
    }

    private static func finish(_ items: [CleanupItem]) -> [CleanupItem] {
        let sorted = items.sorted { $0.size > $1.size }
        return Array(sorted.prefix(maxItems))
    }

    private static func bigFiles(in dir: URL, home: URL) -> [CleanupItem] {
        let keys: [URLResourceKey] = [.totalFileAllocatedSizeKey, .isRegularFileKey]
        guard let e = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: keys,
                                                     options: [.skipsHiddenFiles, .skipsPackageDescendants],
                                                     errorHandler: { _, _ in true }) else { return [] }
        var found: [CleanupItem] = []
        while let obj = e.nextObject() {
            if Task.isCancelled { break }
            guard let u = obj as? URL,
                  let v = try? u.resourceValues(forKeys: Set(keys)),
                  v.isRegularFile == true else { continue }
            let size = Int64(v.totalFileAllocatedSize ?? 0)
            if size >= bigFileBytes && CleanupSafety.isAllowed(u, home: home) {
                found.append(CleanupItem(url: u, size: size, kind: .bigFile))
            }
        }
        return found
    }
}
