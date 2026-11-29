package codes.noli.mobile.terminal

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The JavaScript face of the terminals (`modules/noli-terminal/src/native.ts`).
 * Every terminal function is synchronous: the predictor reads the screen on
 * the JavaScript thread between keystrokes. Unknown handles read as empty and
 * writes to them are ignored, as a destroyed terminal's would be.
 */
class NoliTerminalModule : Module() {
    private val clipboard: ClipboardManager?
        get() = appContext.reactContext?.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager

    // Expo's module builder takes every JavaScript function in this one body.
    @Suppress("LongMethod", "CyclomaticComplexMethod")
    override fun definition() =
        ModuleDefinition {
            Name("NoliTerminal")

            Function("create") { cols: Int, rows: Int, scrollbackLines: Int ->
                TerminalRegistry.create(cols, rows, scrollbackLines)
            }

            Function("destroy") { handle: Int -> TerminalRegistry.destroy(handle) }

            Function("feed") { handle: Int, data: String ->
                TerminalRegistry.session(handle)?.use("") { TerminalNative.feed(it, data) } ?: ""
            }

            Function("reset") { handle: Int ->
                TerminalRegistry.session(handle)?.use(Unit) { TerminalNative.reset(it) }
            }

            Function("state") { handle: Int ->
                val state = TerminalRegistry.session(handle)?.use(null) { TerminalNative.state(it) }
                state?.map { it.toDouble() } ?: emptyList()
            }

            Function("row") { handle: Int, line: Int ->
                val row = TerminalRegistry.session(handle)?.use(null) { TerminalNative.row(it, line) }
                if (row == null) {
                    null
                } else {
                    @Suppress("UNCHECKED_CAST")
                    val chars = (row[0] as Array<String>).toList()
                    listOf(chars, (row[1] as IntArray).toList())
                }
            }

            Function("setOverlay") {
                handle: Int,
                cells: List<Int>,
                chars: List<String?>,
                caretLine: Int,
                caretCol: Int,
                ->
                TerminalRegistry.session(handle)?.use(Unit) {
                    TerminalNative.setOverlay(it, cells.toIntArray(), chars.toTypedArray(), caretLine, caretCol)
                }
            }

            Function("setTheme") { handle: Int, colors: List<Int> ->
                TerminalRegistry.session(handle)?.use(Unit) { TerminalNative.setTheme(it, colors.toIntArray()) }
            }

            Function("selectionText") { handle: Int ->
                TerminalRegistry.session(handle)?.use(null) { TerminalNative.selectionText(it) }
            }

            Function("clearSelection") { handle: Int ->
                TerminalRegistry.session(handle)?.use(Unit) { TerminalNative.clearSelection(it) }
            }

            Function("scrollToBottom") { handle: Int ->
                TerminalRegistry.session(handle)?.use(Unit) { TerminalNative.scrollToBottom(it) }
            }

            Function("visibleText") { handle: Int ->
                TerminalRegistry.session(handle)?.use("") { TerminalNative.visibleText(it) } ?: ""
            }

            Function("stats") { handle: Int ->
                TerminalRegistry.session(handle)?.stats?.snapshot()
                    ?: mapOf("inputToPaintMs" to emptyList<Double>(), "frameMs" to emptyList<Double>(), "frames" to 0)
            }

            // Copy and Paste of the selection and the key bar. Reading the
            // clipboard needs the app in the foreground, on the main thread.
            Function("copyText") { text: String ->
                clipboard?.setPrimaryClip(ClipData.newPlainText("Terminal", text))
            }

            AsyncFunction("pasteText") {
                val clip = clipboard?.primaryClip
                if (clip == null || clip.itemCount == 0) {
                    null
                } else {
                    appContext.reactContext?.let { clip.getItemAt(0).coerceToText(it)?.toString() }
                }
            }.runOnQueue(Queues.MAIN)

            View(NoliTerminalView::class) {
                Events("onInput", "onResize", "onSelection", "onLink", "onPress")

                Prop("handle") { view: NoliTerminalView, handle: Int -> view.handle = handle }
                Prop("fontFamily") { view: NoliTerminalView, family: String -> view.fontFamily = family }
                Prop("fontSize") { view: NoliTerminalView, size: Double -> view.fontSize = size.toFloat() }
                Prop("focused") { view: NoliTerminalView, focused: Boolean -> view.wantsFocus = focused }
            }
        }
}
