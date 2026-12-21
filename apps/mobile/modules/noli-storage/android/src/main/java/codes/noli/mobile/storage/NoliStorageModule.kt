package codes.noli.mobile.storage

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Process
import android.os.UserManager
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * `NoliStorage` on Android: the storage gate's native steps (the unlock event and the 0.1.x
 * wipe), the backup-excluded storage directory, and the bounded copy of a shared file into the
 * share inbox. Backups are excluded for every domain by plugins/withNoBackupStorage.cjs.
 */
class NoliStorageModule : Module() {
    private var unlockReceiver: BroadcastReceiver? = null

    private val context: Context
        get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

    override fun definition() =
        ModuleDefinition {
            Name("NoliStorage")

            // The user unlocked the device: credential-encrypted storage and the Keystore are
            // available. The storage gate waits on this before it touches anything.
            Events(PROTECTED_DATA_AVAILABLE)

            OnStartObserving {
                val receiver =
                    object : BroadcastReceiver() {
                        override fun onReceive(
                            context: Context,
                            intent: Intent,
                        ) {
                            sendEvent(PROTECTED_DATA_AVAILABLE, emptyMap<String, Any>())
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

            // Whether credential-encrypted storage is unlocked. The app is not direct-boot aware,
            // so Android starts it only afterwards; the gate asks anyway.
            AsyncFunction("isProtectedDataAvailable") {
                context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: true
            }

            // The 0.1.x wipe (LegacyWipe.kt): "wiped" when it ran now, "already-done" when an
            // earlier launch finished it. Throws when the marker cannot be read or a step fails.
            AsyncFunction("runLegacyWipe") {
                synchronized(NoliStorageModule) { legacyWipe().run().wire }
            }

            // The backup-excluded directory `name` under `noBackupFilesDir`, created if needed.
            Function("prepareStorageDirectory") { name: String ->
                require(isPlainName(name)) { "'$name' is not a storage directory name" }
                val directory = File(context.noBackupFilesDir, name)
                if (!directory.isDirectory && !directory.mkdirs()) {
                    throw IllegalStateException("could not create the storage directory $name")
                }
                Uri.fromFile(directory).toString()
            }

            // The one directory for derived and temporary copies: `cache/noli-cache`, which
            // JavaScript purges on launch and on going to the background.
            Function("preparePurgedCacheDirectory") {
                val directory = File(context.cacheDir, PURGED_CACHE_DIRECTORY)
                if (!directory.isDirectory && !directory.mkdirs()) {
                    throw IllegalStateException("could not create $PURGED_CACHE_DIRECTORY")
                }
                Uri.fromFile(directory).toString()
            }

            // iOS gives a moved file the folder's protection class here; Android has no such class.
            Function("protectPurgedFile") { _: String -> }

            // The default WebView profile's cache, web storage and cookies (WebViewData).
            AsyncFunction("clearWebViewData") {
                WebViewData.clearDefaultProfile(context)
            }.runOnQueue(Queues.MAIN)

            // From the first WebView on: clears the default profile when the app really leaves the
            // foreground (WebViewData.clearOnBackground).
            AsyncFunction("clearWebViewDataOnBackground") {
                WebViewData.clearOnBackground(context)
            }.runOnQueue(Queues.MAIN)

            // A PNG of an encoded image, scaled to fit maxPixelSize, made in memory.
            AsyncFunction("pngThumbnailAsync") { base64: String, maxPixelSize: Int ->
                pngThumbnail(base64, maxPixelSize)
            }

            AsyncFunction("copyContentBounded") { from: String, to: String, maxBytes: Double ->
                require(maxBytes.isFinite() && maxBytes >= 0 && maxBytes <= Long.MAX_VALUE.toDouble()) {
                    "maxBytes must be a non-negative byte count: $maxBytes"
                }
                val targetUri = Uri.parse(to)
                val target =
                    targetUri.path?.takeIf { targetUri.scheme == "file" }?.let(::File)
                        ?: throw IllegalArgumentException("Not a file URI: $to")
                copyBounded(context.contentResolver, Uri.parse(from), target, maxBytes.toLong())?.toDouble()
            }
        }

    private fun legacyWipe(): LegacyWipe {
        val wipe = LegacyWipe.of(context)
        // Debug builds only: launched with `--ei noliWipeStopAfter <n>`, the app is killed after n
        // deletions, so a test can check that the next launch finishes the wipe.
        val debuggable = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val stopAfter = if (debuggable) appContext.currentActivity?.intent?.getIntExtra(STOP_AFTER, 0) ?: 0 else 0
        if (stopAfter > 0) {
            var deletions = 0
            wipe.beforeDelete = {
                deletions += 1
                if (deletions > stopAfter) Process.killProcess(Process.myPid())
            }
        }
        return wipe
    }

    companion object {
        private const val PROTECTED_DATA_AVAILABLE = "protectedDataAvailable"
        private const val STOP_AFTER = "noliWipeStopAfter"
        const val PURGED_CACHE_DIRECTORY = "noli-cache"

        private fun isPlainName(name: String): Boolean =
            name.isNotEmpty() && name.length <= 64 && name.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' }
    }
}
