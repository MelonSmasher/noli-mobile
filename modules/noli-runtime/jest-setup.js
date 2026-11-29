// @ts-check
// The runtime is native-only: its behaviour is tested against the real Mesh
// Core library on the simulator and emulator (ios/Tests, android/src/androidTest).
// Under Jest the module opens and never reports a status, which is what a
// node with no network shows: screens render their "starting" state.
const unknownMachine = async () => {
  throw Object.assign(
    new Error('{"class":"input","code":"machine.unknown","message":"Unknown machine."}'),
    { code: "client_error" },
  );
};
globalThis.expo ??= /** @type {any} */ ({});
globalThis.expo.modules ??= {};
/* global jest */
// expo-crypto loads native AES classes at import; the data layer
// (DataProvider) only needs random bytes for ids.
jest.mock("expo-crypto", () => ({
  getRandomBytes: (/** @type {number} */ length) =>
    new Uint8Array(require("node:crypto").randomBytes(length)),
}));
globalThis.expo.modules.NoliRuntime = {
  start: async () => ({ abiVersion: 1, opens: 1, opened: true }),
  enable: async () => null,
  login: async () => null,
  disconnect: async () => null,
  nextStatus: () => new Promise(() => undefined),
  discover: async () => null,
  pairStart: async () => {
    throw Object.assign(new Error("No such peer."), { code: "state" });
  },
  pairConfirm: async () => null,
  pairCancel: async () => null,
  forget: async () => null,
  reset: async () => null,
  acknowledgeStateReset: async () => null,
  status: () => new Promise(() => undefined),
  discardProtectedState: async () => null,
  machines: async () => JSON.stringify({ revision: "0", machines: [] }),
  nextMachines: () => new Promise(() => undefined),
  reconnect: async () => null,
  wake: async () => null,
  call: unknownMachine,
  admit: unknownMachine,
  dispatch: unknownMachine,
  operationStatus: unknownMachine,
  openStream: async () => "1",
  closeStream: async () => null,
  nextBatch: () => new Promise(() => undefined),
  diagnostics: async () => ({
    opens: 1,
    open: true,
    waiters: 1,
    statusSeq: "0",
    lifecycle: "foreground",
    networkReports: 0,
    lastNetworkError: null,
    network: "unknown",
    openFds: 0,
    moduleInstances: 1,
    liveModules: 1,
    client: true,
    consumers: 0,
  }),
  // `networkChanged` never fires under Jest: the network never changes.
  addListener: () => ({ remove: () => undefined }),
};
