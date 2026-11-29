package codes.noli.mobile.runtime

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.security.keystore.UserNotAuthenticatedException
import androidx.annotation.RequiresApi
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import android.security.KeyStoreException as AndroidKeyStoreException

/**
 * Android Keystore protector: one non-exportable AES-256-GCM key per
 * generation under the alias `<aliasPrefix><generation>` (StrongBox when the
 * device has it), no user-authentication requirement. A wrapped key is
 * IV ‖ ciphertext ‖ tag with the generation's bytes as AAD.
 *
 * [aliasPrefix] is the namespace: one per state directory.
 */
class KeystoreKeyProtector(
    private val aliasPrefix: String = PRODUCT_ALIAS_PREFIX,
) : KeyProtector {
    override fun wrap(
        generation: String,
        dataKey: ByteArray,
    ): ByteArray =
        keystoreCall {
            val key = loadKey(generation) ?: createKey(generation)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            cipher.updateAAD(generation.toByteArray(Charsets.US_ASCII))
            val iv = cipher.iv
            check(iv.size == IV_LENGTH) { "unexpected GCM IV length" }
            val sealed = cipher.doFinal(dataKey)
            try {
                iv + sealed
            } finally {
                sealed.fill(0)
            }
        }

    override fun unwrap(
        generation: String,
        wrapped: ByteArray,
    ): ByteArray =
        keystoreCall {
            val key =
                loadKey(generation)
                    ?: throw KeyProtectorException(KeyProtectorException.MISSING, "no key for this generation")
            if (wrapped.size < IV_LENGTH + TAG_BYTES) {
                throw KeyProtectorException(KeyProtectorException.MISSING, "wrapped key is malformed")
            }
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, wrapped, 0, IV_LENGTH))
            cipher.updateAAD(generation.toByteArray(Charsets.US_ASCII))
            cipher.doFinal(wrapped, IV_LENGTH, wrapped.size - IV_LENGTH)
        }

    override fun count(except: String): Int = keystoreCall { aliases().count { it != aliasPrefix + except } }

    override fun prune(keep: String): Int =
        keystoreCall {
            val keystore = keystore()
            val doomed = aliases().filter { it != aliasPrefix + keep }
            doomed.forEach { keystore.deleteEntry(it) }
            doomed.size
        }

    /** The Keystore alias of [generation] in this namespace. */
    internal fun aliasFor(generation: String): String = aliasPrefix + generation

    private fun keystore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    private fun aliases(): List<String> = keystore().aliases().toList().filter { it.startsWith(aliasPrefix) }

    private fun loadKey(generation: String): SecretKey? = keystore().getKey(aliasFor(generation), null) as SecretKey?

    private fun createKey(generation: String): SecretKey {
        val alias = aliasFor(generation)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                return generate(alias, strongBox = true)
            } catch (ignored: StrongBoxUnavailableException) {
                // No StrongBox on this device: fall back to the TEE.
            }
        }
        return generate(alias, strongBox = false)
    }

    private fun generate(
        alias: String,
        strongBox: Boolean,
    ): SecretKey {
        val spec =
            KeyGenParameterSpec
                .Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(KEY_BITS)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(false)
        if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) spec.setIsStrongBoxBacked(true)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(spec.build())
        return generator.generateKey()
    }

    /** Maps Keystore failures onto `NOLI_MESH_KEY_*` results. */
    @Suppress("TooGenericExceptionCaught") // Every failure must become a result code.
    private inline fun <T> keystoreCall(call: () -> T): T =
        try {
            call()
        } catch (error: KeyProtectorException) {
            throw error
        } catch (error: Exception) {
            throw KeyProtectorException(classify(error), error.javaClass.simpleName, error)
        }

    /** The first cause in the chain that says what happened decides; otherwise unavailable. */
    private fun classify(error: Throwable): Int =
        generateSequence(error) { it.cause }.firstNotNullOfOrNull(::classifyCause)
            ?: KeyProtectorException.UNAVAILABLE

    private fun classifyCause(cause: Throwable): Int? =
        when {
            cause is KeyPermanentlyInvalidatedException -> {
                KeyProtectorException.MISSING
            }

            // The key rejected the wrapped bytes: it is not the key they were sealed with.
            cause is AEADBadTagException -> {
                KeyProtectorException.MISSING
            }

            cause is UserNotAuthenticatedException -> {
                KeyProtectorException.LOCKED
            }

            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && cause is AndroidKeyStoreException -> {
                classifyKeystore(cause)
            }

            else -> {
                null
            }
        }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun classifyKeystore(error: AndroidKeyStoreException): Int =
        when {
            error.numericErrorCode == AndroidKeyStoreException.ERROR_KEY_DOES_NOT_EXIST -> {
                KeyProtectorException.MISSING
            }

            error.requiresUserAuthentication() ||
                error.numericErrorCode == AndroidKeyStoreException.ERROR_USER_AUTHENTICATION_REQUIRED ||
                error.numericErrorCode == AndroidKeyStoreException.ERROR_KEYSTORE_UNINITIALIZED -> {
                KeyProtectorException.LOCKED
            }

            else -> {
                KeyProtectorException.UNAVAILABLE
            }
        }

    companion object {
        /** The product namespace (the app's one state directory). */
        const val PRODUCT_ALIAS_PREFIX = "noli-mesh-wrap."
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val KEY_BITS = 256
        private const val IV_LENGTH = 12
        private const val TAG_BITS = 128
        private const val TAG_BYTES = TAG_BITS / 8
    }
}
