package expo.modules.nolivoicetranscription

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Turns a finished recording into the 16 kHz mono PCM a paired machine transcribes. Android has
 * no on-device recognizer here: Google's ML Kit speech engine is not carried.
 */
class NoliVoiceTranscriptionModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NoliVoiceTranscription")

    AsyncFunction("decodeRecording").Coroutine { uri: String ->
      val context = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        require(android.net.Uri.parse(uri).scheme == "file") { "Expected a local recording." }
        withRecordedPcm(context, uri) { pcm -> pcm.readBytes() }
      }
    }
  }
}
