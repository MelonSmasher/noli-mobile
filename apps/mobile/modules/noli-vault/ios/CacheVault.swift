import CryptoKit
import Foundation

/// The phone's cache keys and what they protect: the SQLCipher
/// database the data layer opens through expo-sqlite, and the sealed
/// attachment files beside it. The keys stay here; JavaScript only learns
/// whether the cache is ready, locked or unavailable, and whether an
/// unreadable cache was discarded.
///
/// Rules:
/// - Keys without their database (a reinstall: iOS keeps Keychain items after
///   deletion; or a first run) are never reused: new keys replace them.
/// - A database without its keys (restored or migrated without the
///   device-only Keychain item), or one the keys do not open, is erased with
///   its attachment files and the cache starts empty under new keys. It is
///   never partly reused and never a crash loop.
/// - A locked or failing Keychain fails closed: nothing is erased, no
///   connection to the database opens (`noli_vault_sqlite.c` refuses it), and
///   sealed files are neither read nor written.
final class CacheVault: @unchecked Sendable {
    enum Discard: String {
        /// A database or attachment files existed without their key.
        case keyMissing = "key_missing"
        /// The key did not open the database.
        case undecryptable
    }

    enum Outcome: Equatable {
        case ready(discarded: Discard?)
        case locked
        case unavailable
    }

    static let shared = CacheVault(
        keyStore: KeychainVaultKeyStore(service: "\(Bundle.main.bundleIdentifier ?? "codes.noli.mobile").noli-vault")
    )

    private let keyStore: VaultKeyStoring
    private let lock = NSLock()
    private var fileKey: SymmetricKey?
    private var database: URL?
    private var attachments: URL?

    init(keyStore: VaultKeyStoring) {
        self.keyStore = keyStore
    }

    /// Prepares the cache under `directory`: the database file `database` and
    /// the attachment directory `attachments` (plain names). Call before
    /// opening the database; serialised with every other call. Throws only
    /// `VaultFailure.invalidPath`; any other failure leaves the cache closed
    /// (`unavailable`).
    func prepare(directory: URL, database name: String, attachments folder: String) throws -> Outcome {
        try lock.withLock {
            do {
                return try prepareLocked(directory: directory, name: name, folder: folder)
            } catch VaultFailure.invalidPath {
                _ = refuse(.unavailable)
                throw VaultFailure.invalidPath
            } catch {
                return refuse(.unavailable)
            }
        }
    }

    /// Erases the cache because the user asked to, after it stayed closed on
    /// its key. Only while the key fails to load (not locked): otherwise the
    /// cache is still readable and this throws `keyLoads` with nothing erased.
    /// Then the keys (a failing Keychain erases nothing and throws), the
    /// database and the attachment files. Nothing else is touched.
    func reset(directory: URL, database name: String, attachments folder: String) throws {
        try lock.withLock {
            guard Self.isPlainName(name), Self.isPlainName(folder), directory.isFileURL else {
                throw VaultFailure.invalidPath
            }
            guard !keyLoads() else { throw VaultFailure.keyLoads }
            _ = refuse(.unavailable)
            do {
                try keyStore.delete()
            } catch {
                throw VaultFailure.storage
            }
            try Self.erase(
                database: directory.appendingPathComponent(name, isDirectory: false),
                attachments: directory.appendingPathComponent(folder, isDirectory: true)
            )
        }
    }

    /// Whether the stored key loads, or may once the device unlocks: a reset
    /// would then erase what is still readable. Only a failing keystore is not.
    private func keyLoads() -> Bool {
        do {
            if var keys = try keyStore.load() { keys.resetBytes(in: 0..<keys.count) }
            return true
        } catch VaultKeyError.unavailable {
            return false
        } catch {
            return true
        }
    }

    func sealedWrite(name: String, bytes: Data, append: Bool) throws {
        let (url, key) = try sealedTarget(name)
        try SealedFile.write(url, bytes, append: append, key: key)
    }

    func sealedRead(name: String) throws -> Data {
        let (url, key) = try sealedTarget(name)
        return try SealedFile.read(url, key: key)
    }

    /// Seals the whole of `source` into the attachment file `name`, published only once complete.
    func sealedWriteFile(name: String, from source: URL) throws {
        let (url, key) = try sealedTarget(name)
        try SealedFile.sealFile(source, to: url, key: key)
    }

    /// Decrypts the attachment file `name` into `destination`, one record at a time.
    func sealedRestore(name: String, to destination: URL) throws {
        let (url, key) = try sealedTarget(name)
        try SealedFile.restore(url, to: destination, key: key)
    }

    // MARK: - Preparing

    private func prepareLocked(directory: URL, name: String, folder: String) throws -> Outcome {
        guard Self.isPlainName(name), Self.isPlainName(folder), directory.isFileURL else {
            throw VaultFailure.invalidPath
        }
        // SQLCipher missing: `prepare` turns the failure into `unavailable`.
        guard noli_vault_install() == NOLI_VAULT_OK else { throw VaultFailure.storage }
        let databaseURL = directory.appendingPathComponent(name, isDirectory: false)
        let attachmentsURL = directory.appendingPathComponent(folder, isDirectory: true)
        try Self.prepareDirectory(directory)
        try Self.prepareDirectory(attachmentsURL)
        guard noli_vault_set_target(databaseURL.path) == NOLI_VAULT_OK else { throw VaultFailure.invalidPath }
        if fileKey != nil, database == databaseURL {
            return .ready(discarded: nil)
        }
        fileKey = nil
        do {
            let selected = try selectKeys(database: databaseURL, attachments: attachmentsURL)
            var keys = selected.keys
            defer { keys.resetBytes(in: 0..<keys.count) }
            let reopened = try open(&keys, database: databaseURL, attachments: attachmentsURL)
            for url in Self.databaseFiles(databaseURL) + [attachmentsURL] {
                Self.protect(url)
            }
            fileKey = SymmetricKey(data: keys.subdata(in: 32..<64))
            database = databaseURL
            attachments = attachmentsURL
            return .ready(discarded: reopened ?? selected.discard)
        } catch let error as VaultKeyError {
            return refuse(error == .locked ? .locked : .unavailable)
        }
    }

    /// Holds the database key and opens the database once. A database the key
    /// does not open is replaced: new keys are created and stored first (a
    /// locked or failing keystore then throws with nothing erased), then the
    /// database and attachments are erased and `keys` replaced (returns
    /// `.undecryptable`). Any other failure (SQLCipher missing, SQLite failed)
    /// throws.
    private func open(_ keys: inout Data, database: URL, attachments: URL) throws -> Discard? {
        switch probe(keys) {
        case NOLI_VAULT_OK:
            return nil
        case NOLI_VAULT_NOT_A_DATABASE:
            let fresh = try keyStore.create()
            keys.resetBytes(in: 0..<keys.count)
            keys = fresh
            try Self.erase(database: database, attachments: attachments)
            guard probe(keys) == NOLI_VAULT_OK else { throw VaultFailure.storage }
            return .undecryptable
        default:
            throw VaultFailure.storage
        }
    }

    /// The stored keys when they come with their database; otherwise new keys,
    /// with whatever the old ones protected erased (new keys first: a locked
    /// Keychain erases nothing). Keys without a database are a first run or a
    /// reinstall, so nothing is reported for them.
    private func selectKeys(database: URL, attachments: URL) throws -> (keys: Data, discard: Discard?) {
        let hasDatabase = Self.databaseFiles(database).contains { FileManager.default.fileExists(atPath: $0.path) }
        let hasFiles = !((try? FileManager.default.contentsOfDirectory(atPath: attachments.path)) ?? []).isEmpty
        let stored = try keyStore.load()
        if let stored, hasDatabase { return (stored, nil) }
        let keys = try keyStore.create()
        guard hasDatabase || hasFiles else { return (keys, nil) }
        try Self.erase(database: database, attachments: attachments)
        return (keys, stored == nil ? .keyMissing : nil)
    }

    /// Holds the database key in the SQLite extension and opens the database once.
    private func probe(_ keys: Data) -> Int32 {
        let held = keys.withUnsafeBytes { raw in
            noli_vault_set_key(raw.bindMemory(to: UInt8.self).baseAddress, Int(NOLI_VAULT_DB_KEY_LEN))
        }
        guard held == NOLI_VAULT_OK else { return NOLI_VAULT_ERROR }
        var message = [CChar](repeating: 0, count: 256)
        return noli_vault_probe(&message, message.count)
    }

    private func refuse(_ outcome: Outcome) -> Outcome {
        noli_vault_clear_key(outcome == .locked ? NOLI_VAULT_LOCKED : NOLI_VAULT_UNAVAILABLE)
        fileKey = nil
        database = nil
        attachments = nil
        return outcome
    }

    private func sealedTarget(_ name: String) throws -> (URL, SymmetricKey) {
        guard Self.isPlainName(name) else { throw VaultFailure.invalidPath }
        let target: (URL, SymmetricKey)? = lock.withLock {
            guard let fileKey, let attachments else { return nil }
            return (attachments.appendingPathComponent(name, isDirectory: false), fileKey)
        }
        guard let target else { throw VaultFailure.notReady }
        return target
    }

    // MARK: - Files

    static func databaseFiles(_ database: URL) -> [URL] {
        ["", "-wal", "-shm", "-journal"].map { URL(fileURLWithPath: database.path + $0) }
    }

    /// Removes the database and every attachment file. They are unreadable
    /// without their key, so nothing is lost that could be read.
    static func erase(database: URL, attachments: URL) throws {
        let manager = FileManager.default
        for url in databaseFiles(database) where manager.fileExists(atPath: url.path) {
            try manager.removeItem(at: url)
        }
        for name in (try? manager.contentsOfDirectory(atPath: attachments.path)) ?? [] {
            try manager.removeItem(at: attachments.appendingPathComponent(name))
        }
    }

    /// Creates `url` with file protection until first unlock (new files
    /// inherit it) and excludes it from backup.
    static func prepareDirectory(_ url: URL) throws {
        do {
            try FileManager.default.createDirectory(
                at: url,
                withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
        } catch {
            throw VaultFailure.storage
        }
        protect(url)
    }

    /// File protection `completeUntilFirstUserAuthentication` and backup
    /// exclusion, set again on every launch (a restore or migration can drop
    /// them). Missing files are skipped.
    static func protect(_ url: URL) {
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        try? FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: url.path
        )
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var mutable = url
        try? mutable.setResourceValues(values)
    }

    /// A file name inside one directory: letters, digits, `.`, `-` and `_`,
    /// not `.` or `..`.
    static func isPlainName(_ name: String) -> Bool {
        guard !name.isEmpty, name.count <= 128, name != ".", name != ".." else { return false }
        return name.unicodeScalars.allSatisfy { scalar in
            scalar.isASCII
                && (CharacterSet.alphanumerics.contains(scalar) || scalar == "-" || scalar == "_" || scalar == ".")
        }
    }
}

enum VaultFailure: Error {
    case invalidPath
    case notReady
    case storage
    /// A reset was refused: the key still loads, so the cache is readable.
    case keyLoads
}
