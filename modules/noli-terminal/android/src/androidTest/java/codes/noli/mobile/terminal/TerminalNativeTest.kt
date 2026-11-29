package codes.noli.mobile.terminal

import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The JNI binding on a device: the shared core behind the calls
 * `NoliTerminalModule` makes, with strings crossing as real UTF-16.
 */
@RunWith(AndroidJUnit4::class)
class TerminalNativeTest {
    private var handle = 0

    private val core: Long
        get() = TerminalRegistry.session(handle)!!.use(0L) { it }

    @Before
    fun create() {
        handle = TerminalRegistry.create(20, 5, 100)
        assertTrue(handle != 0)
    }

    @After
    fun destroy() {
        TerminalRegistry.destroy(handle)
    }

    @Test
    fun feedsAndReportsTheScreenInXtermCoordinates() {
        TerminalNative.feed(core, "hello\r\n1\r\n2\r\n3\r\n4\r\n5\r\n6")
        val state = TerminalNative.state(core)
        assertEquals(20L, state[0])
        assertEquals(5L, state[1])
        assertEquals(1L, state[2]) // cursor x
        assertEquals(6L, state[3]) // cursor line
        assertEquals(2L, state[4]) // screen top
        @Suppress("UNCHECKED_CAST")
        val chars = TerminalNative.row(core, 0)!![0] as Array<String>
        assertEquals("hello", chars.take(5).joinToString(""))
        assertNull(TerminalNative.row(core, 7))
    }

    @Test
    fun supplementaryCharactersSurviveBothWays() {
        TerminalNative.feed(core, "a😀b\u4f60")
        @Suppress("UNCHECKED_CAST")
        val row = TerminalNative.row(core, 0)!!
        val chars = row[0] as Array<String>
        val meta = row[1] as IntArray
        assertEquals("😀", chars[1])
        assertEquals(2, meta[1 * 4]) // wide
        assertEquals("", chars[2]) // its spacer
        assertEquals(0, meta[2 * 4])
        assertEquals("b", chars[3])
        assertEquals("\u4f60", chars[4])
        assertTrue(TerminalNative.visibleText(core).startsWith("a😀b\u4f60"))
    }

    @Test
    fun answersQueriesAndIgnoresClipboardAndTitle() {
        TerminalNative.feed(core, "ab")
        assertEquals("\u001b[1;3R", TerminalNative.feed(core, "\u001b[6n"))
        assertEquals("", TerminalNative.feed(core, "\u001b]52;c;aGVsbG8=\u0007\u001b]0;title\u0007"))
    }

    @Test
    fun drawsTheOverlayOverTheCellsAndMasksTheCursor() {
        TerminalNative.setTheme(core, intArrayOf(0xeeeeee, 0x111111, 0xff0000, 0x00ff00, 0x333333))
        TerminalNative.feed(core, "$ ")
        TerminalNative.setOverlay(core, intArrayOf(0, 2, -1, -1, 0, 1), arrayOf("l"), 0, 3)
        val snapshot = TerminalNative.snapshot(core)
        val meta = snapshot[0] as IntArray
        val text = snapshot[1] as String
        val cell = 8 + 2 * 5
        assertEquals("l", text.substring(meta[cell + 3], meta[cell + 3] + meta[cell + 4]))
        assertTrue(meta[cell + 2] and 4 != 0) // overdue: underlined
        assertEquals(0x111111, meta[cell + 1])
        val caret = 8 + 3 * 5
        assertEquals(0xff0000, meta[caret + 1])
        assertEquals(-1, meta[2]) // the real cursor is under the prediction
        TerminalNative.setOverlay(core, intArrayOf(), arrayOf(), -1, -1)
        assertEquals(2, (TerminalNative.snapshot(core)[0] as IntArray)[2])
    }

    @Test
    fun selectsAndScrolls() {
        TerminalNative.feed(core, "hello world")
        assertFalse(TerminalNative.hasSelection(core))
        assertTrue(TerminalNative.selectWordAt(core, 1, 0))
        assertEquals("hello", TerminalNative.selectionText(core))
        TerminalNative.clearSelection(core)
        assertNull(TerminalNative.selectionText(core))
        repeat(20) { TerminalNative.feed(core, "\r\nx") }
        val top = TerminalNative.state(core)[4]
        TerminalNative.scrollViewport(core, -3)
        assertEquals(top - 3, TerminalNative.state(core)[5])
        TerminalNative.scrollToBottom(core)
        assertEquals(top, TerminalNative.state(core)[5])
    }

    @Test
    fun resizeReflowsAndDestroyedHandlesReadEmpty() {
        TerminalNative.feed(core, "abcdefghijklmnopqrstuvwxyz")
        TerminalNative.resize(core, 30, 5, 8, 16)
        assertEquals(30L, TerminalNative.state(core)[0])
        val gone = TerminalRegistry.create(5, 2, 0)
        TerminalRegistry.destroy(gone)
        assertNull(TerminalRegistry.session(gone))
    }

    @Test
    fun hardwareKeysFollowTheCursorKeyMode() {
        val up = KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_UP)
        assertEquals("\u001b[A", TerminalKeys.encode(up.keyCode, up, false))
        assertEquals("\u001bOA", TerminalKeys.encode(up.keyCode, up, true))
        val ctrlC = KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_C, 0, KeyEvent.META_CTRL_ON)
        assertEquals("\u0003", TerminalKeys.encode(ctrlC.keyCode, ctrlC, false))
        val ctrlLeft = KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, 0, KeyEvent.META_CTRL_ON)
        assertEquals("\u001b[1;5D", TerminalKeys.encode(ctrlLeft.keyCode, ctrlLeft, true))
        val altF = KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_F, 0, KeyEvent.META_ALT_ON)
        assertEquals("\u001bf", TerminalKeys.encode(altF.keyCode, altF, false))
        val delete = KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DEL)
        assertEquals("\u007f", TerminalKeys.encode(delete.keyCode, delete, false))
    }
}
