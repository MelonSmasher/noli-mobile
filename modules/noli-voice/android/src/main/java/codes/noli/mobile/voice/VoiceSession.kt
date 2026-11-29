package codes.noli.mobile.voice

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.SpeechRecognizer
import android.util.Log

/** What a session reports, on the main thread. */
interface VoiceEvents {
    fun onTranscript(
        text: String,
        final: Boolean,
    )

    fun onLevel(level: Double)

    fun onEnd(
        reason: String,
        code: String?,
        message: String?,
    )
}

/** How `start` resolves: once the recognizer is ready, or with the first failure. */
interface VoiceStartCallback {
    fun ready()

    fun failed(
        code: String,
        message: String,
    )
}

/**
 * One dictation on the main thread: a [SpeechRecognizer] from
 * [RecognizerFactory] listening in segments. The recognizer ends a segment
 * on a pause; until the user stops, the next segment starts at once and the
 * transcript is every finished segment plus the current one. A call, another
 * app taking the microphone or a removed input device ends it.
 */
@Suppress("TooManyFunctions")
class VoiceSession(
    val id: Int,
    private val context: Context,
    private val language: String,
    val onDevice: Boolean,
    private val factory: RecognizerFactory,
    private val events: VoiceEvents,
) {
    private val main = Handler(Looper.getMainLooper())
    private val audio = context.getSystemService(AudioManager::class.java)
    private var recognizer: SpeechRecognizer? = null
    private var starting: VoiceStartCallback? = null
    private var committed = ""
    private var latest = ""
    private var ending: String? = null
    private var finished = false
    private var lastLevel = 0L
    private val limit = Runnable { finish("limit") }
    private val finalTimeout = Runnable { complete(final = false) }
    private val startTimeout = Runnable { failStart("recognizer", "The speech recognizer did not start.") }
    private var modeListener: AudioManager.OnModeChangedListener? = null
    private val devices =
        object : AudioDeviceCallback() {
            override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) {
                if (removed.any { it.isSource && it.type != AudioDeviceInfo.TYPE_BUILTIN_MIC }) finish("route")
            }
        }

    /** The intent each segment uses (the instrumentation tests read it). */
    val intent = VoiceIntent.build(language, onDevice)

    /** Creates the recognizer and starts the first segment; [callback] hears when it is ready. */
    fun start(
        maxMs: Long,
        callback: VoiceStartCallback,
    ) {
        val created = factory.create(context, onDevice)
        recognizer = created
        starting = callback
        created.setRecognitionListener(listener)
        created.startListening(intent)
        main.postDelayed(startTimeout, START_TIMEOUT_MS)
        main.postDelayed(limit, maxMs)
        observeSystem()
    }

    /**
     * Ends the audio; the recognizer's final result, if it comes, then the
     * end. A later reason other than `stopped` (the app leaving the
     * foreground, a call) replaces `stopped` while the final result is
     * awaited, so the end reports it and never counts as the user's stop.
     */
    fun finish(reason: String) {
        when {
            finished -> {
                Unit
            }

            ending != null -> {
                if (ending == "stopped" && reason != "stopped") ending = reason
            }

            starting != null -> {
                failStart("recognizer", "Dictation ended before the microphone opened.")
            }

            else -> {
                ending = reason
                main.removeCallbacks(limit)
                recognizer?.stopListening()
                main.postDelayed(finalTimeout, FINAL_TIMEOUT_MS)
            }
        }
    }

    /** Ends at once; nothing more is delivered but the end. */
    fun cancel() {
        if (finished) return
        if (starting != null) {
            failStart("recognizer", "Dictation was cancelled.")
            return
        }
        ending = "cancelled"
        recognizer?.cancel()
        complete(final = false)
    }

    private val listener =
        object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                val callback = starting ?: return
                starting = null
                main.removeCallbacks(startTimeout)
                callback.ready()
            }

            override fun onBeginningOfSpeech() = Unit

            override fun onRmsChanged(rmsdB: Float) {
                val now = SystemClock.uptimeMillis()
                if (finished || now - lastLevel < LEVEL_INTERVAL_MS) return
                lastLevel = now
                events.onLevel(((rmsdB - RMS_FLOOR) / RMS_RANGE).toDouble().coerceIn(0.0, 1.0))
            }

            override fun onBufferReceived(buffer: ByteArray?) = Unit

            override fun onEndOfSpeech() = Unit

            override fun onError(error: Int) = handleError(error)

            override fun onResults(results: Bundle?) = handleResults(results, final = true)

            override fun onPartialResults(partialResults: Bundle?) = handleResults(partialResults, final = false)

            override fun onEvent(
                eventType: Int,
                params: Bundle?,
            ) = Unit
        }

    private fun handleResults(
        results: Bundle?,
        final: Boolean,
    ) {
        if (finished) return
        val segment = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
        latest = join(committed, segment)
        when {
            !final -> {
                events.onTranscript(latest, false)
            }

            ending != null -> {
                complete(final = true)
            }

            else -> {
                // A pause ended this segment while the user still dictates.
                committed = latest
                events.onTranscript(latest, false)
                recognizer?.startListening(intent)
            }
        }
    }

    private fun handleError(error: Int) {
        if (finished) return
        if (starting != null) {
            val (code, message) = describe(error)
            failStart(code, message)
            return
        }
        when {
            ending != null -> {
                complete(final = false)
            }

            error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> {
                // Silence: keep listening.
                committed = latest
                recognizer?.startListening(intent)
            }

            error == SpeechRecognizer.ERROR_AUDIO -> {
                ending = "interrupted"
                complete(final = false)
            }

            else -> {
                val (code, message) = describe(error)
                Log.w(TAG, "recognition error $error")
                ending = "error"
                complete(final = false, code = code, message = message)
            }
        }
    }

    private fun failStart(
        code: String,
        message: String,
    ) {
        val callback = starting ?: return
        starting = null
        finished = true
        teardown()
        callback.failed(code, message)
    }

    /**
     * `final` only for the recognizer's own final result: a timeout or an
     * error leaves the partials already delivered as they are and marks
     * nothing final (JavaScript never auto-sends without one). Then the end.
     */
    private fun complete(
        final: Boolean,
        code: String? = null,
        message: String? = null,
    ) {
        if (finished) return
        finished = true
        val reason = ending ?: "stopped"
        if (final) events.onTranscript(latest, true)
        teardown()
        events.onEnd(reason, code, message)
    }

    private fun teardown() {
        main.removeCallbacks(limit)
        main.removeCallbacks(finalTimeout)
        main.removeCallbacks(startTimeout)
        recognizer?.destroy()
        recognizer = null
        audio?.unregisterAudioDeviceCallback(devices)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            modeListener?.let { audio?.removeOnModeChangedListener(it) }
        }
        modeListener = null
    }

    /** A call (ringing or in progress) or a communication app taking the audio ends dictation. */
    private fun observeSystem() {
        val manager = audio ?: return
        manager.registerAudioDeviceCallback(devices, main)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val listener =
                AudioManager.OnModeChangedListener { mode ->
                    if (mode != AudioManager.MODE_NORMAL) main.post { finish("interrupted") }
                }
            manager.addOnModeChangedListener(context.mainExecutor, listener)
            modeListener = listener
        }
    }

    companion object {
        private const val TAG = "NoliVoice"
        private const val FINAL_TIMEOUT_MS = 4_000L
        private const val START_TIMEOUT_MS = 8_000L
        private const val LEVEL_INTERVAL_MS = 100L

        /** `onRmsChanged` reports about −2 dB in silence to 10 dB loud speech. */
        private const val RMS_FLOOR = -2f
        private const val RMS_RANGE = 12f

        fun join(
            committed: String,
            segment: String,
        ): String =
            when {
                committed.isEmpty() -> segment
                segment.isEmpty() -> committed
                else -> "$committed $segment"
            }

        /** A recognizer error as `VoiceErrorCode` and plain words. */
        fun describe(error: Int): Pair<String, String> =
            when (error) {
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
                SpeechRecognizer.ERROR_SERVER, SpeechRecognizer.ERROR_SERVER_DISCONNECTED,
                -> {
                    "network" to "The speech service could not be reached."
                }

                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> {
                    "permission" to "Microphone access is not granted."
                }

                SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> {
                    "busy" to "The speech recognizer is busy."
                }

                SpeechRecognizer.ERROR_AUDIO -> {
                    "audio" to "The microphone could not be opened."
                }

                SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> {
                    "language_unsupported" to
                        "The language is not supported."
                }

                SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> {
                    "on_device_unavailable" to "The language's offline speech pack is not installed."
                }

                else -> {
                    "recognizer" to "Speech recognition failed (error $error)."
                }
            }
    }
}
