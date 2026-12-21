package codes.noli.mobile.storage

import android.content.Context
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.NotDirectoryException
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.security.KeyStore

/**
 * The one-time wipe of what Noli Mobile 0.1.x left (section 6.1 of .noli-port/PORT-PLAN.md):
 * 0.2.0 migrates nothing. It deletes the contents of `files`, `no_backup`, `cache` and
 * `databases` and every preferences file, then the app's Keystore aliases, then writes a marker
 * so it never runs again. Same rules as iOS's `LegacyWipe.swift`:
 *
 * - It runs inside the storage gate, before anything of 0.2 has written and before the first
 *   `noli_mesh_open`.
 * - It is restartable: every step tolerates what is already gone, and the marker is written only
 *   after both steps succeed.
 * - A marker that exists but cannot be read is an error, never "absent".
 * - It spares its own marker. (Android shares arrive as intents, so there is no share queue.)
 */
class LegacyWipe(
    private val layout: Layout,
    private val preferences: PreferencesWiping,
    private val keystore: KeystoreWiping,
) {
    enum class Outcome(
        val wire: String,
    ) {
        /** The wipe ran now. */
        WIPED("wiped"),

        /** The marker was there: an earlier launch finished the wipe. */
        ALREADY_DONE("already-done"),
    }

    /** The directories the wipe empties. */
    data class Layout(
        val files: File,
        val noBackup: File,
        val cache: File,
        val databases: File,
    ) {
        /** The backup-excluded directory the marker lives in (and, from M1b, the database). */
        val storageDirectory: File get() = File(noBackup, STORAGE_DIRECTORY)

        val marker: File get() = File(storageDirectory, MARKER)

        companion object {
            fun of(context: Context): Layout =
                Layout(
                    files = context.filesDir,
                    noBackup = context.noBackupFilesDir,
                    cache = context.cacheDir,
                    // getDatabasePath creates nothing; its parent is the databases directory.
                    databases = context.getDatabasePath("noli").parentFile ?: File(context.dataDir, "databases"),
                )
        }
    }

    /** Called before each deletion. Tests, and debug builds' interruption hook, stop the wipe there. */
    var beforeDelete: (String) -> Unit = {}

    fun run(): Outcome {
        if (isDone()) return Outcome.ALREADY_DONE
        wipeFiles()
        wipePreferences()
        keystore.deleteAll(beforeDelete)
        writeMarker()
        return Outcome.WIPED
    }

    /** Whether the marker is there. Missing reads as false; any other failure throws. */
    fun isDone(): Boolean {
        // Something that is not a directory where the storage directory goes: no marker can be
        // under it.
        val storage = layout.storageDirectory.toPath()
        if (Files.exists(storage, LinkOption.NOFOLLOW_LINKS) && !Files.isDirectory(storage, LinkOption.NOFOLLOW_LINKS)) {
            return false
        }
        return try {
            Files.newInputStream(layout.marker.toPath()).close()
            true
        } catch (error: NoSuchFileException) {
            false
        } catch (error: IOException) {
            throw MarkerUnreadable(error)
        }
    }

    private fun wipeFiles() {
        clear(layout.files)
        clear(layout.noBackup) { it.name == STORAGE_DIRECTORY && it.isDirectory }
        clear(layout.storageDirectory) { it.name == MARKER }
        clear(layout.cache)
        clear(layout.databases)
    }

    /** Through `Context.deleteSharedPreferences`, which also drops the in-memory copy. */
    private fun wipePreferences() {
        for (name in preferences.names()) {
            beforeDelete("preferences:$name")
            if (!preferences.delete(name)) throw IOException("could not delete the preferences file $name")
        }
    }

    /** Deletes everything in [directory] except what [keep] names. A missing directory is fine. */
    private fun clear(
        directory: File,
        keep: (File) -> Boolean = { false },
    ) {
        val children =
            try {
                Files.newDirectoryStream(directory.toPath()).use { stream -> stream.map { it.toFile() } }
            } catch (error: NoSuchFileException) {
                return
            } catch (error: NotDirectoryException) {
                return
            }
        for (child in children) {
            if (keep(child)) continue
            beforeDelete(child.name)
            try {
                deleteTree(child.toPath())
            } catch (error: IOException) {
                // The directory, not the child: a child's name can be a user's file name.
                throw IOException("could not delete everything in ${directory.name}", error)
            }
        }
    }

    /** Deletes [path] and, for a directory, what it holds. Never follows a symbolic link. */
    private fun deleteTree(path: Path) {
        if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) {
            try {
                Files.newDirectoryStream(path).use { stream -> stream.forEach(::deleteTree) }
            } catch (error: NoSuchFileException) {
                return
            }
        }
        Files.deleteIfExists(path)
    }

    private fun writeMarker() {
        val directory = layout.storageDirectory
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("could not create $STORAGE_DIRECTORY")
        val part = File(directory, "$MARKER.part")
        part.writeText("Noli 0.2 removed what Noli Mobile 0.1.x left.\n")
        Files.move(part.toPath(), layout.marker.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    class MarkerUnreadable(
        cause: Throwable,
    ) : IOException("the wipe's marker could not be read", cause)

    companion object {
        const val STORAGE_DIRECTORY = "noli-storage"
        const val MARKER = "legacy-wipe"

        fun of(context: Context): LegacyWipe =
            LegacyWipe(Layout.of(context), ContextPreferences(context), AndroidKeystore())
    }
}

/** The app's preferences files. */
interface PreferencesWiping {
    fun names(): List<String>

    /** True when the file is gone afterwards (also when it was never there). */
    fun delete(name: String): Boolean
}

class ContextPreferences(
    private val context: Context,
) : PreferencesWiping {
    /**
     * Every preferences file, also one an interrupted write left only as its `.xml.bak`, which
     * Android would restore. A directory that cannot be listed throws; only a missing one is empty.
     */
    override fun names(): List<String> =
        try {
            Files.newDirectoryStream(File(context.dataDir, "shared_prefs").toPath()).use { stream ->
                stream.mapNotNull { preferencesName(it.fileName.toString()) }.distinct()
            }
        } catch (error: NoSuchFileException) {
            emptyList()
        }

    override fun delete(name: String): Boolean = context.deleteSharedPreferences(name)
}

/** The preferences name a file in `shared_prefs` belongs to: `name.xml` or its backup `name.xml.bak`. */
internal fun preferencesName(file: String): String? =
    when {
        file.endsWith(".xml") -> file.removeSuffix(".xml")
        file.endsWith(".xml.bak") -> file.removeSuffix(".xml.bak")
        else -> null
    }.takeUnless { it.isNullOrEmpty() }

/** Deletes every Keystore alias the app owns. */
interface KeystoreWiping {
    fun deleteAll(beforeDelete: (String) -> Unit)
}

/**
 * The app's Android Keystore: every alias, among them 0.1.x's vault slots
 * (`noli-vault.cache-v1.*`), its Mesh wrapping keys (`noli-mesh-wrap.*`) and expo-secure-store's
 * keys. Uninstalling removes them, so only an upgrade finds any.
 */
class AndroidKeystore : KeystoreWiping {
    override fun deleteAll(beforeDelete: (String) -> Unit) {
        val keystore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        for (alias in keystore.aliases().toList()) {
            beforeDelete("keystore:$alias")
            if (keystore.containsAlias(alias)) keystore.deleteEntry(alias)
        }
    }
}
