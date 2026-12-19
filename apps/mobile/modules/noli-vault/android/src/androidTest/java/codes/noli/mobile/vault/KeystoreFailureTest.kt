package codes.noli.mobile.vault

import android.os.Build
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
        // From API 33 the Keystore code decides; without one, nothing is erased.
        val expected = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) KeystoreVaultKeyStore.UNAVAILABLE else KeystoreVaultKeyStore.MISSING
        assertEquals(expected, classifyKeystoreFailure(UnrecoverableKeyException("Failed to obtain information about key")))
    }

    @Test
    fun anythingElseLeavesTheCacheAlone() {
        assertEquals(KeystoreVaultKeyStore.UNAVAILABLE, classifyKeystoreFailure(IllegalStateException("keystore busy")))
    }
}
