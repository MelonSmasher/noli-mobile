package codes.noli.mobile.storage

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore
import javax.crypto.KeyGenerator

/**
 * The wipe against the real Android pieces the JVM tests fake: preferences files removed through
 * `Context.deleteSharedPreferences`, and Keystore aliases.
 */
@RunWith(AndroidJUnit4::class)
class LegacyWipeDeviceTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun keystore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun generate(alias: String) {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec
                .Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        generator.generateKey()
    }

    @Test
    fun deletesThePreferencesFilesAndKeystoreAliasesTheOldAppLeft() {
        // expo-secure-store's file, holding what the Mesh follower stores.
        context
            .getSharedPreferences("SecureStore", Context.MODE_PRIVATE)
            .edit()
            .putString("noli.mesh-machines.v1", "sealed")
            .putString("noli.mesh-machines.v1.unreadable", "sealed")
            .commit()
        context.getSharedPreferences("noli-old", Context.MODE_PRIVATE).edit().putBoolean("x", true).commit()
        // An interrupted write can leave only the backup, which Android would restore.
        File(context.dataDir, "shared_prefs/noli-backup-only.xml.bak").writeText("<map />")
        for (alias in listOf("noli-vault.cache-v1.0", "noli-vault.cache-v1.1", "noli-mesh-wrap.1")) generate(alias)
        File(context.noBackupFilesDir, "noli-mesh/state").apply { parentFile?.mkdirs() }.writeText("0.1.x")
        File(context.filesDir, "noli-storage/noli-cache.db").apply { parentFile?.mkdirs() }.writeText("0.1.x")
        File(context.noBackupFilesDir, "noli-storage/legacy-wipe").delete()

        val wipe = LegacyWipe.of(context)
        assertEquals(LegacyWipe.Outcome.WIPED, wipe.run())

        val prefs = File(context.dataDir, "shared_prefs").list().orEmpty()
        assertFalse(
            prefs.joinToString(),
            prefs.any { it.startsWith("SecureStore") || it.startsWith("noli-old") || it.startsWith("noli-backup-only") },
        )
        // A preferences object fetched afterwards starts empty, not from a cached copy.
        assertFalse(context.getSharedPreferences("SecureStore", Context.MODE_PRIVATE).contains("noli.mesh-machines.v1"))
        assertEquals(emptyList<String>(), keystore().aliases().toList())
        assertFalse(File(context.noBackupFilesDir, "noli-mesh").exists())
        assertFalse(File(context.filesDir, "noli-storage").exists())
        assertTrue(File(context.noBackupFilesDir, "noli-storage/legacy-wipe").isFile)
        assertEquals(LegacyWipe.Outcome.ALREADY_DONE, LegacyWipe.of(context).run())
    }
}
