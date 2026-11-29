import manifestJson from "../../third-party-licenses.json";
import type { LicenceManifest } from "./manifest";

// scripts/licences.ts generates the file and CI checks it against the
// dependency tree; the cast trusts that check rather than re-validating
// several hundred entries on every launch.
const manifest = manifestJson as LicenceManifest;
if (manifest.schemaVersion !== 1) {
  throw new Error(`Unsupported third-party-licenses.json schema ${String(manifest.schemaVersion)}`);
}

export const licenceManifest: LicenceManifest = manifest;
