/**
 * Shape of third-party-licenses.json, written by scripts/licences.ts and read
 * by Settings -> About -> Open source licences.
 */
export interface LicenceManifest {
  readonly schemaVersion: 1;
  /** Sorted by name, then version. */
  readonly entries: readonly LicenceEntry[];
  /** Licence texts keyed by the sha256 hex of the text, shared between entries. */
  readonly texts: Readonly<Record<string, string>>;
}

export interface LicenceEntry {
  /** npm = production dependency closure; asset = bundled file; native = linked native artifact. */
  readonly kind: "npm" | "asset" | "native";
  readonly name: string;
  readonly version: string;
  /** SPDX licence expression. */
  readonly license: string;
  /** Repository or homepage URL, when the package declares one. */
  readonly source: string | null;
  readonly textId: string;
}
