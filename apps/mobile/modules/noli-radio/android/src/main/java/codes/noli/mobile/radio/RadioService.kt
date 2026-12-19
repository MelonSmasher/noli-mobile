package codes.noli.mobile.radio

import android.app.PendingIntent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/**
 * The radio's media-playback foreground service: Media3 posts the media
 * notification (play/pause/next) and keeps the service in the foreground
 * while the stream plays, so it continues with the app in the background or
 * the screen off. Started by [RadioEngine] on play, stopped on stop or failure.
 */
@OptIn(UnstableApi::class)
class RadioService : MediaSessionService() {
    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val builder = MediaSession.Builder(this, RadioEngine.sessionPlayer(this)).setId(SESSION_ID)
        if (launch != null) {
            builder.setSessionActivity(
                PendingIntent.getActivity(
                    this,
                    0,
                    launch,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
        }
        session = builder.build().also { addSession(it) }
    }

    // With no station (never played, or Radio turned off) no controller may connect and start one,
    // and only the system's controllers (lock screen, notification, Bluetooth) and this app ever may.
    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
        if (RadioEngine.state.station == null ||
            !(controllerInfo.isTrusted || controllerInfo.packageName == packageName)
        ) {
            null
        } else {
            session
        }

    override fun onDestroy() {
        // The player belongs to RadioEngine and outlives the service.
        session?.release()
        session = null
        super.onDestroy()
    }

    companion object {
        const val SESSION_ID = "noli-radio"
    }
}
