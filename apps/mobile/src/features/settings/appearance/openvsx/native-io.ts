import { CryptoDigestAlgorithm, digest } from "expo-crypto";
import { fetch } from "expo/fetch";

import { createOpenVsxIo } from "./io";

/** `expo/fetch` (streamed bodies, abort, manual redirects) and expo-crypto's SHA-256. */
export const nativeOpenVsxIo = createOpenVsxIo({
  fetch: (url, init) => fetch(url, init),
  // The core hands over ArrayBuffer-backed bytes (fetch bodies it concatenated).
  sha256: (bytes) => digest(CryptoDigestAlgorithm.SHA256, bytes as Uint8Array<ArrayBuffer>),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as number),
});
