import Foundation
import Security

/// Why the cache keys could not be read or made.
enum VaultKeyError: Error, Equatable {
    /// The keystore holds the key but will not release it now (the device
    /// has not been unlocked since it started).
    case locked
    /// The keystore failed or returned something unusable.
    case unavailable
}

/// Where the cache keys live: 64 random bytes, the database key (SQLCipher,
/// first 32) and the attachment-file key (AES-GCM, last 32). They pass
/// through here only on the vault's queue and never leave native code.
protocol VaultKeyStoring: AnyObject {
    /// The stored keys, or nil when there are none.
    func load() throws -> Data?
    /// Replaces any stored keys with new random ones and returns them. On
    /// failure the previous keys stay stored.
    func create() throws -> Data
    func delete() throws
}

/// One generic-password Keychain item per app (`<bundle id>.noli-vault`).
///
/// Device-only and never synchronised; accessibility
/// `AfterFirstUnlockThisDeviceOnly` (the cache's default, like Mesh
/// Core's wrapping keys): available in the background after the first unlock,
/// so a foreground reconnect after a screen lock works; locked before it, when
/// the vault fails closed. `WhenUnlockedThisDeviceOnly` would close the cache
/// at every screen lock. The keys are software key material kept by the
/// Keychain (which is hardware-protected), not Secure Enclave keys.
///
/// iOS can keep Keychain items after the app is deleted, so a reinstall can
/// find old keys; `CacheVault` never reuses keys without their database.
final class KeychainVaultKeyStore: VaultKeyStoring {
    static let keyLength = 64
    let service: String
    /// 0.2's database has its own account: 0.1.x's `cache-v1` is never reused (the 0.1.x wipe
    /// deletes it first).
    let account = "cache-v2"

    init(service: String) {
        self.service = service
    }

    func load() throws -> Data? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data, data.count == Self.keyLength else {
                // Not keys this build wrote: unusable, so gone.
                try delete()
                return nil
            }
            return data
        case errSecItemNotFound:
            return nil
        default:
            throw Self.failure(status)
        }
    }

    /// Replaces the stored keys in one Keychain operation (update, or add
    /// when there are none), so a failure keeps the previous keys.
    func create() throws -> Data {
        var bytes = Data(count: Self.keyLength)
        let generated = bytes.withUnsafeMutableBytes {
            SecRandomCopyBytes(kSecRandomDefault, Self.keyLength, $0.baseAddress!)
        }
        guard generated == errSecSuccess else { throw VaultKeyError.unavailable }
        var status = SecItemUpdate(
            baseQuery() as CFDictionary,
            [kSecValueData as String: bytes] as CFDictionary
        )
        if status == errSecItemNotFound {
            var item = baseQuery()
            item[kSecValueData as String] = bytes
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            bytes.resetBytes(in: 0..<bytes.count)
            throw Self.failure(status)
        }
        return bytes
    }

    func delete() throws {
        let status = SecItemDelete(baseQuery() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Self.failure(status) }
    }

    private func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
            kSecUseDataProtectionKeychain as String: true
        ]
    }

    private static func failure(_ status: OSStatus) -> VaultKeyError {
        status == errSecInteractionNotAllowed ? .locked : .unavailable
    }
}
