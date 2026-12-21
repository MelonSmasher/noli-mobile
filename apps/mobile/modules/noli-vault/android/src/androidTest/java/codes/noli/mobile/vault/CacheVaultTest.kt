package codes.noli.mobile.vault

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.SecureRandom
import java.util.UUID

private const val SQLITE_AUTH = 23
private val CANARY = "noli-canary-${UUID.randomUUID()}"

fun exec(
    file: File,
    sql: String,
): Int = VaultNative.testExec(VaultNative.cString(file.absolutePath), VaultNative.cString(sql))

fun ByteArray.contains(needle: ByteArray): Boolean =
    (0..size - needle.size).any { start -> needle.indices.all { this[start + it] == needle[it] } }

/** A sealed file split into its magic and its length-prefixed records. */
fun sealedRecords(file: ByteArray): Pair<ByteArray, List<ByteArray>> {
    val magic = file.copyOfRange(0, SealedFile.MAGIC.size)
    val records = mutableListOf<ByteArray>()
    var offset = SealedFile.MAGIC.size
    while (offset + Int.SIZE_BYTES <= file.size) {
        val length =
            java.nio.ByteBuffer
                .wrap(file, offset, Int.SIZE_BYTES)
                .int
        val end = minOf(offset + Int.SIZE_BYTES + length, file.size)
        records.add(file.copyOfRange(offset, end))
        offset = end
    }
    return magic to records
}

inline fun <reified T : Throwable> assertThrows(block: () -> Unit) {
    try {
        block()
    } catch (error: Throwable) {
        if (error is T) return
        throw AssertionError("expected ${T::class.simpleName}, got $error", error)
    }
    fail("expected ${T::class.simpleName}")
}

/**
 * The vault against expo-sqlite's real SQLCipher build: the cache and its
 * attachment files are unreadable without the key, a locked or failing
 * Keystore fails closed without erasing anything, and a cache whose key is
 * missing or wrong starts empty instead of crashing or being half reused.
 */
@RunWith(AndroidJUnit4::class)
class CacheVaultTest {
    private lateinit var directory: File
    private lateinit var store: MemoryKeyStore
    private lateinit var vault: CacheVault

    private val database get() = File(directory, "noli-cache.db")
    private val attachments get() = File(directory, "attachments")

    @Before
    fun setUp() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        directory = File(context.cacheDir, "noli-vault-tests-${UUID.randomUUID()}").apply { mkdirs() }
        store = MemoryKeyStore()
        // Issue #76's Android 8–12: a reset is possible there, never from API 33.
        vault = CacheVault(store, sdk = android.os.Build.VERSION_CODES.S_V2)
    }

    @After
    fun tearDown() {
        VaultNative.clearKey(VaultNative.LOCKED)
        directory.deleteRecursively()
    }

    private fun prepare(target: CacheVault = vault) = target.prepare(directory, "noli-cache.db", "attachments")

    private fun seed() {
        assertEquals(CacheVault.Outcome.Ready(null), prepare())
        assertEquals(0, exec(database, "CREATE TABLE t(v TEXT); INSERT INTO t VALUES('$CANARY');"))
        vault.sealedWrite("1.bin", CANARY.toByteArray(), append = false)
    }

    private fun rows() = exec(database, "SELECT v FROM t")

    @Test
    fun databaseAndAttachmentsAreUnreadableWithoutTheKey() {
        seed()
        val bytes = database.readBytes()
        assertFalse("the header is plaintext", bytes.contains("SQLite format 3\u0000".toByteArray()))
        assertFalse("row content is on disk in the clear", bytes.contains(CANARY.toByteArray()))
        assertFalse(File(attachments, "1.bin").readBytes().contains(CANARY.toByteArray()))

        val copy = File(directory, "copy.db")
        database.copyTo(copy)
        assertEquals(0, VaultNative.testSchemaReadable(VaultNative.cString(copy.absolutePath)))
        // Positive control: a plain database reads through the same call.
        val plain = File(directory, "plain.db")
        assertEquals(0, exec(plain, "CREATE TABLE p(v TEXT); INSERT INTO p VALUES('x');"))
        assertEquals(1, VaultNative.testSchemaReadable(VaultNative.cString(plain.absolutePath)))
    }

    @Test
    fun connectionsToTheCacheAreKeyedAndRefusedWithoutTheKey() {
        seed()
        assertEquals(0, rows())
        VaultNative.clearKey(VaultNative.LOCKED)
        assertEquals(SQLITE_AUTH, rows() and 0xff)
    }

    @Test
    fun lockedKeystoreFailsClosedAndErasesNothing() {
        seed()
        val keys = store.stored!!.copyOf()
        val cold = CacheVault(store)
        store.locked = true
        assertEquals(CacheVault.Outcome.Locked, prepare(cold))
        assertEquals(SQLITE_AUTH, rows() and 0xff)
        assertThrows<CacheVault.NotReady> { cold.sealedRead("1.bin") }
        assertThrows<CacheVault.NotReady> { cold.sealedWrite("2.bin", byteArrayOf(1), append = false) }
        assertTrue("a locked keystore erased the cache", database.exists())

        store.locked = false
        assertEquals(CacheVault.Outcome.Ready(null), prepare(cold))
        assertArrayEquals(keys, store.stored)
        assertEquals(0, rows())
        assertArrayEquals(CANARY.toByteArray(), cold.sealedRead("1.bin"))
    }

    @Test
    fun failingKeystoreIsUnavailable() {
        seed()
        val cold = CacheVault(store)
        store.failing = true
        assertEquals(CacheVault.Outcome.Unavailable, prepare(cold))
        assertEquals(SQLITE_AUTH, rows() and 0xff)
        assertTrue(database.exists())
    }

    @Test
    fun resetErasesTheKeysAndTheCacheThenStartsEmpty() {
        seed()
        // Left by an earlier attempt that failed after its erase: the reset settles it.
        CacheVault.notePendingDiscard(CacheVault.Discard.KEY_MISSING, database)
        store.loadFailing = true
        vault.reset(directory, "noli-cache.db", "attachments")
        store.loadFailing = false
        assertEquals("the cache keys were kept", null, store.stored)
        assertTrue(!database.exists())
        assertEquals(0, attachments.listFiles()!!.size)
        // Nothing left to report: a fresh, empty cache under new keys.
        assertEquals(CacheVault.Outcome.Ready(null), prepare(CacheVault(store)))
        assertNotEquals("rows of the old cache survived", 0, rows())
    }

    @Test
    fun resetErasesNothingWhenTheKeysCannotBeRemoved() {
        seed()
        val keys = store.stored
        store.loadFailing = true
        store.deleteFailing = true
        assertThrows<VaultKeyException> { vault.reset(directory, "noli-cache.db", "attachments") }
        assertTrue(keys.contentEquals(store.stored))
        assertTrue(database.exists())
        assertEquals(1, attachments.listFiles()!!.size)
    }

    @Test
    fun resetFinishesWhenAnEarlierOneRemovedTheKeysButNotTheCache() {
        seed()
        store.stored = null
        vault.reset(directory, "noli-cache.db", "attachments")
        assertTrue(!database.exists())
        assertEquals(0, attachments.listFiles()!!.size)
    }

    @Test
    fun resetErasesNothingFromApi33EvenWithTheKeyMissing() {
        seed()
        store.stored = null
        val api33 = CacheVault(store, sdk = android.os.Build.VERSION_CODES.TIRAMISU)
        assertThrows<CacheVault.KeyLoads> { api33.reset(directory, "noli-cache.db", "attachments") }
        assertTrue(database.exists())
        assertEquals(1, attachments.listFiles()!!.size)
    }

    @Test
    fun resetErasesNothingFromApi33() {
        seed()
        val keys = store.stored
        store.loadFailing = true
        val api33 = CacheVault(store, sdk = android.os.Build.VERSION_CODES.TIRAMISU)
        assertThrows<CacheVault.KeyLoads> { api33.reset(directory, "noli-cache.db", "attachments") }
        assertTrue(keys.contentEquals(store.stored))
        assertTrue(database.exists())
        assertEquals(1, attachments.listFiles()!!.size)
    }

    @Test
    fun resetErasesNothingWhenTheKeyMayLoadLater() {
        seed()
        val keys = store.stored
        store.loadFailing = true
        val passing =
            listOf(java.io.IOException("the wrapped keys could not be read"), IllegalStateException("keystore busy"), null)
        for (cause in passing) {
            store.loadCause = cause
            assertThrows<CacheVault.KeyLoads> { vault.reset(directory, "noli-cache.db", "attachments") }
            assertTrue(keys.contentEquals(store.stored))
            assertTrue(database.exists())
            assertEquals(1, attachments.listFiles()!!.size)
        }
    }

    @Test
    fun resetErasesNothingWhileTheKeyLoadsOrIsLocked() {
        seed()
        val keys = store.stored
        for (locked in listOf(false, true)) {
            store.locked = locked
            assertThrows<CacheVault.KeyLoads> { vault.reset(directory, "noli-cache.db", "attachments") }
            store.locked = false
            assertTrue(keys.contentEquals(store.stored))
            assertTrue(database.exists())
            assertEquals(1, attachments.listFiles()!!.size)
        }
    }

    @Test
    fun restoredCacheWithoutItsKeyStartsEmpty() {
        seed()
        val cold = CacheVault(store)
        store.stored = null
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.KEY_MISSING), prepare(cold))
        assertNotEquals("rows of the old cache survived", 0, rows())
        assertEquals(0, attachments.listFiles()!!.size)
    }

    @Test
    fun discardIsReportedAfterTheEraseFailedPartway() {
        seed()
        val cold = CacheVault(store)
        store.stored = null
        // A folder in the attachments that can't be emptied: the database goes, then the erase fails.
        val stuck = File(attachments, "stuck").apply { mkdirs() }
        File(stuck, "x").writeText("x")
        stuck.setWritable(false, false)
        try {
            assertEquals(CacheVault.Outcome.Unavailable, prepare(cold))
        } finally {
            stuck.setWritable(true, true)
        }
        assertTrue("the erase didn't start", !database.exists())
        // The note was written whole and renamed into place.
        assertTrue(File(database.path + ".discarded").exists())
        assertTrue(!File(database.path + ".discarded.part").exists())

        // The next attempt finds new keys and no database: only the note says why it was replaced.
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.KEY_MISSING), prepare(CacheVault(store)))
        // Kept until the app has shown the notice: a launch killed before it reports it again.
        assertTrue(File(database.path + ".discarded").exists())
        // Already open in this process (a JavaScript reload): still reported.
        val open = CacheVault(store)
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.KEY_MISSING), prepare(open))
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.KEY_MISSING), prepare(open))
        assertTrue(vault.acknowledgeDiscard(directory, "noli-cache.db"))
        assertEquals(CacheVault.Outcome.Ready(null), prepare(open))
        assertTrue(!File(database.path + ".discarded").exists())
        assertEquals(CacheVault.Outcome.Ready(null), prepare(CacheVault(store)))
    }

    @Test
    fun aDiscardInThisAttemptOutranksAnEarlierNote() {
        seed()
        CacheVault.notePendingDiscard(CacheVault.Discard.KEY_MISSING, database)
        val cold = CacheVault(store)
        store.stored = ByteArray(64).also { SecureRandom().nextBytes(it) }
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.UNDECRYPTABLE), prepare(cold))
        // The note now says why this attempt replaced the database.
        assertEquals(CacheVault.Discard.UNDECRYPTABLE, CacheVault.pendingDiscard(database))
    }

    @Test
    fun acknowledgingWithNoNoteIsFineAndBadNamesAreRefused() {
        assertTrue(vault.acknowledgeDiscard(directory, "noli-cache.db"))
        assertThrows<CacheVault.InvalidPath> { vault.acknowledgeDiscard(directory, "../noli-cache.db") }
    }

    @Test
    fun aNoteThatCannotBeRenamedIntoPlaceLeavesNoPart() {
        // A non-empty folder where the note goes: the rename fails, and the part is deleted.
        val blocker = File(database.path + ".discarded").apply { mkdirs() }
        File(blocker, "x").writeText("x")
        try {
            CacheVault.notePendingDiscard(CacheVault.Discard.KEY_MISSING, database)
            assertTrue(!File(database.path + ".discarded.part").exists())
        } finally {
            blocker.deleteRecursively()
        }
    }

    @Test
    fun cacheTheKeyDoesNotOpenStartsEmpty() {
        seed()
        val cold = CacheVault(store)
        val other = ByteArray(64).also { SecureRandom().nextBytes(it) }
        store.stored = other.copyOf()
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.UNDECRYPTABLE), prepare(cold))
        assertFalse(other.contentEquals(store.stored))
        assertNotEquals(0, rows())
        assertEquals(0, attachments.listFiles()!!.size)
        // Its note stays until acknowledged, then goes.
        assertEquals(CacheVault.Discard.UNDECRYPTABLE, CacheVault.pendingDiscard(database))
        assertTrue(cold.acknowledgeDiscard(directory, "noli-cache.db"))
        assertEquals(null, CacheVault.pendingDiscard(database))
    }

    /** Keys that load but do not open the database, and no new keys: nothing erased. */
    @Test
    fun undecryptableCacheIsKeptWhenNewKeysCannotBeMade() {
        seed()
        val other = ByteArray(64).also { SecureRandom().nextBytes(it) }
        val attachment = File(attachments, "1.bin")
        val before = database.readBytes()
        for (locked in listOf(true, false)) {
            val cold = CacheVault(store)
            store.stored = other.copyOf()
            store.createFailure = locked
            assertEquals(if (locked) CacheVault.Outcome.Locked else CacheVault.Outcome.Unavailable, prepare(cold))
            assertArrayEquals("the database was erased", before, database.readBytes())
            assertTrue("an attachment was erased", attachment.exists())
            assertArrayEquals(other, store.stored)
        }
        store.createFailure = null
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.UNDECRYPTABLE), prepare(CacheVault(store)))
        assertFalse(attachment.exists())
    }

    @Test
    fun keysWithoutTheirDatabaseAreNeverReused() {
        val old = ByteArray(64).also { SecureRandom().nextBytes(it) }
        store.stored = old.copyOf()
        assertEquals(CacheVault.Outcome.Ready(null), prepare())
        assertFalse(old.contentEquals(store.stored))
    }

    @Test
    fun plaintextCacheFromAnUnprotectedBuildIsDiscarded() {
        assertEquals(VaultNative.OK, VaultNative.install())
        val plain = File(directory, "legacy.db")
        assertEquals(0, exec(plain, "CREATE TABLE t(v TEXT); INSERT INTO t VALUES('$CANARY');"))
        assertTrue(plain.renameTo(database))
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.KEY_MISSING), prepare())
        assertFalse(database.readBytes().contains(CANARY.toByteArray()))
    }

    @Test
    fun sealedFilesAppendAndRejectTampering() {
        seed()
        vault.sealedWrite("2.bin.part", ByteArray(0), append = false)
        vault.sealedWrite("2.bin.part", "one ".toByteArray(), append = true)
        vault.sealedWrite("2.bin.part", "two".toByteArray(), append = true)
        assertArrayEquals("one two".toByteArray(), vault.sealedRead("2.bin.part"))

        val file = File(attachments, "2.bin.part")
        val bytes = file.readBytes()
        bytes[bytes.size - 1] = (bytes[bytes.size - 1].toInt() xor 1).toByte()
        file.writeBytes(bytes)
        assertThrows<SealedFileUnreadable> { vault.sealedRead("2.bin.part") }
    }

    @Test
    fun restoreDecryptsRecordByRecordIntoAFile() {
        seed()
        val chunks = (0 until 5).map { index -> ByteArray(70_000) { index.toByte() } }
        chunks.forEachIndexed { index, chunk -> vault.sealedWrite("big", chunk, append = index > 0) }
        val restored = File(directory, "restored.bin")
        vault.sealedRestore("big", restored)
        assertArrayEquals(chunks.reduce { all, chunk -> all + chunk }, restored.readBytes())

        val file = File(attachments, "big")
        val bytes = file.readBytes()
        bytes[bytes.size - 1] = (bytes[bytes.size - 1].toInt() xor 1).toByte()
        file.writeBytes(bytes)
        assertThrows<SealedFileUnreadable> { vault.sealedRestore("big", restored) }
    }

    @Test
    fun sealsAWholeFileInRecordsAndRestoresIt() {
        seed()
        val source = File(directory, "source.bin")
        val bytes = ByteArray(SealedFile.FILE_RECORD * 2 + 1234) { (it % 251).toByte() }
        source.writeBytes(bytes)
        vault.sealedWriteFile("whole", source)
        assertFalse(File(attachments, "whole.sealing").exists())
        val (_, records) = sealedRecords(File(attachments, "whole").readBytes())
        assertEquals("three data records and the end record", 4, records.size)
        val restored = File(directory, "whole.out")
        vault.sealedRestore("whole", restored)
        assertArrayEquals(bytes, restored.readBytes())

        // A seal that fails leaves the earlier one whole.
        assertThrows<java.io.FileNotFoundException> { vault.sealedWriteFile("whole", File(directory, "missing.bin")) }
        vault.sealedRestore("whole", restored)
        assertArrayEquals(bytes, restored.readBytes())
        assertThrows<java.io.FileNotFoundException> { vault.sealedWriteFile("never", File(directory, "missing.bin")) }
        assertFalse(File(attachments, "never").exists())
        assertFalse(File(attachments, "never.sealing").exists())
    }

    @Test
    fun sealsFilesEndingOnARecordBoundaryAndEmptyFiles() {
        seed()
        for ((name, size) in listOf("exact" to SealedFile.FILE_RECORD, "empty" to 0)) {
            val source = File(directory, "$name.bin")
            val bytes = ByteArray(size) { (it % 13).toByte() }
            source.writeBytes(bytes)
            vault.sealedWriteFile(name, source)
            val restored = File(directory, "$name.out")
            vault.sealedRestore(name, restored)
            assertArrayEquals(name, bytes, restored.readBytes())
        }
    }

    @Test
    fun sealedRecordsCannotBeReordered() {
        seed()
        vault.sealedWrite("r", "aaaa".toByteArray(), append = false)
        vault.sealedWrite("r", "bbbb".toByteArray(), append = true)
        val file = File(attachments, "r")
        val (magic, records) = sealedRecords(file.readBytes())
        assertEquals("two data records and the end record", 3, records.size)
        file.writeBytes(magic + records[1] + records[0] + records[2])
        assertThrows<SealedFileUnreadable> { vault.sealedRead("r") }
    }

    /** Whole records cut from the end, or all but the magic, must not read. */
    @Test
    fun sealedFilesCutAtRecordBoundariesDoNotRead() {
        seed()
        vault.sealedWrite("t", "aaaa".toByteArray(), append = false)
        vault.sealedWrite("t", "bbbb".toByteArray(), append = true)
        val file = File(attachments, "t")
        val (magic, records) = sealedRecords(file.readBytes())
        assertArrayEquals("aaaabbbb".toByteArray(), vault.sealedRead("t"))
        val cuts =
            listOf(
                "without the end record" to magic + records[0] + records[1],
                "without the last data record and the end" to magic + records[0],
                "the end record spliced after the first data record" to magic + records[0] + records[2],
                "only the magic" to magic,
            )
        for ((label, cut) in cuts) {
            file.writeBytes(cut)
            try {
                vault.sealedRead("t")
                fail("read a file $label")
            } catch (expected: SealedFileUnreadable) {
                // The cut is detected.
            }
            try {
                vault.sealedWrite("t", "c".toByteArray(), append = true)
                fail("appended to a file $label")
            } catch (expected: SealedFileUnreadable) {
                // The cut is detected before anything is written.
            }
        }
    }

    @Test
    fun emptySealedFilesReadAsEmpty() {
        seed()
        vault.sealedWrite("e", ByteArray(0), append = false)
        assertArrayEquals(ByteArray(0), vault.sealedRead("e"))
        vault.sealedWrite("e", ByteArray(0), append = true)
        vault.sealedWrite("e", "x".toByteArray(), append = true)
        assertArrayEquals("x".toByteArray(), vault.sealedRead("e"))
    }

    @Test
    fun sealedFilesNeedTheirKey() {
        seed()
        val sealed = File(attachments, "1.bin").readBytes()
        val cold = CacheVault(store)
        store.stored = null
        assertEquals(CacheVault.Outcome.Ready(CacheVault.Discard.KEY_MISSING), prepare(cold))
        File(attachments, "1.bin").writeBytes(sealed)
        assertThrows<SealedFileUnreadable> { cold.sealedRead("1.bin") }
    }

    @Test
    fun sealedFileNamesStayInTheAttachmentDirectory() {
        seed()
        for (name in listOf("../escape", "a/b", "..", ".", "")) {
            assertThrows<CacheVault.InvalidPath> { vault.sealedWrite(name, byteArrayOf(1), append = false) }
        }
        assertThrows<CacheVault.InvalidPath> { vault.prepare(directory, "../x.db", "attachments") }
    }

    @Test
    fun keystoreKeysRoundTripAndAWrongFileReadsAsNoKeys() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val file = File(directory, "keys")
        val alias = "noli-vault.tests.${UUID.randomUUID()}"
        val keystore = KeystoreVaultKeyStore(file, alias)
        try {
            val first = keystore.create()
            // A second create seals under the other slot, then drops the first slot's key.
            val created = keystore.create()
            assertEquals(64, created.size)
            assertFalse(first.contentEquals(created))
            assertArrayEquals(created, keystore.load())
            val aliases =
                java.security.KeyStore
                    .getInstance("AndroidKeyStore")
                    .apply { load(null) }
            assertEquals(1, (0..1).count { aliases.containsAlias(keystore.slotAlias(it)) })
            assertFalse("the wrapped file holds the keys in the clear", file.readBytes().contains(created))
            // A file from another install (sealed under another Keystore key) reads as no keys.
            val other = KeystoreVaultKeyStore(File(directory, "other"), "$alias.other")
            other.create()
            File(directory, "other").copyTo(file, overwrite = true)
            assertNull(keystore.load())
            other.delete()
            keystore.delete()
            assertNull(keystore.load())
        } finally {
            keystore.delete()
        }
        assertTrue(context.noBackupFilesDir.isDirectory)
    }
}
