import ExpoModulesCore
import Foundation

/// JavaScript's view of the cache vault. Nothing here returns
/// key material: `prepareCache` answers with a state, the sealed-file calls
/// carry attachment content only, and the keys stay in `CacheVault`. The
/// unlock event a `locked` cache waits for is noli-storage's, which the
/// storage gate already listens to.
public final class NoliVaultModule: Module {
    typealias Encoded = [String: Any?]

    public func definition() -> ModuleDefinition {
        Name("NoliVault")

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

        /// Erases the cache in `directory` (a file URL) at the user's request: its
        /// keys, then the database and attachment files. Rejects with nothing erased
        /// while the key still loads (ERR_CACHE_READABLE) or can't be removed.
        AsyncFunction("resetCache") { (directory: String, database: String, attachments: String) throws in
            guard let url = URL(string: directory), url.isFileURL else { throw InvalidVaultPathException(directory) }
            do {
                try CacheVault.shared.reset(directory: url, database: database, attachments: attachments)
            } catch VaultFailure.invalidPath {
                throw InvalidVaultPathException("\(database), \(attachments)")
            } catch VaultFailure.keyLoads {
                throw CacheReadableException()
            } catch {
                throw CacheResetException()
            }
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

        /// Seals the whole file at `from` into the attachment file `name`, with memory bounded by one
        /// record; it is published only once complete.
        AsyncFunction("sealedWriteFile") { (name: String, from: String) throws in
            guard let source = URL(string: from), source.isFileURL else {
                throw Self.exception(VaultFailure.invalidPath, name)
            }
            do {
                try CacheVault.shared.sealedWriteFile(name: name, from: source)
            } catch {
                throw Self.exception(error, name)
            }
        }

        /// Decrypts the attachment file `name` into the file at `to`, with memory bounded by one record.
        AsyncFunction("sealedRestore") { (name: String, to: String) throws in
            guard let destination = URL(string: to), destination.isFileURL else {
                throw Self.exception(VaultFailure.invalidPath, name)
            }
            do {
                try CacheVault.shared.sealedRestore(name: name, to: destination)
            } catch {
                throw Self.exception(error, name)
            }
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

/// ERR_CACHE_READABLE: a reset was refused, since the cache's key still loads.
final class CacheReadableException: Exception {
    override var code: String { "ERR_CACHE_READABLE" }
    override var reason: String { "The cache is still readable, so it was not reset." }
}

/// ERR_CACHE_RESET: the cache's keys or files could not be erased.
final class CacheResetException: Exception {
    override var code: String { "ERR_CACHE_RESET" }
    override var reason: String { "The cache could not be reset." }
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
