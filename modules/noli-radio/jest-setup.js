// @ts-check
// Playback is native-only: the engine is tested on the simulator and emulator
// (ios/Tests, android/src/androidTest). Under Jest the module reports a
// stopped player and never plays, which is what a fresh install shows.
globalThis.expo ??= /** @type {any} */ ({});
globalThis.expo.modules ??= {};
globalThis.expo.modules.NoliRadio = {
  play: () => undefined,
  pause: () => undefined,
  resume: () => undefined,
  stop: () => undefined,
  next: () => undefined,
  setQueue: () => undefined,
  setGain: () => undefined,
  setTrack: () => undefined,
  setSampling: () => undefined,
  readSamples: () => null,
  state: () => ({ status: "stopped", station: null, error: null, tapError: null }),
  setDiagnostics: () => undefined,
  setDictationHold: () => undefined,
  addListener: () => ({ remove: () => undefined }),
  removeListener: () => undefined,
  removeAllListeners: () => undefined,
  emit: () => undefined,
  listenerCount: () => 0,
};
