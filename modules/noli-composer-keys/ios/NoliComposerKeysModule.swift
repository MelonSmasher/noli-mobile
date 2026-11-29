import ExpoModulesCore

/// `NoliComposerKeys`: the composer's hardware-keyboard wrapper view
/// (`modules/noli-composer-keys/src/ComposerKeyCommands.tsx`) and the app's
/// shortcut wrapper (`src/AppKeyCommands.tsx`).
public final class NoliComposerKeysModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NoliComposerKeys")

        View(ComposerKeyCommandsView.self) {
            Events("onKeyCommand")

            Prop("keyCommandsEnabled") { (view: ComposerKeyCommandsView, enabled: Bool) in
                view.keyCommandsEnabled = enabled
            }

            Prop("returnSubmits") { (view: ComposerKeyCommandsView, returnSubmits: Bool) in
                view.returnSubmits = returnSubmits
            }
        }

        View(AppKeyCommandsView.self) {
            Events("onAppCommand")

            Prop("shortcutsEnabled") { (view: AppKeyCommandsView, enabled: Bool) in
                view.shortcutsEnabled = enabled
            }
        }
    }
}
