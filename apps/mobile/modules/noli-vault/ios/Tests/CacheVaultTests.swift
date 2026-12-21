@testable import NoliVault
import Security
import XCTest

/// A key store the tests can lock, empty or swap, recording every key it hands out.
final class MemoryKeyStore: VaultKeyStoring {
    var stored: Data?
    var locked = false
    var failing = false
    /// Only `create` fails (load still succeeds), with this error.
    var createFailure: VaultKeyError?
    private(set) var issued: [Data] = []

    func load() throws -> Data? {
        try check()
        if let stored { issued.append(stored) }
        return stored
    }

    func create() throws -> Data {
        try check()
        if let createFailure { throw createFailure }
        var bytes = Data(count: 64)
        _ = bytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 64, $0.baseAddress!) }
        stored = bytes
        issued.append(bytes)
        return bytes
    }

    func delete() throws {
        try check()
        stored = nil
    }

    private func check() throws {
        if locked { throw VaultKeyError.locked }
        if failing { throw VaultKeyError.unavailable }
    }
}

/// A sealed file split into its magic and its length-prefixed records.
func sealedRecords(_ file: Data) -> (magic: Data, records: [Data]) {
    let magic = file.prefix(SealedFile.magic.count)
    var records: [Data] = []
    var offset = file.startIndex + SealedFile.magic.count
    while offset + 4 <= file.endIndex {
        let length = file[offset..<offset + 4].reduce(0) { ($0 << 8) | Int($1) }
        records.append(file.subdata(in: offset..<min(offset + 4 + length, file.endIndex)))
        offset += 4 + length
    }
    return (magic, records)
}

/// The C side of a test: run SQL on a path through expo-sqlite's SQLCipher.
@discardableResult
func exec(_ url: URL, _ sql: String) -> Int32 {
    var message = [CChar](repeating: 0, count: 256)
    return noli_vault_test_exec(url.path, sql, &message, message.count)
}

/// Whether `url` reads as plain SQLite (1), is not a database (0), or failed (-1).
func plainReadable(_ url: URL) -> Int32 {
    noli_vault_test_schema_readable(url.path)
}

let sqliteAuth: Int32 = 23
let canary = "noli-canary-\(UUID().uuidString)"

final class CacheVaultTests: XCTestCase {
    var directory: URL!
    var store: MemoryKeyStore!
    var vault: CacheVault!

    var database: URL { directory.appendingPathComponent("noli-cache.db") }
    var attachments: URL { directory.appendingPathComponent("attachments", isDirectory: true) }

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("noli-vault-tests-\(UUID().uuidString)", isDirectory: true)
        store = MemoryKeyStore()
        vault = CacheVault(keyStore: store)
    }

    override func tearDownWithError() throws {
        noli_vault_clear_key(NOLI_VAULT_LOCKED)
        try? FileManager.default.removeItem(at: directory)
    }

    @discardableResult
    func prepare(_ vault: CacheVault? = nil) throws -> CacheVault.Outcome {
        try (vault ?? self.vault).prepare(directory: directory, database: "noli-cache.db", attachments: "attachments")
    }

    /// A cache with one row holding the canary and one sealed attachment.
    func seed() throws {
        XCTAssertEqual(try prepare(), .ready(discarded: nil))
        XCTAssertEqual(exec(database, "CREATE TABLE t(v TEXT); INSERT INTO t VALUES('\(canary)');"), 0)
        try vault.sealedWrite(name: "1.bin", bytes: Data(canary.utf8), append: false)
    }

    func rowCount() -> Int32 {
        exec(database, "SELECT v FROM t")
    }

    // MARK: - Encryption at rest

    func testDatabaseAndAttachmentsAreUnreadableWithoutTheKey() throws {
        try seed()
        let bytes = try Data(contentsOf: database)
        XCTAssertFalse(bytes.starts(with: Data("SQLite format 3\0".utf8)), "the header is plaintext")
        XCTAssertNil(bytes.range(of: Data(canary.utf8)), "row content is on disk in the clear")
        let sealed = try Data(contentsOf: attachments.appendingPathComponent("1.bin"))
        XCTAssertNil(sealed.range(of: Data(canary.utf8)), "attachment content is on disk in the clear")

        // A copy opened without the key is not a database...
        let copy = directory.appendingPathComponent("copy.db")
        try FileManager.default.copyItem(at: database, to: copy)
        XCTAssertEqual(plainReadable(copy), 0)
        // ...while a plain SQLite file through the same call reads (positive control).
        let plain = directory.appendingPathComponent("plain.db")
        XCTAssertEqual(exec(plain, "CREATE TABLE p(v TEXT); INSERT INTO p VALUES('x');"), 0)
        XCTAssertEqual(plainReadable(plain), 1)
        XCTAssertNotNil(try Data(contentsOf: plain).range(of: Data("SQLite format 3\0".utf8)))
    }

    func testConnectionsToTheCacheAreKeyedAndOthersAreNot() throws {
        try seed()
        XCTAssertEqual(rowCount(), 0, "a keyed connection reads the cache")
        noli_vault_clear_key(NOLI_VAULT_LOCKED)
        XCTAssertEqual(rowCount() & 0xff, sqliteAuth, "an open without the held key is refused")
    }

    // MARK: - Locked and failing keystores

    func testLockedKeystoreFailsClosedAndErasesNothing() throws {
        try seed()
        let keys = store.stored
        // A new process before first unlock.
        let cold = CacheVault(keyStore: store)
        store.locked = true
        XCTAssertEqual(try prepare(cold), .locked)
        XCTAssertEqual(rowCount() & 0xff, sqliteAuth)
        XCTAssertThrowsError(try cold.sealedRead(name: "1.bin")) { XCTAssertEqual($0 as? VaultFailure, .notReady) }
        XCTAssertThrowsError(try cold.sealedWrite(name: "2.bin", bytes: Data([1]), append: false))
        XCTAssertTrue(FileManager.default.fileExists(atPath: database.path), "a locked keystore erased the cache")

        // Unlock: the same keys open the same cache.
        store.locked = false
        XCTAssertEqual(try prepare(cold), .ready(discarded: nil))
        XCTAssertEqual(store.stored, keys)
        XCTAssertEqual(rowCount(), 0)
        XCTAssertEqual(try cold.sealedRead(name: "1.bin"), Data(canary.utf8))
    }

    func testFailingKeystoreIsUnavailable() throws {
        try seed()
        let cold = CacheVault(keyStore: store)
        store.failing = true
        XCTAssertEqual(try prepare(cold), .unavailable)
        XCTAssertEqual(rowCount() & 0xff, sqliteAuth)
        XCTAssertTrue(FileManager.default.fileExists(atPath: database.path))
    }

    // MARK: - Restore, reinstall and migration

    func testRestoredCacheWithoutItsKeyStartsEmpty() throws {
        try seed()
        let cold = CacheVault(keyStore: store)
        store.stored = nil
        XCTAssertEqual(try prepare(cold), .ready(discarded: .keyMissing))
        XCTAssertNotEqual(rowCount(), 0, "rows of the old cache survived")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: attachments.path), [])
    }

    func testDiscardIsReportedAfterTheEraseFailedPartway() throws {
        try seed()
        let cold = CacheVault(keyStore: store)
        store.stored = nil
        // A folder in the attachments that can't be emptied: the database goes, then the erase fails.
        let stuck = attachments.appendingPathComponent("stuck", isDirectory: true)
        try FileManager.default.createDirectory(at: stuck, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: stuck.appendingPathComponent("x"))
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: stuck.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: stuck.path) }
        XCTAssertEqual(try prepare(cold), .unavailable)
        XCTAssertFalse(FileManager.default.fileExists(atPath: database.path), "the erase didn't start")

        // The next attempt finds new keys and no database: only the note says why it was replaced.
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: stuck.path)
        XCTAssertEqual(try prepare(CacheVault(keyStore: store)), .ready(discarded: .keyMissing))
        // Kept until the app has shown the notice: a launch killed before it reports it again.
        XCTAssertTrue(FileManager.default.fileExists(atPath: database.path + ".discarded"))
        // Already open in this process (a JavaScript reload): still reported.
        let open = CacheVault(keyStore: store)
        XCTAssertEqual(try prepare(open), .ready(discarded: .keyMissing))
        XCTAssertEqual(try prepare(open), .ready(discarded: .keyMissing))
        XCTAssertTrue(try CacheVault(keyStore: store).acknowledgeDiscard(directory: directory, database: "noli-cache.db"))
        XCTAssertEqual(try prepare(open), .ready(discarded: nil))
        XCTAssertFalse(FileManager.default.fileExists(atPath: database.path + ".discarded"))
        XCTAssertEqual(try prepare(CacheVault(keyStore: store)), .ready(discarded: nil))
    }

    func testADiscardInThisAttemptOutranksAnEarlierNote() throws {
        try seed()
        CacheVault.notePendingDiscard(.keyMissing, database: database)
        let cold = CacheVault(keyStore: store)
        var other = Data(count: 64)
        _ = other.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 64, $0.baseAddress!) }
        store.stored = other
        XCTAssertEqual(try prepare(cold), .ready(discarded: .undecryptable))
        // The note now says why this attempt replaced the database.
        XCTAssertEqual(CacheVault.pendingDiscard(database: database), .undecryptable)
    }

    func testAcknowledgingWithNoNoteIsFineAndBadNamesAreRefused() throws {
        let vault = CacheVault(keyStore: store)
        XCTAssertTrue(try vault.acknowledgeDiscard(directory: directory, database: "noli-cache.db"))
        XCTAssertThrowsError(try vault.acknowledgeDiscard(directory: directory, database: "../noli-cache.db"))
    }

    func testCacheTheKeyDoesNotOpenStartsEmpty() throws {
        try seed()
        let cold = CacheVault(keyStore: store)
        var other = Data(count: 64)
        _ = other.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 64, $0.baseAddress!) }
        store.stored = other
        XCTAssertEqual(try prepare(cold), .ready(discarded: .undecryptable))
        XCTAssertNotEqual(store.stored, other, "the key that failed was kept")
        XCTAssertNotEqual(rowCount(), 0)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: attachments.path), [])
        // Its note stays until acknowledged, then goes.
        XCTAssertEqual(CacheVault.pendingDiscard(database: database), .undecryptable)
        XCTAssertTrue(try cold.acknowledgeDiscard(directory: directory, database: "noli-cache.db"))
        XCTAssertNil(CacheVault.pendingDiscard(database: database))
    }

    /// When the stored keys load but do not open the database,
    /// a keystore that cannot make replacement keys must leave the cache as
    /// it is.
    func testUndecryptableCacheIsKeptWhenNewKeysCannotBeMade() throws {
        try seed()
        var other = Data(count: 64)
        _ = other.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 64, $0.baseAddress!) }
        let attachment = attachments.appendingPathComponent("1.bin")
        let before = try Data(contentsOf: database)
        for failure in [VaultKeyError.locked, .unavailable] {
            let cold = CacheVault(keyStore: store)
            store.stored = other
            store.createFailure = failure
            XCTAssertEqual(try prepare(cold), failure == .locked ? .locked : .unavailable)
            XCTAssertEqual(try Data(contentsOf: database), before, "the database was erased")
            XCTAssertTrue(FileManager.default.fileExists(atPath: attachment.path), "an attachment was erased")
            XCTAssertEqual(store.stored, other)
        }
        store.createFailure = nil
        XCTAssertEqual(try prepare(CacheVault(keyStore: store)), .ready(discarded: .undecryptable))
        XCTAssertFalse(FileManager.default.fileExists(atPath: attachment.path))
    }

    func testKeysWithoutTheirDatabaseAreNeverReused() throws {
        // A reinstall: the Keychain kept the keys, the container is new.
        var old = Data(count: 64)
        _ = old.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 64, $0.baseAddress!) }
        store.stored = old
        XCTAssertEqual(try prepare(), .ready(discarded: nil))
        XCTAssertNotEqual(store.stored, old)
    }

    func testPlaintextCacheFromAnUnprotectedBuildIsDiscarded() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let plain = directory.appendingPathComponent("legacy.db")
        XCTAssertEqual(noli_vault_install(), NOLI_VAULT_OK)
        XCTAssertEqual(exec(plain, "CREATE TABLE t(v TEXT); INSERT INTO t VALUES('\(canary)');"), 0)
        try FileManager.default.moveItem(at: plain, to: database)
        XCTAssertEqual(try prepare(), .ready(discarded: .keyMissing))
        XCTAssertNil(try Data(contentsOf: database).range(of: Data(canary.utf8)))
    }

    // MARK: - Sealed files

    func testSealedFilesAppendAndRejectTampering() throws {
        try seed()
        try vault.sealedWrite(name: "2.bin.part", bytes: Data(), append: false)
        try vault.sealedWrite(name: "2.bin.part", bytes: Data("one ".utf8), append: true)
        try vault.sealedWrite(name: "2.bin.part", bytes: Data("two".utf8), append: true)
        XCTAssertEqual(try vault.sealedRead(name: "2.bin.part"), Data("one two".utf8))

        let url = attachments.appendingPathComponent("2.bin.part")
        var bytes = try Data(contentsOf: url)
        bytes[bytes.count - 1] ^= 0x01
        try bytes.write(to: url)
        XCTAssertThrowsError(try vault.sealedRead(name: "2.bin.part")) {
            XCTAssertEqual($0 as? SealedFileError, .unreadable)
        }
    }

    func testRestoreDecryptsRecordByRecordIntoAFile() throws {
        try seed()
        let chunks = (0..<5).map { index in Data(repeating: UInt8(index), count: 70_000) }
        for (index, chunk) in chunks.enumerated() {
            try vault.sealedWrite(name: "big", bytes: chunk, append: index > 0)
        }
        let restored = attachments.deletingLastPathComponent().appendingPathComponent("restored.bin")
        try vault.sealedRestore(name: "big", to: restored)
        XCTAssertEqual(try Data(contentsOf: restored), chunks.reduce(Data(), +))

        let url = attachments.appendingPathComponent("big")
        var bytes = try Data(contentsOf: url)
        bytes[bytes.count - 1] ^= 0x01
        try bytes.write(to: url)
        XCTAssertThrowsError(try vault.sealedRestore(name: "big", to: restored)) {
            XCTAssertEqual($0 as? SealedFileError, .unreadable)
        }
    }

    func testSealsAWholeFileInRecordsAndRestoresIt() throws {
        try seed()
        let source = attachments.deletingLastPathComponent().appendingPathComponent("source.bin")
        let bytes = Data((0..<(SealedFile.fileRecord * 2 + 1234)).map { UInt8($0 % 251) })
        try bytes.write(to: source)
        try vault.sealedWriteFile(name: "whole", from: source)
        XCTAssertFalse(FileManager.default.fileExists(atPath: attachments.appendingPathComponent("whole.sealing").path))
        let (_, records) = sealedRecords(try Data(contentsOf: attachments.appendingPathComponent("whole")))
        XCTAssertEqual(records.count, 4, "three data records and the end record")
        let restored = attachments.deletingLastPathComponent().appendingPathComponent("whole.out")
        try vault.sealedRestore(name: "whole", to: restored)
        XCTAssertEqual(try Data(contentsOf: restored), bytes)

        let missing = attachments.deletingLastPathComponent().appendingPathComponent("missing.bin")
        // A seal that fails leaves the earlier one whole.
        XCTAssertThrowsError(try vault.sealedWriteFile(name: "whole", from: missing))
        try vault.sealedRestore(name: "whole", to: restored)
        XCTAssertEqual(try Data(contentsOf: restored), bytes)
        XCTAssertThrowsError(try vault.sealedWriteFile(name: "never", from: missing))
        XCTAssertFalse(FileManager.default.fileExists(atPath: attachments.appendingPathComponent("never").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: attachments.appendingPathComponent("never.sealing").path))
    }

    func testSealsFilesEndingOnARecordBoundaryAndEmptyFiles() throws {
        try seed()
        let folder = attachments.deletingLastPathComponent()
        for (name, size) in [("exact", SealedFile.fileRecord), ("empty", 0)] {
            let source = folder.appendingPathComponent("\(name).bin")
            let bytes = Data((0..<size).map { UInt8($0 % 13) })
            try bytes.write(to: source)
            try vault.sealedWriteFile(name: name, from: source)
            let restored = folder.appendingPathComponent("\(name).out")
            try vault.sealedRestore(name: name, to: restored)
            XCTAssertEqual(try Data(contentsOf: restored), bytes, name)
        }
        // A new seal replaces an earlier one whole.
        let source = folder.appendingPathComponent("again.bin")
        try Data("second".utf8).write(to: source)
        try vault.sealedWriteFile(name: "exact", from: source)
        let restored = folder.appendingPathComponent("again.out")
        try vault.sealedRestore(name: "exact", to: restored)
        XCTAssertEqual(try Data(contentsOf: restored), Data("second".utf8))
    }

    func testSealedRecordsCannotBeReordered() throws {
        try seed()
        try vault.sealedWrite(name: "r", bytes: Data("aaaa".utf8), append: false)
        try vault.sealedWrite(name: "r", bytes: Data("bbbb".utf8), append: true)
        let url = attachments.appendingPathComponent("r")
        let (magic, records) = sealedRecords(try Data(contentsOf: url))
        guard records.count == 3 else {
            return XCTFail("expected two data records and an end record, found \(records.count) records")
        }
        try (magic + records[1] + records[0] + records[2]).write(to: url)
        XCTAssertThrowsError(try vault.sealedRead(name: "r")) {
            XCTAssertEqual($0 as? SealedFileError, .unreadable)
        }
    }

    /// Whole records cut from the end, or everything but the
    /// magic, must not read as a shorter or empty attachment.
    func testSealedFilesCutAtRecordBoundariesDoNotRead() throws {
        try seed()
        try vault.sealedWrite(name: "t", bytes: Data("aaaa".utf8), append: false)
        try vault.sealedWrite(name: "t", bytes: Data("bbbb".utf8), append: true)
        let url = attachments.appendingPathComponent("t")
        let whole = try Data(contentsOf: url)
        let (magic, records) = sealedRecords(whole)
        guard records.count == 3 else {
            return XCTFail("expected two data records and an end record, found \(records.count) records")
        }
        XCTAssertEqual(try vault.sealedRead(name: "t"), Data("aaaabbbb".utf8))
        let cuts: [(String, Data)] = [
            ("without the end record", magic + records[0] + records[1]),
            ("without the last data record and the end", magic + records[0]),
            ("the end record spliced after the first data record", magic + records[0] + records[2]),
            ("only the magic", magic)
        ]
        for (label, cut) in cuts {
            try cut.write(to: url)
            XCTAssertThrowsError(try vault.sealedRead(name: "t"), label) {
                XCTAssertEqual($0 as? SealedFileError, .unreadable, label)
            }
            XCTAssertThrowsError(
                try vault.sealedWrite(name: "t", bytes: Data("c".utf8), append: true),
                "append to a file \(label)"
            )
        }
    }

    func testEmptySealedFilesReadAsEmpty() throws {
        try seed()
        try vault.sealedWrite(name: "e", bytes: Data(), append: false)
        XCTAssertEqual(try vault.sealedRead(name: "e"), Data())
        try vault.sealedWrite(name: "e", bytes: Data(), append: true)
        try vault.sealedWrite(name: "e", bytes: Data("x".utf8), append: true)
        XCTAssertEqual(try vault.sealedRead(name: "e"), Data("x".utf8))
    }

    func testSealedFilesNeedTheirKey() throws {
        try seed()
        let sealed = try Data(contentsOf: attachments.appendingPathComponent("1.bin"))
        let cold = CacheVault(keyStore: store)
        store.stored = nil
        XCTAssertEqual(try prepare(cold), .ready(discarded: .keyMissing))
        // The old file put back under the new keys.
        try sealed.write(to: attachments.appendingPathComponent("1.bin"))
        XCTAssertThrowsError(try cold.sealedRead(name: "1.bin")) {
            XCTAssertEqual($0 as? SealedFileError, .unreadable)
        }
    }

    func testSealedFileNamesStayInTheAttachmentDirectory() throws {
        try seed()
        for name in ["../escape", "a/b", "..", ".", ""] {
            XCTAssertThrowsError(try vault.sealedWrite(name: name, bytes: Data([1]), append: false), name)
        }
        XCTAssertThrowsError(try vault.prepare(directory: directory, database: "../x.db", attachments: "attachments"))
    }

    // MARK: - Platform storage

    func testProtectedPathsAreExcludedFromBackup() throws {
        try seed()
        for url in [directory!, database, attachments] {
            let values = try url.resourceValues(forKeys: [.isExcludedFromBackupKey])
            XCTAssertEqual(values.isExcludedFromBackup, true, url.lastPathComponent)
        }
    }

    func testKeychainItemIsDeviceOnlyAndNotSynchronised() throws {
        let service = "codes.noli.mobile.vault-tests.\(UUID().uuidString)"
        let keychain = KeychainVaultKeyStore(service: service)
        defer { try? keychain.delete() }
        let first = try keychain.create()
        // A second create replaces the stored keys in place (update, not delete + add).
        let created = try keychain.create()
        XCTAssertEqual(created.count, 64)
        XCTAssertNotEqual(created, first)
        XCTAssertEqual(try keychain.load(), created)

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
            kSecUseDataProtectionKeychain as String: true
        ]
        var result: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, &result), errSecSuccess)
        let attributes = try XCTUnwrap(result as? [String: Any])
        XCTAssertEqual(
            attributes[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String
        )
        XCTAssertNotEqual(attributes[kSecAttrSynchronizable as String] as? Bool, true)

        try keychain.delete()
        XCTAssertNil(try keychain.load())
    }
}
