// @ts-check
// Recognition is native-only: the module is tested on the simulator and
// emulator (ios/Tests, android/src/androidTest). Under Jest it reports a
// phone without a speech recognizer, so composers show no microphone unless a
// test provides its own controller (src/features/voice).
const g = /** @type {{ expo?: { modules?: Record<string, unknown> } }} */ (globalThis);
g.expo ??= {};
g.expo.modules ??= {};
g.expo.modules.NoliVoice = {
  support: async () => ({ available: false, systemLanguage: "en-US", languages: [] }),
  permissions: async () => ({
    microphone: "undetermined",
    speech: "undetermined",
    canAskAgain: true,
  }),
  requestPermissions: async () => ({ microphone: "denied", speech: "denied", canAskAgain: false }),
  start: async () => {
    throw Object.assign(new Error("No speech recognizer under Jest"), { code: "no_recognizer" });
  },
  stop: () => undefined,
  cancel: () => undefined,
  setKeepSessionActive: () => undefined,
  addListener: () => ({ remove: () => undefined }),
  removeListener: () => undefined,
  removeAllListeners: () => undefined,
  emit: () => undefined,
  listenerCount: () => 0,
};
