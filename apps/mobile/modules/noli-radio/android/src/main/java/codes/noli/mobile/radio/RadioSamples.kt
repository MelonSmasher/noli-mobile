package codes.noli.mobile.radio

import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import java.nio.ByteBuffer

/** Tapped PCM for the oscilloscope: the newest samples, their rate and their age. */
class TappedSamples(
    val samples: FloatArray,
    val rate: Int,
    val ageMs: Double,
)

/**
 * The newest mono PCM of the playing stream, copied from ExoPlayer's audio
 * sink by a [TeeAudioProcessor] (the stream being played: never a second
 * connection, never `Visualizer`). Written on the playback thread, read by
 * JavaScript; one lock guards a fixed ring.
 */
@OptIn(UnstableApi::class)
class RadioSamples : TeeAudioProcessor.AudioBufferSink {
    private val lock = Any()
    private val ring = FloatArray(CAPACITY)
    private var written = 0L
    private var rate = 0
    private var channels = 0
    private var encoding = C.ENCODING_INVALID
    private var lastWrite = 0L

    /** Copies PCM only while a trace is on screen. */
    @Volatile
    var enabled = false

    /** Development diagnostics: drop every buffer, as if the tap could not read the stream. */
    @Volatile
    var blocked = false

    /** Called with the encoding when it cannot be read (not 16-bit or float PCM). */
    @Volatile
    var onUnsupported: ((Int) -> Unit)? = null

    fun reset() {
        synchronized(lock) {
            written = 0
            lastWrite = 0
        }
    }

    override fun flush(
        sampleRateHz: Int,
        channelCount: Int,
        encoding: Int,
    ) {
        synchronized(lock) {
            rate = sampleRateHz
            channels = channelCount
            this.encoding = encoding
        }
        if (encoding != C.ENCODING_PCM_16BIT && encoding != C.ENCODING_PCM_FLOAT) {
            onUnsupported?.invoke(encoding)
        }
    }

    override fun handleBuffer(buffer: ByteBuffer) {
        if (!enabled || blocked) return
        synchronized(lock) {
            val count = channels
            val bytes = if (encoding == C.ENCODING_PCM_FLOAT) FLOAT_BYTES else SHORT_BYTES
            if (count <= 0 || (encoding != C.ENCODING_PCM_16BIT && encoding != C.ENCODING_PCM_FLOAT)) return
            val frameBytes = count * bytes
            var position = buffer.position()
            while (position + frameBytes <= buffer.limit()) {
                var sum = 0f
                for (channel in 0 until count) {
                    val offset = position + channel * bytes
                    sum +=
                        if (bytes == FLOAT_BYTES) {
                            buffer.getFloat(offset)
                        } else {
                            buffer.getShort(offset) / SHORT_SCALE
                        }
                }
                ring[(written % CAPACITY).toInt()] = sum / count
                written++
                position += frameBytes
            }
            lastWrite = SystemClock.elapsedRealtime()
        }
    }

    /** The newest [count] samples, or null when nothing was copied for this stream. */
    fun read(count: Int): TappedSamples? =
        synchronized(lock) {
            if (written == 0L || rate <= 0) return@synchronized null
            val available = minOf(count.toLong(), written, CAPACITY.toLong()).toInt()
            val out = FloatArray(available) { index -> ring[((written - available + index) % CAPACITY).toInt()] }
            TappedSamples(out, rate, (SystemClock.elapsedRealtime() - lastWrite).toDouble())
        }

    companion object {
        const val CAPACITY = 8192
        private const val FLOAT_BYTES = 4
        private const val SHORT_BYTES = 2
        private const val SHORT_SCALE = 32768f
    }
}
