import { msg } from "gt-react-native";
import type { AlertButton } from "react-native";

import { m } from "../../i18n/messages";

/** `Alert.alert`: the system alert, as the app's dialog host may not be mounted yet. */
export type ShowAlert = (title: string, message?: string, buttons?: AlertButton[]) => void;

/** Resets the stored settings to the defaults, resolving whether it did. */
export type ResetSettings = () => Promise<boolean>;

/** Says the stored settings can't be read, and offers the reset that ends it if it lasts. */
export function reportUnreadableSettings(alert: ShowAlert, reset: ResetSettings): void {
  alert(
    m(msg("Noli can’t read its settings")),
    m(
      msg(
        "Your settings are kept, but Noli can’t read them right now, so it shows its defaults and won’t save changes to settings. Close Noli and open it again. If this keeps happening, reset the settings.",
      ),
    ),
    [
      { text: m(msg("Not now")), style: "cancel" },
      {
        text: m(msg("Reset Settings…")),
        style: "destructive",
        onPress: () => confirmResetSettings(alert, reset),
      },
    ],
  );
}

/** Asks first: only its destructive button discards the stored settings. */
export function confirmResetSettings(alert: ShowAlert, reset: ResetSettings): void {
  alert(
    m(msg("Reset settings?")),
    m(
      msg(
        "All of Noli’s settings go back to their defaults, including appearance and installed themes, Radio favourites, saved views and favourite models. Threads, drafts and paired machines are not affected.",
      ),
    ),
    [
      { text: m(msg("Cancel")), style: "cancel" },
      {
        text: m(msg("Reset Settings")),
        style: "destructive",
        onPress: () => {
          void reset()
            .catch(() => false)
            .then((done) => {
              if (done) return;
              alert(
                m(msg("Noli couldn’t reset its settings")),
                m(msg("Close Noli, open it again and try again.")),
              );
            });
        },
      },
    ],
  );
}
