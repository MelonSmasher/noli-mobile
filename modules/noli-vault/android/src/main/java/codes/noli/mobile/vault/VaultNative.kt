package codes.noli.mobile.vault

/**
 * JNI bindings to the keying extension (`common/noli_vault_sqlite.h`) through
 * libnoli_vault_jni.so. Strings cross as NUL-terminated UTF-8 bytes.
 */
internal object VaultNative {
    const val OK = 0
    const val LOCKED = 1
    const val UNAVAILABLE = 2
    const val NOT_A_DATABASE = 3
    const val NO_CIPHER = 4
    const val ERROR = 5
    const val DB_KEY_LENGTH = 32

    init {
        // The extension binds expo-sqlite's SQLCipher by dlopen: load it first.
        System.loadLibrary("expo-sqlite")
        System.loadLibrary("noli_vault_jni")
    }

    @JvmStatic external fun install(): Int

    @JvmStatic external fun setTarget(path: ByteArray): Int

    @JvmStatic external fun setKey(key: ByteArray): Int

    @JvmStatic external fun clearKey(reason: Int)

    @JvmStatic external fun probe(): Int

    /** Tests only: runs [sql] on [path] (keyed or refused when it is the target). Returns the SQLite code. */
    @JvmStatic external fun testExec(
        path: ByteArray,
        sql: ByteArray,
    ): Int

    /** Tests only: 1 when [path] (not the target) reads as plain SQLite, 0 not a database, -1 failed. */
    @JvmStatic external fun testSchemaReadable(path: ByteArray): Int

    fun cString(value: String): ByteArray = value.toByteArray(Charsets.UTF_8) + 0
}
