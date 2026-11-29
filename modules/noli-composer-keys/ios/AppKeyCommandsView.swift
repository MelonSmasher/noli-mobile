import ExpoModulesCore
import UIKit

/// Wraps the whole app and offers its hardware-keyboard shortcuts as
/// `onAppCommand` events: ⌘N new thread, ⌘F search, ⌘,
/// settings, ⌘[ back and ⌘↓ jump to latest. UIKit asks the first responder
/// and its ancestors for key commands, so this view takes first responder
/// whenever no text input holds it (at launch and when an input ends
/// editing); while an input is focused it is still an ancestor. The
/// composer's Return chords stay ComposerKeyCommandsView's.
final class AppKeyCommandsView: ExpoView {
    let onAppCommand = EventDispatcher()

    var shortcutsEnabled = true

    private lazy var commands: [UIKeyCommand] = [
        Self.command("New thread", input: "n", action: #selector(newThread)),
        Self.command("Search", input: "f", action: #selector(search)),
        Self.command("Settings", input: ",", action: #selector(settings)),
        Self.command("Back", input: "[", action: #selector(back)),
        Self.command("Jump to latest", input: UIKeyCommand.inputDownArrow, action: #selector(jumpToLatest))
    ]

    private var observers: [NSObjectProtocol] = []

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        for name in [UITextField.textDidEndEditingNotification, UITextView.textDidEndEditingNotification] {
            observers.append(
                NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    // Afterwards, so this never takes focus from an input that just got it.
                    DispatchQueue.main.async { self?.claimFocus() }
                }
            )
        }
    }

    deinit {
        observers.forEach(NotificationCenter.default.removeObserver)
    }

    override var canBecomeFirstResponder: Bool { shortcutsEnabled }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { DispatchQueue.main.async { [weak self] in self?.claimFocus() } }
    }

    override var keyCommands: [UIKeyCommand]? {
        shortcutsEnabled ? commands : nil
    }

    /// Takes first responder only when no text input has it.
    private func claimFocus() {
        guard shortcutsEnabled, let window else { return }
        if Self.editingInput(in: window) == nil { becomeFirstResponder() }
    }

    private static func editingInput(in view: UIView) -> UIView? {
        if view.isFirstResponder, view is UITextInput { return view }
        return view.subviews.lazy.compactMap { editingInput(in: $0) }.first
    }

    @objc private func newThread() { onAppCommand(["command": "newThread"]) }
    @objc private func search() { onAppCommand(["command": "search"]) }
    @objc private func settings() { onAppCommand(["command": "settings"]) }
    @objc private func back() { onAppCommand(["command": "back"]) }
    @objc private func jumpToLatest() { onAppCommand(["command": "jumpToLatest"]) }

    private static func command(_ title: String, input: String, action: Selector) -> UIKeyCommand {
        let command = UIKeyCommand(
            title: title, action: action, input: input, modifierFlags: .command, discoverabilityTitle: title
        )
        // ⌘F is also UIKit's Find, and ⌘[ its Back, wherever a responder offers them.
        command.wantsPriorityOverSystemBehavior = true
        return command
    }
}
