package codes.noli.mobile.radio

import android.content.Context
import android.content.Intent
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import java.util.concurrent.ConcurrentHashMap

/** A station as the engine plays and shows it. */
data class RadioStation(
    val id: String,
    val name: String,
    val url: String,
    val provider: String?,
) {
    fun same(other: RadioStation) = id == other.id || url == other.url
}

enum class RadioStatus(
    val wire: String,
) {
    STOPPED("stopped"),
    CONNECTING("connecting"),
    LIVE("live"),
    PAUSED("paused"),
    ERROR("error"),
}

/** Why the state changed (the `reason` of JavaScript's `onState`). */
enum class StateReason(
    val wire: String,
) {
    PLAY("play"),
    PAUSE("pause"),
    STOP("stop"),
    REMOTE("remote"),
    INTERRUPTION("interruption"),
    FOCUS("focus"),
    NOISY("noisy"),
    BUFFERING("buffering"),
    FAILURE("failure"),
    TIMEOUT("timeout"),
}

data class RadioState(
    val status: RadioStatus = RadioStatus.STOPPED,
    val station: RadioStation? = null,
    val error: String? = null,
    val tapError: String? = null,
)

/** Receives state and route changes; one per JavaScript runtime. */
interface RadioObserver {
    fun onState(
        state: RadioState,
        reason: StateReason,
    )

    fun onRoute(
        reason: String,
        output: String,
    )
}

/**
 * The process's one radio player: Media3 ExoPlayer on the
 * main thread with audio focus (transient loss pauses or ducks, permanent
 * loss pauses) and becoming-noisy handling, wrapped for [RadioService]'s
 * media session, which runs the media-playback foreground service and the
 * notification. State and samples can be read from any thread. It outlives
 * JavaScript reloads.
 */
@OptIn(UnstableApi::class)
@Suppress("TooManyFunctions")
object RadioEngine {
    private const val TAG = "NoliRadio"
    private const val CONNECT_TIMEOUT_MS = 15_000L
    private const val STALE_AFTER_MS = 30_000L
    private const val HEARTBEAT_MS = 1_000L

    /** How long the radio still listens to the focus it gave up as a watching hold ended. */
    private const val HOLD_RELEASE_GRACE_MS = 250L

    /** Desktop's default volume (25 of 100) until JavaScript sets the gain. */
    private const val DEFAULT_GAIN = 0.25f

    private val main = Handler(Looper.getMainLooper())
    val samples = RadioSamples()
    private val observers = ConcurrentHashMap<Any, RadioObserver>()

    @Volatile
    var state = RadioState()
        private set

    /** Instrumentation tests play generated local files; the app plays HTTPS only. */
    @Volatile
    var allowFileUris = false

    private var context: Context? = null
    private var exo: ExoPlayer? = null
    private val attributes =
        AudioAttributes
            .Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

    /**
     * The JavaScript runtimes (module instances) whose dictation is recording;
     * the player leaves audio focus alone while any holds it (see
     * [setDictationHold]). Keyed by holder so a runtime that goes away (a
     * reload, a crash) releases its hold with it (main thread).
     */
    private val dictationHolders = mutableSetOf<Any>()
    private val dictationHold get() = dictationHolders.isNotEmpty()

    /** Per holder, whether its hold watches for another app taking audio focus. */
    private val holdWatchers = mutableMapOf<Any, Boolean>()

    /** The radio's own focus request while a watching hold keeps it playing. */
    private var holdFocus: AudioFocusRequest? = null

    /**
     * The watching request a hold's end let go of, still held a moment so a loss on its way reaches
     * it (abandoning a request drops its listener, and the loss with it); then Media3 takes over.
     */
    private var releasedFocus: AudioFocusRequest? = null
    private val finishHoldRelease =
        Runnable {
            abandonReleasedFocus()
            if (!dictationHold) handFocusToMedia3()
        }

    /**
     * Media3 gives focus up on its playback thread, after `setAudioAttributes` returns: the radio asks
     * for its own only once it has (`media3FocusOff`), and a newer handover voids an older one.
     */
    private var media3FocusOff = true
    private var focusHandover = 0

    private fun handFocusToMedia3() {
        // Nothing of the radio's own may still hold focus, or Media3's request costs it a loss.
        main.removeCallbacks(finishHoldRelease)
        abandonReleasedFocus()
        focusHandover++
        media3FocusOff = false
        exo?.setAudioAttributes(attributes, true)
    }

    private fun takeFocusFromMedia3() {
        val player = exo
        val handover = ++focusHandover
        if (player == null) {
            media3FocusOff = true
            return
        }
        media3FocusOff = false
        player.setAudioAttributes(attributes, false)
        player
            .createMessage { _, _ ->
                if (handover == focusHandover) {
                    media3FocusOff = true
                    syncHoldFocus()
                }
            }.setLooper(Looper.getMainLooper())
            .send()
    }

    private fun abandonReleasedFocus() {
        val released = releasedFocus ?: return
        releasedFocus = null
        context?.getSystemService(AudioManager::class.java)?.abandonAudioFocusRequest(released)
    }

    /**
     * The request a hold's end let go of has done its work (its loss came, or the radio no longer
     * plays): Media3 takes focus over now, so a Play straight after asks for focus as it should.
     */
    private fun settleRelease() {
        if (releasedFocus == null) return
        if (dictationHold) abandonReleasedFocus() else handFocusToMedia3()
    }

    private var sessionPlayer: RadioSessionPlayer? = null
    private var routes: RadioRoutes? = null
    private var queue: List<RadioStation> = emptyList()
    private var gain = DEFAULT_GAIN
    private var trackTitle: String? = null
    private var trackArtist: String? = null
    private var pausedAt = 0L
    private var failTap = false
    private var heartbeat = false
    private var generation = 0
    private val connectTimeout = Runnable { timedOut() }
    private val heartbeatTick =
        object : Runnable {
            override fun run() {
                val player = exo
                if (heartbeat && state.status == RadioStatus.LIVE && player != null) {
                    Log.i(TAG, "heartbeat status=live station=${state.station?.id} position=${player.currentPosition}")
                }
                if (heartbeat) main.postDelayed(this, HEARTBEAT_MS)
            }
        }

    fun attach(context: Context) {
        this.context = context.applicationContext
    }

    fun addObserver(
        token: Any,
        observer: RadioObserver,
    ) {
        observers[token] = observer
    }

    fun removeObserver(token: Any) {
        observers.remove(token)
    }

    internal fun publishRoute(
        reason: String,
        output: String,
    ) {
        Log.i(TAG, "route change reason=$reason output=$output")
        observers.values.forEach { it.onRoute(reason, output) }
    }

    private fun update(
        reason: StateReason,
        change: (RadioState) -> RadioState,
    ) {
        val next = change(state)
        state = next
        Log.i(TAG, "state ${next.status.wire} reason=${reason.wire}")
        observers.values.forEach { it.onState(next, reason) }
        syncHoldFocus()
    }

    /** The player [RadioService]'s media session wraps (main thread). */
    fun sessionPlayer(context: Context): Player {
        attach(context)
        return sessionPlayer ?: RadioSessionPlayer(exoPlayer()).also { sessionPlayer = it }
    }

    private fun exoPlayer(): ExoPlayer =
        exo ?: run {
            val context = requireNotNull(context) { "RadioEngine.attach was not called" }
            val renderers =
                object : DefaultRenderersFactory(context) {
                    override fun buildAudioSink(
                        context: Context,
                        enableFloatOutput: Boolean,
                        enableAudioOutputPlaybackParams: Boolean,
                    ): AudioSink =
                        DefaultAudioSink
                            .Builder(context)
                            .setAudioProcessors(arrayOf(TeeAudioProcessor(samples)))
                            .build()
                }
            ExoPlayer
                .Builder(context, renderers)
                .setAudioAttributes(attributes, !dictationHold)
                .also { media3FocusOff = dictationHold }
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build()
                .also { player ->
                    player.addListener(PlayerEvents())
                    samples.onUnsupported = { encoding ->
                        val loading = generation
                        main.post {
                            tapFailed(
                                "The stream decodes to PCM encoding $encoding, which the tap cannot read.",
                                loading,
                            )
                        }
                    }
                    exo = player
                    routes = RadioRoutes(context).also { it.start() }
                }
        }

    // Controls (main thread).

    fun play(
        station: RadioStation,
        queue: List<RadioStation>,
        gain: Float,
        reason: StateReason = StateReason.PLAY,
    ) {
        this.queue = queue
        this.gain = gain.coerceIn(0f, 1f)
        load(station, reason)
    }

    fun pause(reason: StateReason = StateReason.PAUSE) {
        val player = exo ?: return
        if (state.status != RadioStatus.LIVE && state.status != RadioStatus.CONNECTING) return
        pausedAt = SystemClock.elapsedRealtime()
        main.removeCallbacks(connectTimeout)
        update(reason) { it.copy(status = RadioStatus.PAUSED) }
        player.pause()
    }

    /** Continues a paused stream, or reconnects (after 30 s paused, a failure or a stop). */
    fun resume(reason: StateReason = StateReason.PLAY) {
        val station = state.station ?: return
        val player = exo
        when {
            state.status == RadioStatus.LIVE || state.status == RadioStatus.CONNECTING -> {
                Unit
            }

            state.status == RadioStatus.PAUSED && player != null && player.mediaItemCount > 0 &&
                SystemClock.elapsedRealtime() - pausedAt < STALE_AFTER_MS -> {
                update(reason) { it.copy(status = RadioStatus.CONNECTING) }
                armConnectTimeout()
                player.play()
            }

            else -> {
                load(station, reason)
            }
        }
    }

    fun stop(reason: StateReason = StateReason.STOP) {
        generation++
        teardown()
        update(reason) { it.copy(status = RadioStatus.STOPPED, error = null) }
        stopService()
    }

    /**
     * Radio turned off: stop and forget the station and queue, so a media controller's Play or
     * Next has nothing to start until JavaScript plays again.
     */
    fun disable() {
        if (state.status != RadioStatus.STOPPED) stop()
        queue = emptyList()
        update(StateReason.STOP) { it.copy(station = null) }
    }

    /** The station after the current one in the queue, as remote Next plays it. */
    fun next(reason: StateReason = StateReason.PLAY) {
        if (queue.isEmpty()) return
        val current = state.station
        val index = if (current == null) -1 else queue.indexOfFirst { it.same(current) }
        load(queue[(index + 1) % queue.size], reason)
    }

    fun setQueue(queue: List<RadioStation>) {
        this.queue = queue
    }

    /**
     * Dictation records and read aloud reads while the radio plays on underneath at the ducked gain
     * JavaScript sets; a Noli player reading aloud asks for focus, which would pause the radio. While
     * the hold is set the player stops handling focus (giving it up); releasing it hands focus back.
     *
     * [yieldFocus]: another app's audio took over (it paused read aloud), so the radio pauses as that
     * focus loss would have made it, and asks for focus again only when it is played.
     * [watchFocus]: what holds it takes no lasting focus of its own (dictation, the system voice), so
     * the radio holds its own to see another app take over ([syncHoldFocus]).
     *
     * A few milliseconds stay open: between giving its own request up and Media3 asking again, and when
     * a new hold or the end of watching gives a request up at once. Closing them would mean taking
     * Media3's own request for another app's.
     */
    fun setDictationHold(
        holder: Any,
        active: Boolean,
        yieldFocus: Boolean = false,
        watchFocus: Boolean = false,
    ) {
        val before = dictationHold
        if (active) {
            dictationHolders += holder
            holdWatchers[holder] = watchFocus
        } else {
            dictationHolders -= holder
            holdWatchers -= holder
        }
        if (yieldFocus) {
            // Another app's audio took over (it paused read aloud): the radio yields now, held or not.
            pause(StateReason.FOCUS)
            // Paused for a transient loss, it may still mean to play: it must not, or it asks for focus.
            exo?.takeIf { it.playWhenReady }?.pause()
        }
        if (dictationHold != before) {
            if (!dictationHold) {
                // Ending: the radio's own request goes before Media3 asks again, so it is not taken for
                // another app's. A loss already on its way (another app took focus just before) must pause
                // the radio first, so Media3 takes over after a moment's grace.
                val watched = holdFocus
                if (watched != null) {
                    // An earlier one still waiting is given up now; this one waits its moment.
                    main.removeCallbacks(finishHoldRelease)
                    abandonReleasedFocus()
                    holdFocus = null
                    releasedFocus = watched
                    main.postDelayed(finishHoldRelease, HOLD_RELEASE_GRACE_MS)
                } else {
                    handFocusToMedia3()
                }
            } else {
                // Starting inside the last hold's grace: a watching hold takes its request back, listener
                // and any loss on its way with it; any other gives it up, or Noli's own player could cost
                // it a loss that pauses the radio. Media3 gives focus up before the radio asks.
                main.removeCallbacks(finishHoldRelease)
                val released = releasedFocus
                if (released != null && holdFocus == null && dictationHolders.all { holdWatchers[it] == true }) {
                    releasedFocus = null
                    holdFocus = released
                } else {
                    abandonReleasedFocus()
                }
                takeFocusFromMedia3()
            }
        }
        syncHoldFocus()
    }

    /** Another app took focus for good from the radio's own request (current, or just given up). */
    private fun holdFocusChanged(
        request: AudioFocusRequest,
        change: Int,
    ) {
        if (change != AudioManager.AUDIOFOCUS_LOSS) return
        if (request !== holdFocus && request !== releasedFocus) return
        pause(StateReason.FOCUS)
        exo?.takeIf { it.playWhenReady }?.pause()
        if (request === releasedFocus) settleRelease()
    }

    /**
     * While a watching hold (dictation, the system voice: audio that takes no lasting focus of its
     * own) keeps the radio playing, the radio holds focus itself, asking only to duck others. Their
     * transient requests cost it a transient loss, which it plays through; another app asking for
     * focus for good costs it a permanent loss, and it pauses as Media3 would have, so the hold's end
     * has no focus to take back from that app (main thread).
     */
    private fun syncHoldFocus() {
        val audio = context?.getSystemService(AudioManager::class.java) ?: return
        val playing = state.status == RadioStatus.LIVE || state.status == RadioStatus.CONNECTING
        val watching = dictationHold && dictationHolders.all { holdWatchers[it] == true }
        val held = holdFocus
        // Not playing, or held without watching: a request let go of has nothing left to catch. Settled
        // once the caller (pause, inside its own update) has stopped the player, so Media3 asks nothing.
        val released = releasedFocus
        if (released != null && (!playing || (dictationHold && !watching))) {
            main.post { if (releasedFocus === released) settleRelease() }
        }
        if (watching && playing && held == null && media3FocusOff) {
            lateinit var request: AudioFocusRequest
            request =
                AudioFocusRequest
                    .Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(
                        android.media.AudioAttributes
                            .Builder()
                            .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                            // Speech: Android 12+ fades music out before telling it of a loss, late
                            // enough to miss the hold's end; it does not for speech.
                            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build(),
                    ).setWillPauseWhenDucked(false)
                    .setOnAudioFocusChangeListener({ change -> holdFocusChanged(request, change) }, main)
                    .build()
            holdFocus = request
            // Refused (a call holds focus): the radio has no business playing on, and pauses, once the
            // caller (load, resume: inside their own update) has played.
            if (audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_FAILED) {
                holdFocus = null
                main.post { pause(StateReason.FOCUS) }
            }
        } else if ((!watching || !playing) && held != null) {
            holdFocus = null
            audio.abandonAudioFocusRequest(held)
        }
    }

    /** The holder's runtime went away: its hold goes with it. */
    fun releaseDictationHold(holder: Any) = setDictationHold(holder, false)

    fun setGain(gain: Float) {
        this.gain = gain.coerceIn(0f, 1f)
        exo?.volume = this.gain
    }

    /** Updates the notification's track line without interrupting the stream. */
    fun setTrack(
        title: String?,
        artist: String?,
    ) {
        trackTitle = title
        trackArtist = artist
        val player = exo
        val station = state.station
        val item = player?.currentMediaItem
        if (player != null && station != null && item != null) {
            player.replaceMediaItem(0, item.buildUpon().setMediaMetadata(metadata(station)).build())
        }
    }

    fun setDiagnostics(
        heartbeat: Boolean,
        failTap: Boolean,
    ) {
        this.failTap = failTap
        this.heartbeat = heartbeat
        main.removeCallbacks(heartbeatTick)
        if (heartbeat) main.post(heartbeatTick)
    }

    /** The media notification and Now Playing: track and artist when known, else station and provider. */
    internal fun metadata(station: RadioStation): MediaMetadata =
        MediaMetadata
            .Builder()
            .setTitle(trackTitle ?: station.name)
            .setArtist(trackArtist ?: station.provider ?: "Noli Radio")
            .setAlbumTitle(station.name)
            .setStation(station.name)
            .setIsPlayable(true)
            .setIsBrowsable(false)
            .setMediaType(MediaMetadata.MEDIA_TYPE_RADIO_STATION)
            .build()

    // Loading.

    private fun load(
        station: RadioStation,
        reason: StateReason,
    ) {
        generation++
        val loading = generation
        teardown()
        val uri = Uri.parse(station.url)
        val allowed = uri.scheme == "https" || (allowFileUris && uri.scheme == "file")
        if (!allowed || uri.userInfo != null) {
            update(StateReason.FAILURE) {
                RadioState(RadioStatus.ERROR, station, "Only credential-free HTTPS streams play.", null)
            }
            return
        }
        trackTitle = null
        trackArtist = null
        samples.reset()
        samples.blocked = failTap
        val player = exoPlayer()
        startService()
        update(reason) { RadioState(RadioStatus.CONNECTING, station, null, null) }
        if (failTap) tapFailed("The tap was made to fail (development diagnostics).", loading)
        player.volume = gain
        player.setMediaItem(
            MediaItem
                .Builder()
                .setUri(uri)
                .setMediaId(station.id)
                .setMediaMetadata(metadata(station))
                .build(),
        )
        player.prepare()
        player.play()
        armConnectTimeout()
    }

    private fun teardown() {
        main.removeCallbacks(connectTimeout)
        exo?.let {
            it.stop()
            it.clearMediaItems()
        }
        pausedAt = 0
    }

    internal fun fail(
        message: String,
        reason: StateReason,
    ) {
        generation++
        teardown()
        update(reason) { it.copy(status = RadioStatus.ERROR, error = message) }
        stopService()
    }

    private fun timedOut() {
        if (state.status == RadioStatus.CONNECTING) {
            fail("The stream did not start within 15 seconds.", StateReason.TIMEOUT)
        }
    }

    private fun armConnectTimeout() {
        main.removeCallbacks(connectTimeout)
        main.postDelayed(connectTimeout, CONNECT_TIMEOUT_MS)
    }

    private fun tapFailed(
        reason: String,
        loading: Int,
    ) {
        if (loading != generation || state.tapError == reason) return
        Log.w(TAG, "PCM tap unavailable: $reason")
        update(StateReason.FAILURE) { it.copy(tapError = reason) }
    }

    private fun startService() {
        val context = context ?: return
        try {
            context.startService(Intent(context, RadioService::class.java))
        } catch (error: IllegalStateException) {
            // Started from the background (not allowed since Android 8): the
            // session is already running whenever a remote control reaches us.
            Log.w(TAG, "radio service not started: ${error.message}")
        }
    }

    private fun stopService() {
        val context = context ?: return
        context.stopService(Intent(context, RadioService::class.java))
    }

    // Player events: map ExoPlayer's state onto the radio's.

    private class PlayerEvents : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (isPlaying && state.status != RadioStatus.LIVE) {
                main.removeCallbacks(connectTimeout)
                update(StateReason.PLAY) { it.copy(status = RadioStatus.LIVE) }
            }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            val player = exo ?: return
            when (playbackState) {
                Player.STATE_BUFFERING -> {
                    if (state.status == RadioStatus.LIVE && player.playWhenReady) {
                        armConnectTimeout()
                        update(StateReason.BUFFERING) { it.copy(status = RadioStatus.CONNECTING) }
                    }
                }

                Player.STATE_ENDED -> {
                    fail("The stream ended.", StateReason.FAILURE)
                }

                else -> {
                    Unit
                }
            }
        }

        override fun onPlayWhenReadyChanged(
            playWhenReady: Boolean,
            reason: Int,
        ) {
            val playing = state.status == RadioStatus.LIVE || state.status == RadioStatus.CONNECTING
            if (playWhenReady || !playing) return
            val why =
                when (reason) {
                    Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS -> StateReason.FOCUS
                    Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY -> StateReason.NOISY
                    else -> StateReason.INTERRUPTION
                }
            pausedAt = SystemClock.elapsedRealtime()
            main.removeCallbacks(connectTimeout)
            update(why) { it.copy(status = RadioStatus.PAUSED) }
        }

        override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) {
            // Transient focus loss (a notification sound, navigation prompt): paused until it ends.
            if (playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
                state.status == RadioStatus.LIVE
            ) {
                pausedAt = SystemClock.elapsedRealtime()
                update(StateReason.FOCUS) { it.copy(status = RadioStatus.PAUSED) }
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            fail(error.message ?: "The stream could not be played.", StateReason.FAILURE)
        }
    }
}
