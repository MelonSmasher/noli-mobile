import type * as Expo from "expo";

import type * as Radio from "./radio";

import { serializeSettings, DEFAULT_SETTINGS } from "./settings";

/**
 * The production radio (`getRadio`) over the real module boundary
 * (`modules/noli-radio` → `requireNativeModule`): with the radio off, the
 * native module is never resolved, so the player, its audio session
 * observers and remote commands are never created.
 */
function loadRadio(settingsText: string | null) {
  const requireNativeModule = jest.fn((name: string) =>
    jest.requireActual<typeof Expo>("expo").requireNativeModule(name),
  );
  let radio!: typeof Radio;
  jest.isolateModules(() => {
    jest.doMock("expo", () => ({ ...jest.requireActual("expo"), requireNativeModule }));
    jest.doMock("./native-io", () => ({
      radioSettingsFile: {
        read: () => settingsText,
        write: (text: string) => (settingsText = text),
      },
      radioArtistFile: { read: () => null, write: () => undefined },
    }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    radio = require("./radio");
  });
  const radioLoads = () => requireNativeModule.mock.calls.filter(([name]) => name === "NoliRadio");
  return { radio: radio.getRadio(), radioLoads };
}

describe("the production radio", () => {
  it("does not resolve the native module while off, and does once turned on", () => {
    const { radio, radioLoads } = loadRadio(null);
    expect(radio.getSnapshot().settings.enabled).toBe(false);
    radio.play();
    radio.toggle();
    expect(radioLoads()).toHaveLength(0);

    const state = jest.spyOn(globalThis.expo.modules.NoliRadio, "state");
    radio.enable();
    expect(radioLoads()).toHaveLength(1);
    expect(state).toHaveBeenCalled();
  });

  it("resolves it at launch when the radio was left on", () => {
    const { radioLoads } = loadRadio(serializeSettings({ ...DEFAULT_SETTINGS, enabled: true }));
    expect(radioLoads()).toHaveLength(1);
  });
});
