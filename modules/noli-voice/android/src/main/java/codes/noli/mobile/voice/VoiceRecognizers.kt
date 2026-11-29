package codes.noli.mobile.voice

import android.content.Context
import android.content.Intent
import android.os.Build
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/** A failure before audio flows; [code] is `modules/noli-voice/index.ts` `VoiceErrorCode`. */
class VoiceStartException(
    val code: String,
    message: String,
) : Exception(message)

/**
 * Which recognizer a session gets. An on-device session gets
 * `createOnDeviceSpeechRecognizer` (API 31+) or nothing: it never falls back
 * to the default recognizer, which may send audio to Google. A network
 * session gets the default recognizer. The creators are parameters so the
 * instrumentation tests can see which one is used.
 */
class RecognizerFactory(
    private val onDeviceAvailable: (Context) -> Boolean = ::onDeviceRecognitionAvailable,
    private val createOnDevice: (Context) -> SpeechRecognizer = ::createOnDeviceRecognizer,
    private val recognitionAvailable: (Context) -> Boolean = SpeechRecognizer::isRecognitionAvailable,
    private val createDefault: (Context) -> SpeechRecognizer = SpeechRecognizer::createSpeechRecognizer,
) {
    fun create(
        context: Context,
        onDevice: Boolean,
    ): SpeechRecognizer {
        if (onDevice) {
            if (!onDeviceAvailable(context)) {
                throw VoiceStartException("on_device_unavailable", "This phone has no on-device speech recognizer.")
            }
            return createOnDevice(context)
        }
        if (!recognitionAvailable(
                context,
            )
        ) {
            throw VoiceStartException("no_recognizer", "This phone has no speech recognizer.")
        }
        return createDefault(context)
    }

    companion object {
        fun onDeviceRecognitionAvailable(context: Context): Boolean =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

        fun createOnDeviceRecognizer(context: Context): SpeechRecognizer {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                throw VoiceStartException("on_device_unavailable", "On-device recognition needs Android 12.")
            }
            return SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        }
    }
}

/** The recognition request: free-form dictation in [language] with partial results. */
object VoiceIntent {
    fun build(
        language: String,
        onDevice: Boolean,
    ): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            // The on-device recognizer never uses the network; the flag says the same to the service.
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, onDevice)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
            }
        }
}
