import * as Haptics from "expo-haptics";

import type { TextFile } from "../../appearance/store";
import { playHaptic, setHapticsEnabled } from "../../ui/haptics";
import { DeviceSettingsStore, parseDeviceSettings } from "./device-settings";

jest.mock("expo-haptics", () => ({
  ...jest.requireActual<object>("expo-haptics"),
  impactAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
}));

function memoryFile(initial: string | null = null): TextFile & { text: string | null } {
  return {
    text: initial,
    read() {
      return this.text;
    },
    write(text) {
      this.text = text;
    },
  };
}

afterEach(() => {
  setHapticsEnabled(true);
  jest.clearAllMocks();
});

describe("device settings", () => {
  it("turns haptics off at once and keeps them off after a restart", () => {
    const file = memoryFile();
    const store = new DeviceSettingsStore(file, (settings) => setHapticsEnabled(settings.haptics));
    expect(store.get().haptics).toBe(true);
    playHaptic("selection");
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);

    store.set({ haptics: false });
    playHaptic("selection");
    playHaptic("pairingSucceeded");
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();

    // A new launch: haptics stay off from the first read, before Settings opens.
    setHapticsEnabled(true);
    const relaunched = new DeviceSettingsStore(file, (settings) =>
      setHapticsEnabled(settings.haptics),
    );
    expect(relaunched.get().haptics).toBe(false);
    playHaptic("selection");
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
  });

  it("tells subscribers and keeps a value whose save failed for this run", () => {
    const file = memoryFile();
    file.write = () => {
      throw new Error("disk full");
    };
    const store = new DeviceSettingsStore(file, () => undefined);
    const listener = jest.fn();
    store.subscribe(listener);
    store.set({ haptics: false });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get().haptics).toBe(false);
  });

  it("falls back field by field on a damaged file", () => {
    expect(parseDeviceSettings("{")).toEqual({ haptics: true });
    expect(parseDeviceSettings('{"haptics":"no"}')).toEqual({ haptics: true });
    expect(parseDeviceSettings('{"haptics":false,"other":1}')).toEqual({ haptics: false });
  });
});
