import { describe, expect, it } from "vite-plus/test";
import type { AlertButton } from "react-native";

import {
  confirmResetSettings,
  reportUnreadableSettings,
  runConfirmedReset,
  type ResetOutcome,
  type ShowAlert,
} from "./resetSettings";

function recordAlerts() {
  const shown: Array<{ readonly title: string; readonly buttons: readonly AlertButton[] }> = [];
  const alert: ShowAlert = (title, _message, buttons) => {
    shown.push({ title, buttons: buttons ?? [] });
  };
  const press = (label: string) => {
    const button = shown.at(-1)?.buttons.find((candidate) => candidate.text === label);
    if (!button) throw new Error(`no "${label}" button on "${shown.at(-1)?.title}"`);
    button.onPress?.();
  };
  return { alert, shown, press };
}

describe("resetting settings that can't be read", () => {
  it("resets only from the confirmation's destructive button", async () => {
    const { alert, shown, press } = recordAlerts();
    let resets = 0;
    const reset = () => {
      resets += 1;
      return Promise.resolve<ResetOutcome>("reset");
    };

    reportUnreadableSettings(alert, reset);
    press("Not now");
    expect(resets).toBe(0);

    press("Reset settings…");
    expect(shown.at(-1)?.title).toBe("Reset settings?");
    expect(shown.at(-1)?.buttons.find((button) => button.text === "Reset settings")?.style).toBe(
      "destructive",
    );
    press("Cancel");
    expect(resets).toBe(0);

    confirmResetSettings(alert, reset);
    press("Reset settings");
    expect(resets).toBe(1);
  });

  it.each([
    ["reset", null],
    ["readable", "Noli can read its settings again, so nothing was reset."],
    ["failed", "Noli couldn’t reset its settings"],
  ] as const)("tells the user only what didn't go as asked: %s", async (outcome, title) => {
    const { alert, shown } = recordAlerts();

    await runConfirmedReset(alert, () => Promise.resolve<ResetOutcome>(outcome));
    expect(shown.at(-1)?.title ?? null).toBe(title);
  });

  it("counts a reset that throws as failed", async () => {
    const { alert, shown } = recordAlerts();

    await runConfirmedReset(alert, () => Promise.reject(new Error("keychain unavailable")));
    expect(shown.at(-1)?.title).toBe("Noli couldn’t reset its settings");
  });
});
