package codes.noli.mobile.runtime

/**
 * Wraps Mesh Core's data keys with a platform key (`noli_mesh_key_protector`).
 * One protector namespace backs exactly one state directory. Methods run on
 * the thread that called `noli_mesh_open` (or reset/discard), only during
 * that call, and must not call into Mesh Core. Failures throw
 * [KeyProtectorException]; any other exception counts as unavailable.
 * Implementations never log or retain key material.
 */
interface KeyProtector {
    /** Encrypts [dataKey] under the key of [generation], creating that key first if needed. */
    fun wrap(
        generation: String,
        dataKey: ByteArray,
    ): ByteArray

    /** Decrypts [wrapped] with the key of [generation]. */
    fun unwrap(
        generation: String,
        wrapped: ByteArray,
    ): ByteArray

    /** Keys of this namespace other than [except] (all when it is ""). */
    fun count(except: String): Int

    /** Deletes every key of this namespace except [keep] (all when it is ""); returns how many. */
    fun prune(keep: String): Int
}

/** A `NOLI_MESH_KEY_*` result other than OK. */
class KeyProtectorException(
    val result: Int,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause) {
    companion object {
        const val LOCKED = 1
        const val MISSING = 2
        const val UNAVAILABLE = 3
    }
}

/**
 * The object the JNI shim calls. Results are lengths or counts (>= 0), or
 * `-NOLI_MESH_KEY_*`. The shim zeroes [wrap]/[unwrap]'s arrays afterwards;
 * the copies made here are zeroed before returning.
 */
internal class ProtectorBridge(
    private val protector: KeyProtector,
) {
    fun wrap(
        generation: String,
        dataKey: ByteArray,
        out: ByteArray,
    ): Int = transform(out) { protector.wrap(generation, dataKey) }

    fun unwrap(
        generation: String,
        wrapped: ByteArray,
        out: ByteArray,
    ): Int = transform(out) { protector.unwrap(generation, wrapped) }

    fun count(except: String): Long = guarded { protector.count(except).toLong() }

    fun prune(keep: String): Long = guarded { protector.prune(keep).toLong() }

    private inline fun transform(
        out: ByteArray,
        call: () -> ByteArray,
    ): Int =
        guarded {
            val result = call()
            try {
                if (result.size > out.size) {
                    -KeyProtectorException.UNAVAILABLE.toLong()
                } else {
                    result.copyInto(out)
                    result.size.toLong()
                }
            } finally {
                result.fill(0)
            }
        }.toInt()

    // Any failure must reach the core as a result code, never as an exception.
    @Suppress("TooGenericExceptionCaught", "SwallowedException")
    private inline fun guarded(call: () -> Long): Long =
        try {
            call()
        } catch (error: KeyProtectorException) {
            -error.result.toLong()
        } catch (ignored: Exception) {
            -KeyProtectorException.UNAVAILABLE.toLong()
        }
}
