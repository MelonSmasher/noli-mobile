import Foundation

/// `Caches/noli-cache`: the one directory for derived and temporary copies (section 9.3 of
/// .noli-port/PORT-PLAN.md). Excluded from backup, with file protection `complete`, which new files
/// inherit. JavaScript purges it on launch and on going to the background. Other modules keep the
/// same few lines, since they cannot depend on this one.
enum NoliPurgedCache {
    static let name = "noli-cache"

    static func directory() throws -> URL {
        let caches = try FileManager.default.url(
            for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        var directory = caches.appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete]
        )
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.complete], ofItemAtPath: directory.path
        )
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory
    }

    /// Creates `directory` marked as in use: JavaScript's purge on going to the background leaves a
    /// folder holding `.noli-hold`, and the next launch's purge removes it. Delete it when done.
    /// Built under a `.noli-hold-` name the purge also leaves, then renamed, so no purge sees it
    /// unmarked.
    static func hold(_ directory: URL) throws {
        let staging = directory.deletingLastPathComponent()
            .appendingPathComponent(".noli-hold-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        do {
            try Data().write(to: staging.appendingPathComponent(".noli-hold"))
            try FileManager.default.moveItem(at: staging, to: directory)
        } catch {
            try? FileManager.default.removeItem(at: staging)
            throw error
        }
    }

    /// Gives a file moved or copied in file protection `complete`, which a move does not take from
    /// its folder.
    static func protect(_ file: URL) throws {
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: file.path)
    }
}
