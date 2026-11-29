package codes.noli.mobile.composerkeys

import android.view.KeyEvent
import android.view.View
import android.widget.TextView

/** The app's hardware-keyboard shortcuts, named as JavaScript receives them. */
enum class AppCommand(
    val eventName: String,
) {
    NEW_THREAD("newThread"),
    SEARCH("search"),
    SETTINGS("settings"),
    BACK("back"),
    JUMP_TO_LATEST("jumpToLatest"),
}

private const val SHORTCUT_BLOCKERS = KeyEvent.META_ALT_MASK or KeyEvent.META_META_MASK or KeyEvent.META_SHIFT_MASK

/**
 * The shortcut a key-down is, or null: Ctrl+N, Ctrl+F, Ctrl+Comma, Ctrl+[ and
 * Ctrl+Down, as desktop maps ⌘ to Ctrl. With Alt, Meta or Shift held nothing
 * is a shortcut. Only a key with Ctrl held is one, so typing never is.
 */
fun appCommandFor(
    keyCode: Int,
    metaState: Int,
): AppCommand? {
    val ctrl = (metaState and KeyEvent.META_CTRL_MASK) != 0
    if (!ctrl || (metaState and SHORTCUT_BLOCKERS) != 0) return null
    return when (keyCode) {
        KeyEvent.KEYCODE_N -> AppCommand.NEW_THREAD
        KeyEvent.KEYCODE_F -> AppCommand.SEARCH
        KeyEvent.KEYCODE_COMMA -> AppCommand.SETTINGS
        KeyEvent.KEYCODE_LEFT_BRACKET -> AppCommand.BACK
        KeyEvent.KEYCODE_DPAD_DOWN -> AppCommand.JUMP_TO_LATEST
        else -> null
    }
}

/**
 * The shortcut a key-down is with `focused` holding focus. A focused custom
 * text editor that isn't a platform text field (the terminal) reads its own
 * control chords (Ctrl+[ is Escape, Ctrl+F and Ctrl+N go to the shell), so
 * nothing is a shortcut while it has focus.
 */
fun shortcutFor(
    keyCode: Int,
    metaState: Int,
    focused: View?,
): AppCommand? = if (ownsControlChords(focused)) null else appCommandFor(keyCode, metaState)

private fun ownsControlChords(focused: View?): Boolean =
    focused != null && focused !is TextView && focused.onCheckIsTextEditor()
