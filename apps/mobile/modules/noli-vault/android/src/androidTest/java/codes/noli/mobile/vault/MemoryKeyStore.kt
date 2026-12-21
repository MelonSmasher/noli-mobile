package codes.noli.mobile.vault

import java.security.SecureRandom

/** A key store the tests can lock, empty or swap, recording every key it hands out. */
class MemoryKeyStore : VaultKeyStore {
    var stored: ByteArray? = null
    var locked = false
    var failing = false

    /** Only [load] fails, unavailable: a key that never loads again. */
    var loadFailing = false

    /** What a failing [load] was caused by: by default the Keystore refusing the key (issue #76). */
    var loadCause: Throwable? = java.security.UnrecoverableKeyException("Failed to obtain information about key")

    /** Only [delete] fails, unavailable. */
    var deleteFailing = false

    /** Only [create] fails (load still succeeds): locked when true, unavailable when false. */
    var createFailure: Boolean? = null
    val issued = mutableListOf<ByteArray>()

    override fun load(): ByteArray? {
        check()
        if (loadFailing) throw VaultKeyException(locked = false, "load failed", loadCause)
        return stored?.copyOf()?.also { issued += it.copyOf() }
    }

    override fun create(): ByteArray {
        check()
        createFailure?.let { throw VaultKeyException(locked = it, "create failed") }
        val keys = ByteArray(KeystoreVaultKeyStore.KEYS_LENGTH).also { SecureRandom().nextBytes(it) }
        stored = keys.copyOf()
        issued += keys.copyOf()
        return keys
    }

    override fun delete() {
        check()
        if (deleteFailing) throw VaultKeyException(locked = false, "delete failed")
        stored = null
    }

    private fun check() {
        if (locked) throw VaultKeyException(locked = true, "locked")
        if (failing) throw VaultKeyException(locked = false, "failing")
    }
}
