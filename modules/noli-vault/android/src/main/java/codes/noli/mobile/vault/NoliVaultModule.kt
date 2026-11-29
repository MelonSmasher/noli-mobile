package codes.noli.mobile.vault

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * JavaScript's view of the cache vault. Nothing here returns
 * key material: `prepareCache` answers with a state, the sealed-file calls
 * carry attachment content only, and the keys stay in [CacheVault].
 */
class NoliVaultModule : Module() {
    private var unlockReceiver: BroadcastReceiver? = null

    private val context: Context
        get() = requireNotNull(appContext.reactContext) { "no React context" }

    override fun definition() =
        ModuleDefinition {
            Name("NoliVault")

            Events("protectedDataAvailable")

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

            AsyncFunction("sealedWrite") { name: String, bytes: ByteArray, append: Boolean ->
                vaultCall(name) { CacheVault.product(context).sealedWrite(name, bytes, append) }
            }

            AsyncFunction("sealedRead") { name: String ->
                vaultCall(name) { CacheVault.product(context).sealedRead(name) }
            }

            // The user unlocked the device (credential-encrypted storage and
            // the Keystore are available): a locked cache can be opened now.
            OnStartObserving {
                val receiver =
                    object : BroadcastReceiver() {
                        override fun onReceive(
                            context: Context,
                            intent: Intent,
                        ) {
                            sendEvent("protectedDataAvailable", emptyMap<String, Any>())
                        }
                    }
                val filter =
                    IntentFilter().apply {
                        addAction(Intent.ACTION_USER_UNLOCKED)
                        addAction(Intent.ACTION_USER_PRESENT)
                    }
                ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
                unlockReceiver = receiver
            }

            OnStopObserving {
                unlockReceiver?.let { context.unregisterReceiver(it) }
                unlockReceiver = null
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

class InvalidVaultPathException(
    value: String,
) : CodedException("ERR_VAULT_PATH", "'$value' is not a cache file name or directory.", null)
