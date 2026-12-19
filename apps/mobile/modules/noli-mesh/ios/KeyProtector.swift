import CryptoKit
import Foundation
import NoliMesh
import Security

/// Why a protector call failed, as the C ABI's `NOLI_MESH_KEY_*` results.
enum KeyProtectorError: Error {
    /// The key exists but cannot be used now (device locked before first unlock).
    case locked
    /// No key for that generation, or it no longer opens the wrapped copy.
    case missing
    /// The keystore failed or returned something unusable.
    case unavailable
}

/// The platform side of Mesh Core's protected state (`noli_mesh_key_protector`):
/// wraps the core's data key under a platform key per generation. Data keys
/// pass through here only on the thread that opens, resets or discards the
/// node, and never leave native code.
protocol KeyProtecting: AnyObject {
    func wrap(generation: String, dataKey: Data) throws -> Data
    func unwrap(generation: String, wrapped: Data) throws -> Data
    func count(except: String) throws -> UInt32
    func prune(keep: String) throws -> UInt32
}

/// Wrapping keys in the Keychain: one random 256-bit AES-GCM key per
/// generation, a generic-password item under `service` (one namespace per
/// state directory, since `prune` deletes every other generation).
///
/// Items are device-only and never synchronised. The accessibility class is
/// `AfterFirstUnlockThisDeviceOnly`: the node can reconnect in
/// the foreground after the first unlock without disconnecting at every
/// screen lock; before the first unlock the key is locked and the core fails
/// closed with `key_locked`. The wrapping key is software key material held
/// by the Keychain, not a Secure Enclave key.
final class KeychainKeyProtector: KeyProtecting {
    let service: String

    init(service: String) {
        self.service = service
    }

    func wrap(generation: String, dataKey: Data) throws -> Data {
        let key = try existingKey(generation) ?? createKey(generation)
        do {
            let sealed = try AES.GCM.seal(dataKey, using: key, authenticating: Data(generation.utf8))
            guard let combined = sealed.combined else { throw KeyProtectorError.unavailable }
            return combined
        } catch let error as KeyProtectorError {
            throw error
        } catch {
            throw KeyProtectorError.unavailable
        }
    }

    func unwrap(generation: String, wrapped: Data) throws -> Data {
        guard let key = try existingKey(generation) else { throw KeyProtectorError.missing }
        let box: AES.GCM.SealedBox
        do {
            box = try AES.GCM.SealedBox(combined: wrapped)
        } catch {
            throw KeyProtectorError.unavailable
        }
        do {
            return try AES.GCM.open(box, using: key, authenticating: Data(generation.utf8))
        } catch {
            // A different key under this generation's name (for example one
            // re-created after the original was deleted) is, for this state,
            // a missing key: the core then starts a new identity.
            throw KeyProtectorError.missing
        }
    }

    func count(except: String) throws -> UInt32 {
        UInt32(try generations().filter { $0 != except }.count)
    }

    func prune(keep: String) throws -> UInt32 {
        var removed: UInt32 = 0
        for generation in try generations() where generation != keep {
            let status = SecItemDelete(itemQuery(generation) as CFDictionary)
            switch status {
            case errSecSuccess: removed += 1
            case errSecItemNotFound: continue
            default: throw Self.failure(status)
            }
        }
        return removed
    }

    // MARK: - Keychain

    private func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
            kSecUseDataProtectionKeychain as String: true
        ]
    }

    private func itemQuery(_ generation: String) -> [String: Any] {
        var query = baseQuery()
        query[kSecAttrAccount as String] = generation
        return query
    }

    private func existingKey(_ generation: String) throws -> SymmetricKey? {
        var query = itemQuery(generation)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data, data.count == 32 else { throw KeyProtectorError.unavailable }
            return SymmetricKey(data: data)
        case errSecItemNotFound:
            return nil
        default:
            throw Self.failure(status)
        }
    }

    private func createKey(_ generation: String) throws -> SymmetricKey {
        let key = SymmetricKey(size: .bits256)
        var item = itemQuery(generation)
        item[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        switch status {
        case errSecSuccess:
            return key
        case errSecDuplicateItem:
            // Created concurrently; use the stored one.
            guard let stored = try existingKey(generation) else { throw KeyProtectorError.unavailable }
            return stored
        default:
            throw Self.failure(status)
        }
    }

    private func generations() throws -> [String] {
        var query = baseQuery()
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            let items = result as? [[String: Any]] ?? []
            return items.compactMap { $0[kSecAttrAccount as String] as? String }
        case errSecItemNotFound:
            return []
        default:
            throw Self.failure(status)
        }
    }

    private static func failure(_ status: OSStatus) -> KeyProtectorError {
        status == errSecInteractionNotAllowed ? .locked : .unavailable
    }
}

/// Holds a protector for the lifetime of a node and exposes it as the C
/// ABI's callback table. The table's `context` is an unretained pointer to
/// this object, so the bridge must outlive `noli_mesh_close`.
final class KeyProtectorBridge {
    let protector: KeyProtecting
    private(set) var table = noli_mesh_key_protector()

    init(_ protector: KeyProtecting) {
        self.protector = protector
        table.context = Unmanaged.passUnretained(self).toOpaque()
        table.wrap = { context, generation, dataKey, dataKeyLength, out, capacity, outLength in
            KeyProtectorBridge.run(context) { protector in
                guard let generation, let dataKey, let out, let outLength else { throw KeyProtectorError.unavailable }
                let wrapped = try protector.wrap(
                    generation: String(cString: generation),
                    dataKey: Data(bytes: dataKey, count: dataKeyLength)
                )
                guard wrapped.count <= capacity else { throw KeyProtectorError.unavailable }
                wrapped.copyBytes(to: out, count: wrapped.count)
                outLength.pointee = wrapped.count
            }
        }
        table.unwrap = { context, generation, wrapped, wrappedLength, out, capacity, outLength in
            KeyProtectorBridge.run(context) { protector in
                guard let generation, let wrapped, let out, let outLength else { throw KeyProtectorError.unavailable }
                var key = try protector.unwrap(
                    generation: String(cString: generation),
                    wrapped: Data(bytes: wrapped, count: wrappedLength)
                )
                defer { key.resetBytes(in: 0..<key.count) }
                guard key.count <= capacity else { throw KeyProtectorError.unavailable }
                key.copyBytes(to: out, count: key.count)
                outLength.pointee = key.count
            }
        }
        table.count = { context, except, outCount in
            KeyProtectorBridge.run(context) { protector in
                guard let except, let outCount else { throw KeyProtectorError.unavailable }
                outCount.pointee = try protector.count(except: String(cString: except))
            }
        }
        table.prune = { context, keep, outRemoved in
            KeyProtectorBridge.run(context) { protector in
                guard let keep, let outRemoved else { throw KeyProtectorError.unavailable }
                outRemoved.pointee = try protector.prune(keep: String(cString: keep))
            }
        }
    }

    /// Runs one callback and returns its `NOLI_MESH_KEY_*` result.
    private static func run(_ context: UnsafeMutableRawPointer?, _ body: (KeyProtecting) throws -> Void) -> Int32 {
        guard let context else { return NOLI_MESH_KEY_UNAVAILABLE }
        let bridge = Unmanaged<KeyProtectorBridge>.fromOpaque(context).takeUnretainedValue()
        do {
            try body(bridge.protector)
            return NOLI_MESH_KEY_OK
        } catch KeyProtectorError.locked {
            return NOLI_MESH_KEY_LOCKED
        } catch KeyProtectorError.missing {
            return NOLI_MESH_KEY_MISSING
        } catch {
            return NOLI_MESH_KEY_UNAVAILABLE
        }
    }
}
