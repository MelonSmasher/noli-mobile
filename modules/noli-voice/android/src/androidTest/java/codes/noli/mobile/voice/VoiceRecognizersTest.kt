package codes.noli.mobile.voice

import android.Manifest
import android.content.Context
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * An on-device dictation gets Android's on-device
 * recognizer or nothing, never the default recognizer that may send audio to
 * Google; a network dictation is the only one that gets the default.
 */
@RunWith(AndroidJUnit4::class)
class VoiceRecognizersTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val created = mutableListOf<String>()

    /** Records which creator ran; the recognizer itself is real (made on the main thread). */
    private fun factory(onDeviceAvailable: Boolean) =
        RecognizerFactory(
            onDeviceAvailable = { onDeviceAvailable },
            createOnDevice = {
                created += "on-device"
                SpeechRecognizer.createSpeechRecognizer(it)
            },
            recognitionAvailable = { true },
            createDefault = {
                created += "default"
                SpeechRecognizer.createSpeechRecognizer(it)
            },
        )

    private fun <T> onMain(body: () -> T): T {
        var value: Result<T>? = null
        InstrumentationRegistry.getInstrumentation().runOnMainSync { value = runCatching(body) }
        return value!!.getOrThrow()
    }

    @Test
    fun anOnDeviceSessionUsesTheOnDeviceRecognizer() {
        onMain { factory(onDeviceAvailable = true).create(context, onDevice = true).destroy() }
        assertEquals(listOf("on-device"), created)
    }

    @Test
    fun anOnDeviceSessionWithoutAnOnDeviceRecognizerFailsInsteadOfUsingTheNetwork() {
        try {
            onMain { factory(onDeviceAvailable = false).create(context, onDevice = true) }
            fail("an on-device session was given a recognizer")
        } catch (error: VoiceStartException) {
            assertEquals("on_device_unavailable", error.code)
        }
        assertEquals(emptyList<String>(), created)
    }

    @Test
    fun onlyANetworkSessionUsesTheDefaultRecognizer() {
        onMain { factory(onDeviceAvailable = true).create(context, onDevice = false).destroy() }
        assertEquals(listOf("default"), created)
    }

    @Test
    fun theRequestAsksForPartialResultsAndOfflineRecognitionWhenOnDevice() {
        val onDevice = VoiceIntent.build("en-US", onDevice = true)
        assertEquals(RecognizerIntent.ACTION_RECOGNIZE_SPEECH, onDevice.action)
        assertEquals("en-US", onDevice.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
        assertTrue(onDevice.getBooleanExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false))
        assertTrue(onDevice.getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false))
        assertFalse(
            VoiceIntent.build("en-US", onDevice = false).getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true),
        )
    }

    @Test
    fun theSessionsRequestIsOnDeviceForAnOnDeviceSession() {
        val events =
            object : VoiceEvents {
                override fun onTranscript(
                    text: String,
                    final: Boolean,
                ) = Unit

                override fun onLevel(level: Double) = Unit

                override fun onEnd(
                    reason: String,
                    code: String?,
                    message: String?,
                ) = Unit
            }
        val session = VoiceSession(1, context, "en-US", onDevice = true, factory(onDeviceAvailable = true), events)
        assertTrue(session.intent.getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false))
    }

    @Test
    fun recognizerErrorsMapToTheirCodes() {
        assertEquals("on_device_unavailable", VoiceSession.describe(SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE).first)
        assertEquals("network", VoiceSession.describe(SpeechRecognizer.ERROR_NETWORK).first)
        assertEquals("permission", VoiceSession.describe(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS).first)
    }

    @Test
    fun supportListsOnlyWhatThePhoneOffers() {
        var support: Map<String, Any>? = null
        onMain { VoiceSupport.describe(context) { support = it } }
        val deadline = System.currentTimeMillis() + SUPPORT_TIMEOUT_MS
        while (support == null && System.currentTimeMillis() < deadline) Thread.sleep(POLL_MS)
        val result = support ?: return fail("support never answered")

        @Suppress("UNCHECKED_CAST")
        val languages = result["languages"] as List<Map<String, Any>>
        assertEquals(languages.isNotEmpty(), result["available"])
        val onDevice = RecognizerFactory.onDeviceRecognitionAvailable(context)
        // The device's answer, for the run's log (`adb logcat -s NoliVoiceTest`).
        Log.i(
            "NoliVoiceTest",
            "onDeviceAvailable=$onDevice recognitionAvailable=${SpeechRecognizer.isRecognitionAvailable(context)} " +
                "languages=$languages",
        )
        for (language in languages) {
            // A phone without the on-device recognizer never lists a language as on-device.
            if (!onDevice) assertEquals("none", language["onDevice"])
        }
    }

    /**
     * A real on-device session through [VoiceSession] where the device has
     * the on-device recognizer: it opens (or reports why not), and the audio
     * focus this test held meanwhile is logged (`adb logcat -s NoliVoiceTest`),
     * which shows whether the recognizer service takes transient focus (the
     * radio's dictation hold, noli-radio, is for that).
     */
    @Test
    fun anOnDeviceSessionOpensTheOnDeviceRecognizer() {
        assumeTrue(RecognizerFactory.onDeviceRecognitionAvailable(context))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.RECORD_AUDIO)
        val audio = context.getSystemService(AudioManager::class.java)
        val focus = CopyOnWriteArrayList<Int>()
        val request =
            AudioFocusRequest
                .Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setOnAudioFocusChangeListener { focus += it }
                .build()
        assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(request))
        val outcome = CountDownLatch(1)
        var ready = false
        var failure: String? = null
        val events =
            object : VoiceEvents {
                override fun onTranscript(
                    text: String,
                    final: Boolean,
                ) = Unit

                override fun onLevel(level: Double) = Unit

                override fun onEnd(
                    reason: String,
                    code: String?,
                    message: String?,
                ) = Unit
            }
        val session = VoiceSession(2, context, "en-US", onDevice = true, factory = RecognizerFactory(), events = events)
        onMain {
            session.start(
                MAX_MS,
                object : VoiceStartCallback {
                    override fun ready() {
                        ready = true
                        outcome.countDown()
                    }

                    override fun failed(
                        code: String,
                        message: String,
                    ) {
                        failure = "$code: $message"
                        outcome.countDown()
                    }
                },
            )
        }
        val answered = outcome.await(SUPPORT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        // Focus changes arrive on their own; give the service a moment after opening.
        Thread.sleep(FOCUS_SETTLE_MS)
        onMain { session.cancel() }
        audio.abandonAudioFocusRequest(request)
        Log.i("NoliVoiceTest", "onDeviceSession ready=$ready failure=$failure focusChanges=$focus")
        assertTrue("the on-device session neither opened nor failed", answered)
        // Never a network fallback: a failure is the on-device recognizer's own.
        if (!ready) assertTrue(failure != null)
    }

    companion object {
        private const val MAX_MS = 10_000L
        private const val FOCUS_SETTLE_MS = 1_500L
        private const val SUPPORT_TIMEOUT_MS = 10_000L
        private const val POLL_MS = 50L
    }
}
