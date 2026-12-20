package codes.noli.mobile.vault

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore
import java.util.UUID

/** The real Keystore store's delete (a reset's first step): its slots and the wrapped file go. */
@RunWith(AndroidJUnit4::class)
class KeystoreDeleteTest {
    @Test
    fun deleteRemovesBothSlotsAndTheWrappedKeys() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.cacheDir, "noli-vault-delete-${UUID.randomUUID()}").apply { mkdirs() }
        val wrapped = File(directory, "keys")
        val alias = "noli-vault-test-${UUID.randomUUID()}"
        val store = KeystoreVaultKeyStore(wrapped, alias)
        try {
            store.create()
            store.create()
            assertNotNull(store.load())
            store.delete()
            assertNull(store.load())
            assertFalse(wrapped.exists())
            val keystore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            assertFalse(keystore.containsAlias("$alias.0"))
            assertFalse(keystore.containsAlias("$alias.1"))
        } finally {
            directory.deleteRecursively()
        }
    }
}
