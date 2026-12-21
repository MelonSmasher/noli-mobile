import Security
import XCTest

@testable import NoliStorage

/// The 0.1.x wipe (section 6.1 of .noli-port/PORT-PLAN.md) on throwaway directories, with a fake
/// Keychain except where the real one is the point.
final class LegacyWipeTests: XCTestCase {
    private var root: URL!
    private var layout: LegacyWipe.Layout!
    private let manager = FileManager.default

    override func setUpWithError() throws {
        HTTPCookieStorage.shared.removeCookies(since: .distantPast)
        root = manager.temporaryDirectory.appendingPathComponent("legacy-wipe-\(UUID().uuidString)")
        func make(_ name: String) throws -> URL {
            let url = root.appendingPathComponent(name, isDirectory: true)
            try manager.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
        layout = LegacyWipe.Layout(
            documents: try make("Documents"),
            applicationSupport: try make("Library/Application Support"),
            caches: try make("Library/Caches"),
            temporary: try make("tmp"),
            appGroup: (identifier: "group.codes.noli.mobile.storage-tests", container: try make("Group")),
            preferencesDomain: Self.preferencesDomain,
            library: try make("Library")
        )
    }

    override func tearDownWithError() throws {
        try? manager.removeItem(at: root)
        // A wipe stopped before its cookie step leaves the seeded cookie: never into the next test.
        HTTPCookieStorage.shared.removeCookies(since: .distantPast)
        UserDefaults.standard.removePersistentDomain(forName: Self.preferencesDomain)
    }

    /// The test host's own domain, which `UserDefaults.standard` caches as the app's is.
    private static let preferencesDomain = Bundle.main.bundleIdentifier!
    private static let legacyPreferenceKey = "ExpoSystemUI.backgroundColor"

    func testRemovesTheAppsOwnPreferences() throws {
        UserDefaults.standard.set("#000", forKey: Self.legacyPreferenceKey)
        XCTAssertEqual(UserDefaults.standard.string(forKey: Self.legacyPreferenceKey), "#000")

        _ = try LegacyWipe(layout: layout, keychain: FakeKeychain()).run()

        XCTAssertNil(UserDefaults.standard.object(forKey: Self.legacyPreferenceKey))
    }

    // MARK: - Helpers

    private func write(_ relative: String, under base: URL, _ contents: String = "0.1.x") throws {
        let url = base.appendingPathComponent(relative)
        try manager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(contents.utf8).write(to: url)
    }

    private func exists(_ relative: String, under base: URL) -> Bool {
        manager.fileExists(atPath: base.appendingPathComponent(relative).path)
    }

    private func children(_ directory: URL) -> [String] {
        ((try? manager.contentsOfDirectory(atPath: directory.path)) ?? []).sorted()
    }

    /// What 0.1.2 left: its cache database, sealed attachments, share inbox and Mesh state in
    /// Application Support, files in Documents, caches, temporary files, URL loading's records and
    /// cookies, and its share queue (`Shares/`) in the App Group, next to iOS's own container
    /// metadata.
    private func seedLegacyState() throws {
        UserDefaults.standard.set("#000", forKey: Self.legacyPreferenceKey)
        let cookie = HTTPCookie(properties: [
            .domain: "open-vsx.org", .path: "/", .name: "legacy", .value: "0.1.x",
            .expires: Date(timeIntervalSinceNow: 3600),
        ])!
        HTTPCookieStorage.shared.setCookie(cookie)
        XCTAssertEqual(HTTPCookieStorage.shared.cookies?.map(\.name), ["legacy"])
        let library = layout.library!
        try write("HTTPStorages/\(Self.preferencesDomain)/httpstorages.sqlite", under: library)
        try write("Cookies/Cookies.binarycookies", under: library)
        let group = layout.appGroup!.container
        try write("noli-storage/noli-cache.db", under: layout.applicationSupport)
        try write("noli-storage/noli-cache.db-wal", under: layout.applicationSupport)
        try write("noli-storage/attachments/a1", under: layout.applicationSupport)
        try write("noli-share-inbox/s1/manifest.json", under: layout.applicationSupport)
        try write("noli-mesh/state.json", under: layout.applicationSupport)
        try write("radio.json", under: layout.documents)
        try write("drafts/thread.json", under: layout.documents)
        try write("com.hackemist.SDImageCache/x", under: layout.caches)
        try write("upload.part", under: layout.temporary)
        try write("Shares/old-share/manifest.json", under: group)
        try write("Library/Caches/c", under: group)
        try write("Library/Preferences/\(layout.appGroup!.identifier).plist", under: group)
        try write(".com.apple.mobile_container_manager.metadata.plist", under: group)
    }

    private func assertNothingLeft(file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertNil(UserDefaults.standard.object(forKey: Self.legacyPreferenceKey), file: file, line: line)
        XCTAssertEqual(children(layout.documents), [], file: file, line: line)
        XCTAssertEqual(children(layout.applicationSupport), ["noli-storage"], file: file, line: line)
        XCTAssertEqual(children(layout.storageDirectory), ["legacy-wipe"], file: file, line: line)
        XCTAssertEqual(children(layout.caches), [], file: file, line: line)
        XCTAssertEqual(children(layout.temporary), [], file: file, line: line)
        let library = layout.library!
        XCTAssertEqual(children(library.appendingPathComponent("HTTPStorages")), [], file: file, line: line)
        XCTAssertEqual(children(library.appendingPathComponent("Cookies")), [], file: file, line: line)
        XCTAssertEqual(HTTPCookieStorage.shared.cookies ?? [], [], file: file, line: line)
    }

    // MARK: - Tests

    func testDeletesWhatTheOldAppLeftAndSparesTheShareQueue() throws {
        try seedLegacyState()
        let group = layout.appGroup!.container
        try write("Shares-v2/new-share/manifest.json", under: group)
        let keychain = FakeKeychain()

        let outcome = try LegacyWipe(layout: layout, keychain: keychain).run()

        XCTAssertEqual(outcome, .wiped)
        assertNothingLeft()
        XCTAssertEqual(keychain.wipes, 1)
        // A share made after the install, before the first launch, survives.
        XCTAssertTrue(exists("Shares-v2/new-share/manifest.json", under: group))
        XCTAssertFalse(exists("Shares", under: group))
        XCTAssertEqual(
            children(group),
            [".com.apple.mobile_container_manager.metadata.plist", "Library", "Shares-v2"]
        )
        XCTAssertEqual(children(group.appendingPathComponent("Library")), ["Caches", "Preferences"])
        XCTAssertEqual(children(group.appendingPathComponent("Library/Caches")), [])
        XCTAssertEqual(children(group.appendingPathComponent("Library/Preferences")), [])
    }

    func testTheMarkerIsUnprotectedAndOutOfBackups() throws {
        _ = try LegacyWipe(layout: layout, keychain: FakeKeychain()).run()

        let marker = layout.marker
        XCTAssertTrue(manager.fileExists(atPath: marker.path))
        let values = try layout.storageDirectory.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
        // The simulator's volume has no file protection; on a device the class must be `none`.
        if let protection = try manager.attributesOfItem(atPath: marker.path)[.protectionKey] as? FileProtectionType {
            XCTAssertEqual(protection, FileProtectionType.none)
        }
    }

    func testRunsOnlyOnce() throws {
        let keychain = FakeKeychain()
        XCTAssertEqual(try LegacyWipe(layout: layout, keychain: keychain).run(), .wiped)
        // What 0.2 writes afterwards stays.
        try write("noli-storage/noli-client.db", under: layout.applicationSupport)
        try write("composer-drafts/d.json", under: layout.documents)

        XCTAssertEqual(try LegacyWipe(layout: layout, keychain: keychain).run(), .alreadyDone)

        XCTAssertEqual(keychain.wipes, 1)
        XCTAssertTrue(exists("noli-storage/noli-client.db", under: layout.applicationSupport))
        XCTAssertTrue(exists("composer-drafts/d.json", under: layout.documents))
    }

    func testAWipeStoppedAmongTheFilesFinishesOnTheNextRun() throws {
        try seedLegacyState()
        let first = LegacyWipe(layout: layout, keychain: FakeKeychain())
        var deletions = 0
        first.beforeDelete = { _ in
            deletions += 1
            if deletions > 3 { throw Interrupted() }
        }
        XCTAssertThrowsError(try first.run())
        XCTAssertFalse(try first.isDone())
        XCTAssertFalse(children(layout.caches).isEmpty)

        let keychain = FakeKeychain()
        XCTAssertEqual(try LegacyWipe(layout: layout, keychain: keychain).run(), .wiped)
        assertNothingLeft()
        XCTAssertEqual(keychain.wipes, 1)
    }

    func testAWipeStoppedBeforeTheKeychainFinishesOnTheNextRun() throws {
        try seedLegacyState()
        let failing = FakeKeychain(failures: 1)

        XCTAssertThrowsError(try LegacyWipe(layout: layout, keychain: failing).run())
        // The files went, the marker did not come: the next launch runs it all again.
        XCTAssertEqual(children(layout.documents), [])
        XCTAssertFalse(try LegacyWipe(layout: layout, keychain: failing).isDone())

        XCTAssertEqual(try LegacyWipe(layout: layout, keychain: failing).run(), .wiped)
        assertNothingLeft()
        XCTAssertEqual(failing.wipes, 1)
    }

    func testAMarkerThatCannotBeReadKeepsTheWipeFromRunning() throws {
        try manager.createDirectory(at: layout.storageDirectory, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: layout.marker)
        try manager.setAttributes([.posixPermissions: 0o000], ofItemAtPath: layout.marker.path)
        defer { try? manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: layout.marker.path) }
        try write("radio.json", under: layout.documents)
        let keychain = FakeKeychain()

        XCTAssertThrowsError(try LegacyWipe(layout: layout, keychain: keychain).run()) { error in
            guard case LegacyWipeError.markerUnreadable = error else {
                return XCTFail("expected markerUnreadable, got \(error)")
            }
        }
        // Never read as "absent": nothing is deleted.
        XCTAssertTrue(exists("radio.json", under: layout.documents))
        XCTAssertEqual(keychain.wipes, 0)
    }

    func testAFileWhereTheStorageDirectoryGoesIsReplaced() throws {
        try write("noli-storage", under: layout.applicationSupport)

        XCTAssertEqual(try LegacyWipe(layout: layout, keychain: FakeKeychain()).run(), .wiped)

        var directory: ObjCBool = false
        XCTAssertTrue(manager.fileExists(atPath: layout.storageDirectory.path, isDirectory: &directory))
        XCTAssertTrue(directory.boolValue)
        XCTAssertTrue(try LegacyWipe(layout: layout, keychain: FakeKeychain()).isDone())
    }

    func testAWipeStoppedInsideURLLoadingsStoresFinishesOnTheNextRun() throws {
        try seedLegacyState()
        let first = LegacyWipe(layout: layout, keychain: FakeKeychain())
        // HTTPStorages/<bundle id> is the child that stops it.
        first.beforeDelete = { name in
            if name == Self.preferencesDomain { throw Interrupted() }
        }
        XCTAssertThrowsError(try first.run())
        XCTAssertFalse(try first.isDone())
        XCTAssertTrue(exists("HTTPStorages/\(Self.preferencesDomain)", under: layout.library!))

        XCTAssertEqual(try LegacyWipe(layout: layout, keychain: FakeKeychain()).run(), .wiped)
        assertNothingLeft()
    }

    func testTheCurrentLayoutNamesTheAppsLibrary() throws {
        let library = try FileManager.default.url(
            for: .libraryDirectory, in: .userDomainMask, appropriateFor: nil, create: false
        )
        XCTAssertEqual(try LegacyWipe.Layout.current().library?.standardizedFileURL, library.standardizedFileURL)
    }

    func testALayoutWithoutLibraryLeavesURLLoadingsStoresAlone() throws {
        let noLibrary = LegacyWipe.Layout(
            documents: layout.documents,
            applicationSupport: layout.applicationSupport,
            caches: layout.caches,
            temporary: layout.temporary,
            appGroup: nil
        )
        let library = layout.library!
        try write("HTTPStorages/\(Self.preferencesDomain)/httpstorages.sqlite", under: library)
        let cookie = HTTPCookie(properties: [
            .domain: "example.org", .path: "/", .name: "kept", .value: "0.2",
            .expires: Date(timeIntervalSinceNow: 3600),
        ])!
        HTTPCookieStorage.shared.setCookie(cookie)

        XCTAssertEqual(try LegacyWipe(layout: noLibrary, keychain: FakeKeychain()).run(), .wiped)
        XCTAssertTrue(exists("HTTPStorages/\(Self.preferencesDomain)/httpstorages.sqlite", under: library))
        XCTAssertTrue(HTTPCookieStorage.shared.cookies?.contains { $0.name == "kept" } == true)
    }

    func testABuildWithoutAnAppGroupWipesTheRest() throws {
        let noGroup = LegacyWipe.Layout(
            documents: layout.documents,
            applicationSupport: layout.applicationSupport,
            caches: layout.caches,
            temporary: layout.temporary,
            appGroup: nil
        )
        try write("radio.json", under: noGroup.documents)

        XCTAssertEqual(try LegacyWipe(layout: noGroup, keychain: FakeKeychain()).run(), .wiped)
        XCTAssertEqual(children(noGroup.documents), [])
    }

    /// The real Keychain: what 0.1.x and expo-secure-store leave (generic passwords such as the
    /// Mesh protector's and the paired machines', and a key) is gone afterwards.
    func testDeletesEveryKeychainItemTheAppOwns() throws {
        let bundle = Bundle.main.bundleIdentifier ?? "codes.noli.mobile.storage-tests"
        let items = [
            ("\(bundle).noli-mesh", "protector"),
            ("\(bundle).noli-vault", "cache-v1"),
            ("app", "noli.mesh-machines.v1"),
            ("app", "noli.mesh-machines.v1.unreadable"),
        ]
        for (service, account) in items {
            let add: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
                kSecValueData as String: Data("secret".utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            SecItemDelete(add as CFDictionary)
            XCTAssertEqual(SecItemAdd(add as CFDictionary, nil), errSecSuccess)
        }
        let keyTag = Data("codes.noli.mobile.storage-tests.key".utf8)
        var keyError: Unmanaged<CFError>?
        let key = SecKeyCreateRandomKey(
            [
                kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
                kSecAttrKeySizeInBits as String: 256,
                kSecPrivateKeyAttrs as String: [
                    kSecAttrIsPermanent as String: true,
                    kSecAttrApplicationTag as String: keyTag,
                ],
            ] as CFDictionary,
            &keyError
        )
        XCTAssertNotNil(key, String(describing: keyError?.takeRetainedValue()))

        try Keychain().deleteAll(beforeDelete: { _ in })

        for (service, account) in items {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
            ]
            XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, nil), errSecItemNotFound, account)
        }
        let keyQuery: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: keyTag,
        ]
        XCTAssertEqual(SecItemCopyMatching(keyQuery as CFDictionary, nil), errSecItemNotFound)
        // An empty Keychain is fine too: the wipe is restartable.
        XCTAssertNoThrow(try Keychain().deleteAll(beforeDelete: { _ in }))
    }
}

private struct Interrupted: Error {}

private final class FakeKeychain: KeychainWiping {
    private var failures: Int
    private(set) var wipes = 0

    init(failures: Int = 0) {
        self.failures = failures
    }

    func deleteAll(beforeDelete: (String) throws -> Void) throws {
        if failures > 0 {
            failures -= 1
            throw Interrupted()
        }
        wipes += 1
    }
}
