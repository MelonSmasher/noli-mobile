package codes.noli.mobile.radio

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi

/**
 * Reports output route changes (headphones, Bluetooth, USB) to JavaScript and
 * the log. ExoPlayer pauses on becoming noisy itself; this only records.
 */
@OptIn(UnstableApi::class)
internal class RadioRoutes(
    context: Context,
) : AudioDeviceCallback() {
    private val audio = context.getSystemService(AudioManager::class.java)
    private var started = false

    fun start() {
        // The first callback lists the devices already present: not a change.
        audio.registerAudioDeviceCallback(this, Handler(Looper.getMainLooper()))
    }

    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
        if (!started) {
            started = true
            return
        }
        report("deviceAdded", addedDevices)
    }

    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
        report("deviceRemoved", removedDevices)
    }

    private fun report(
        reason: String,
        devices: Array<out AudioDeviceInfo>,
    ) {
        val outputs = devices.filter { it.isSink }
        if (outputs.isEmpty()) return
        RadioEngine.publishRoute(reason, outputs.joinToString(",") { typeName(it.type) })
    }

    private fun typeName(type: Int): String =
        when (type) {
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Speaker"
            AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "Earpiece"
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET -> "Headphones"
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "BluetoothA2DPOutput"
            AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER -> "BluetoothLE"
            AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE -> "USB"
            else -> "type$type"
        }
}
