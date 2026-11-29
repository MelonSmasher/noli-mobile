package codes.noli.mobile.runtime

/**
 * JNI bindings to Mesh Core's C ABI (`noli_mesh.h`, mobile_c_abi 1) through
 * libnoli_runtime_jni.so. Every call except [abiVersion] may block: never
 * call them on the UI or JavaScript thread. Strings cross as UTF-8 bytes.
 * Failures throw [NoliMeshException]. libnoli_client_mobile.so (loaded by
 * JNA) resolves its Mesh Core symbols against the libnolimesh.so this loads.
 * One function per C entry point the app uses, so the count is the ABI's.
 */
@Suppress("TooManyFunctions")
internal object NoliMeshNative {
    const val ABI_VERSION = 1
    const val WAIT_FOREVER: Int = -1 // NOLI_MESH_WAIT_FOREVER (0xFFFFFFFF as uint32)

    init {
        // libnolimesh.so has no DT_SONAME; load it first so the shim's
        // DT_NEEDED entry resolves to the already-loaded library.
        System.loadLibrary("nolimesh")
        System.loadLibrary("noli_runtime_jni")
    }

    @JvmStatic external fun abiVersion(): Int

    /** Returns the new handle; the bridge stays referenced until [close] returns. */
    @JvmStatic external fun open(
        stateDir: ByteArray,
        name: ByteArray,
        protector: ProtectorBridge,
    ): Long

    @JvmStatic external fun close(handle: Long)

    @JvmStatic external fun enable(handle: Long)

    @JvmStatic external fun login(handle: Long)

    @JvmStatic external fun disconnect(handle: Long)

    @JvmStatic external fun statusWait(
        handle: Long,
        afterSeq: Long,
        timeoutMs: Int,
    ): NativeStatus

    @JvmStatic external fun setNetwork(
        handle: Long,
        networkJson: ByteArray,
    )

    @JvmStatic external fun suspend(
        handle: Long,
        timeoutMs: Int,
    )

    @JvmStatic external fun resume(handle: Long)

    @JvmStatic external fun discover(handle: Long)

    /** Returns the pairing JSON (UTF-8). */
    @JvmStatic external fun pairStart(
        handle: Long,
        peerId: ByteArray,
    ): ByteArray

    @JvmStatic external fun pairConfirm(
        handle: Long,
        requestId: ByteArray,
    )

    @JvmStatic external fun pairCancel(
        handle: Long,
        requestId: ByteArray,
    )

    /** Removes a paired server's pin and closes its streams; its grant stays on the server. */
    @JvmStatic external fun forget(
        handle: Long,
        instanceId: ByteArray,
    )

    /** Log out and reset; protector callbacks run on this thread during the call. */
    @JvmStatic external fun reset(handle: Long)

    @JvmStatic external fun acknowledgeStateReset(handle: Long)

    /** `noli_mesh_status` read now; returns the status JSON (UTF-8). */
    @JvmStatic external fun status(handle: Long): ByteArray

    /** Deletes [protector]'s platform keys and the state in [stateDir]; no node may have it open. */
    @JvmStatic external fun discardProtectedState(
        stateDir: ByteArray,
        protector: ProtectorBridge,
    )
}

/** One status snapshot: [seq] is an unsigned 64-bit number in a Long. */
internal class NativeStatus(
    val seq: Long,
    jsonBytes: ByteArray,
) {
    val json: String = jsonBytes.toString(Charsets.UTF_8)
}

/** A `NOLI_MESH_E_*` result with the core's static English err text. */
class NoliMeshException(
    val status: Int,
    message: String,
) : Exception(message) {
    /** The rejection code JavaScript sees. */
    val code: String get() = codeName(status)

    companion object {
        const val INVALID_ARGUMENT = -1
        const val HANDLE = -2
        const val BUSY = -3
        const val STATE = -4
        const val UNAVAILABLE = -6

        private val NAMES =
            mapOf(
                -1 to "invalid_argument",
                -2 to "handle",
                -3 to "busy",
                -4 to "state",
                -5 to "not_paired",
                -6 to "unavailable",
                -7 to "unsupported",
                -8 to "storage",
                -9 to "internal",
                -10 to "key_locked",
                -11 to "key_unavailable",
                -12 to "state_unreadable",
                -13 to "reset_incomplete",
                -14 to "denied",
            )

        fun codeName(status: Int): String = NAMES[status] ?: "internal"
    }
}
