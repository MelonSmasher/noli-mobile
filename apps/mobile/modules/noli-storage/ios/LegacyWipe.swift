import Foundation
import Security

/// The one-time wipe of what Noli Mobile 0.1.x left (section 6.1 of .noli-port/PORT-PLAN.md):
/// 0.2.0 migrates nothing. It deletes the contents of the app's directories, its preferences, its
/// URL loading stores and its App Group container, then every Keychain item the app owns, then writes a marker so it
/// never runs again.
///
/// - It runs inside the storage gate, before anything of 0.2 has written and before the first
///   `noli_mesh_open`, and only once protected data is available.
/// - It is restartable: every step tolerates what is already gone, and the marker is written only
///   after both steps succeed. A launch killed halfway runs it again from the start.
/// - The marker has file protection `none` and holds nothing secret, so it can always be read. A
///   marker that exists but cannot be read is an error, never "absent": the gate stays closed.
/// - It spares the share extension's queue (`Shares-v2/` in the App Group), so a share made after
///   the install but before the first launch survives, and the marker itself.
final class LegacyWipe {
    enum Outcome: String {
        /// The wipe ran now.
        case wiped
        /// The marker was there: an earlier launch finished the wipe.
        case alreadyDone = "already-done"
    }

    /// The directories the wipe empties.
    struct Layout {
        static let storageDirectoryName = "noli-storage"
        static let markerName = "legacy-wipe"
        static let shareQueueName = "Shares-v2"

        let documents: URL
        let applicationSupport: URL
        let caches: URL
        let temporary: URL
        /// This build's own App Group container (a build reaches only its own variant's), with
        /// its identifier; nil where the build has none (a Personal Team build).
        let appGroup: (identifier: String, container: URL)?
        /// The app's own preferences domain (`Library/Preferences/<bundle id>.plist`); nil leaves
        /// preferences alone.
        var preferencesDomain: String? = nil
        /// `Library/`, whose URL loading stores (`HTTPStorages`, `Cookies`) the wipe empties; nil
        /// leaves them alone.
        var library: URL? = nil

        /// The backup-excluded directory the marker lives in (and, from M1b, the database).
        var storageDirectory: URL {
            applicationSupport.appendingPathComponent(Self.storageDirectoryName, isDirectory: true)
        }

        var marker: URL {
            storageDirectory.appendingPathComponent(Self.markerName, isDirectory: false)
        }

        /// The marker's place, which needs only Application Support: every launch reads it, and
        /// only the first one needs the rest of the layout.
        static func marker(fileManager: FileManager = .default) throws -> URL {
            let support = try fileManager.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
            )
            return support
                .appendingPathComponent(storageDirectoryName, isDirectory: true)
                .appendingPathComponent(markerName, isDirectory: false)
        }

        static func current(fileManager: FileManager = .default) throws -> Layout {
            func directory(_ kind: FileManager.SearchPathDirectory) throws -> URL {
                try fileManager.url(for: kind, in: .userDomainMask, appropriateFor: nil, create: true)
            }
            // expo-sharing writes the group into the app's Info.plist (withAppGroupId); a build
            // without the share extension (a Personal Team's) has none.
            var group: (identifier: String, container: URL)?
            if let identifier = Bundle.main.object(forInfoDictionaryKey: "ExpoShareIntoAppGroupId") as? String {
                if let container = fileManager.containerURL(forSecurityApplicationGroupIdentifier: identifier) {
                    group = (identifier: identifier, container: container)
                } else {
                    #if !targetEnvironment(simulator)
                        // A configured group that does not resolve would leave 0.1.x's queue behind for
                        // good once the marker is written.
                        throw LegacyWipeError.appGroupUnavailable
                    #endif
                    // An unsigned simulator build has no App Group entitlement, so no container.
                }
            }
            return Layout(
                documents: try directory(.documentDirectory),
                applicationSupport: try directory(.applicationSupportDirectory),
                caches: try directory(.cachesDirectory),
                temporary: fileManager.temporaryDirectory,
                appGroup: group,
                preferencesDomain: Bundle.main.bundleIdentifier,
                library: try directory(.libraryDirectory)
            )
        }
    }

    let layout: Layout
    let keychain: KeychainWiping
    let fileManager: FileManager
    /// Called before each deletion (a file or a Keychain class; not the shared cookie store's
    /// in-memory clear). Tests, and debug builds' interruption hook, throw or exit there to stop
    /// the wipe partway.
    var beforeDelete: (String) throws -> Void = { _ in }

    init(layout: Layout, keychain: KeychainWiping = Keychain(), fileManager: FileManager = .default) {
        self.layout = layout
        self.keychain = keychain
        self.fileManager = fileManager
    }

    func run() throws -> Outcome {
        if try Self.isDone(marker: layout.marker) { return .alreadyDone }
        try wipeFiles()
        try keychain.deleteAll(beforeDelete: beforeDelete)
        try writeMarker()
        return .wiped
    }

    func isDone() throws -> Bool {
        try Self.isDone(marker: layout.marker)
    }

    /// Whether the marker is there. Missing reads as false; any other failure throws.
    static func isDone(marker: URL) throws -> Bool {
        let path = marker.path
        var info = stat()
        if lstat(path, &info) != 0 {
            let code = errno
            // ENOTDIR: something that is not a directory stands where the storage directory
            // goes, so no marker can be under it.
            if code == ENOENT || code == ENOTDIR { return false }
            throw LegacyWipeError.markerUnreadable(code)
        }
        let descriptor = open(path, O_RDONLY)
        if descriptor < 0 { throw LegacyWipeError.markerUnreadable(errno) }
        close(descriptor)
        return true
    }

    // MARK: - Files

    private func wipeFiles() throws {
        try clear(layout.documents)
        try clear(layout.applicationSupport) { url in
            url.lastPathComponent == Layout.storageDirectoryName && isDirectory(url)
        }
        try clear(layout.storageDirectory) { $0.lastPathComponent == Layout.markerName }
        try clear(layout.caches)
        try clear(layout.temporary)
        if let domain = layout.preferencesDomain {
            // Through cfprefsd, as for the group below, so its cache forgets them too. A release
            // build writes nothing here before the wipe; a dev-client build's first launch loses
            // its launcher's saved state once.
            UserDefaults.standard.removePersistentDomain(forName: domain)
        }
        if let library = layout.library {
            // 0.1.x's fetch left alt-svc, HSTS and cookie records here, naming the hosts it reached.
            // The shared cookie store forgets first, so it writes none of them back.
            HTTPCookieStorage.shared.removeCookies(since: .distantPast)
            try clear(library.appendingPathComponent("HTTPStorages", isDirectory: true))
            try clear(library.appendingPathComponent("Cookies", isDirectory: true))
        }
        if let group = layout.appGroup {
            // The group's defaults go through cfprefsd first, so its cache forgets them too.
            UserDefaults(suiteName: group.identifier)?.removePersistentDomain(forName: group.identifier)
            let container = group.container
            let library = container.appendingPathComponent("Library", isDirectory: true)
            // The container's own skeleton (Library, its Caches and Preferences) stays; what is
            // in it goes.
            try clear(container) { url in
                url.lastPathComponent == Layout.shareQueueName || url.lastPathComponent == "Library"
            }
            try clear(library) { ["Caches", "Preferences"].contains($0.lastPathComponent) }
            try clear(library.appendingPathComponent("Caches", isDirectory: true))
            try clear(library.appendingPathComponent("Preferences", isDirectory: true))
        }
    }

    /// Deletes everything in `directory` except what `keep` names and the system's container
    /// metadata. A missing directory, or a child already gone, is fine.
    private func clear(_ directory: URL, keep: (URL) -> Bool = { _ in false }) throws {
        let children: [URL]
        do {
            children = try fileManager.contentsOfDirectory(
                at: directory,
                includingPropertiesForKeys: nil,
                options: []
            )
        } catch {
            if Self.isMissing(error) { return }
            throw LegacyWipeError.files(directory.lastPathComponent, error)
        }
        for child in children {
            // `.com.apple.mobile_container_manager.metadata.plist` and the like belong to iOS.
            if child.lastPathComponent.hasPrefix(".com.apple.") || keep(child) { continue }
            try beforeDelete(child.lastPathComponent)
            do {
                try fileManager.removeItem(at: child)
            } catch {
                if Self.isMissing(error) { continue }
                // The directory, not the child: a child's name can be a user's file name.
                throw LegacyWipeError.files(directory.lastPathComponent, error)
            }
        }
    }

    private func isDirectory(_ url: URL) -> Bool {
        var directory: ObjCBool = false
        return fileManager.fileExists(atPath: url.path, isDirectory: &directory) && directory.boolValue
    }

    static func isMissing(_ error: Error) -> Bool {
        if let cocoa = error as? CocoaError, cocoa.code == .fileNoSuchFile || cocoa.code == .fileReadNoSuchFile {
            return true
        }
        let nsError = error as NSError
        if nsError.domain == NSPOSIXErrorDomain, nsError.code == Int(ENOENT) { return true }
        if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? NSError,
           underlying.domain == NSPOSIXErrorDomain, underlying.code == Int(ENOENT) {
            return true
        }
        return false
    }

    // MARK: - Marker

    private func writeMarker() throws {
        do {
            var directory = layout.storageDirectory
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
            let contents = Data("Noli 0.2 removed what Noli Mobile 0.1.x left.\n".utf8)
            try contents.write(to: layout.marker, options: [.atomic, .noFileProtection])
            try fileManager.setAttributes([.protectionKey: FileProtectionType.none], ofItemAtPath: layout.marker.path)
        } catch {
            throw LegacyWipeError.marker(error)
        }
    }
}

/// Deletes every Keychain item the app owns.
protocol KeychainWiping {
    func deleteAll(beforeDelete: (String) throws -> Void) throws
}

/// The app's Keychain: every item in each class, in every access group the app has, synchronised
/// or not. Keychain items outlive an uninstall, so this also clears what an earlier install left.
struct Keychain: KeychainWiping {
    static let classes: [(name: String, value: CFString)] = [
        ("generic-password", kSecClassGenericPassword),
        ("internet-password", kSecClassInternetPassword),
        ("certificate", kSecClassCertificate),
        ("key", kSecClassKey),
        ("identity", kSecClassIdentity),
    ]

    func deleteAll(beforeDelete: (String) throws -> Void) throws {
        for itemClass in Self.classes {
            try beforeDelete("keychain:\(itemClass.name)")
            let query: [String: Any] = [
                kSecClass as String: itemClass.value,
                kSecAttrSynchronizable as String: kSecAttrSynchronizableAny,
            ]
            let status = SecItemDelete(query as CFDictionary)
            if status == errSecSuccess || status == errSecItemNotFound { continue }
            #if targetEnvironment(simulator)
                // An unsigned simulator build has no Keychain at all: nothing of 0.1.x is reachable.
                if status == errSecMissingEntitlement { continue }
            #endif
            throw LegacyWipeError.keychain(itemClass.name, status)
        }
    }
}

enum LegacyWipeError: Error, LocalizedError {
    case markerUnreadable(Int32)
    case appGroupUnavailable
    case files(String, Error)
    case keychain(String, OSStatus)
    case marker(Error)

    var errorDescription: String? {
        switch self {
        case .markerUnreadable(let code):
            return "The wipe's marker could not be read (errno \(code))."
        case .appGroupUnavailable:
            return "The app's App Group container could not be found."
        case .files(let name, let error):
            return "Could not delete \(name): \(error.localizedDescription)"
        case .keychain(let itemClass, let status):
            return "Could not delete the Keychain's \(itemClass) items (OSStatus \(status))."
        case .marker(let error):
            return "Could not write the wipe's marker: \(error.localizedDescription)"
        }
    }
}
