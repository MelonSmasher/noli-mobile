package codes.noli.mobile.storage

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** The launch delete, on a device: every WebView layout's folders go, the app's own files stay. */
@RunWith(AndroidJUnit4::class)
class WebViewDataTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun seed(file: File): File =
        file.apply {
            parentFile?.mkdirs()
            writeText("left by an earlier session")
        }

    @Test
    fun deletesEveryWebViewLayoutAndLeavesTheAppsFiles() {
        val data = File(context.applicationInfo.dataDir)
        val left =
            listOf(
                // Today's layout.
                seed(File(context.cacheDir, "WebView/Default/HTTP Cache/index")),
                seed(File(data, "app_webview/Default/Cookies")),
                seed(File(data, "app_webview/Profiles/noli-preview-tunnel-env/Local Storage/leveldb/LOG")),
                // Older WebViews: the profile directly under app_webview, and their cache folder.
                seed(File(data, "app_webview/Cookies")),
                seed(File(data, "app_webview/Local Storage/leveldb/LOG")),
                seed(File(data, "app_webview/Service Worker/Database/LOG")),
                seed(File(context.cacheDir, "org.chromium.android_webview/Cache/data_0")),
            )
        val kept =
            listOf(
                seed(File(context.filesDir, "keep.txt")),
                seed(File(context.cacheDir, "noli-cache/keep.bin")),
                seed(File(context.noBackupFilesDir, "noli-storage/keep.db")),
            )

        WebViewData.deleteEarlierSessions(context)

        for (file in left) assertFalse("${file.path} should be gone", file.exists())
        for (folder in WebViewData.earlierSessionFolders(context)) {
            assertFalse("${folder.path} should be gone", folder.exists())
        }
        for (file in kept) assertTrue("${file.path} should be kept", file.exists())
        kept.forEach { it.delete() }
    }

    @Test
    fun aMissingLayoutIsNoError() {
        WebViewData.deleteEarlierSessions(context)
        WebViewData.deleteEarlierSessions(context)
        for (folder in WebViewData.earlierSessionFolders(context)) assertFalse(folder.exists())
    }
}
