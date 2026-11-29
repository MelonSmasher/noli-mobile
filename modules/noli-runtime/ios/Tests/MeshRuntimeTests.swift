import NoliMesh
@testable import NoliRuntime
import Security
import UIKit
import XCTest

/// Records every data key and wrapped key the core passes through the
/// protector, so tests can look for them in what JavaScript receives.
final class RecordingProtector: KeyProtecting {
    let inner: KeychainKeyProtector
    private let lock = NSLock()
    private var recorded: [Data] = []

    init(service: String) {
        inner = KeychainKeyProtector(service: service)
    }

    var secrets: [Data] { lock.withLock { recorded } }

    private func record(_ values: Data...) {
        lock.withLock { recorded.append(contentsOf: values) }
    }

    func wrap(generation: String, dataKey: Data) throws -> Data {
        let wrapped = try inner.wrap(generation: generation, dataKey: dataKey)
        record(dataKey, wrapped)
        return wrapped
    }

    func unwrap(generation: String, wrapped: Data) throws -> Data {
        let key = try inner.unwrap(generation: generation, wrapped: wrapped)
        record(wrapped, key)
        return key
    }

    func count(except: String) throws -> UInt32 { try inner.count(except: except) }
    func prune(keep: String) throws -> UInt32 { try inner.prune(keep: keep) }
}

/// One node per process (Mesh Core refuses a second), so every test shares
/// this runtime, opened once on a private state directory and Keychain
/// service, against the real NoliMesh library.
enum Fixture {
    static let service = "codes.noli.mobile.tests.\(UUID().uuidString)"
    static let protector = RecordingProtector(service: service)
    static let stateDirectory = FileManager.default.temporaryDirectory
        .appendingPathComponent("noli-runtime-tests-\(UUID().uuidString)", isDirectory: true)
    static let runtime = MeshRuntime(
        configuration: MeshRuntime.Configuration(
            stateDirectory: stateDirectory,
            keychainService: service,
            displayName: "Noli runtime tests"
        ),
        protector: protector
    )
}

/// Everything the module hands to JavaScript, as the module encodes it.
private final class JavaScriptValues {
    private(set) var text: [String] = []

    /// Status, pairing and facade JSON.
    func add(_ json: String) {
        text.append(json)
    }

    func add(_ info: MeshRuntime.Info) {
        text.append("\(info.abiVersion) \(info.opens) \(info.opened)")
    }

    func add(_ snapshot: MeshRuntime.Snapshot) {
        text.append(String(snapshot.seq))
        text.append(snapshot.json)
    }

    func add(_ value: MeshRuntime.Diagnostics) {
        text.append(
            "\(value.opens) \(value.open) \(value.waiters) \(value.statusSeq) \(value.lifecycle) " +
                "\(value.networkReports) \(value.lastNetworkError ?? "") \(value.openFds) \(value.moduleInstances) " +
                "\(value.liveModules) \(value.client) \(value.consumers)"
        )
    }

    func add(_ failure: Error) {
        if let failure = failure as? MeshFailure { text.append("\(failure.code) \(failure.message)") }
    }
}

struct Timeout: Error, CustomStringConvertible {
    let what: String
    var description: String { "Timed out waiting for \(what)" }
}

final class MeshRuntimeTests: XCTestCase {
    var runtime: MeshRuntime { Fixture.runtime }

    private func status(_ snapshot: MeshRuntime.Snapshot) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(snapshot.json.utf8)) as? [String: Any])
    }

    /// Follows the stream from the current snapshot until `predicate` holds, collecting every value.
    private func waitForStatus(
        view: Int,
        values: JavaScriptValues,
        until predicate: ([String: Any]) -> Bool
    ) async throws -> MeshRuntime.Snapshot {
        var seq: UInt64 = 0
        while true {
            let snapshot = try await runtime.nextStatus(after: seq, view: view)
            values.add(snapshot)
            seq = snapshot.seq
            if predicate(try status(snapshot)) { return snapshot }
        }
    }

    private func latest(view: Int) async throws -> MeshRuntime.Snapshot {
        try await runtime.nextStatus(after: 0, view: view)
    }

    // MARK: - Keys stay native

    func testKeysNeverReachJavaScript() async throws {
        let values = JavaScriptValues()
        let view = runtime.attach()
        defer { runtime.detach(view) }
        values.add(try await runtime.start())
        values.add(runtime.diagnostics())
        do {
            try await runtime.enable()
        } catch {
            values.add(error)
            throw error
        }
        let reached = try await withThrowingTaskGroup(of: MeshRuntime.Snapshot.self) { group in
            group.addTask {
                // needs_login is reported first; the sign-in link follows in a later snapshot.
                try await self.waitForStatus(view: view, values: values) {
                    $0["state"] as? String == "needs_login" && $0["auth_url"] is String
                }
            }
            group.addTask {
                try await Task.sleep(nanoseconds: 90_000_000_000)
                self.runtime.detach(view) // ends the parked status call
                throw Timeout(what: "needs_login within 90 s (the simulator needs internet access)")
            }
            let first = try await group.next()!
            group.cancelAll()
            return first
        }
        values.add(runtime.diagnostics())
        try await addFacadeValues(to: values, view: view)

        let reachedStatus = try status(reached)
        let authURL = try XCTUnwrap(URL(string: try XCTUnwrap(reachedStatus["auth_url"] as? String)))
        XCTAssertEqual(authURL.scheme, "https")
        XCTAssertTrue(["login.tailscale.com", "controlplane.tailscale.com"].contains(authURL.host ?? ""))

        // The core wrapped a fresh data key while opening the new state.
        var secrets = Fixture.protector.secrets
        XCTAssertGreaterThanOrEqual(secrets.count, 2, "the protector saw no key material")
        secrets.append(contentsOf: try storedWrappingKeys())
        XCTAssertFalse(try storedWrappingKeys().isEmpty, "no wrapping key in the Keychain")

        let crossed = values.text.joined(separator: "\n")
        for secret in secrets {
            for encoding in Self.encodings(of: secret) {
                XCTAssertFalse(crossed.contains(encoding), "key material crossed into JavaScript values")
            }
        }
    }

    /// What the facade hands JavaScript: machine snapshots, a call's error, its diagnostics.
    private func addFacadeValues(to values: JavaScriptValues, view: Int) async throws {
        values.add(try runtime.currentMachines())
        values.add(try await within(30, "a machine snapshot", view: view) {
            try await self.runtime.nextMachines(after: "0", view: view) ?? ""
        })
        do {
            _ = try await runtime.call(machineId: "nope", call: Self.serverInfo, view: view)
            XCTFail("a call to an unknown machine succeeded")
        } catch {
            values.add(error)
        }
        values.add(runtime.diagnostics())
    }

    /// Hex, Base64 (standard and URL-safe, with and without padding) and the raw bytes as text.
    private static func encodings(of secret: Data) -> [String] {
        let hex = secret.map { String(format: "%02x", $0) }.joined()
        let base64 = secret.base64EncodedString()
        let unpadded = base64.trimmingCharacters(in: CharacterSet(charactersIn: "="))
        let urlSafe = unpadded.replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        return [hex, hex.uppercased(), base64, unpadded, urlSafe, String(bytes: secret, encoding: .isoLatin1) ?? ""]
            .filter { $0.count >= 16 }
    }

    /// The wrapping keys the protector keeps in the Keychain for this namespace.
    private func storedWrappingKeys() throws -> [Data] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Fixture.service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        XCTAssertEqual(status, errSecSuccess)
        let accounts = (result as? [[String: Any]] ?? []).compactMap { $0[kSecAttrAccount as String] as? String }
        return try accounts.map { account in
            var item = query
            item[kSecAttrAccount as String] = account
            item[kSecReturnAttributes as String] = nil
            item[kSecReturnData as String] = true
            item[kSecMatchLimit as String] = kSecMatchLimitOne
            var data: CFTypeRef?
            XCTAssertEqual(SecItemCopyMatching(item as CFDictionary, &data), errSecSuccess)
            let accessible = try XCTUnwrap(self.attributes(account)[kSecAttrAccessible as String] as? String)
            XCTAssertEqual(accessible, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
            return try XCTUnwrap(data as? Data)
        }
    }

    private func attributes(_ account: String) throws -> [String: Any] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Fixture.service,
            kSecAttrAccount as String: account,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, &result), errSecSuccess)
        return try XCTUnwrap(result as? [String: Any])
    }

    // MARK: - One node per process

    func testReloadKeepsOneNode() async throws {
        let first = runtime.attach()
        _ = try await runtime.start()
        let before = try status(try await latest(view: first))
        let opens = runtime.diagnostics().opens
        XCTAssertGreaterThanOrEqual(opens, 1)

        // A status call parked by the old JavaScript runtime ends when it goes away.
        let current = try await latest(view: first)
        let parked = Task { try await self.runtime.nextStatus(after: current.seq + 1_000_000, view: first) }
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(runtime.diagnostics().waiters, 1)
        runtime.detach(first)
        do {
            _ = try await parked.value
            XCTFail("a parked status call outlived its JavaScript runtime")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure.code, "cancelled")
        }
        XCTAssertEqual(runtime.diagnostics().waiters, 0)

        // The reloaded JavaScript runtime starts again and finds the same node.
        let second = runtime.attach()
        defer { runtime.detach(second) }
        let info = try await runtime.start()
        XCTAssertFalse(info.opened)
        XCTAssertEqual(info.opens, opens)
        let after = try status(try await latest(view: second))
        XCTAssertEqual(after["instance_id"] as? String, before["instance_id"] as? String)

        // A second node in this process is refused by the core, typed, and opens nothing.
        let other = FileManager.default.temporaryDirectory
            .appendingPathComponent("noli-runtime-second-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: other,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let bridge = KeyProtectorBridge(KeychainKeyProtector(service: "\(Fixture.service).second"))
        XCTAssertThrowsError(
            try MeshCore.open(stateDirectory: other.path, name: "second", protector: bridge)
        ) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "busy")
        }
        XCTAssertEqual(runtime.diagnostics().opens, opens)
    }

    func testStatusWaitersAreBounded() async throws {
        let view = runtime.attach()
        _ = try await runtime.start()
        let current = try await latest(view: view)
        let parked = (0..<MeshRuntime.maxWaiters).map { _ in
            Task { try await self.runtime.nextStatus(after: current.seq + 1_000_000, view: view) }
        }
        try await Task.sleep(nanoseconds: 200_000_000)
        do {
            _ = try await runtime.nextStatus(after: current.seq + 1_000_000, view: view)
            XCTFail("a status call beyond the bound was accepted")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure.code, "too_many_waiters")
        }
        runtime.detach(view)
        for task in parked {
            do {
                _ = try await task.value
                XCTFail("a parked status call was not cancelled")
            } catch let failure as MeshFailure {
                XCTAssertEqual(failure.code, "cancelled")
            }
        }
    }

    func testPathUpdatesReachTheCore() async throws {
        _ = try await runtime.start()
        let deadline = Date().addingTimeInterval(10)
        while runtime.diagnostics().networkReports == 0, Date() < deadline {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let value = runtime.diagnostics()
        XCTAssertGreaterThanOrEqual(value.networkReports, 1)
        XCTAssertNil(value.lastNetworkError)
    }

    /// Each live view hears a network change in the
    /// foreground; a detached one never again, and none in the background.
    func testNetworkChangesReachEveryLiveViewInTheForeground() throws {
        let heard = NSLock()
        var counts: [Int: Int] = [:]
        let saved = runtime.lock.withLock { runtime.lifecycle }
        defer { runtime.lock.withLock { runtime.lifecycle = saved } }
        runtime.lock.withLock { runtime.lifecycle = "foreground" }
        let first = runtime.attach()
        let second = runtime.attach()
        for view in [first, second] {
            runtime.observeNetwork(view: view) { heard.withLock { counts[view, default: 0] += 1 } }
        }
        runtime.worker.sync { runtime.announceNetwork() }
        XCTAssertEqual(heard.withLock { counts }, [first: 1, second: 1])
        runtime.detach(first)
        runtime.worker.sync { runtime.announceNetwork() }
        XCTAssertEqual(heard.withLock { counts }, [first: 1, second: 2])
        runtime.lock.withLock { runtime.lifecycle = "background" }
        runtime.worker.sync { runtime.announceNetwork() }
        XCTAssertEqual(heard.withLock { counts }, [first: 1, second: 2])
        NSLog("networkChanged heard: \(heard.withLock { counts })")
        runtime.detach(second)
    }

    func testCommandsBeforeStartAreTyped() async throws {
        let fresh = MeshRuntime(
            configuration: .init(
                stateDirectory: Fixture.stateDirectory,
                keychainService: Fixture.service,
                displayName: "x"
            ),
            protector: nil
        )
        do {
            try await fresh.enable()
            XCTFail("enable before start succeeded")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure, .notStarted)
        }
    }
}
