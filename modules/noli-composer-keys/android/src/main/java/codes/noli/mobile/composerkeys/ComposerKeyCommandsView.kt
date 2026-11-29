package codes.noli.mobile.composerkeys

import android.annotation.SuppressLint
import android.content.Context
import android.view.KeyEvent
import android.view.inputmethod.BaseInputConnection
import android.widget.TextView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Wraps the composer's text input and turns hardware-keyboard Enter chords
 * ([commandFor]) into `onKeyCommand` events. Key events travel from the window
 * down to the focused view, so this ancestor sees them before the input does.
 * A consumed press's repeats and release are consumed too, so the input never
 * acts on half of it.
 */
@SuppressLint("ViewConstructor")
class ComposerKeyCommandsView(
    context: Context,
    appContext: AppContext,
) : ExpoView(context, appContext) {
    private val onKeyCommand by EventDispatcher()

    /** False turns no key into a command. */
    var keyCommandsEnabled = true

    /** False leaves plain Enter to the input (a newline); the chords stay. */
    var returnSubmits = true

    /** The key code of the press turned into a command, until its release. */
    private var heldKeyCode: Int? = null

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val held = event.keyCode == heldKeyCode
        return when {
            held && event.action == KeyEvent.ACTION_UP -> {
                heldKeyCode = null
                true
            }

            held && event.repeatCount > 0 -> {
                true
            }

            else -> {
                sendCommand(event) || super.dispatchKeyEvent(event)
            }
        }
    }

    private fun sendCommand(event: KeyEvent): Boolean {
        if (event.keyCode == heldKeyCode) heldKeyCode = null
        val command = commandOf(event) ?: return false
        heldKeyCode = event.keyCode
        onKeyCommand(mapOf("command" to command.eventName))
        return true
    }

    private fun commandOf(event: KeyEvent): KeyCommand? {
        if (!keyCommandsEnabled || event.action != KeyEvent.ACTION_DOWN || event.repeatCount > 0) return null
        val command =
            commandFor(
                keyCode = event.keyCode,
                metaState = event.metaState,
                flags = event.flags,
                isVirtual = event.device?.isVirtual == true,
                composing = isComposing(),
            )
        return command.takeUnless { it == KeyCommand.SUBMIT && !returnSubmits }
    }

    /** Whether the focused input has an open input-method composition. */
    private fun isComposing(): Boolean {
        val text = (findFocus() as? TextView)?.editableText ?: return false
        return BaseInputConnection.getComposingSpanStart(text) != -1
    }
}
