package codes.noli.mobile.radio

import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** A station from JavaScript (`modules/noli-radio/index.ts` `NativeStation`). */
class StationRecord : Record {
    @Field val id: String = ""

    @Field val name: String = ""

    @Field val url: String = ""

    @Field val provider: String? = null

    fun station(): RadioStation? = if (id.isEmpty() || name.isEmpty()) null else RadioStation(id, name, url, provider)
}

/**
 * `NoliRadio`: the JavaScript face of [RadioEngine]. Controls hop to the
 * main thread; `state` and `readSamples` read thread-safe copies synchronously.
 */
@OptIn(UnstableApi::class)
class NoliRadioModule : Module() {
    private val main = Handler(Looper.getMainLooper())
    private val token = Any()

    @Volatile
    private var attached = false

    /**
     * Runs [body] on the main thread, attaching this module to [RadioEngine]
     * the first time: nothing touches the engine until JavaScript calls, which
     * it does only once the user has turned the radio on.
     */
    private fun onMain(body: () -> Unit) {
        attach()
        main.post(body)
    }

    private fun attach() {
        if (attached) return
        val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
        attached = true
        RadioEngine.attach(context)
        RadioEngine.addObserver(
            token,
            object : RadioObserver {
                override fun onState(
                    state: RadioState,
                    reason: StateReason,
                ) {
                    sendEvent("onState", encode(state) + ("reason" to reason.wire))
                }

                override fun onRoute(
                    reason: String,
                    output: String,
                ) {
                    sendEvent("onRoute", mapOf("reason" to reason, "output" to output))
                }
            },
        )
    }

    override fun definition() =
        ModuleDefinition {
            Name("NoliRadio")

            Events("onState", "onRoute")

            OnDestroy {
                if (attached) RadioEngine.removeObserver(token)
                // A reload or lost runtime mid-duck must not leave the player ignoring audio focus.
                main.post { RadioEngine.releaseDictationHold(token) }
            }

            Function("play") { station: StationRecord, queue: List<StationRecord>, gain: Double ->
                val target = station.station() ?: return@Function
                val stations = queue.mapNotNull { it.station() }
                onMain { RadioEngine.play(target, stations, gain.toFloat()) }
            }

            Function("pause") { onMain { RadioEngine.pause() } }

            Function("resume") { onMain { RadioEngine.resume() } }

            Function("stop") { onMain { RadioEngine.stop() } }

            Function("disable") { onMain { RadioEngine.disable() } }

            Function("next") { onMain { RadioEngine.next() } }

            Function("setQueue") { queue: List<StationRecord> ->
                val stations = queue.mapNotNull { it.station() }
                onMain { RadioEngine.setQueue(stations) }
            }

            Function("setGain") { gain: Double -> onMain { RadioEngine.setGain(gain.toFloat()) } }

            Function("setTrack") { title: String?, artist: String? ->
                onMain { RadioEngine.setTrack(title, artist) }
            }

            Function("setSampling") { enabled: Boolean -> RadioEngine.samples.enabled = enabled }

            Function("readSamples") { count: Int ->
                RadioEngine.samples.read(count.coerceIn(0, RadioSamples.CAPACITY))?.let { read ->
                    mapOf(
                        "samples" to read.samples.map { it.toDouble() },
                        "rate" to read.rate,
                        "ageMs" to read.ageMs,
                    )
                }
            }

            Function("state") {
                attach()
                encode(RadioEngine.state)
            }

            Function("setDictationHold") { active: Boolean, yieldFocus: Boolean?, watchFocus: Boolean? ->
                onMain { RadioEngine.setDictationHold(token, active, yieldFocus == true, watchFocus == true) }
            }

            Function("setDiagnostics") { heartbeat: Boolean, failTap: Boolean ->
                onMain { RadioEngine.setDiagnostics(heartbeat, failTap) }
            }
        }

    private fun encode(state: RadioState): Map<String, Any?> =
        mapOf(
            "status" to state.status.wire,
            "station" to
                state.station?.let {
                    mapOf("id" to it.id, "name" to it.name, "url" to it.url, "provider" to it.provider)
                },
            "error" to state.error,
            "tapError" to state.tapError,
        )
}
