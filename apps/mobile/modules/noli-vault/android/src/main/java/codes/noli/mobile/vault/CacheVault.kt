package codes.noli.mobile.vault

import android.content.Context
import java.io.File
import java.io.IOException

/**
 * The phone's cache keys and what they protect: the SQLCipher
 * database the data layer opens through expo-sqlite, and the sealed
 * attachment files beside it. The keys stay here; JavaScript only learns
 * whether the cache is ready, locked or unavailable, and whether an
 * unreadable cache was discarded. Same rules as iOS's `CacheVault.swift`:
 *
 * - Keys without their database (a first run) are never reused.
 * - A database without its keys (restored or transferred without the
 *   Keystore key, which uninstalling removes), or one the keys do not open,
 *   is erased with its attachment files and the cache starts empty under new
 *   keys: never partly reused, never a crash loop.
 * - A locked or failing Keystore fails closed: nothing is erased, no
 *   connection to the database opens, sealed files are neither read nor written.
 */
class CacheVault(
    private val keyStore: VaultKeyStore,
    /** The device's API level, for [keyNeverLoads]; tests pick one. */
    private val sdk: Int = android.os.Build.VERSION.SDK_INT,
) {
    enum class Discard(
        val wire: String,
    ) {
        KEY_MISSING("key_missing"),
        UNDECRYPTABLE("undecryptable"),
    }

    sealed class Outcome {
        data class Ready(
            val discarded: Discard?,
        ) : Outcome()

        object Locked : Outcome()

        object Unavailable : Outcome()
    }

    class InvalidPath(
        value: String,
    ) : Exception("'$value' is not a cache file name or directory")

    /**
     * A reset was refused: the key still loads (or, from API 33, may load later), so the cache may
     * be readable.
     */
    class KeyLoads : Exception("the cache key still loads, or may")

    class NotReady : Exception("the cache is locked or unavailable")

    private val lock = Any()
    private var fileKey: ByteArray? = null
    private var database: File? = null
    private var attachments: File? = null

    /**
     * Prepares the cache under [directory]: the database file [name] and the
     * attachment directory [folder]. Throws only [InvalidPath]; any other
     * failure leaves the cache closed ([Outcome.Unavailable]); its cause
     * stays native.
     */
    @Suppress("TooGenericExceptionCaught", "SwallowedException")
    fun prepare(
        directory: File,
        name: String,
        folder: String,
    ): Outcome =
        synchronized(lock) {
            try {
                prepareLocked(directory, name, folder)
            } catch (error: InvalidPath) {
                refuse(Outcome.Unavailable)
                throw error
            } catch (error: Exception) {
                refuse(Outcome.Unavailable)
            }
        }

    fun sealedWrite(
        name: String,
        bytes: ByteArray,
        append: Boolean,
    ) {
        val (file, key) = sealedTarget(name)
        try {
            SealedFile.write(file, bytes, append, key)
        } finally {
            key.fill(0)
        }
    }

    fun sealedRead(name: String): ByteArray {
        val (file, key) = sealedTarget(name)
        try {
            return SealedFile.read(file, key)
        } finally {
            key.fill(0)
        }
    }

    /** Seals the whole of [source] into the attachment file [name], published only once complete. */
    fun sealedWriteFile(
        name: String,
        source: File,
    ) {
        val (file, key) = sealedTarget(name)
        try {
            SealedFile.sealFile(source, file, key)
        } finally {
            key.fill(0)
        }
    }

    /** Decrypts the attachment file [name] into [output], one record at a time. */
    fun sealedRestore(
        name: String,
        output: File,
    ) {
        val (file, key) = sealedTarget(name)
        try {
            SealedFile.restore(file, output, key)
        } finally {
            key.fill(0)
        }
    }

    /**
     * Removes the pending-discard note once the app has shown its notice: until then each `ready`
     * reports it again, so a failed open or a kill before the notice can't lose it. False when the
     * note is still there.
     */
    fun acknowledgeDiscard(
        directory: File,
        name: String,
    ): Boolean =
        synchronized(lock) {
            if (!isPlainName(name) || !directory.isAbsolute) throw InvalidPath("$directory, $name")
            val note = pendingDiscardFile(File(directory, name))
            File(note.path + ".part").delete()
            note.delete() || !note.exists()
        }

    /**
     * Erases the cache because the user asked to, after it stayed closed on
     * its key. Only below API 33, and only while the key fails to load (not
     * locked): otherwise the cache may still be readable and this throws
     * [KeyLoads] with nothing erased. Then the keys (a failing Keystore erases
     * nothing and throws), the database and the attachment files, and the
     * pending-discard note. Nothing else is touched.
     */
    fun reset(
        directory: File,
        name: String,
        folder: String,
    ) {
        synchronized(lock) {
            if (!isPlainName(name) || !isPlainName(folder) || !directory.isAbsolute) {
                throw InvalidPath("$directory, $name, $folder")
            }
            // From API 33 a key that fails to load may load later, and prepare already replaces a
            // missing one: no reset is offered there, and a direct call erases nothing.
            if (sdk >= android.os.Build.VERSION_CODES.TIRAMISU || keyLoads()) throw KeyLoads()
            refuse(Outcome.Unavailable)
            keyStore.delete()
            erase(File(directory, name), File(directory, folder))
            pendingDiscardFile(File(directory, name)).delete()
            File(pendingDiscardFile(File(directory, name)).path + ".part").delete()
        }
    }

    /**
     * Whether the stored key loads, or may later: a reset would erase what is readable. No stored
     * key (a reset that failed part way) protects nothing readable, so a reset may finish.
     */
    private fun keyLoads(): Boolean =
        try {
            val keys = keyStore.load()
            keys?.fill(0)
            keys != null
        } catch (error: VaultKeyException) {
            error.locked || !keyNeverLoads(error, sdk)
        }

    @Suppress("ThrowsCount") // Invalid arguments, a missing SQLCipher and a directory failure differ.
    private fun prepareLocked(
        directory: File,
        name: String,
        folder: String,
    ): Outcome {
        if (!isPlainName(name) || !isPlainName(folder) || !directory.isAbsolute) {
            throw InvalidPath("$directory, $name, $folder")
        }
        // SQLCipher missing: `prepare` turns the failure into `Unavailable`.
        if (VaultNative.install() != VaultNative.OK) throw IOException("SQLCipher is not available")
        val databaseFile = File(directory, name)
        val attachmentsDir = File(directory, folder)
        if (!attachmentsDir.isDirectory && !attachmentsDir.mkdirs()) throw IOException("cannot create $folder")
        if (VaultNative.setTarget(VaultNative.cString(databaseFile.absolutePath)) != VaultNative.OK) {
            throw InvalidPath(databaseFile.path)
        }
        // Already open in this process (a JavaScript reload): a note not yet acknowledged still counts.
        if (fileKey != null && database == databaseFile) return Outcome.Ready(pendingDiscard(databaseFile))
        fileKey?.fill(0)
        fileKey = null
        return try {
            val (selected, discard) = selectKeys(databaseFile, attachmentsDir)
            var keys = selected
            try {
                val reopened = open(keys, databaseFile, attachmentsDir)
                if (reopened != null) keys = reopened
                fileKey = keys.copyOfRange(VaultNative.DB_KEY_LENGTH, KeystoreVaultKeyStore.KEYS_LENGTH)
                database = databaseFile
                attachments = attachmentsDir
                // A discard noted before its erase is reported at each ready until acknowledged.
                val pending = pendingDiscard(databaseFile)
                Outcome.Ready(if (reopened != null) Discard.UNDECRYPTABLE else discard ?: pending)
            } finally {
                keys.fill(0)
                selected.fill(0)
            }
        } catch (error: VaultKeyException) {
            refuse(if (error.locked) Outcome.Locked else Outcome.Unavailable)
        }
    }

    /**
     * The stored keys when they come with their database; otherwise new keys,
     * with whatever the old ones protected erased (new keys first: a locked
     * Keystore erases nothing). Keys without a database are a first run, so
     * nothing is reported for them.
     */
    private fun selectKeys(
        database: File,
        attachments: File,
    ): Pair<ByteArray, Discard?> {
        val hasDatabase = databaseFiles(database).any { it.exists() }
        val hasFiles = attachments.listFiles()?.isNotEmpty() == true
        val stored = keyStore.load()
        if (stored != null && hasDatabase) return stored to null
        stored?.fill(0)
        val keys = keyStore.create()
        if (stored == null && (hasDatabase || hasFiles)) notePendingDiscard(Discard.KEY_MISSING, database)
        if (hasDatabase || hasFiles) erase(database, attachments)
        val lost = stored == null && (hasDatabase || hasFiles)
        return keys to if (lost) Discard.KEY_MISSING else null
    }

    /**
     * Holds the database key and opens the database once. A database [keys]
     * do not open is replaced: new keys are created and stored first, then
     * the database and attachments are erased and the new keys returned; any
     * other failure
     * (SQLCipher missing, SQLite failed) throws.
     */
    private fun open(
        keys: ByteArray,
        database: File,
        attachments: File,
    ): ByteArray? =
        when (probe(keys)) {
            VaultNative.OK -> {
                null
            }

            VaultNative.NOT_A_DATABASE -> {
                // New keys stored first: a locked or failing keystore throws
                // here with nothing erased.
                val fresh = keyStore.create()
                notePendingDiscard(Discard.UNDECRYPTABLE, database)
                erase(database, attachments)
                if (probe(fresh) != VaultNative.OK) {
                    fresh.fill(0)
                    throw IOException("a new cache did not open")
                }
                fresh
            }

            else -> {
                throw IOException("the cache did not open")
            }
        }

    /** Holds the database key in the SQLite extension and opens the database once. */
    private fun probe(keys: ByteArray): Int {
        val databaseKey = keys.copyOfRange(0, VaultNative.DB_KEY_LENGTH)
        try {
            if (VaultNative.setKey(databaseKey) != VaultNative.OK) return VaultNative.ERROR
        } finally {
            databaseKey.fill(0)
        }
        return VaultNative.probe()
    }

    private fun refuse(outcome: Outcome): Outcome {
        VaultNative.clearKey(if (outcome == Outcome.Locked) VaultNative.LOCKED else VaultNative.UNAVAILABLE)
        fileKey?.fill(0)
        fileKey = null
        database = null
        attachments = null
        return outcome
    }

    private fun sealedTarget(name: String): Pair<File, ByteArray> {
        if (!isPlainName(name)) throw InvalidPath(name)
        return synchronized(lock) {
            val key = fileKey
            val folder = attachments
            if (key == null || folder == null) throw NotReady()
            File(folder, name) to key.copyOf()
        }
    }

    companion object {
        /** The app's vault: wrapped keys under `noBackupFilesDir`, never backed up or transferred. */
        @Volatile private var product: CacheVault? = null

        fun product(context: Context): CacheVault =
            product ?: synchronized(this) {
                product ?: CacheVault(
                    KeystoreVaultKeyStore(File(context.applicationContext.noBackupFilesDir, "noli-vault/cache-v2-keys")),
                ).also { product = it }
            }

        /**
         * Noted before an erase that is reported, and reported by every ready until the app
         * acknowledges its notice ([acknowledgeDiscard]): a failure after the erase, or a kill
         * before the notice shows, would otherwise lose why the database was replaced. A failed
         * note loses only that.
         */
        fun notePendingDiscard(
            discard: Discard,
            database: File,
        ) {
            // Written whole, then renamed into place: a kill mid-write leaves no partial marker.
            val target = pendingDiscardFile(database)
            val part = File(target.path + ".part")
            runCatching {
                part.writeText(discard.wire)
                check(part.renameTo(target))
            }.onFailure { part.delete() }
        }

        fun pendingDiscard(database: File): Discard? {
            val wire = runCatching { pendingDiscardFile(database).readText() }.getOrNull() ?: return null
            return Discard.entries.firstOrNull { it.wire == wire }
        }

        fun pendingDiscardFile(database: File) = File(database.path + ".discarded")

        fun databaseFiles(database: File): List<File> =
            listOf("", "-wal", "-shm", "-journal").map { File(database.path + it) }

        /** Removes the database and every attachment file: unreadable without their key. */
        fun erase(
            database: File,
            attachments: File,
        ) {
            for (file in databaseFiles(database)) {
                if (file.exists() && !file.delete()) throw IOException("cannot delete ${file.name}")
            }
            attachments.listFiles()?.forEach { file ->
                if (!file.deleteRecursively()) throw IOException("cannot delete ${file.name}")
            }
        }

        /** A file name inside one directory: letters, digits, `.`, `-` and `_`, not `.` or `..`. */
        fun isPlainName(name: String): Boolean =
            name.isNotEmpty() && name.length <= MAX_NAME && name != "." && name != ".." &&
                name.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '.' || it == '-' || it == '_' }

        private const val MAX_NAME = 128
    }
}
