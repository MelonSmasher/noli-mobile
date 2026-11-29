package codes.noli.mobile.composerkeys

import android.annotation.SuppressLint
import android.content.Context
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Wraps the whole app and turns hardware-keyboard shortcuts ([appCommandFor])
 * into `onAppCommand` events. Keys travel down the focused
 * chain, so this view takes focus itself whenever nothing inside has it (at
 * launch, and when an input loses focus); while an input is focused it is
 * that input's ancestor and sees the key first. Anything that isn't a
 * shortcut goes on, so the composer and terminal keep their own keys.
 */
@SuppressLint("ViewConstructor")
class AppKeyCommandsView(
    context: Context,
    appContext: AppContext,
) : ExpoView(context, appContext) {
    private val onAppCommand by EventDispatcher()

    var shortcutsEnabled = true

    /** The key code of the press turned into a shortcut, until its release. */
    private var heldKeyCode: Int? = null

    private val focusListener =
        ViewTreeObserver.OnGlobalFocusChangeListener { _, newFocus ->
            if (newFocus == null) post { claimFocus() }
        }

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        // Keyboard focus only: TalkBack and the focus highlight skip the wrapper.
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        defaultFocusHighlightEnabled = false
        descendantFocusability = ViewGroup.FOCUS_BEFORE_DESCENDANTS
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnGlobalFocusChangeListener(focusListener)
        post { claimFocus() }
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnGlobalFocusChangeListener(focusListener)
        super.onDetachedFromWindow()
    }

    /** Takes focus only when nothing in the window has it. */
    private fun claimFocus() {
        if (shortcutsEnabled && isAttachedToWindow && rootView.findFocus() == null) requestFocus()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == heldKeyCode) {
            // The rest of a press already turned into a shortcut: its repeats and release.
            if (event.action == KeyEvent.ACTION_UP) heldKeyCode = null
            return true
        }
        return sendCommand(event) || super.dispatchKeyEvent(event)
    }

    private fun sendCommand(event: KeyEvent): Boolean {
        val command =
            if (shortcutsEnabled && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                shortcutFor(event.keyCode, event.metaState, findFocus())
            } else {
                null
            }
        command?.let {
            heldKeyCode = event.keyCode
            onAppCommand(mapOf("command" to it.eventName))
        }
        return command != null
    }
}
