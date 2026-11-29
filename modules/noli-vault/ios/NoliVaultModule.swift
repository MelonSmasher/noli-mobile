import ExpoModulesCore
import Foundation
import UIKit

/// JavaScript's view of the cache vault. Nothing here returns
/// key material: `prepareCache` answers with a state, the sealed-file calls
/// carry attachment content only, and the keys stay in `CacheVault`.
public final class NoliVaultModule: Module {
    typealias Encoded = [String: Any?]

    private var protectedDataObserver: NSObjectProtocol?

    public func definition() -> ModuleDefinition {
        Name("NoliVault")

        Events("protectedDataAvailable")

        /// Prepares the cache in `directory` (a file URL). Resolves with
        /// `{ state: "ready", discarded: "key_missing" | "undecryptable" | null }`,
        /// `{ state: "locked" }` or `{ state: "unavailable" }`.
        AsyncFunction("prepareCache") { (directory: String, database: String, attachments: String) throws -> Encoded in
            guard let url = URL(string: directory), url.isFileURL else { throw InvalidVaultPathException(directory) }
            let outcome: CacheVault.Outcome
            do {
                outcome = try CacheVault.shared.prepare(directory: url, database: database, attachments: attachments)
            } catch VaultFailure.invalidPath {
                throw InvalidVaultPathException("\(database), \(attachments)")
            } catch {
                return Self.encode(.unavailable)
            }
            return Self.encode(outcome)
        }

        /// Seals `bytes` into the attachment file `name`, replacing it unless `append`.
        AsyncFunction("sealedWrite") { (name: String, bytes: Data, append: Bool) throws in
            do {
                try CacheVault.shared.sealedWrite(name: name, bytes: bytes, append: append)
            } catch {
                throw Self.exception(error, name)
            }
        }

        /// The plaintext of the attachment file `name`.
        AsyncFunction("sealedRead") { (name: String) throws -> Data in
            do {
                return try CacheVault.shared.sealedRead(name: name)
            } catch {
                throw Self.exception(error, name)
            }
        }

        // The device was unlocked for the first time since it started: a
        // locked cache (and Mesh Core's key) can be opened now.
        OnStartObserving {
            self.protectedDataObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.protectedDataDidBecomeAvailableNotification,
                object: nil,
                queue: nil
            ) { [weak self] _ in
                self?.sendEvent("protectedDataAvailable", [:])
            }
        }

        OnStopObserving {
            if let observer = self.protectedDataObserver {
                NotificationCenter.default.removeObserver(observer)
            }
            self.protectedDataObserver = nil
        }
    }

    /// `prepareCache`'s result as JavaScript receives it.
    static func encode(_ outcome: CacheVault.Outcome) -> Encoded {
        switch outcome {
        case .ready(let discarded):
            return ["state": "ready", "discarded": discarded?.rawValue]
        case .locked:
            return ["state": "locked"]
        case .unavailable:
            return ["state": "unavailable"]
        }
    }

    static func exception(_ error: Error, _ name: String) -> Exception {
        switch error {
        case VaultFailure.notReady: return CacheNotReadyException()
        case VaultFailure.invalidPath: return InvalidVaultPathException(name)
        case SealedFileError.unreadable: return SealedFileUnreadableException(name)
        default: return SealedFileIOException(name)
        }
    }
}

/// ERR_CACHE_NOT_READY: the cache is locked, unavailable or not prepared.
final class CacheNotReadyException: Exception {
    override var code: String { "ERR_CACHE_NOT_READY" }
    override var reason: String { "The cache is locked or unavailable." }
}

final class InvalidVaultPathException: GenericException<String> {
    override var code: String { "ERR_VAULT_PATH" }
    override var reason: String { "'\(param)' is not a cache file name or directory." }
}

final class SealedFileUnreadableException: GenericException<String> {
    override var code: String { "ERR_SEALED_FILE_UNREADABLE" }
    override var reason: String { "The attachment file '\(param)' cannot be decrypted." }
}

final class SealedFileIOException: GenericException<String> {
    override var code: String { "ERR_SEALED_FILE_IO" }
    override var reason: String { "The attachment file '\(param)' could not be read or written." }
}
