package codes.noli.mobile.vault

import android.content.Context
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * JavaScript's view of the cache vault. Nothing here returns
 * key material: `prepareCache` answers with a state, the sealed-file calls
 * carry attachment content only, and the keys stay in [CacheVault]. The
 * unlock event a `locked` cache waits for is noli-storage's, which the storage
 * gate already listens to.
 */
class NoliVaultModule : Module() {
    private val context: Context
        get() = requireNotNull(appContext.reactContext) { "no React context" }

    override fun definition() =
        ModuleDefinition {
            Name("NoliVault")

            AsyncFunction("prepareCache") { directory: String, database: String, attachments: String ->
                val uri = Uri.parse(directory)
                val path = uri.path
                if (uri.scheme != "file" || path == null) throw InvalidVaultPathException(directory)
                val outcome =
                    try {
                        CacheVault.product(context).prepare(File(path), database, attachments)
                    } catch (
                        @Suppress("SwallowedException") error: CacheVault.InvalidPath,
                    ) {
                        // The message names the arguments; the native path stays here.
                        throw InvalidVaultPathException("$database, $attachments")
                    }
                encode(outcome)
            }

            // Removes the pending-discard note once the app has shown its notice: true when it's gone.
            AsyncFunction("acknowledgeDiscard") { directory: String, database: String ->
                val uri = Uri.parse(directory)
                val path = uri.path
                if (uri.scheme != "file" || path == null) throw InvalidVaultPathException(directory)
                try {
                    CacheVault.product(context).acknowledgeDiscard(File(path), database)
                } catch (
                    @Suppress("SwallowedException") error: CacheVault.InvalidPath,
                ) {
                    throw InvalidVaultPathException(database)
                }
            }

            // Erases the cache at the user's request: its keys, then the database and attachment files.
            // Rejects with nothing erased while the key still loads (ERR_CACHE_READABLE) or can't be removed.
            AsyncFunction("resetCache") { directory: String, database: String, attachments: String ->
                val uri = Uri.parse(directory)
                val path = uri.path
                if (uri.scheme != "file" || path == null) throw InvalidVaultPathException(directory)
                try {
                    CacheVault.product(context).reset(File(path), database, attachments)
                } catch (
                    @Suppress("SwallowedException") error: CacheVault.InvalidPath,
                ) {
                    throw InvalidVaultPathException("$database, $attachments")
                } catch (
                    @Suppress("SwallowedException") error: CacheVault.KeyLoads,
                ) {
                    throw CacheReadableException()
                } catch (
                    @Suppress("TooGenericExceptionCaught", "SwallowedException") error: Exception,
                ) {
                    throw CacheResetException()
                }
            }

            AsyncFunction("sealedWrite") { name: String, bytes: ByteArray, append: Boolean ->
                vaultCall(name) { CacheVault.product(context).sealedWrite(name, bytes, append) }
            }

            AsyncFunction("sealedRead") { name: String ->
                vaultCall(name) { CacheVault.product(context).sealedRead(name) }
            }

            // Seals a whole file into the attachment file, with memory bounded by one record.
            AsyncFunction("sealedWriteFile") { name: String, from: String ->
                val uri = Uri.parse(from)
                val path = uri.path
                if (uri.scheme != "file" || path == null) throw InvalidVaultPathException(from)
                vaultCall(name) { CacheVault.product(context).sealedWriteFile(name, File(path)) }
            }

            // Decrypts the attachment file into a file, with memory bounded by one record.
            AsyncFunction("sealedRestore") { name: String, to: String ->
                val uri = Uri.parse(to)
                val path = uri.path
                if (uri.scheme != "file" || path == null) throw InvalidVaultPathException(to)
                vaultCall(name) { CacheVault.product(context).sealedRestore(name, File(path)) }
            }
        }

    companion object {
        /** `prepareCache`'s result as JavaScript receives it. */
        fun encode(outcome: CacheVault.Outcome): Map<String, Any?> =
            when (outcome) {
                is CacheVault.Outcome.Ready -> mapOf("state" to "ready", "discarded" to outcome.discarded?.wire)
                CacheVault.Outcome.Locked -> mapOf("state" to "locked")
                CacheVault.Outcome.Unavailable -> mapOf("state" to "unavailable")
            }

        /** The exception JavaScript receives for a failed sealed-file call on [name]. */
        fun exception(
            error: Throwable,
            name: String,
        ): CodedException =
            when (error) {
                is CacheVault.NotReady -> {
                    CodedException("ERR_CACHE_NOT_READY", "The cache is locked or unavailable.", null)
                }

                is CacheVault.InvalidPath -> {
                    InvalidVaultPathException(name)
                }

                is SealedFileUnreadable -> {
                    CodedException(
                        "ERR_SEALED_FILE_UNREADABLE",
                        "The attachment file '$name' cannot be decrypted.",
                        null,
                    )
                }

                else -> {
                    CodedException(
                        "ERR_SEALED_FILE_IO",
                        "The attachment file '$name' could not be read or written.",
                        null,
                    )
                }
            }

        // Every failure becomes a coded JavaScript error; causes (paths, native
        // messages) are not attached, so they never reach JavaScript.
        @Suppress("TooGenericExceptionCaught")
        private inline fun <T> vaultCall(
            name: String,
            call: () -> T,
        ): T =
            try {
                call()
            } catch (error: Exception) {
                throw exception(error, name)
            }
    }
}

class CacheResetException : CodedException("ERR_CACHE_RESET", "The cache could not be reset.", null)

class CacheReadableException :
    CodedException("ERR_CACHE_READABLE", "The cache is still readable, so it was not reset.", null)

class InvalidVaultPathException(
    value: String,
) : CodedException("ERR_VAULT_PATH", "'$value' is not a cache file name or directory.", null)
