package codes.noli.mobile.terminal

/**
 * The shared terminal core (`cpp/TerminalCore.h`) through
 * `libnoli_terminal_jni.so`. A handle is a core pointer; only
 * [TerminalRegistry] creates and frees them. The core is thread-safe: the
 * JavaScript thread feeds it and reads its screen, the UI thread draws it.
 * One external per core call (TerminalCore.h).
 */
@Suppress("TooManyFunctions")
internal object TerminalNative {
    init {
        // libnoli_terminal_jni.so needs libghostty-vt.so.0 (its soname); loading
        // it first by its packaged name satisfies that.
        System.loadLibrary("ghostty-vt")
        System.loadLibrary("noli_terminal_jni")
    }

    @JvmStatic external fun create(
        cols: Int,
        rows: Int,
        scrollback: Int,
    ): Long

    @JvmStatic external fun destroy(handle: Long)

    @JvmStatic external fun feed(
        handle: Long,
        data: String,
    ): String

    @JvmStatic external fun resize(
        handle: Long,
        cols: Int,
        rows: Int,
        cellWidth: Int,
        cellHeight: Int,
    ): String

    @JvmStatic external fun reset(handle: Long)

    @JvmStatic external fun state(handle: Long): LongArray

    @JvmStatic external fun row(
        handle: Long,
        line: Int,
    ): Array<Any>?

    @JvmStatic external fun setOverlay(
        handle: Long,
        cells: IntArray,
        chars: Array<String?>,
        caretLine: Int,
        caretCol: Int,
    )

    @JvmStatic external fun setTheme(
        handle: Long,
        colors: IntArray,
    )

    @JvmStatic external fun scrollViewport(
        handle: Long,
        delta: Int,
    )

    @JvmStatic external fun scrollToBottom(handle: Long)

    @JvmStatic external fun selectWordAt(
        handle: Long,
        x: Int,
        y: Int,
    ): Boolean

    @JvmStatic external fun selectRange(
        handle: Long,
        anchorX: Int,
        anchorY: Int,
        x: Int,
        y: Int,
    )

    @JvmStatic external fun clearSelection(handle: Long)

    @JvmStatic external fun hasSelection(handle: Long): Boolean

    @JvmStatic external fun selectionText(handle: Long): String?

    @JvmStatic external fun hyperlinkAt(
        handle: Long,
        x: Int,
        y: Int,
    ): String?

    @JvmStatic external fun visibleText(handle: Long): String

    @JvmStatic external fun snapshot(handle: Long): Array<Any>
}

/** `state()` indexes, as `modules/noli-terminal/src/surface.ts` `STATE`. */
internal object StateIndex {
    const val COLS = 0
    const val ROWS = 1
    const val VIEWPORT_TOP = 5
    const val FLAGS = 6
    const val GENERATION = 7
    const val APPLICATION_CURSOR = 4L
}
