package codes.noli.mobile.voice

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import java.util.Locale

/**
 * The phone's languages for `modules/noli-voice/index.ts` `VoiceSupport`.
 *
 * Android 13+ (API 33): the on-device recognizer's `checkRecognitionSupport`
 * says which languages are installed on the phone and which have a language
 * pack the user can install in system settings (the app never downloads
 * one); the default recognizer's says which it recognizes online. Android 12
 * has the on-device recognizer but no such check: the phone's language is
 * listed as `unknown` and a session finds out. Older phones have only the
 * default recognizer, listed for the phone's language.
 */
object VoiceSupport {
    private const val CHECK_TIMEOUT_MS = 5_000L

    private class Lists(
        val installed: Set<String> = emptySet(),
        val installable: Set<String> = emptySet(),
        val online: Set<String> = emptySet(),
    )

    /** Calls [done] once, on the main thread. Must be called on the main thread. */
    fun describe(
        context: Context,
        done: (Map<String, Any>) -> Unit,
    ) {
        val system = Locale.getDefault().toLanguageTag()
        val network = SpeechRecognizer.isRecognitionAvailable(context)
        val onDevice = RecognizerFactory.onDeviceRecognitionAvailable(context)
        val fallback = {
            val entry =
                when {
                    onDevice -> language(system, "unknown", network)
                    network -> language(system, "none", true)
                    else -> null
                }
            done(result(system, listOfNotNull(entry)))
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || (!onDevice && !network)) {
            fallback()
            return
        }
        check(context, onDevice, network) { lists ->
            if (lists == null) {
                fallback()
                return@check
            }
            val tags = (lists.installed + lists.installable + lists.online).sortedBy { displayName(it) }
            val languages =
                tags.map { tag ->
                    val state =
                        when (tag) {
                            in lists.installed -> "installed"
                            in lists.installable -> "not_installed"
                            else -> "none"
                        }
                    language(tag, state, tag in lists.online)
                }
            done(result(system, languages))
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun check(
        context: Context,
        onDevice: Boolean,
        network: Boolean,
        done: (Lists?) -> Unit,
    ) {
        val main = Handler(Looper.getMainLooper())
        var pending = (if (onDevice) 1 else 0) + (if (network) 1 else 0)
        var installed = emptySet<String>()
        var installable = emptySet<String>()
        var online = emptySet<String>()
        var failed = false
        var answered = false
        val recognizers = mutableListOf<SpeechRecognizer>()

        fun settle() {
            if (answered) return
            answered = true
            recognizers.forEach { it.destroy() }
            done(if (failed && installed.isEmpty() && online.isEmpty()) null else Lists(installed, installable, online))
        }

        fun ask(
            recognizer: SpeechRecognizer,
            offline: Boolean,
            take: (RecognitionSupport) -> Unit,
        ) {
            recognizers += recognizer
            recognizer.checkRecognitionSupport(
                VoiceIntent.build(Locale.getDefault().toLanguageTag(), offline),
                context.mainExecutor,
                object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        take(support)
                        if (--pending == 0) settle()
                    }

                    override fun onError(error: Int) {
                        failed = true
                        if (--pending == 0) settle()
                    }
                },
            )
        }
        if (onDevice) {
            ask(SpeechRecognizer.createOnDeviceSpeechRecognizer(context), offline = true) { support ->
                installed = support.installedOnDeviceLanguages.toSet()
                installable =
                    (support.supportedOnDeviceLanguages + support.pendingOnDeviceLanguages).toSet() - installed
            }
        }
        if (network) {
            ask(SpeechRecognizer.createSpeechRecognizer(context), offline = false) { support ->
                online = support.onlineLanguages.toSet()
            }
        }
        main.postDelayed({ settle() }, CHECK_TIMEOUT_MS)
    }

    private fun displayName(tag: String): String = Locale.forLanguageTag(tag).getDisplayName(Locale.getDefault())

    private fun language(
        tag: String,
        onDevice: String,
        network: Boolean,
    ): Map<String, Any> = mapOf("tag" to tag, "name" to displayName(tag), "onDevice" to onDevice, "network" to network)

    private fun result(
        system: String,
        languages: List<Map<String, Any>>,
    ): Map<String, Any> =
        mapOf(
            "available" to languages.isNotEmpty(),
            "systemLanguage" to system,
            "languages" to languages,
        )
}
