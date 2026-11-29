package codes.noli.mobile.composerkeys

import android.content.Context
import android.view.KeyEvent
import android.view.View
import android.widget.EditText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/** A focused custom text editor that reads its own keys, as NoliTerminalView does. */
private class TerminalLikeView(
    context: Context,
) : View(context) {
    override fun onCheckIsTextEditor(): Boolean = true
}

@RunWith(AndroidJUnit4::class)
class AppCommandTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON

    @Test
    fun mapsDesktopShortcutsOnCtrl() {
        assertEquals(AppCommand.NEW_THREAD, shortcutFor(KeyEvent.KEYCODE_N, ctrl, null))
        assertEquals(AppCommand.SEARCH, shortcutFor(KeyEvent.KEYCODE_F, ctrl, null))
        assertEquals(AppCommand.SETTINGS, shortcutFor(KeyEvent.KEYCODE_COMMA, ctrl, null))
        assertEquals(AppCommand.BACK, shortcutFor(KeyEvent.KEYCODE_LEFT_BRACKET, ctrl, null))
        assertEquals(AppCommand.JUMP_TO_LATEST, shortcutFor(KeyEvent.KEYCODE_DPAD_DOWN, ctrl, null))
        assertNull(shortcutFor(KeyEvent.KEYCODE_N, 0, null))
        assertNull(shortcutFor(KeyEvent.KEYCODE_N, ctrl or KeyEvent.META_ALT_ON, null))
        assertNull(shortcutFor(KeyEvent.KEYCODE_N, ctrl or KeyEvent.META_SHIFT_ON, null))
    }

    @Test
    fun keepsShortcutsInThePlatformTextField() {
        assertEquals(AppCommand.NEW_THREAD, shortcutFor(KeyEvent.KEYCODE_N, ctrl, EditText(context)))
    }

    @Test
    fun leavesControlChordsToAFocusedTerminal() {
        val terminal = TerminalLikeView(context)
        // Ctrl+[ is Escape and Ctrl+F, Ctrl+N, Ctrl+Down reach the shell or editor.
        for (key in listOf(
            KeyEvent.KEYCODE_LEFT_BRACKET,
            KeyEvent.KEYCODE_F,
            KeyEvent.KEYCODE_N,
            KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_COMMA,
        )) {
            assertNull("key $key", shortcutFor(key, ctrl, terminal))
        }
    }
}
