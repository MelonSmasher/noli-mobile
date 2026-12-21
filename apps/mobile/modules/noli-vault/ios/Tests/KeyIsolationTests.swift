import ExpoModulesCore
@testable import NoliVault
import XCTest

/// Looks for key material in values bound for JavaScript: the raw bytes and
/// their hex and base64 spellings, whole and per half (database key, file key).
struct KeyScanner {
    let keys: [Data]

    private var needles: [String] {
        keys.flatMap { key -> [Data] in
            [key, key.prefix(32), key.suffix(32)]
        }.flatMap { part -> [String] in
            let hex = part.map { String(format: "%02x", $0) }.joined()
            return [hex, hex.uppercased(), part.base64EncodedString()]
        }
    }

    func leaks(in values: [Any?]) -> [String] {
        var found: [String] = []
        for value in values {
            for text in Self.flatten(value) {
                for needle in needles where text.contains(needle) {
                    found.append(needle)
                }
            }
            for data in Self.bytes(value) {
                for key in keys {
                    for part in [key, key.prefix(32), key.suffix(32)] where data.range(of: Data(part)) != nil {
                        found.append("raw bytes")
                    }
                }
            }
        }
        return found
    }

    private static func flatten(_ value: Any?) -> [String] {
        switch value {
        case let text as String: return [text]
        case let dictionary as [String: Any?]: return dictionary.flatMap { [$0.key] + flatten($0.value) }
        case let array as [Any?]: return array.flatMap(flatten)
        case let data as Data: return [String(bytes: data, encoding: .isoLatin1) ?? ""]
        case nil: return []
        default: return [String(describing: value!)]
        }
    }

    private static func bytes(_ value: Any?) -> [Data] {
        switch value {
        case let data as Data: return [data]
        case let dictionary as [String: Any?]: return dictionary.values.flatMap(bytes)
        case let array as [Any?]: return array.flatMap(bytes)
        default: return []
        }
    }
}

/// Key isolation: everything the module can hand to JavaScript
/// (prepare results, sealed-file contents, exception codes and messages),
/// collected across ready, locked, discarded and failing paths, holds none of
/// the keys the key store issued.
final class KeyIsolationTests: XCTestCase {
    func testNoKeyMaterialReachesJavaScriptValues() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("noli-vault-isolation-\(UUID().uuidString)", isDirectory: true)
        defer {
            noli_vault_clear_key(NOLI_VAULT_LOCKED)
            try? FileManager.default.removeItem(at: directory)
        }
        let store = MemoryKeyStore()
        var values: [Any?] = []
        func prepare(_ vault: CacheVault) throws {
            let outcome = try vault.prepare(directory: directory, database: "noli-cache.db", attachments: "attachments")
            values.append(NoliVaultModule.encode(outcome))
        }
        func capture(_ body: () throws -> Any?) {
            do {
                values.append(try body())
            } catch {
                let exception = NoliVaultModule.exception(error, "1.bin")
                values.append([exception.code, exception.reason, exception.description] as [Any?])
            }
        }

        let vault = CacheVault(keyStore: store)
        try prepare(vault)
        let content = Data("attachment body".utf8)
        capture { try vault.sealedWrite(name: "1.bin", bytes: content, append: false) }
        capture { try vault.sealedWrite(name: "1.bin", bytes: content, append: true) }
        capture { try vault.sealedRead(name: "1.bin") }
        capture { try vault.sealedRead(name: "missing.bin") }

        let cold = CacheVault(keyStore: store)
        store.locked = true
        try prepare(cold)
        capture { try cold.sealedRead(name: "1.bin") }
        store.locked = false
        store.failing = true
        try prepare(cold)
        store.failing = false
        store.stored = nil
        try prepare(cold)
        capture { try cold.sealedRead(name: "1.bin") }

        XCTAssertGreaterThanOrEqual(store.issued.count, 2)
        let scanner = KeyScanner(keys: store.issued)
        XCTAssertEqual(scanner.leaks(in: values), [], "key material reached a JavaScript value")

        // Negative controls: the scanner finds a key put into a value on purpose.
        let databaseKey = store.issued[0].prefix(32)
        let hex = databaseKey.map { String(format: "%02x", $0) }.joined()
        XCTAssertFalse(scanner.leaks(in: values + [["state": "ready", "debug": hex] as [String: Any?]]).isEmpty)
        XCTAssertFalse(scanner.leaks(in: values + [Data(store.issued[0].suffix(32))]).isEmpty)
    }
}
