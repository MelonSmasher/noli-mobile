import { describe, expect, it } from "vite-plus/test";
import type { AlertButton } from "react-native";

import { confirmResetSettings, reportUnreadableSettings, type ShowAlert } from "./resetSettings";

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
      return Promise.resolve(true);
    };

    reportUnreadableSettings(alert, reset);
    press("Not now");
    expect(resets).toBe(0);

    press("Reset Settings…");
    expect(shown.at(-1)?.title).toBe("Reset settings?");
    expect(shown.at(-1)?.buttons.find((button) => button.text === "Reset Settings")?.style).toBe(
      "destructive",
    );
    press("Cancel");
    expect(resets).toBe(0);

    confirmResetSettings(alert, reset);
    press("Reset Settings");
    expect(resets).toBe(1);
    await Promise.resolve();
    expect(shown.at(-1)?.title).toBe("Reset settings?");
  });

  it("says so when the reset fails", async () => {
    const { alert, shown, press } = recordAlerts();
    let settled!: () => void;
    const failed = new Promise<boolean>((resolve) => {
      settled = () => resolve(false);
    });

    confirmResetSettings(alert, () => failed);
    press("Reset Settings");
    settled();
    await failed;
    await Promise.resolve();
    expect(shown.at(-1)?.title).toBe("Noli couldn’t reset its settings");
  });
});
