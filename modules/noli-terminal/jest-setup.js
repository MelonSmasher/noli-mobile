// @ts-check
// The renderer is native-only: its behaviour is tested against the real
// libghostty-vt core on the simulator and emulator (ios/Tests,
// android/src/androidTest) and by cpp/test. Under Jest the module loads but
// has no renderer: `create` returns 0, so a terminal reports that it could
// not start, and the logic's tests use a headless xterm surface instead
// (src/features/terminal/testing).
globalThis.expo ??= /** @type {any} */ ({});
globalThis.expo.modules ??= {};
globalThis.expo.modules.NoliTerminal = {
  create: () => 0,
  destroy: () => undefined,
  feed: () => "",
  reset: () => undefined,
  state: () => [],
  row: () => null,
  setOverlay: () => undefined,
  setTheme: () => undefined,
  selectionText: () => null,
  clearSelection: () => undefined,
  scrollToBottom: () => undefined,
  visibleText: () => "",
  stats: () => ({ inputToPaintMs: [], frameMs: [], frames: 0 }),
  copyText: () => undefined,
  pasteText: async () => null,
};
