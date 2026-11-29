package codes.noli.mobile.framemeter

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Development and preview builds only: counts the frames the
 * main thread's Choreographer delivers, independent of React and Reanimated.
 * A frame the main thread was too busy to start shows up as a gap of more
 * than one refresh interval.
 */
private class FrameCounter : Choreographer.FrameCallback {
    private var running = false
    private var frames = 0
    private var missed = 0
    private var longestGapNs = 0L
    private var lastNs = 0L
    private var startedMs = 0L

    fun start() {
        frames = 0
        missed = 0
        longestGapNs = 0
        lastNs = 0
        startedMs = SystemClock.uptimeMillis()
        if (!running) {
            running = true
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!running) return
        if (lastNs > 0) {
            val gap = frameTimeNanos - lastNs
            longestGapNs = max(longestGapNs, gap)
            missed += max(0, (gap / FRAME_NS).roundToInt() - 1)
        }
        lastNs = frameTimeNanos
        frames += 1
        Choreographer.getInstance().postFrameCallback(this)
    }

    fun sample(): Map<String, Double> {
        val now = SystemClock.uptimeMillis()
        val result =
            mapOf(
                "frames" to frames.toDouble(),
                "missed" to missed.toDouble(),
                "longestGapMs" to longestGapNs / NS_PER_MS,
                "seconds" to (now - startedMs) / MS_PER_S,
            )
        frames = 0
        missed = 0
        longestGapNs = 0
        startedMs = now
        return result
    }

    fun stop() {
        running = false
        Choreographer.getInstance().removeFrameCallback(this)
    }

    companion object {
        const val NS_PER_MS = 1_000_000.0
        const val MS_PER_S = 1000.0
        const val FRAME_NS = 1_000_000_000.0 / 60.0
    }
}

class NoliFrameMeterModule : Module() {
    private val counter = FrameCounter()
    private val main = Handler(Looper.getMainLooper())

    override fun definition() =
        ModuleDefinition {
            Name("NoliFrameMeter")

            Function("start") { main.post { counter.start() } }

            AsyncFunction("sample") { counter.sample() }.runOnQueue(Queues.MAIN)

            Function("stop") { main.post { counter.stop() } }

            OnDestroy { main.post { counter.stop() } }
        }
}
