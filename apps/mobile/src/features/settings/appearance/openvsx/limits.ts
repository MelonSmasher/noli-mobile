// What saved themes may hold, read when preferences load. Kept apart from core.ts so loading
// preferences does not pull in the installer (fflate, jsonc-parser and the error schema).

/** The most variants one install may keep. */
export const MAX_THEMES = 40;

export const OPEN_LICENSES: ReadonlySet<string> = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MPL-2.0",
  "Unlicense",
]);
