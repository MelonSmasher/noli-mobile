import { CAPABILITIES, CLIENT_SCHEMA, SCHEMA_SHA256 } from "@melonsmasher/noli-contracts";
import type { VersionRange } from "@melonsmasher/noli-contracts";
import contractsPackage from "@melonsmasher/noli-contracts/package.json";

import pin from "../noli-contracts-provenance.json";

/** The Noli client contract this build was compiled against. */
export interface ContractsInfo {
  readonly version: string;
  /** noli commit the contracts release was built from. */
  readonly sourceCommit: string;
  readonly clientSchema: string;
  readonly clientSchemaSha256: string;
  /** The wire protocol versions this client speaks; servers list theirs in their descriptor. */
  readonly wireVersions: VersionRange;
  /** The UI API versions this client speaks. */
  readonly uiApiVersions: VersionRange;
}

// scripts/check-contracts-provenance.ts verifies in CI that the installed
// package is the tarball the noli release recorded for this source commit.
if (pin.version !== contractsPackage.version) {
  throw new Error(
    `noli-contracts-provenance.json pins ${pin.version} but ${contractsPackage.version} is installed`,
  );
}
const clientSchemaSha256 = SCHEMA_SHA256[CLIENT_SCHEMA];
if (clientSchemaSha256 === undefined) {
  throw new Error(`${contractsPackage.name} lists no SHA-256 for ${CLIENT_SCHEMA}`);
}

export const CONTRACTS: ContractsInfo = {
  version: contractsPackage.version,
  sourceCommit: pin.sourceCommit,
  clientSchema: CLIENT_SCHEMA,
  clientSchemaSha256,
  wireVersions: CAPABILITIES.wire_versions,
  uiApiVersions: CAPABILITIES.ui_api_versions,
};

/** "1" for a single version, "1–2" for a range. */
export function versionRange({ min, max }: VersionRange): string {
  return min === max ? String(min) : `${min}–${max}`;
}
