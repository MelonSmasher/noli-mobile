package codes.noli.mobile.terminal

import android.view.KeyCharacterMap
import android.view.KeyEvent

/**
 * Hardware-keyboard keys as terminal input, as xterm encodes them: cursor
 * keys and Home/End in their SS3 forms under DECCKM (`applicationCursor`),
 * modifiers as `CSI 1 ; <m>`, Ctrl+letter as its control character (Ctrl+C
 * is "\u0003", which JavaScript sends as `terminal.interrupt`), Alt as an ESC
 * prefix. `null`: not a terminal key (the system handles it).
 */
internal object TerminalKeys {
    private val CURSOR =
        mapOf(
            KeyEvent.KEYCODE_DPAD_UP to 'A',
            KeyEvent.KEYCODE_DPAD_DOWN to 'B',
            KeyEvent.KEYCODE_DPAD_RIGHT to 'C',
            KeyEvent.KEYCODE_DPAD_LEFT to 'D',
            KeyEvent.KEYCODE_MOVE_HOME to 'H',
            KeyEvent.KEYCODE_MOVE_END to 'F',
        )

    private const val ESC = "\u001b"
    private const val CTRL_MASK = 0x1f
    private const val DEL = 0x7f
    private const val MODIFIER_SHIFT = 1
    private const val MODIFIER_ALT = 2
    private const val MODIFIER_CTRL = 4

    @Suppress("CyclomaticComplexMethod", "ReturnCount")
    fun encode(
        keyCode: Int,
        event: KeyEvent,
        applicationCursor: Boolean,
    ): String? {
        val modifier =
            (if (event.isShiftPressed) MODIFIER_SHIFT else 0) +
                (if (event.isAltPressed) MODIFIER_ALT else 0) +
                (if (event.isCtrlPressed) MODIFIER_CTRL else 0)
        CURSOR[keyCode]?.let { final ->
            return when {
                modifier != 0 -> "$ESC[1;${modifier + 1}$final"
                applicationCursor -> "${ESC}O$final"
                else -> "$ESC[$final"
            }
        }
        val plain =
            when (keyCode) {
                KeyEvent.KEYCODE_ESCAPE -> ESC
                KeyEvent.KEYCODE_TAB -> if (event.isShiftPressed) "$ESC[Z" else "\t"
                KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "\r"
                KeyEvent.KEYCODE_DEL -> "\u007f"
                KeyEvent.KEYCODE_FORWARD_DEL -> "$ESC[3~"
                KeyEvent.KEYCODE_PAGE_UP -> "$ESC[5~"
                KeyEvent.KEYCODE_PAGE_DOWN -> "$ESC[6~"
                KeyEvent.KEYCODE_INSERT -> "$ESC[2~"
                else -> null
            }
        if (plain != null) return if (event.isAltPressed) "$ESC$plain" else plain
        if (event.isCtrlPressed) {
            val base = event.getUnicodeChar(0)
            val control =
                when {
                    base in 'a'.code..'z'.code -> base and CTRL_MASK
                    base in '@'.code..'_'.code -> base and CTRL_MASK
                    base == ' '.code -> 0
                    base == '?'.code -> DEL
                    else -> return null
                }
            val text = control.toChar().toString()
            return if (event.isAltPressed) "$ESC$text" else text
        }
        val unicode = event.getUnicodeChar(event.metaState and KeyEvent.META_ALT_MASK.inv())
        // Dead keys compose with the next key; the IME delivers the result.
        if (unicode <= 0 || unicode and KeyCharacterMap.COMBINING_ACCENT != 0) return null
        val text = String(Character.toChars(unicode))
        return if (event.isAltPressed) "$ESC$text" else text
    }
}
