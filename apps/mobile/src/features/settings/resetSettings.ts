import { msg } from "gt-react-native";
import type { AlertButton } from "react-native";

import { m } from "../../i18n/messages";

/** `Alert.alert`: the system alert, as the app's dialog host may not be mounted yet. */
export type ShowAlert = (title: string, message?: string, buttons?: AlertButton[]) => void;

/** Reset; kept because the stored copy reads again by then; or the reset failed. */
export type ResetOutcome = "reset" | "readable" | "failed";

/** Resets the unreadable stored settings to the defaults. */
export type ResetSettings = () => Promise<ResetOutcome>;

/** Says the stored settings can't be read, and offers the reset that ends it if it lasts. */
export function reportUnreadableSettings(alert: ShowAlert, reset: ResetSettings): void {
  alert(
    m(msg("Noli can’t read its settings")),
    m(
      msg(
        "Your settings on this device are kept, but Noli can’t read them right now, so it shows their defaults and won’t save changes to them. Close Noli and open it again. If this keeps happening, reset them.",
      ),
    ),
    [
      { text: m(msg("Not now")), style: "cancel" },
      {
        text: m(msg("Reset settings…")),
        style: "destructive",
        onPress: () => confirmResetSettings(alert, reset),
      },
    ],
  );
}

/** Asks first: only its destructive button resets the stored settings. */
export function confirmResetSettings(alert: ShowAlert, reset: ResetSettings): void {
  alert(
    m(msg("Reset settings?")),
    m(
      msg(
        "Noli’s settings on this device go back to their defaults, including language, appearance and installed themes, Radio favourites, saved views and favourite models. Threads, drafts, paired machines and the settings on those machines are not affected.",
      ),
    ),
    [
      { text: m(msg("Cancel")), style: "cancel" },
      {
        text: m(msg("Reset settings")),
        style: "destructive",
        onPress: () => void runConfirmedReset(alert, reset),
      },
    ],
  );
}

/** The confirmed reset, then what the user is told: nothing when it reset. */
export async function runConfirmedReset(alert: ShowAlert, reset: ResetSettings): Promise<void> {
  const outcome = await reset().catch((): ResetOutcome => "failed");
  if (outcome === "reset") return;
  if (outcome === "readable") {
    alert(m(msg("Noli can read its settings again, so nothing was reset.")));
    return;
  }
  alert(
    m(msg("Noli couldn’t reset its settings")),
    m(msg("Close Noli, open it again and try again.")),
  );
}
