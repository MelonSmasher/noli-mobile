package codes.noli.mobile.storage

import android.net.Uri
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * `NoliStorage` on Android: the bounded copy of a shared file into the share
 * inbox (src/features/sharing/native-inbox.ts). The no-backup directory is
 * set by plugins/withNoBackupStorage.cjs, so that half is iOS only.
 */
class NoliStorageModule : Module() {
    override fun definition() =
        ModuleDefinition {
            Name("NoliStorage")

            AsyncFunction("copyContentBounded") { from: String, to: String, maxBytes: Double ->
                val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
                val target = Uri.parse(to).path?.let(::File) ?: throw IllegalArgumentException("Not a file URI: $to")
                copyBounded(context.contentResolver, Uri.parse(from), target, maxBytes.toLong())?.toDouble()
            }
        }
}
