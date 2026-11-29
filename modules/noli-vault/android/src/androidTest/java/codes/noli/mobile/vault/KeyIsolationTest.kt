package codes.noli.mobile.vault

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.Base64
import java.util.UUID

/** Looks for key material (raw, hex, base64; whole and per half) in values bound for JavaScript. */
class KeyScanner(
    private val keys: List<ByteArray>,
) {
    private val parts = keys.flatMap { listOf(it, it.copyOfRange(0, 32), it.copyOfRange(32, 64)) }
    private val needles =
        parts.flatMap { part ->
            val hex = part.joinToString("") { "%02x".format(it) }
            listOf(hex, hex.uppercase(), Base64.getEncoder().encodeToString(part))
        }

    fun leaks(values: List<Any?>): List<String> =
        values.flatMap { value ->
            text(value).flatMap { text -> needles.filter { text.contains(it) } } +
                bytes(value).flatMap { data -> parts.filter { data.contains(it) }.map { "raw bytes" } }
        }

    private fun text(value: Any?): List<String> =
        when (value) {
            null -> emptyList()
            is String -> listOf(value)
            is Map<*, *> -> value.entries.flatMap { text(it.key) + text(it.value) }
            is List<*> -> value.flatMap(::text)
            is ByteArray -> listOf(String(value, Charsets.ISO_8859_1))
            else -> listOf(value.toString())
        }

    private fun bytes(value: Any?): List<ByteArray> =
        when (value) {
            is ByteArray -> listOf(value)
            is Map<*, *> -> value.values.flatMap(::bytes)
            is List<*> -> value.flatMap(::bytes)
            else -> emptyList()
        }
}

/**
 * Key isolation: everything the module can hand to JavaScript
 * (prepare results, sealed-file contents, exception codes and messages)
 * across ready, locked, failing and discarded paths holds none of the keys.
 */
@RunWith(AndroidJUnit4::class)
class KeyIsolationTest {
    @Test
    fun noKeyMaterialReachesJavaScriptValues() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.cacheDir, "noli-vault-isolation-${UUID.randomUUID()}").apply { mkdirs() }
        val store = MemoryKeyStore()
        val values = mutableListOf<Any?>()

        fun prepare(vault: CacheVault) {
            values.add(NoliVaultModule.encode(vault.prepare(directory, "noli-cache.db", "attachments")))
        }

        @Suppress("TooGenericExceptionCaught")
        fun capture(call: () -> Any?) {
            try {
                values.add(call())
            } catch (error: Exception) {
                val coded = NoliVaultModule.exception(error, "1.bin")
                values.add(listOf(coded.code, coded.message, coded.toString()))
            }
        }

        try {
            val vault = CacheVault(store)
            prepare(vault)
            val content = "attachment body".toByteArray()
            capture { vault.sealedWrite("1.bin", content, append = false) }
            capture { vault.sealedWrite("1.bin", content, append = true) }
            capture { vault.sealedRead("1.bin") }
            capture { vault.sealedRead("missing.bin") }

            val cold = CacheVault(store)
            store.locked = true
            prepare(cold)
            capture { cold.sealedRead("1.bin") }
            store.locked = false
            store.failing = true
            prepare(cold)
            store.failing = false
            store.stored = null
            prepare(cold)
            capture { cold.sealedRead("1.bin") }

            assertTrue(store.issued.size >= 2)
            val scanner = KeyScanner(store.issued)
            assertEquals("key material reached a JavaScript value", emptyList<String>(), scanner.leaks(values))

            // Negative controls: a key put into a value on purpose is found.
            val hex = store.issued[0].copyOfRange(0, 32).joinToString("") { "%02x".format(it) }
            assertTrue(scanner.leaks(values + listOf(mapOf("state" to "ready", "debug" to hex))).isNotEmpty())
            assertTrue(scanner.leaks(values + listOf(store.issued[0].copyOfRange(32, 64))).isNotEmpty())
        } finally {
            VaultNative.clearKey(VaultNative.LOCKED)
            directory.deleteRecursively()
        }
    }
}
