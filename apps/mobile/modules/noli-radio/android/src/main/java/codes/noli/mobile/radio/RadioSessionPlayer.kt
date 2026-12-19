package codes.noli.mobile.radio

import androidx.annotation.OptIn
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/**
 * The player the media session (notification, lock screen, headset,
 * `cmd media_session dispatch`) sees: play, pause, stop and next go through
 * [RadioEngine], so a long pause reconnects and Next walks the station queue
 * (favourites, then presets). A live stream has nothing to seek or go back to.
 *
 * A [ForwardingSimpleBasePlayer], because the session reads its commands from
 * the player's state and change events: a plain ForwardingPlayer passes on
 * ExoPlayer's own commands, where a single item has no Next, so Next would
 * vanish from the session after the first station change.
 */
@OptIn(UnstableApi::class)
internal class RadioSessionPlayer(
    player: Player,
) : ForwardingSimpleBasePlayer(player) {
    override fun getState(): State {
        val state = super.getState()
        return state.buildUpon().setAvailableCommands(radioCommands(state.availableCommands)).build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
        if (playWhenReady) RadioEngine.resume(StateReason.REMOTE) else RadioEngine.pause(StateReason.REMOTE)
        return Futures.immediateVoidFuture()
    }

    override fun handleStop(): ListenableFuture<*> {
        RadioEngine.stop(StateReason.REMOTE)
        return Futures.immediateVoidFuture()
    }

    override fun handleSeek(
        mediaItemIndex: Int,
        positionMs: Long,
        seekCommand: Int,
    ): ListenableFuture<*> {
        if (seekCommand == Player.COMMAND_SEEK_TO_NEXT || seekCommand == Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) {
            RadioEngine.next(StateReason.REMOTE)
        }
        return Futures.immediateVoidFuture()
    }

    companion object {
        /**
         * The player's commands plus play/pause, stop and Next, minus every seek
         * (including to the default position or another item) and Previous: the
         * session advertises nothing the radio would silently ignore.
         */
        fun radioCommands(commands: Player.Commands): Player.Commands =
            commands
                .buildUpon()
                .addAll(
                    Player.COMMAND_PLAY_PAUSE,
                    Player.COMMAND_STOP,
                    Player.COMMAND_SEEK_TO_NEXT,
                    Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                ).removeAll(
                    Player.COMMAND_SEEK_TO_PREVIOUS,
                    Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                    Player.COMMAND_SEEK_BACK,
                    Player.COMMAND_SEEK_FORWARD,
                    Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_DEFAULT_POSITION,
                    Player.COMMAND_SEEK_TO_MEDIA_ITEM,
                ).build()
    }
}
