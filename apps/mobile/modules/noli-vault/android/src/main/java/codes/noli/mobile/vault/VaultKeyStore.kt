package codes.noli.mobile.vault

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.security.keystore.UserNotAuthenticatedException
import androidx.annotation.RequiresApi
import java.io.File
import java.io.IOException
import java.security.UnrecoverableKeyException
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import android.security.KeyStoreException as AndroidKeyStoreException

/** Why the cache keys could not be read or made. */
class VaultKeyException(
    val locked: Boolean,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

/**
 * Where the cache keys live: 64 random bytes, the database key (SQLCipher,
 * first 32) and the attachment-file key (AES-GCM, last 32). They pass through
 * here only on the vault's thread and never leave native code.
 */
interface VaultKeyStore {
    /** The stored keys, or null when there are none (or they no longer open). */
    fun load(): ByteArray?

    /** Replaces any stored keys with new random ones and returns them. */
    fun create(): ByteArray

    fun delete()
}

/**
 * The keys sealed with a non-exportable Android Keystore AES-256-GCM key
 * (StrongBox when the device has it, no user-authentication requirement) in
 * the file [wrapped], which lives under `noBackupFilesDir` (never backed up or
 * transferred). Uninstalling removes the Keystore keys, so a restored or
 * copied file without them reads as no keys. Layout: 1-byte slot ‖ 12-byte
 * IV ‖ ciphertext ‖ tag, with [AAD] and the slot as additional data.
 *
 * Two Keystore slots (`<alias>.0`, `<alias>.1`) make [create] atomic: the new
 * keys are sealed under the slot not in use and the file is renamed into
 * place before the old slot's key is deleted, so a failure keeps the
 * previous keys.
 *
 * The keys are software key material wrapped by a hardware-backed key, not
 * keys inside the TEE or StrongBox.
 */
class KeystoreVaultKeyStore(
    private val wrapped: File,
    private val alias: String = PRODUCT_ALIAS,
) : VaultKeyStore {
    override fun load(): ByteArray? =
        keystoreCall {
            val sealed = if (wrapped.isFile) wrapped.readBytes() else return@keystoreCall null
            if (sealed.size != 1 + IV_LENGTH + KEYS_LENGTH + TAG_BYTES) return@keystoreCall null
            val slot = sealed[0].toInt()
            if (slot != 0 && slot != 1) return@keystoreCall null
            val key = keystore().getKey(slotAlias(slot), null) as SecretKey? ?: return@keystoreCall null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, sealed, 1, IV_LENGTH))
            cipher.updateAAD(AAD + sealed[0])
            try {
                cipher.doFinal(sealed, 1 + IV_LENGTH, sealed.size - 1 - IV_LENGTH)
            } catch (ignored: AEADBadTagException) {
                // Sealed under another key (a restored file): no keys.
                null
            }
        }

    override fun create(): ByteArray =
        keystoreCall {
            val current = if (wrapped.isFile) wrapped.readBytes().firstOrNull()?.toInt() else null
            val slot = if (current == 0) 1 else 0
            val key = generate(slotAlias(slot))
            val keys = ByteArray(KEYS_LENGTH).also { SecureRandom().nextBytes(it) }
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            cipher.updateAAD(AAD + slot.toByte())
            val iv = cipher.iv
            check(iv.size == IV_LENGTH) { "unexpected GCM IV length" }
            val sealed = byteArrayOf(slot.toByte()) + iv + cipher.doFinal(keys)
            wrapped.parentFile?.mkdirs()
            val part = File(wrapped.path + ".part")
            part.writeBytes(sealed)
            if (!part.renameTo(wrapped)) throw IOException("could not store the cache keys")
            // The new keys are in place; the old slot's key protects nothing now.
            val keystore = keystore()
            val old = slotAlias(1 - slot)
            if (keystore.containsAlias(old)) keystore.deleteEntry(old)
            keys
        } ?: throw VaultKeyException(locked = false, "the new key was invalidated")

    /**
     * The Keystore first: if it can't be reached, nothing is deleted. Then the
     * slot not in use, the one in use and the wrapped file, so a failure part
     * way leaves either working keys or none.
     */
    override fun delete() {
        keystoreCall {
            val keystore = keystore()
            val current = if (wrapped.isFile) wrapped.readBytes().firstOrNull()?.toInt() else null
            for (slot in if (current == 0) listOf(1, 0) else listOf(0, 1)) {
                try {
                    if (keystore.containsAlias(slotAlias(slot))) keystore.deleteEntry(slotAlias(slot))
                } catch (
                    @Suppress("TooGenericExceptionCaught") error: Exception,
                ) {
                    // A slot already gone is deleted; anything else stops here, before the file.
                    if (classify(error) != MISSING) throw error
                }
            }
            if (wrapped.exists() && !wrapped.delete()) throw IOException("could not delete the cache keys")
        }
    }

    /** The Keystore alias of [slot] (0 or 1). */
    internal fun slotAlias(slot: Int): String = "$alias.$slot"

    private fun keystore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    private fun generate(alias: String): SecretKey {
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

    /** Maps Keystore failures onto locked / unavailable; a lost key reads as no keys. */
    @Suppress("TooGenericExceptionCaught") // Every failure must become a vault result.
    private inline fun <T> keystoreCall(call: () -> T): T? =
        try {
            call()
        } catch (error: VaultKeyException) {
            throw error
        } catch (error: Exception) {
            when (classify(error)) {
                MISSING -> null
                LOCKED -> throw VaultKeyException(locked = true, error.javaClass.simpleName, error)
                else -> throw VaultKeyException(locked = false, error.javaClass.simpleName, error)
            }
        }

    private fun classify(error: Throwable): Int = classifyKeystoreFailure(error)

    companion object {
        // 0.2's database has its own alias: 0.1.x's `noli-vault.cache-v1` is never reused (the
        // 0.1.x wipe deletes it first).
        const val PRODUCT_ALIAS = "noli-vault.cache-v2"
        const val KEYS_LENGTH = 64
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val KEY_BITS = 256
        private const val IV_LENGTH = 12
        private const val TAG_BITS = 128
        private const val TAG_BYTES = TAG_BITS / 8
        private val AAD = "noli-vault.cache-v2".toByteArray(Charsets.US_ASCII)
        internal const val MISSING = 0
        internal const val LOCKED = 1
        internal const val UNAVAILABLE = 2
    }
}

/**
 * Why a Keystore call failed: the key is gone (MISSING, so new keys replace it and what it
 * protected), or it cannot be used now (LOCKED, UNAVAILABLE: nothing is erased and the storage gate
 * tries again). The most specific reason in the chain wins. `KeyStore.getKey` wraps every Keystore
 * failure but a missing key (which it returns as null) in an UnrecoverableKeyException, so from
 * API 33 its Keystore code decides, and the wrapper alone is never proof the key is gone.
 */
internal fun classifyKeystoreFailure(error: Throwable): Int {
    val chain = generateSequence(error) { it.cause }.toList()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        chain.firstNotNullOfOrNull { it as? AndroidKeyStoreException }?.let { return classifyKeystoreCode(it) }
    }
    return when {
        chain.any { it is UserNotAuthenticatedException } -> KeystoreVaultKeyStore.LOCKED
        chain.any { it is KeyPermanentlyInvalidatedException } -> KeystoreVaultKeyStore.MISSING
        else -> KeystoreVaultKeyStore.UNAVAILABLE
    }
}

/**
 * Whether a key that failed to load will not load again (issue #76), so a reset erases only what is
 * already unreadable: the Keystore refusing the key (`getKey`'s UnrecoverableKeyException) with no
 * transient or authentication code. Anything else, unknown failures and file errors included, may
 * pass, and a reset is refused.
 */
internal fun keyNeverLoads(error: Throwable): Boolean {
    val chain = generateSequence(error) { it.cause }.toList()
    if (chain.none { it is UnrecoverableKeyException } || chain.any { it is IOException }) return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        chain.firstNotNullOfOrNull { it as? AndroidKeyStoreException }?.let {
            return !it.isTransientFailure && !it.requiresUserAuthentication()
        }
    }
    return true
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun classifyKeystoreCode(error: AndroidKeyStoreException): Int =
    classifyKeystoreCode(error.numericErrorCode, error.isTransientFailure, error.requiresUserAuthentication())

/** [classifyKeystoreFailure] for a Keystore code (API 33+), apart so tests can give it any code. */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal fun classifyKeystoreCode(
    code: Int,
    transient: Boolean,
    requiresUserAuthentication: Boolean,
): Int =
    when {
        requiresUserAuthentication ||
            code == AndroidKeyStoreException.ERROR_USER_AUTHENTICATION_REQUIRED ||
            code == AndroidKeyStoreException.ERROR_KEYSTORE_UNINITIALIZED -> KeystoreVaultKeyStore.LOCKED

        transient -> KeystoreVaultKeyStore.UNAVAILABLE

        code == AndroidKeyStoreException.ERROR_KEY_DOES_NOT_EXIST ||
            code == AndroidKeyStoreException.ERROR_KEY_CORRUPTED -> KeystoreVaultKeyStore.MISSING

        else -> KeystoreVaultKeyStore.UNAVAILABLE
    }
