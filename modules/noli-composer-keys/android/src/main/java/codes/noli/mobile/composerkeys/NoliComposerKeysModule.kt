package codes.noli.mobile.composerkeys

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `NoliComposerKeys`: the composer's hardware-keyboard wrapper view
 * (`modules/noli-composer-keys/src/ComposerKeyCommands.tsx`) and the app's
 * shortcut wrapper (`src/AppKeyCommands.tsx`).
 */
class NoliComposerKeysModule : Module() {
    override fun definition() =
        ModuleDefinition {
            Name("NoliComposerKeys")

            View(ComposerKeyCommandsView::class) {
                Events("onKeyCommand")

                Prop("keyCommandsEnabled") { view: ComposerKeyCommandsView, enabled: Boolean ->
                    view.keyCommandsEnabled = enabled
                }

                Prop("returnSubmits") { view: ComposerKeyCommandsView, returnSubmits: Boolean ->
                    view.returnSubmits = returnSubmits
                }
            }

            View(AppKeyCommandsView::class) {
                Events("onAppCommand")

                Prop("shortcutsEnabled") { view: AppKeyCommandsView, enabled: Boolean ->
                    view.shortcutsEnabled = enabled
                }
            }
        }
}
