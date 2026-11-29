package codes.noli.mobile.terminal

import android.view.KeyEvent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** What each IME call sequence sends to the PTY. */
@RunWith(AndroidJUnit4::class)
class TerminalInputConnectionTest {
    private val sent = mutableListOf<String>()
    private val keys = mutableListOf<Int>()
    private val connection =
        TerminalInputConnection(View(ApplicationProvider.getApplicationContext()), { sent += it }) {
            keys += it.keyCode
        }

    @Test
    fun aCommittedCompositionIsSentOnce() {
        connection.setComposingText("にほ", 1)
        assertEquals(emptyList<String>(), sent)
        connection.commitText("日本", 1)
        connection.finishComposingText()
        assertEquals(listOf("日本"), sent)
        assertEquals("", connection.composing)
    }

    @Test
    fun finishingAHeldCompositionSendsIt() {
        connection.setComposingText("ab", 1)
        connection.finishComposingText()
        assertEquals(listOf("ab"), sent)
    }

    @Test
    fun backspaceEditsTheCompositionThenReachesThePty() {
        connection.setComposingText("abc", 1)
        connection.deleteSurroundingText(1, 0)
        assertEquals("ab", connection.composing)
        assertEquals(emptyList<String>(), sent)
        connection.commitText("ab", 1)
        connection.deleteSurroundingText(2, 0)
        assertEquals(listOf("ab", "\u007f\u007f"), sent)
    }

    @Test
    fun lineBreaksAreCarriageReturnsAndKeysGoToTheView() {
        connection.commitText("ls\n", 1)
        connection.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DEL))
        connection.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DEL))
        assertEquals(listOf("ls\r"), sent)
        assertEquals(listOf(KeyEvent.KEYCODE_DEL), keys)
    }
}
