import ExpoModulesCore
import UIKit

/// Wraps the composer's text input and turns hardware-keyboard Return chords
/// into `onKeyCommand` events. UIKit collects key commands from the first
/// responder (the focused text view) up through its superviews, so this view
/// offers them while the input it wraps has focus. The software keyboard's
/// Return key never produces a key command and stays a newline, and so does
/// Shift+Return, which is not registered.
final class ComposerKeyCommandsView: ExpoView {
    let onKeyCommand = EventDispatcher()

    /// False offers no command at all.
    var keyCommandsEnabled = true
    /// False leaves plain Return to the text view (a newline); the chords stay.
    var returnSubmits = true

    private lazy var submitCommand = Self.returnCommand(
        title: "Send", modifiers: [], action: #selector(sendSubmit)
    )
    private lazy var chordCommands = [
        Self.returnCommand(title: "Send the other way", modifiers: .command, action: #selector(sendSubmitAlternate)),
        Self.returnCommand(
            title: "Steer first queued message", modifiers: [.command, .shift], action: #selector(sendSteerQueued)
        )
    ]

    override var keyCommands: [UIKeyCommand]? {
        guard keyCommandsEnabled else { return nil }
        return returnSubmits ? [submitCommand] + chordCommands : chordCommands
    }

    /// While an input method has marked (uncommitted) text, Return belongs to
    /// the composition: refusing the action lets the key reach the text view.
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        switch action {
        case #selector(sendSubmit), #selector(sendSubmitAlternate), #selector(sendSteerQueued):
            return keyCommandsEnabled && !isComposingText
        default:
            return super.canPerformAction(action, withSender: sender)
        }
    }

    @objc private func sendSubmit() {
        onKeyCommand(["command": "submit"])
    }

    @objc private func sendSubmitAlternate() {
        onKeyCommand(["command": "submitAlternate"])
    }

    @objc private func sendSteerQueued() {
        onKeyCommand(["command": "steerQueued"])
    }

    private var isComposingText: Bool {
        guard let input = Self.firstResponder(in: self) as? UITextInput else { return false }
        return input.markedTextRange != nil
    }

    private static func firstResponder(in view: UIView) -> UIView? {
        if view.isFirstResponder { return view }
        return view.subviews.lazy.compactMap { firstResponder(in: $0) }.first
    }

    private static func returnCommand(
        title: String, modifiers: UIKeyModifierFlags, action: Selector
    ) -> UIKeyCommand {
        let command = UIKeyCommand(
            title: title, action: action, input: "\r", modifierFlags: modifiers, discoverabilityTitle: title
        )
        // Return in a text view is system behaviour (a newline); without this
        // the text view would take a hardware Return before the command.
        command.wantsPriorityOverSystemBehavior = true
        return command
    }
}
