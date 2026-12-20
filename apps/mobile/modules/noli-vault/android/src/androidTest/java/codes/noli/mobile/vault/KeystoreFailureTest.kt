package codes.noli.mobile.vault

import android.os.Build
import android.security.KeyStoreException
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.UserNotAuthenticatedException
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import java.security.UnrecoverableKeyException

/** Which Keystore failures erase the cache (MISSING) and which leave it for a retry. */
@RunWith(AndroidJUnit4::class)
class KeystoreFailureTest {
    private fun wrapped(cause: Throwable) = UnrecoverableKeyException("Failed to obtain information about key").initCause(cause)

    @Test
    fun aLockWrappedByGetKeyIsALock() {
        assertEquals(KeystoreVaultKeyStore.LOCKED, classifyKeystoreFailure(wrapped(UserNotAuthenticatedException())))
    }

    @Test
    fun anInvalidatedKeyIsGone() {
        assertEquals(KeystoreVaultKeyStore.MISSING, classifyKeystoreFailure(KeyPermanentlyInvalidatedException()))
    }

    @Test
    fun getKeysWrapperAloneIsNotProofTheKeyIsGone() {
        // A missing key comes back as null, not as this; without a Keystore code nothing is erased.
        assertEquals(
            KeystoreVaultKeyStore.UNAVAILABLE,
            classifyKeystoreFailure(UnrecoverableKeyException("Failed to obtain information about key")),
        )
    }

    @Test
    fun theKeystoreCodeDecidesFromApi33() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        fun code(code: Int, transient: Boolean = false, auth: Boolean = false) = classifyKeystoreCode(code, transient, auth)
        assertEquals(KeystoreVaultKeyStore.MISSING, code(KeyStoreException.ERROR_KEY_DOES_NOT_EXIST))
        assertEquals(KeystoreVaultKeyStore.MISSING, code(KeyStoreException.ERROR_KEY_CORRUPTED))
        assertEquals(KeystoreVaultKeyStore.LOCKED, code(KeyStoreException.ERROR_KEYSTORE_UNINITIALIZED))
        assertEquals(KeystoreVaultKeyStore.LOCKED, code(KeyStoreException.ERROR_USER_AUTHENTICATION_REQUIRED))
        assertEquals(KeystoreVaultKeyStore.LOCKED, code(KeyStoreException.ERROR_INTERNAL_SYSTEM_ERROR, auth = true))
        // A transient failure never erases, whatever its code.
        assertEquals(KeystoreVaultKeyStore.UNAVAILABLE, code(KeyStoreException.ERROR_KEY_CORRUPTED, transient = true))
        assertEquals(KeystoreVaultKeyStore.UNAVAILABLE, code(KeyStoreException.ERROR_INTERNAL_SYSTEM_ERROR))
        assertEquals(KeystoreVaultKeyStore.UNAVAILABLE, code(KeyStoreException.ERROR_PERMISSION_DENIED))
    }

    @Test
    fun anythingElseLeavesTheCacheAlone() {
        assertEquals(KeystoreVaultKeyStore.UNAVAILABLE, classifyKeystoreFailure(IllegalStateException("keystore busy")))
    }

    @Test
    fun aResetIsAllowedOnlyForAKeyTheKeystoreRefuses() {
        // getKey's wrapper with no Keystore code (issue #76): the key will not load again.
        val bare = UnrecoverableKeyException("Failed to obtain information about key")
        assertEquals(true, keyNeverLoads(VaultKeyException(locked = false, "x", bare)))
        // Reading the wrapped keys failed, or an unknown failure: it may pass, so nothing is erased.
        assertEquals(false, keyNeverLoads(VaultKeyException(locked = false, "io", java.io.IOException("read"))))
        assertEquals(false, keyNeverLoads(VaultKeyException(locked = false, "busy", IllegalStateException("keystore busy"))))
        assertEquals(false, keyNeverLoads(VaultKeyException(locked = false, "no cause")))
        // A Keystore failure that isn't getKey refusing the key (say, a cipher's init): no reset.
        val init = java.security.InvalidKeyException("init failed")
        assertEquals(false, keyNeverLoads(VaultKeyException(locked = false, "init", init)))
    }
}
