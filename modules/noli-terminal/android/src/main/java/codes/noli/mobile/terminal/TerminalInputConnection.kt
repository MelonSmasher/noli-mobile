package codes.noli.mobile.terminal

import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection

/**
 * The soft keyboard's connection to a terminal: only committed text reaches
 * the PTY (`emit`), as terminal input (line breaks as CR). Composing text is
 * held here until the IME commits it or finishes composing; a commit replaces
 * the composition, so it is never sent twice. Backspace edits the
 * composition while there is one, and is DEL to the PTY otherwise.
 */
internal class TerminalInputConnection(
    view: View,
    private val emit: (String) -> Unit,
    private val key: (KeyEvent) -> Unit,
) : BaseInputConnection(view, false) {
    /** The IME's current composition, not yet sent. */
    var composing = ""
        private set

    override fun commitText(
        text: CharSequence?,
        newCursorPosition: Int,
    ): Boolean {
        // The commit is the composition's final form.
        composing = ""
        if (!text.isNullOrEmpty()) emit(text.toString().replace("\r\n", "\r").replace('\n', '\r'))
        return true
    }

    override fun setComposingText(
        text: CharSequence?,
        newCursorPosition: Int,
    ): Boolean {
        composing = text?.toString().orEmpty()
        return true
    }

    override fun finishComposingText(): Boolean {
        val held = composing
        composing = ""
        if (held.isNotEmpty()) emit(held)
        return true
    }

    override fun deleteSurroundingText(
        beforeLength: Int,
        afterLength: Int,
    ): Boolean {
        // Backspace from soft keyboards that edit instead of sending a key.
        if (composing.isNotEmpty()) {
            composing = composing.dropLast(beforeLength)
        } else if (beforeLength > 0) {
            emit("\u007f".repeat(beforeLength))
        }
        return true
    }

    override fun sendKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) key(event)
        return true
    }
}
