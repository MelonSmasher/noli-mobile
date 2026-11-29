package codes.noli.mobile.composerkeys

import android.view.KeyEvent

/** The composer's hardware-keyboard commands, named as JavaScript receives them. */
enum class KeyCommand(
    val eventName: String,
) {
    SUBMIT("submit"),
    SUBMIT_ALTERNATE("submitAlternate"),
    STEER_QUEUED("steerQueued"),
}

private const val CHORD_BLOCKERS = KeyEvent.META_ALT_MASK or KeyEvent.META_META_MASK

/**
 * The command a key-down is, or null when it stays text input: Enter (main or
 * numeric pad) from a hardware keyboard while no input-method composition is
 * open. Ctrl+Shift+Enter steers, Ctrl+Enter sends the other way and plain
 * Enter sends; Shift+Enter (a newline) and Alt or Meta chords are not
 * commands. Software keyboards mark their key events FLAG_SOFT_KEYBOARD or
 * come from a virtual device; their Enter is never a command.
 */
fun commandFor(
    keyCode: Int,
    metaState: Int,
    flags: Int,
    isVirtual: Boolean,
    composing: Boolean,
): KeyCommand? {
    val enter = keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
    val fromHardware = !isVirtual && (flags and KeyEvent.FLAG_SOFT_KEYBOARD) == 0
    val ctrl = (metaState and KeyEvent.META_CTRL_MASK) != 0
    val shift = (metaState and KeyEvent.META_SHIFT_MASK) != 0
    val chordable = enter && (metaState and CHORD_BLOCKERS) == 0
    return when {
        !chordable || !fromHardware || composing -> null
        ctrl && shift -> KeyCommand.STEER_QUEUED
        ctrl -> KeyCommand.SUBMIT_ALTERNATE
        shift -> null
        else -> KeyCommand.SUBMIT
    }
}
