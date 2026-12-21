package codes.noli.mobile.storage

import android.app.ActivityManager
import android.content.Context
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import java.io.File

/**
 * What WebViews keep on disk (section 9.3 of .noli-port/PORT-PLAN.md): Chromium's HTTP and code
 * caches under cache/WebView, and the default profile's cookies, localStorage, IndexedDB, Cache
 * Storage and service workers under app_webview/Default. The preview tunnel's per-environment
 * profiles (app_webview/Profiles/noli-preview-tunnel-*) keep a previewed site's for the session.
 * Older WebViews keep the profile's data directly under app_webview, and caches under
 * cache/org.chromium.android_webview.
 */
internal object WebViewData {
    /** Every WebView layout's folders, current and older: all of them WebView's alone. */
    internal fun earlierSessionFolders(context: Context): List<File> =
        listOf(
            File(context.cacheDir, "WebView"),
            File(context.cacheDir, "org.chromium.android_webview"),
            File(context.applicationInfo.dataDir, "app_webview"),
        )

    /**
     * At launch, before Chromium loads: deletes what an earlier process left, in any WebView
     * version's layout, the tunnel's profiles included, so a previewed site's data lasts one
     * session. Chromium makes the folders again as it needs them.
     */
    fun deleteEarlierSessions(context: Context) {
        for (folder in earlierSessionFolders(context)) {
            // deleteRecursively reports a partial delete by returning false.
            runCatching { folder.deleteRecursively() || !folder.exists() }
                .onFailure { Log.w(TAG, "could not delete ${folder.name}", it) }
                .onSuccess { deleted -> if (!deleted) Log.w(TAG, "could not delete all of ${folder.name}") }
        }
    }

    /**
     * While the app runs (main thread): clears the default profile's HTTP cache, web storage and
     * cookies, which react-native-webview's surfaces share. The tunnel's profiles are left, so a
     * previewed app stays signed in for the session.
     */
    fun clearDefaultProfile(context: Context) {
        // Each step on its own: one failing (a WebView provider mid-update) doesn't skip the rest.
        step("cache") {
            WebView(context).apply {
                clearCache(true)
                destroy()
            }
        }
        // Service workers and Cache Storage survive deleteAllData; deleteBrowsingData takes them
        // too where the WebView has it. Older ones keep them until the next launch deletes them.
        step("storage") {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
                WebStorageCompat.deleteBrowsingData(WebStorage.getInstance()) {}
            } else {
                WebStorage.getInstance().deleteAllData()
            }
        }
        // Flushed once the removal has applied: removeAllCookies is asynchronous.
        step("cookies") { CookieManager.getInstance().apply { removeAllCookies { flush() } } }
    }

    private inline fun step(
        name: String,
        run: () -> Unit,
    ) {
        runCatching(run).onFailure { Log.w(TAG, "could not clear the WebView $name", it) }
    }

    private const val TAG = "NoliWebViewData"

    private var clearsOnBackground = false

    /**
     * From the first WebView on (main thread): clears the default profile each time the app really
     * leaves the foreground: the process's last activity stopped with the app's own activity on top
     * of its task (Home, Recents, another app, the screen locking). Not React Native's
     * "background", which any Activity pause sends (a permission prompt, the share sheet), nor
     * while another app's activity runs inside the app's task (a file picker or camera a WebView
     * opened): clearing then would sign the page out mid-upload.
     */
    fun clearOnBackground(context: Context) {
        if (clearsOnBackground) return
        val appContext = context.applicationContext
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStop(owner: LifecycleOwner) {
                    if (coveredByAnotherApp(appContext)) return
                    clearDefaultProfile(appContext)
                }
            },
        )
        clearsOnBackground = true
    }

    /**
     * Whether the top of the app's task is another app's activity, one the app started. When that
     * can't be told (no task, or it went from Recents meanwhile: getTaskInfo throws), the app is
     * taken as left, so the data is cleared.
     */
    private fun coveredByAnotherApp(context: Context): Boolean =
        runCatching {
            val manager = context.getSystemService(ActivityManager::class.java)
            val top = manager?.appTasks?.firstOrNull()?.taskInfo?.topActivity
            top != null && top.packageName != context.packageName
        }.getOrDefault(false)
}
