package codes.noli.mobile.terminal

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.InputType
import android.view.Choreographer
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import com.facebook.react.common.assets.ReactFontManager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max

/**
 * Draws one terminal (`handle`) from the shared core's frames on a Canvas
 * and is its keyboard. The grid follows the view's size and
 * the font; a resize goes to the core here, then to JavaScript as `onResize`.
 * Frames are drawn on the next vsync after the core's generation moves, so
 * output, the predictive-echo overlay, selection and scrolling repaint
 * without JavaScript asking.
 *
 * The soft keyboard commits text without suggestions or personalised
 * learning (a terminal's input may be a secret); composing text is held
 * until the IME commits it. Gestures: vertical drag scrolls history,
 * long-press selects a word and dragging extends it, a tap clears the
 * selection, follows an OSC 8 link (JavaScript decides whether to open it)
 * or reports `onPress`.
 */
@Suppress("TooManyFunctions")
class NoliTerminalView(
    context: Context,
    appContext: AppContext,
) : ExpoView(context, appContext) {
    private val onInput by EventDispatcher()
    private val onResize by EventDispatcher()
    private val onSelection by EventDispatcher()
    private val onLink by EventDispatcher()
    private val onPress by EventDispatcher()

    var handle: Int = 0
        set(value) {
            field = value
            drawnGeneration = -1
            lastGrid = null
            applyGrid()
            invalidate()
        }

    var fontFamily: String = ""
        set(value) {
            field = value
            updateFont()
        }

    var fontSize: Float = DEFAULT_FONT_SIZE
        set(value) {
            field = value
            updateFont()
        }

    var wantsFocus: Boolean = false
        set(value) {
            field = value
            updateFocus()
        }

    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    private val fill = Paint()
    private val stroke = Paint().apply { style = Paint.Style.STROKE }
    private var regular: Typeface = Typeface.MONOSPACE
    private var bold: Typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
    private var cellWidth = 1f
    private var cellHeight = 1f
    private var baseline = 0f
    private var lastGrid: Pair<Int, Int>? = null
    private var drawnGeneration = -1L
    private var frameScheduled = false
    private val inputManager = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

    private val session: TerminalSession?
        get() = TerminalRegistry.session(handle)

    init {
        setWillNotDraw(false)
        isFocusable = true
        isFocusableInTouchMode = true
        contentDescription = "Terminal"
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        updateFont()
    }

    // ---- font and grid ------------------------------------------------------

    private fun updateFont() {
        val family = fontFamily.ifEmpty { null }
        regular = family?.let { ReactFontManager.getInstance().getTypeface(it, Typeface.NORMAL, context.assets) }
            ?: Typeface.MONOSPACE
        bold = Typeface.create(regular, Typeface.BOLD)
        paint.typeface = regular
        paint.textSize = fontSize * density
        // Whole device pixels, so rows and columns never drift apart.
        cellWidth = ceil(paint.measureText("M"))
        val metrics = paint.fontMetrics
        cellHeight = ceil(metrics.descent - metrics.ascent)
        baseline = floor(-metrics.ascent)
        lastGrid = null
        applyGrid()
        drawnGeneration = -1
        invalidate()
    }

    override fun onSizeChanged(
        w: Int,
        h: Int,
        oldw: Int,
        oldh: Int,
    ) {
        super.onSizeChanged(w, h, oldw, oldh)
        applyGrid()
    }

    /** Fits the grid to the view and tells the core and JavaScript when it changed. */
    @Suppress("ReturnCount")
    private fun applyGrid() {
        if (width == 0 || height == 0) return
        val cols = max(1, floor(width / cellWidth).toInt())
        val rows = max(1, floor(height / cellHeight).toInt())
        if (lastGrid == Pair(cols, rows)) return
        val replies =
            session?.use(null) {
                TerminalNative.resize(it, cols, rows, cellWidth.toInt(), cellHeight.toInt())
            } ?: return
        lastGrid = Pair(cols, rows)
        onResize(mapOf("cols" to cols, "rows" to rows, "replies" to replies))
    }

    // ---- drawing --------------------------------------------------------------

    private val frameCallback =
        Choreographer.FrameCallback {
            frameScheduled = false
            val generation = session?.use(-1L) { TerminalNative.state(it)[StateIndex.GENERATION] } ?: -1L
            if (generation != drawnGeneration) invalidate()
            scheduleFrame()
        }

    private fun scheduleFrame() {
        if (frameScheduled || !isAttachedToWindow) return
        frameScheduled = true
        Choreographer.getInstance().postFrameCallback(frameCallback)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        scheduleFrame()
        updateFocus()
    }

    override fun onDetachedFromWindow() {
        Choreographer.getInstance().removeFrameCallback(frameCallback)
        frameScheduled = false
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val terminal = session ?: return
        val started = System.nanoTime()
        val snapshot = terminal.use(null) { TerminalNative.snapshot(it) } ?: return
        val meta = snapshot[0] as IntArray
        val text = snapshot[1] as String
        val frame = FrameView(meta)
        canvas.drawColor(opaque(frame.background))
        for (row in 0 until frame.rows) drawRow(canvas, frame, text, row)
        drawCursor(canvas, frame)
        drawnGeneration = frame.generation.toLong()
        terminal.stats.frameDrawn(drawnGeneration, System.nanoTime() - started)
    }

    /**
     * Backgrounds, then text in runs of one style; wide and non-ASCII cells one
     * by one. The per-frame hot path: runs are built inline, without per-cell objects.
     */
    @Suppress("CyclomaticComplexMethod", "LoopWithTooManyJumpStatements", "ComplexCondition")
    private fun drawRow(
        canvas: Canvas,
        frame: FrameView,
        text: String,
        row: Int,
    ) {
        val top = row * cellHeight
        for (col in 0 until frame.cols) {
            val bg = frame.bg(row, col)
            if (bg != frame.background) {
                fill.color = opaque(bg)
                canvas.drawRect(col * cellWidth, top, (col + 1) * cellWidth, top + cellHeight, fill)
            }
        }
        val run = StringBuilder()
        var runStart = 0
        var runFg = 0
        var runDecorations = 0

        fun flush() {
            if (run.isEmpty()) return
            drawText(canvas, run.toString(), runStart, top, runFg, runDecorations, run.length)
            run.setLength(0)
        }
        for (col in 0 until frame.cols) {
            val length = frame.textLength(row, col)
            if (length == 0) {
                flush()
                continue
            }
            val start = frame.textStart(row, col)
            val fg = frame.fg(row, col)
            val decorations = frame.decorations(row, col)
            val width = frame.width(row, col)
            val single = length == 1 && text[start].code in ASCII_PRINTABLE && width == 1
            if (single && run.isNotEmpty() && fg == runFg && decorations == runDecorations) {
                run.append(text[start])
                continue
            }
            flush()
            if (single) {
                run.append(text[start])
                runStart = col
                runFg = fg
                runDecorations = decorations
            } else {
                drawText(canvas, text.substring(start, start + length), col, top, fg, decorations, max(1, width))
            }
        }
        flush()
    }

    @Suppress("LongParameterList")
    private fun drawText(
        canvas: Canvas,
        value: String,
        col: Int,
        top: Float,
        fg: Int,
        decorations: Int,
        cells: Int,
    ) {
        paint.color = opaque(fg)
        paint.typeface = if (decorations and FLAG_BOLD != 0) bold else regular
        paint.textSkewX = if (decorations and FLAG_ITALIC != 0) ITALIC_SKEW else 0f
        val x = col * cellWidth
        val available = cells * cellWidth
        // Fallback glyphs (emoji, symbols) may be wider than their cells: squeeze them in.
        val measured = paint.measureText(value)
        if (measured > available * OVERFLOW_TOLERANCE && measured > 0f) {
            canvas.save()
            canvas.scale(available / measured, 1f, x, top)
            canvas.drawText(value, x, top + baseline, paint)
            canvas.restore()
        } else {
            canvas.drawText(value, x, top + baseline, paint)
        }
        val line = max(1f, density)
        stroke.color = paint.color
        stroke.strokeWidth = line
        if (decorations and FLAG_UNDERLINE != 0) {
            canvas.drawLine(x, top + cellHeight - line, x + available, top + cellHeight - line, stroke)
        }
        if (decorations and FLAG_STRIKETHROUGH != 0) {
            canvas.drawLine(x, top + cellHeight / 2, x + available, top + cellHeight / 2, stroke)
        }
        if (decorations and FLAG_OVERLINE != 0) canvas.drawLine(x, top + line, x + available, top + line, stroke)
    }

    /** Block cursors arrive already coloured in the frame; the others are drawn over their cell. */
    private fun drawCursor(
        canvas: Canvas,
        frame: FrameView,
    ) {
        val x = frame.cursorX
        val y = frame.cursorY
        if (x < 0 || y < 0) return
        val left = x * cellWidth
        val top = y * cellHeight
        val line = max(2f, 2 * density)
        fill.color = opaque(frame.cursorColor)
        stroke.color = fill.color
        stroke.strokeWidth = max(1f, density)
        val shape = if (!hasFocus() && frame.cursorShape == SHAPE_BLOCK) SHAPE_HOLLOW else frame.cursorShape
        when (shape) {
            SHAPE_BAR -> canvas.drawRect(left, top, left + line, top + cellHeight, fill)
            SHAPE_UNDERLINE -> canvas.drawRect(left, top + cellHeight - line, left + cellWidth, top + cellHeight, fill)
            SHAPE_HOLLOW -> canvas.drawRect(left, top, left + cellWidth - 1, top + cellHeight - 1, stroke)
            else -> Unit
        }
    }

    // ---- keyboard -------------------------------------------------------------

    private fun updateFocus() {
        if (!isAttachedToWindow) return
        if (wantsFocus) {
            if (requestFocus()) post { inputManager.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT) }
        } else if (hasFocus()) {
            inputManager.hideSoftInputFromWindow(windowToken, 0)
            clearFocus()
        }
    }

    override fun onCheckIsTextEditor(): Boolean = true

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_FULLSCREEN or
            EditorInfo.IME_ACTION_NONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        outAttrs.initialSelStart = 0
        outAttrs.initialSelEnd = 0
        return TerminalInputConnection(this, ::emit) { event -> onKeyDown(event.keyCode, event) }
    }

    override fun onKeyDown(
        keyCode: Int,
        event: KeyEvent,
    ): Boolean {
        val applicationCursor =
            session?.use(false) {
                TerminalNative.state(it)[StateIndex.FLAGS] and StateIndex.APPLICATION_CURSOR != 0L
            } ?: false
        val data = TerminalKeys.encode(keyCode, event, applicationCursor) ?: return super.onKeyDown(keyCode, event)
        emit(data)
        return true
    }

    private fun emit(data: String) {
        val terminal = session ?: return
        val generation = terminal.use(-1L) { TerminalNative.state(it)[StateIndex.GENERATION] }
        terminal.stats.inputSent(generation)
        // Typing returns the view to the live screen, as a terminal does.
        terminal.use(Unit) { TerminalNative.scrollToBottom(it) }
        onInput(mapOf("data" to data))
    }

    // ---- gestures ---------------------------------------------------------------

    private var selecting = false
    private var anchor = Pair(0, 0)
    private var scrollRemainder = 0f

    private fun cellAt(
        x: Float,
        y: Float,
    ): Pair<Int, Int> {
        val grid = lastGrid ?: Pair(1, 1)
        val col = floor(x / cellWidth).toInt().coerceIn(0, grid.first - 1)
        val row = floor(y / cellHeight).toInt().coerceIn(0, grid.second - 1)
        return Pair(col, row)
    }

    private val gestures =
        GestureDetector(
            context,
            object : GestureDetector.SimpleOnGestureListener() {
                override fun onDown(e: MotionEvent): Boolean = true

                @Suppress("ReturnCount")
                override fun onSingleTapUp(e: MotionEvent): Boolean {
                    val terminal = session ?: return true
                    if (terminal.use(false) { TerminalNative.hasSelection(it) }) {
                        terminal.use(Unit) { TerminalNative.clearSelection(it) }
                        onSelection(mapOf("active" to false, "x" to e.x / density, "y" to e.y / density))
                        return true
                    }
                    val (col, row) = cellAt(e.x, e.y)
                    val uri = terminal.use(null) { TerminalNative.hyperlinkAt(it, col, row) }
                    if (uri != null) onLink(mapOf("uri" to uri)) else onPress(mapOf<String, Any>())
                    return true
                }

                override fun onLongPress(e: MotionEvent) {
                    val terminal = session ?: return
                    val (col, row) = cellAt(e.x, e.y)
                    if (terminal.use(false) { TerminalNative.selectWordAt(it, col, row) }) {
                        selecting = true
                        anchor = Pair(col, row)
                        performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
                        onSelection(mapOf("active" to true, "x" to e.x / density, "y" to e.y / density))
                    }
                }

                override fun onScroll(
                    e1: MotionEvent?,
                    e2: MotionEvent,
                    distanceX: Float,
                    distanceY: Float,
                ): Boolean {
                    if (selecting || abs(distanceY) < abs(distanceX)) return false
                    scrollRemainder += distanceY
                    val rows = (scrollRemainder / cellHeight).toInt()
                    if (rows != 0) {
                        scrollRemainder -= rows * cellHeight
                        // Dragging down (negative distance) shows older lines.
                        session?.use(Unit) { TerminalNative.scrollViewport(it, rows) }
                    }
                    return true
                }
            },
        )

    @Suppress("ReturnCount")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (selecting && event.actionMasked == MotionEvent.ACTION_MOVE) {
            val (col, row) = cellAt(event.x, event.y)
            session?.use(Unit) { TerminalNative.selectRange(it, anchor.first, anchor.second, col, row) }
            return true
        }
        if (selecting && event.actionMasked == MotionEvent.ACTION_UP) {
            selecting = false
            onSelection(mapOf("active" to true, "x" to event.x / density, "y" to event.y / density))
            return true
        }
        if (event.actionMasked == MotionEvent.ACTION_DOWN) scrollRemainder = 0f
        return gestures.onTouchEvent(event) || super.onTouchEvent(event)
    }

    // ---- accessibility ----------------------------------------------------------

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.className = "android.widget.EditText"
        info.text = session?.use("") { TerminalNative.visibleText(it) } ?: ""
        info.isEditable = true
    }

    /** 0xRRGGBB from the core as an opaque Android colour. */
    private fun opaque(rgb: Int): Int = rgb or OPAQUE

    /** Reads `TerminalNative.snapshot`'s int layout. */
    private class FrameView(
        private val meta: IntArray,
    ) {
        val cols = meta[META_COLS]
        val rows = meta[META_ROWS]
        val cursorX = meta[META_CURSOR_X]
        val cursorY = meta[META_CURSOR_Y]
        val cursorShape = meta[META_CURSOR_SHAPE]
        val cursorColor = meta[META_CURSOR_COLOR]
        val background = meta[META_BACKGROUND]
        val generation = meta[META_GENERATION]

        private fun at(
            row: Int,
            col: Int,
            field: Int,
        ) = meta[HEADER + (row * cols + col) * CELL + field]

        fun fg(
            row: Int,
            col: Int,
        ) = at(row, col, CELL_FG)

        fun bg(
            row: Int,
            col: Int,
        ) = at(row, col, CELL_BG)

        fun decorations(
            row: Int,
            col: Int,
        ) = at(row, col, CELL_FLAGS) and DECORATION_MASK

        fun width(
            row: Int,
            col: Int,
        ) = at(row, col, CELL_FLAGS) ushr WIDTH_SHIFT

        fun textStart(
            row: Int,
            col: Int,
        ) = at(row, col, CELL_TEXT_START)

        fun textLength(
            row: Int,
            col: Int,
        ) = at(row, col, CELL_TEXT_LENGTH)
    }

    private companion object {
        const val DEFAULT_FONT_SIZE = 13f
        const val HEADER = 8
        const val META_COLS = 0
        const val META_ROWS = 1
        const val META_CURSOR_X = 2
        const val META_CURSOR_Y = 3
        const val META_CURSOR_SHAPE = 4
        const val META_CURSOR_COLOR = 5
        const val META_BACKGROUND = 6
        const val META_GENERATION = 7
        const val CELL_FG = 0
        const val CELL_BG = 1
        const val CELL_FLAGS = 2
        const val CELL_TEXT_START = 3
        const val CELL_TEXT_LENGTH = 4
        const val CELL = 5
        const val WIDTH_SHIFT = 16
        const val DECORATION_MASK = 0xFFFF
        const val OPAQUE = 0xFF shl 24
        const val ITALIC_SKEW = -0.2f
        const val OVERFLOW_TOLERANCE = 1.05f
        val ASCII_PRINTABLE = 0x20..0x7e

        // TerminalCore.h CellFlag bits a frame cell's decorations may carry.
        const val FLAG_BOLD = 1
        const val FLAG_ITALIC = 2
        const val FLAG_UNDERLINE = 4
        const val FLAG_STRIKETHROUGH = 64
        const val FLAG_OVERLINE = 128

        // TerminalCore.h CursorShape.
        const val SHAPE_BLOCK = 0
        const val SHAPE_BAR = 1
        const val SHAPE_UNDERLINE = 2
        const val SHAPE_HOLLOW = 3
    }
}
