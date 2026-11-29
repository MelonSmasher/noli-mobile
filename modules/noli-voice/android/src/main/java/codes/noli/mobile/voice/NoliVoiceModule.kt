package codes.noli.mobile.voice

import android.Manifest
import android.os.Handler
import android.os.Looper
import expo.modules.interfaces.permissions.PermissionsResponse
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** `start` options (`modules/noli-voice/index.ts` `VoiceStartOptions`). */
class StartOptions : Record {
    @Field val language: String = ""

    @Field val onDevice: Boolean = true

    @Field val maxMs: Long = DEFAULT_MAX_MS

    /** iOS only (the shared audio session); Android's recognizer owns its audio. */
    @Field val keepSessionActive: Boolean = false

    companion object {
        const val DEFAULT_MAX_MS = 120_000L
    }
}

/**
 * `NoliVoice`: Android's SpeechRecognizer for the composer.
 * Nothing is created until JavaScript calls; every recognizer call runs on
 * the main thread, as SpeechRecognizer requires. One recording at a time,
 * process-wide; a JavaScript reload cancels it and the app leaving the
 * foreground stops it.
 */
class NoliVoiceModule : Module() {
    private val main = Handler(Looper.getMainLooper())

    private fun microphone(response: PermissionsResponse?): Map<String, Any> {
        val status =
            when (response?.status) {
                PermissionsStatus.GRANTED -> "granted"
                PermissionsStatus.DENIED -> "denied"
                else -> "undetermined"
            }
        // Android has no separate speech permission: the recognizer service holds its own.
        return mapOf("microphone" to status, "speech" to "granted", "canAskAgain" to (response?.canAskAgain ?: true))
    }

    override fun definition() =
        ModuleDefinition {
            Name("NoliVoice")

            Events("onTranscript", "onLevel", "onEnd")

            OnDestroy { main.post { current?.cancel() } }

            OnActivityEntersBackground { main.post { current?.finish("background") } }

            AsyncFunction("support") { promise: Promise ->
                val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
                main.post { VoiceSupport.describe(context) { promise.resolve(it) } }
            }

            AsyncFunction("permissions") { promise: Promise ->
                val permissions = appContext.permissions ?: throw Exceptions.PermissionsModuleNotFound()
                permissions.getPermissions(
                    { result -> promise.resolve(microphone(result[Manifest.permission.RECORD_AUDIO])) },
                    Manifest.permission.RECORD_AUDIO,
                )
            }

            AsyncFunction("requestPermissions") { promise: Promise ->
                val permissions = appContext.permissions ?: throw Exceptions.PermissionsModuleNotFound()
                permissions.askForPermissions(
                    { result -> promise.resolve(microphone(result[Manifest.permission.RECORD_AUDIO])) },
                    Manifest.permission.RECORD_AUDIO,
                )
            }

            AsyncFunction("start") { options: StartOptions, promise: Promise ->
                val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
                main.post { start(context, options, promise) }
            }

            Function("stop") { session: Int -> main.post { current?.takeIf { it.id == session }?.finish("stopped") } }

            Function("cancel") { session: Int -> main.post { current?.takeIf { it.id == session }?.cancel() } }

            // Android's recognizer owns its audio; nothing to keep.
            Function("setKeepSessionActive") { _: Boolean -> }
        }

    private fun start(
        context: android.content.Context,
        options: StartOptions,
        promise: Promise,
    ) {
        if (current != null) {
            promise.reject("busy", "A dictation is already running.", null)
            return
        }
        if (appContext.permissions?.hasGrantedPermissions(Manifest.permission.RECORD_AUDIO) != true) {
            promise.reject("permission", "Microphone access is not granted.", null)
            return
        }
        val id = ++nextSession
        val session =
            VoiceSession(id, context, options.language, options.onDevice, RecognizerFactory(), events(id))
        current = session
        try {
            session.start(
                options.maxMs,
                object : VoiceStartCallback {
                    override fun ready() = promise.resolve(id)

                    override fun failed(
                        code: String,
                        message: String,
                    ) {
                        if (current === session) current = null
                        promise.reject(code, message, null)
                    }
                },
            )
        } catch (error: VoiceStartException) {
            current = null
            promise.reject(error.code, error.message, null)
        }
    }

    private fun events(id: Int) =
        object : VoiceEvents {
            override fun onTranscript(
                text: String,
                final: Boolean,
            ) = sendEvent("onTranscript", mapOf("session" to id, "text" to text, "final" to final))

            override fun onLevel(level: Double) = sendEvent("onLevel", mapOf("session" to id, "level" to level))

            override fun onEnd(
                reason: String,
                code: String?,
                message: String?,
            ) {
                if (current?.id == id) current = null
                sendEvent("onEnd", mapOf("session" to id, "reason" to reason, "code" to code, "message" to message))
            }
        }

    companion object {
        /** The process's one recording (main thread only). */
        private var current: VoiceSession? = null
        private var nextSession = 0
    }
}
