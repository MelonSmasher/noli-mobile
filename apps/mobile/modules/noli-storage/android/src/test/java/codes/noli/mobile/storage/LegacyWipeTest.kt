package codes.noli.mobile.storage

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files

/** The 0.1.x wipe (section 6.1 of .noli-port/PORT-PLAN.md) on temporary directories. */
class LegacyWipeTest {
    private lateinit var root: File
    private lateinit var layout: LegacyWipe.Layout

    @Before
    fun setUp() {
        root = Files.createTempDirectory("legacy-wipe").toFile()
        layout =
            LegacyWipe.Layout(
                files = File(root, "files").apply { mkdirs() },
                noBackup = File(root, "no_backup").apply { mkdirs() },
                cache = File(root, "cache").apply { mkdirs() },
                databases = File(root, "databases").apply { mkdirs() },
            )
    }

    @After
    fun tearDown() {
        File(layout.storageDirectory, LegacyWipe.MARKER).setReadable(true)
        root.deleteRecursively()
    }

    private fun write(
        base: File,
        relative: String,
    ) {
        File(base, relative).apply { parentFile?.mkdirs() }.writeText("0.1.x")
    }

    private fun children(directory: File): List<String> = directory.list()?.sorted().orEmpty()

    /** What 0.1.2 left: its cache store and inbox in `files`, Mesh state and vault keys in `no_backup`. */
    private fun seedLegacyState() {
        write(layout.files, "noli-storage/noli-cache.db")
        write(layout.files, "noli-storage/attachments/a1")
        write(layout.files, "noli-share-inbox/s1/manifest.json")
        write(layout.files, "radio.json")
        write(layout.noBackup, "noli-mesh/state.json")
        write(layout.noBackup, "noli-vault/cache-keys")
        write(layout.cache, "http-cache/journal")
        write(layout.databases, "RKStorage")
    }

    private fun assertNothingLeft() {
        assertEquals(emptyList<String>(), children(layout.files))
        assertEquals(listOf(LegacyWipe.STORAGE_DIRECTORY), children(layout.noBackup))
        assertEquals(listOf(LegacyWipe.MARKER), children(layout.storageDirectory))
        assertEquals(emptyList<String>(), children(layout.cache))
        assertEquals(emptyList<String>(), children(layout.databases))
    }

    @Test
    fun deletesWhatTheOldAppLeftThenItsPreferencesAndKeys() {
        seedLegacyState()
        val preferences = FakePreferences("SecureStore", "codes.noli.mobile.dev_preferences")
        val keystore = FakeKeystore("noli-vault.cache-v1.0", "noli-mesh-wrap.1")

        val outcome = LegacyWipe(layout, preferences, keystore).run()

        assertEquals(LegacyWipe.Outcome.WIPED, outcome)
        assertNothingLeft()
        assertEquals(emptyList<String>(), preferences.names())
        assertEquals(emptyList<String>(), keystore.aliases)
    }

    @Test
    fun runsOnlyOnce() {
        val keystore = FakeKeystore()
        assertEquals(LegacyWipe.Outcome.WIPED, LegacyWipe(layout, FakePreferences(), keystore).run())
        // What 0.2 writes afterwards stays.
        write(layout.noBackup, "noli-storage/noli-client.db")
        write(layout.files, "composer-drafts/d.json")
        keystore.aliases += "noli-vault.cache-v2.0"

        assertEquals(LegacyWipe.Outcome.ALREADY_DONE, LegacyWipe(layout, FakePreferences(), keystore).run())

        assertTrue(File(layout.noBackup, "noli-storage/noli-client.db").isFile)
        assertTrue(File(layout.files, "composer-drafts/d.json").isFile)
        assertEquals(listOf("noli-vault.cache-v2.0"), keystore.aliases)
    }

    @Test
    fun aWipeStoppedPartwayFinishesOnTheNextRun() {
        seedLegacyState()
        val keystore = FakeKeystore("noli-mesh-wrap.1")
        val first = LegacyWipe(layout, FakePreferences("SecureStore"), keystore)
        var deletions = 0
        first.beforeDelete = {
            deletions += 1
            if (deletions > 2) throw Interrupted()
        }
        try {
            first.run()
            fail("the wipe should have stopped")
        } catch (expected: Interrupted) {
            // As if the process were killed here.
        }
        assertFalse(first.isDone())
        assertTrue(children(layout.noBackup).size > 1)

        val preferences = FakePreferences("SecureStore")
        assertEquals(LegacyWipe.Outcome.WIPED, LegacyWipe(layout, preferences, keystore).run())
        assertNothingLeft()
        assertEquals(emptyList<String>(), keystore.aliases)
    }

    @Test
    fun aWipeStoppedAmongTheKeysFinishesOnTheNextRun() {
        seedLegacyState()
        val keystore = FakeKeystore("noli-vault.cache-v1.0", "noli-vault.cache-v1.1", "noli-mesh-wrap.1")
        val first = LegacyWipe(layout, FakePreferences(), keystore)
        var keys = 0
        first.beforeDelete = { name ->
            if (name.startsWith("keystore:")) {
                keys += 1
                if (keys > 1) throw Interrupted()
            }
        }
        try {
            first.run()
            fail("the wipe should have stopped")
        } catch (expected: Interrupted) {
            // As if the process were killed here.
        }
        assertEquals(2, keystore.aliases.size)
        assertFalse(first.isDone())

        assertEquals(LegacyWipe.Outcome.WIPED, LegacyWipe(layout, FakePreferences(), keystore).run())
        assertEquals(emptyList<String>(), keystore.aliases)
    }

    @Test
    fun aMarkerThatCannotBeReadKeepsTheWipeFromRunning() {
        val marker = File(layout.storageDirectory, LegacyWipe.MARKER)
        marker.parentFile?.mkdirs()
        marker.writeText("x")
        // A file the process cannot open stands in for any read failure other than "absent".
        assertTrue(marker.setReadable(false, false))
        if (marker.canRead()) return // running as root: permissions do not apply
        write(layout.files, "radio.json")
        val keystore = FakeKeystore("noli-mesh-wrap.1")

        try {
            LegacyWipe(layout, FakePreferences("SecureStore"), keystore).run()
            fail("an unreadable marker must not read as absent")
        } catch (expected: LegacyWipe.MarkerUnreadable) {
            // The gate stays closed.
        }
        assertTrue(File(layout.files, "radio.json").isFile)
        assertEquals(listOf("noli-mesh-wrap.1"), keystore.aliases)
    }

    @Test
    fun aFileWhereTheStorageDirectoryGoesIsReplaced() {
        write(layout.noBackup, LegacyWipe.STORAGE_DIRECTORY)

        assertEquals(LegacyWipe.Outcome.WIPED, LegacyWipe(layout, FakePreferences(), FakeKeystore()).run())

        assertTrue(layout.storageDirectory.isDirectory)
        assertTrue(LegacyWipe(layout, FakePreferences(), FakeKeystore()).isDone())
    }

    @Test
    fun neverFollowsASymbolicLinkOutOfTheAppsDirectories() {
        val outside = File(root, "outside").apply { mkdirs() }
        write(outside, "keep.txt")
        Files.createSymbolicLink(File(layout.files, "link").toPath(), outside.toPath())

        LegacyWipe(layout, FakePreferences(), FakeKeystore()).run()

        assertFalse(File(layout.files, "link").exists())
        assertTrue(File(outside, "keep.txt").isFile)
    }

    @Test
    fun aPreferencesFileThatWillNotGoStopsTheWipe() {
        val preferences = FakePreferences("SecureStore").apply { stuck = true }
        try {
            LegacyWipe(layout, preferences, FakeKeystore()).run()
            fail("the wipe should have failed")
        } catch (expected: IOException) {
            // Reported to the gate, which retries.
        }
        assertFalse(LegacyWipe(layout, preferences, FakeKeystore()).isDone())
    }

    @Test
    fun aPreferencesFileLeftOnlyAsItsBackupIsStillFound() {
        assertEquals("SecureStore", preferencesName("SecureStore.xml"))
        assertEquals("SecureStore", preferencesName("SecureStore.xml.bak"))
        assertEquals(null, preferencesName("SecureStore.xml.tmp"))
        assertEquals(null, preferencesName(".xml"))
    }

    private class Interrupted : RuntimeException()

    private class FakePreferences(
        vararg names: String,
    ) : PreferencesWiping {
        private val files = names.toMutableList()
        var stuck = false

        override fun names(): List<String> = files.toList()

        override fun delete(name: String): Boolean {
            if (stuck) return false
            files.remove(name)
            return true
        }
    }

    private class FakeKeystore(
        vararg aliases: String,
    ) : KeystoreWiping {
        val aliases = aliases.toMutableList()

        override fun deleteAll(beforeDelete: (String) -> Unit) {
            for (alias in aliases.toList()) {
                beforeDelete("keystore:$alias")
                aliases.remove(alias)
            }
        }
    }
}
