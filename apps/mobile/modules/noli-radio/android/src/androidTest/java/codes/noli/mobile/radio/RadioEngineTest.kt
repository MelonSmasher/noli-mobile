package codes.noli.mobile.radio

import android.content.ComponentName
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import androidx.annotation.OptIn
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/**
 * The engine against real ExoPlayer, audio focus and the media session,
 * playing generated local WAV files (no network): the tap's samples, the
 * session's play/pause/next and metadata, focus loss, forced tap failure.
 */
@OptIn(UnstableApi::class)
@RunWith(AndroidJUnit4::class)
class RadioEngineTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context: Context = instrumentation.targetContext
    private lateinit var stations: List<RadioStation>

    private fun tone(
        name: String,
        frequency: Double,
    ): File {
        val file = File(context.cacheDir, "$name.wav")
        if (file.exists()) return file
        val rate = 44_100
        val frames = rate * 30
        RandomAccessFile(file, "rw").use { out ->
            val header =
                java.nio.ByteBuffer
                    .allocate(44)
                    .order(java.nio.ByteOrder.LITTLE_ENDIAN)
            header.put("RIFF".toByteArray()).putInt(36 + frames * 4).put("WAVE".toByteArray())
            header
                .put("fmt ".toByteArray())
                .putInt(16)
                .putShort(1)
                .putShort(2)
            header
                .putInt(rate)
                .putInt(rate * 4)
                .putShort(4)
                .putShort(16)
            header.put("data".toByteArray()).putInt(frames * 4)
            out.write(header.array())
            val body =
                java.nio.ByteBuffer
                    .allocate(frames * 4)
                    .order(java.nio.ByteOrder.LITTLE_ENDIAN)
            for (frame in 0 until frames) {
                val value = (0.5 * sin(2 * PI * frequency * frame / rate) * Short.MAX_VALUE).toInt().toShort()
                body.putShort(value).putShort(value)
            }
            out.write(body.array())
        }
        return file
    }

    private fun onMain(body: () -> Unit) = instrumentation.runOnMainSync(body)

    private fun waitFor(
        description: String,
        timeoutMs: Long = 15_000,
        condition: () -> Boolean,
    ) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!condition()) {
            if (System.currentTimeMillis() >
                deadline
            ) {
                fail("Timed out waiting for $description; state ${RadioEngine.state}")
            }
            Thread.sleep(50)
        }
    }

    private fun playLive(index: Int = 0) {
        onMain { RadioEngine.play(stations[index], stations, 0.01f) }
        waitFor("live") { RadioEngine.state.status == RadioStatus.LIVE }
    }

    /**
     * Starts a hold the way the app does, before anything else asks for focus:
     * Media3 gives focus up on its playback thread, so this waits for it.
     */
    private fun hold(
        holder: Any,
        watchFocus: Boolean = false,
    ) {
        onMain { RadioEngine.setDictationHold(holder, true, watchFocus = watchFocus) }
        Thread.sleep(HANDOVER_MS)
    }

    private fun controller(): MediaController {
        val token = SessionToken(context, ComponentName(context, RadioService::class.java))
        return MediaController.Builder(context, token).buildAsync().get(10, TimeUnit.SECONDS)
    }

    @Before
    fun setUp() {
        RadioEngine.attach(context)
        RadioEngine.allowFileUris = true
        RadioEngine.samples.enabled = false
        onMain { RadioEngine.setDiagnostics(heartbeat = false, failTap = false) }
        stations =
            listOf(
                RadioStation("a", "Tone A", "file://${tone("tone-a", 440.0).path}", "Tests"),
                RadioStation("b", "Tone B", "file://${tone("tone-b", 660.0).path}", "Tests"),
            )
    }

    @After
    fun tearDown() {
        onMain { RadioEngine.stop() }
        RadioEngine.samples.enabled = false
        RadioEngine.allowFileUris = false
    }

    @Test
    fun tapCopiesThePlayingStreamsSamples() {
        RadioEngine.samples.enabled = true
        playLive()
        waitFor("tapped samples") { RadioEngine.samples.read(512) != null }
        Thread.sleep(300)
        val read = assertNotNullAndGet(RadioEngine.samples.read(512))
        assertEquals(512, read.samples.size)
        assertEquals(44_100, read.rate)
        assertTrue("samples are current while playing (${read.ageMs} ms)", read.ageMs < 750)
        // The tee sits before the player's volume: a 0.5 sine at gain 0.01 is tapped at its own level.
        assertTrue(read.samples.maxOf { abs(it) } > 0.3f)
        assertNull(RadioEngine.state.tapError)
    }

    @Test
    fun tapCopiesNothingWhileNoTraceIsShown() {
        playLive()
        Thread.sleep(500)
        assertNull(RadioEngine.samples.read(512))
    }

    @Test
    fun forcedTapFailureIsReportedWithItsReason() {
        onMain { RadioEngine.setDiagnostics(heartbeat = false, failTap = true) }
        RadioEngine.samples.enabled = true
        playLive()
        assertEquals("The tap was made to fail (development diagnostics).", RadioEngine.state.tapError)
        Thread.sleep(500)
        assertNull(RadioEngine.samples.read(512))
    }

    @Test
    fun mediaSessionShowsTheStationAndDrivesPlayback() {
        playLive()
        val controller = controller()
        try {
            waitFor("session playing") { callOnMain { controller.isPlaying } }
            val commands = callOnMain { controller.availableCommands }
            for (absent in listOf(
                Player.COMMAND_SEEK_TO_DEFAULT_POSITION,
                Player.COMMAND_SEEK_TO_MEDIA_ITEM,
                Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_PREVIOUS,
                Player.COMMAND_SEEK_BACK,
                Player.COMMAND_SEEK_FORWARD,
            )) {
                assertFalse("session advertises seek command $absent", commands.contains(absent))
            }
            assertTrue(commands.contains(Player.COMMAND_SEEK_TO_NEXT))
            assertEquals("Tone A", callOnMain { controller.mediaMetadata.title?.toString() })
            assertEquals("Tests", callOnMain { controller.mediaMetadata.artist?.toString() })

            onMain { RadioEngine.setTrack("Midnight", "Someone") }
            waitFor("track metadata") { callOnMain { controller.mediaMetadata.title?.toString() } == "Midnight" }
            assertEquals(RadioStatus.LIVE, RadioEngine.state.status)

            onMain { controller.pause() }
            waitFor("paused by the session") { RadioEngine.state.status == RadioStatus.PAUSED }
            onMain { controller.play() }
            waitFor("live after session play") { RadioEngine.state.status == RadioStatus.LIVE }

            onMain { controller.seekToNext() }
            waitFor("next station") { RadioEngine.state.station?.id == "b" }
            waitFor("next station live") { RadioEngine.state.status == RadioStatus.LIVE }
            waitFor("next station metadata") { callOnMain { controller.mediaMetadata.title?.toString() } == "Tone B" }
            onMain { controller.seekToNext() }
            waitFor("next wraps to the first station") { RadioEngine.state.station?.id == "a" }

            onMain { controller.stop() }
            waitFor("stopped by the session") { RadioEngine.state.status == RadioStatus.STOPPED }
        } finally {
            onMain { controller.release() }
        }
    }

    @Test
    fun anotherAppTakingAudioFocusPausesTheRadio() {
        playLive()
        val audio = context.getSystemService(AudioManager::class.java)
        val request =
            AudioFocusRequest
                .Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(
                    AudioAttributes
                        .Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build(),
                ).setOnAudioFocusChangeListener { }
                .build()
        assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(request))
        try {
            waitFor("paused by focus loss") { RadioEngine.state.status == RadioStatus.PAUSED }
        } finally {
            audio.abandonAudioFocusRequest(request)
        }
    }

    /**
     * A transient focus request while a hold is set (a Noli player's, or a
     * recorder's that takes focus) does not pause the radio, and it keeps
     * playing once the hold ends.
     */
    @Test
    fun aDictationHoldKeepsPlayingThroughTransientFocusLoss() {
        playLive()
        val audio = context.getSystemService(AudioManager::class.java)
        val request =
            AudioFocusRequest
                .Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(
                    AudioAttributes
                        .Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                ).setOnAudioFocusChangeListener { }
                .build()
        val holder = Any()
        hold(holder)
        try {
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(request))
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals(RadioStatus.LIVE, RadioEngine.state.status)
        } finally {
            audio.abandonAudioFocusRequest(request)
            onMain { RadioEngine.setDictationHold(holder, false) }
        }
        Thread.sleep(HOLD_CHECK_MS)
        assertEquals(RadioStatus.LIVE, RadioEngine.state.status)
    }

    /**
     * Another app takes focus while a hold keeps the radio playing (read
     * aloud, paused by that app, releases the hold yielding): the radio pauses
     * as the focus loss would have made it, never takes focus back from the
     * app, and takes it again only when it is played.
     */
    @Test
    fun aHoldReleasedToAnotherAppsAudioPausesWithoutTakingFocusBack() {
        playLive()
        val holder = Any()
        val reasons = java.util.Collections.synchronizedList(mutableListOf<StateReason>())
        val observer =
            object : RadioObserver {
                override fun onState(
                    state: RadioState,
                    reason: StateReason,
                ) {
                    if (state.status == RadioStatus.PAUSED) reasons += reason
                }

                override fun onRoute(
                    reason: String,
                    output: String,
                ) = Unit
            }
        RadioEngine.addObserver(holder, observer)
        hold(holder)
        val audio = context.getSystemService(AudioManager::class.java)
        val lost = AtomicBoolean(false)
        val request =
            AudioFocusRequest
                .Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(
                    AudioAttributes
                        .Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build(),
                ).setOnAudioFocusChangeListener { change ->
                    if (change == AudioManager.AUDIOFOCUS_LOSS) lost.set(true)
                }.build()
        try {
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(request))
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals("held, it plays on under the other app", RadioStatus.LIVE, RadioEngine.state.status)
            onMain { RadioEngine.setDictationHold(holder, false, yieldFocus = true) }
            waitFor("paused, yielding to the other app") { RadioEngine.state.status == RadioStatus.PAUSED }
            assertEquals(listOf(StateReason.FOCUS), reasons.toList())
            Thread.sleep(HOLD_CHECK_MS)
            assertFalse("the radio took focus back from the other app", lost.get())
            onMain { RadioEngine.resume() }
            waitFor("the other app loses focus once the radio is played") { lost.get() }
        } finally {
            audio.abandonAudioFocusRequest(request)
            RadioEngine.removeObserver(holder)
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    private fun focusRequest(
        gain: Int,
        usage: Int,
        onChange: (Int) -> Unit = {},
    ): AudioFocusRequest =
        AudioFocusRequest
            .Builder(gain)
            .setAudioAttributes(
                AudioAttributes
                    .Builder()
                    .setUsage(usage)
                    .build(),
            ).setOnAudioFocusChangeListener { change -> onChange(change) }
            .build()

    /**
     * A watching hold (dictation, the system voice) plays on through the
     * recorder's transient focus, but pauses as soon as another app takes
     * focus for good, so the hold's end takes nothing back from that app; the
     * radio takes focus again only when it is played.
     */
    @Test
    fun aWatchingHoldPausesWhenAnotherAppTakesFocusAndNeverTakesItBack() {
        playLive()
        val holder = Any()
        val reasons = java.util.Collections.synchronizedList(mutableListOf<StateReason>())
        RadioEngine.addObserver(
            holder,
            object : RadioObserver {
                override fun onState(
                    state: RadioState,
                    reason: StateReason,
                ) {
                    if (state.status == RadioStatus.PAUSED) reasons += reason
                }

                override fun onRoute(
                    reason: String,
                    output: String,
                ) = Unit
            },
        )
        val audio = context.getSystemService(AudioManager::class.java)
        val recorder = focusRequest(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT, AudioAttributes.USAGE_ASSISTANT)
        val lost = AtomicBoolean(false)
        val otherApp =
            focusRequest(AudioManager.AUDIOFOCUS_GAIN, AudioAttributes.USAGE_MEDIA) { change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS) lost.set(true)
            }
        hold(holder, watchFocus = true)
        try {
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(recorder))
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals("the recorder's transient focus does not pause it", RadioStatus.LIVE, RadioEngine.state.status)
            // The recorder still records when the other app asks for focus for good.
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(otherApp))
            waitFor("paused by another app taking focus under the hold") {
                RadioEngine.state.status == RadioStatus.PAUSED
            }
            assertEquals(listOf(StateReason.FOCUS), reasons.toList())
            onMain { RadioEngine.setDictationHold(holder, false) }
            Thread.sleep(HOLD_CHECK_MS)
            assertFalse("the hold's end took focus back from the other app", lost.get())
            onMain { RadioEngine.resume() }
            waitFor("the other app loses focus once the radio is played") { lost.get() }
        } finally {
            audio.abandonAudioFocusRequest(recorder)
            audio.abandonAudioFocusRequest(otherApp)
            RadioEngine.removeObserver(holder)
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    /**
     * The hold ends in the same moment another app takes focus, before the
     * radio has heard of it: the loss still on its way pauses the radio before
     * Media3 asks for focus again, so the app keeps it.
     */
    @Test
    fun aWatchingHoldEndingAsAnotherAppTakesFocusStillLeavesItThatFocus() {
        playLive()
        val holder = Any()
        val audio = context.getSystemService(AudioManager::class.java)
        val lost = AtomicBoolean(false)
        val otherApp =
            focusRequest(AudioManager.AUDIOFOCUS_GAIN, AudioAttributes.USAGE_MEDIA) { change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS) lost.set(true)
            }
        hold(holder, watchFocus = true)
        try {
            onMain {
                assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(otherApp))
                RadioEngine.setDictationHold(holder, false)
            }
            waitFor("paused by the loss that was on its way") { RadioEngine.state.status == RadioStatus.PAUSED }
            Thread.sleep(HOLD_CHECK_MS)
            assertFalse("the hold's end took focus back from the other app", lost.get())
            // Played again, it asks for focus as it should.
            onMain { RadioEngine.resume() }
            waitFor("the other app loses focus once the radio is played") { lost.get() }
        } finally {
            audio.abandonAudioFocusRequest(otherApp)
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    /**
     * Holds that end and start again just after Media3 took focus back never
     * leave the radio's own request to lose to its own player: Media3 gives
     * focus up on its playback thread, and the radio asks only after it has.
     */
    @Test
    fun watchingHoldsStartingRightAfterOneEndsNeverPauseTheRadioItself() {
        playLive()
        val holder = Any()
        try {
            repeat(5) {
                onMain { RadioEngine.setDictationHold(holder, true, watchFocus = true) }
                Thread.sleep(400)
                onMain { RadioEngine.setDictationHold(holder, false) }
                Thread.sleep(300)
            }
            onMain { RadioEngine.setDictationHold(holder, true, watchFocus = true) }
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals(RadioStatus.LIVE, RadioEngine.state.status)
        } finally {
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    /**
     * A watching hold that starts and ends with nothing else playing leaves the
     * radio live, and Media3 handling focus again: another app taking focus
     * afterwards pauses it as before.
     */
    @Test
    fun aWatchingHoldThatEndsQuietlyHandsFocusBackToMedia3() {
        playLive()
        val holder = Any()
        val audio = context.getSystemService(AudioManager::class.java)
        val otherApp = focusRequest(AudioManager.AUDIOFOCUS_GAIN, AudioAttributes.USAGE_MEDIA)
        hold(holder, watchFocus = true)
        try {
            onMain { RadioEngine.setDictationHold(holder, false) }
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals(RadioStatus.LIVE, RadioEngine.state.status)
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(otherApp))
            waitFor("paused by Media3 for the other app") { RadioEngine.state.status == RadioStatus.PAUSED }
        } finally {
            audio.abandonAudioFocusRequest(otherApp)
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    /**
     * Another app takes focus as a watching hold ends and another starts at
     * once (dictation again): the new hold keeps the old request, and with it
     * the loss on its way, so the radio still pauses and the app keeps focus.
     */
    @Test
    fun aWatchingHoldRestartingInsideTheGraceKeepsTheLossOnItsWay() {
        playLive()
        val holder = Any()
        val audio = context.getSystemService(AudioManager::class.java)
        val lost = AtomicBoolean(false)
        val otherApp =
            focusRequest(AudioManager.AUDIOFOCUS_GAIN, AudioAttributes.USAGE_MEDIA) { change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS) lost.set(true)
            }
        hold(holder, watchFocus = true)
        try {
            onMain {
                assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(otherApp))
                RadioEngine.setDictationHold(holder, false)
                RadioEngine.setDictationHold(holder, true, watchFocus = true)
            }
            waitFor("paused by the loss carried into the new hold") { RadioEngine.state.status == RadioStatus.PAUSED }
            onMain { RadioEngine.setDictationHold(holder, false) }
            Thread.sleep(HOLD_CHECK_MS)
            assertFalse("the holds' end took focus back from the other app", lost.get())
        } finally {
            audio.abandonAudioFocusRequest(otherApp)
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    /**
     * A generated reading starting just after dictation ends, inside the grace
     * the radio keeps listening to its old request: the reading's own player
     * taking focus does not pause the radio.
     */
    @Test
    fun aHoldStartingInsideTheGraceIsNotPausedByNolisOwnPlayer() {
        playLive()
        val holder = Any()
        val audio = context.getSystemService(AudioManager::class.java)
        val player = focusRequest(AudioManager.AUDIOFOCUS_GAIN, AudioAttributes.USAGE_MEDIA)
        hold(holder, watchFocus = true)
        try {
            onMain {
                RadioEngine.setDictationHold(holder, false)
                RadioEngine.setDictationHold(holder, true, watchFocus = false)
            }
            Thread.sleep(100)
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(player))
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals(RadioStatus.LIVE, RadioEngine.state.status)
        } finally {
            audio.abandonAudioFocusRequest(player)
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    /**
     * A hold that does not watch (a generated reading, whose own player takes
     * focus) plays on through a full focus request, as before.
     */
    @Test
    fun aHoldThatDoesNotWatchPlaysOnThroughAFullFocusRequest() {
        playLive()
        val holder = Any()
        val audio = context.getSystemService(AudioManager::class.java)
        val player = focusRequest(AudioManager.AUDIOFOCUS_GAIN, AudioAttributes.USAGE_MEDIA)
        hold(holder)
        try {
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(player))
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals(RadioStatus.LIVE, RadioEngine.state.status)
        } finally {
            audio.abandonAudioFocusRequest(player)
            onMain { RadioEngine.releaseDictationHold(holder) }
        }
    }

    /**
     * A JavaScript runtime that goes away mid-dictation (reload, crash)
     * releases its hold on teardown: the radio then pauses for another app's
     * focus again, while another runtime's hold still keeps it playing.
     */
    @Test
    fun aHoldReleasedWithItsRuntimeLetsFocusPauseTheRadioAgain() {
        playLive()
        val gone = Any()
        val other = Any()
        onMain {
            RadioEngine.setDictationHold(gone, true)
            RadioEngine.setDictationHold(other, true)
            RadioEngine.releaseDictationHold(gone)
        }
        Thread.sleep(HANDOVER_MS)
        val audio = context.getSystemService(AudioManager::class.java)
        val request =
            AudioFocusRequest
                .Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setOnAudioFocusChangeListener { }
                .build()
        try {
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(request))
            Thread.sleep(HOLD_CHECK_MS)
            assertEquals("another runtime still holds it", RadioStatus.LIVE, RadioEngine.state.status)
            audio.abandonAudioFocusRequest(request)
            onMain { RadioEngine.releaseDictationHold(other) }
            playLive()
            assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(request))
            waitFor("paused by focus loss once no hold remains") { RadioEngine.state.status == RadioStatus.PAUSED }
        } finally {
            audio.abandonAudioFocusRequest(request)
        }
    }

    @Test
    fun onlyCredentialFreeHttpsStreamsPlay() {
        RadioEngine.allowFileUris = false
        val plain = RadioStation("http", "Plain", "http://example.com/stream", null)
        onMain { RadioEngine.play(plain, listOf(plain), 0.01f) }
        assertEquals(RadioStatus.ERROR, RadioEngine.state.status)
    }

    private fun <T> callOnMain(body: () -> T): T {
        var result: Result<T>? = null
        onMain { result = runCatching(body) }
        return result!!.getOrThrow()
    }

    private fun <T> assertNotNullAndGet(value: T?): T {
        assertNotNull(value)
        return value!!
    }

    companion object {
        /**
         * How long a pause would take to show after a focus change: there is no
         * event for "kept playing", so the check waits this long and then looks.
         */
        private const val HOLD_CHECK_MS = 1_500L
        private const val HANDOVER_MS = 300L
    }
}
