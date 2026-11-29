package codes.noli.mobile.terminal

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Rendering measurements of one terminal, newest last (`native.ts` `stats`). */
internal class TerminalStats {
    private val frameMs = ArrayDeque<Double>()
    private val inputToPaintMs = ArrayDeque<Double>()
    private var frames = 0L
    private var inputAt = 0L
    private var inputGeneration = -1L

    @Synchronized
    fun inputSent(generation: Long) {
        // The first unpainted key counts, as the user felt it.
        if (inputGeneration < 0) {
            inputAt = System.nanoTime()
            inputGeneration = generation
        }
    }

    @Synchronized
    fun frameDrawn(
        generation: Long,
        drawNanos: Long,
    ) {
        frames++
        push(frameMs, drawNanos / NANOS_PER_MS)
        if (inputGeneration >= 0 && generation > inputGeneration) {
            push(inputToPaintMs, (System.nanoTime() - inputAt) / NANOS_PER_MS)
            inputGeneration = -1
        }
    }

    @Synchronized
    fun snapshot(): Map<String, Any> =
        mapOf("inputToPaintMs" to inputToPaintMs.toList(), "frameMs" to frameMs.toList(), "frames" to frames)

    private fun push(
        ring: ArrayDeque<Double>,
        value: Double,
    ) {
        if (ring.size == RING) ring.removeFirst()
        ring.addLast(value)
    }

    private companion object {
        const val RING = 240
        const val NANOS_PER_MS = 1_000_000.0
    }
}

/**
 * One terminal: a core handle, freed once. Every native call holds the
 * session's lock, so a view drawing on the UI thread never races
 * `destroy` on the JavaScript thread.
 */
internal class TerminalSession(
    private var core: Long,
) {
    val stats = TerminalStats()

    /** Runs `block` on the live core, or returns `fallback` once destroyed. */
    fun <T> use(
        fallback: T,
        block: (Long) -> T,
    ): T =
        synchronized(this) {
            if (core == 0L) fallback else block(core)
        }

    fun close() =
        synchronized(this) {
            if (core != 0L) TerminalNative.destroy(core)
            core = 0L
        }
}

/** The process's terminals by handle; JavaScript and views refer to them by number. */
internal object TerminalRegistry {
    private val sessions = ConcurrentHashMap<Int, TerminalSession>()
    private val next = AtomicInteger(1)

    fun create(
        cols: Int,
        rows: Int,
        scrollback: Int,
    ): Int {
        val core = TerminalNative.create(cols, rows, scrollback)
        if (core == 0L) return 0
        val handle = next.getAndIncrement()
        sessions[handle] = TerminalSession(core)
        return handle
    }

    fun session(handle: Int): TerminalSession? = sessions[handle]

    fun destroy(handle: Int) {
        sessions.remove(handle)?.close()
    }
}
