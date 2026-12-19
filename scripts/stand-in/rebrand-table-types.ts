// STAND-IN, deleted with ./rebrand.ts: the table interface Noli's `scripts/lib/rebrand-table.ts`
// exports once it carries the table parameters.
import type { ContentRule } from "../../noli/scripts/lib/rebrand-table.ts";

/**
 * What a table module for `rebrand.ts --table` and `check-identity.ts --table` exports. Another
 * tree (the phone app) brings its own paths, catalogs and built artifacts, and reuses Noli's text
 * rules so every name stays the same.
 */
export interface RebrandTable {
  readonly REMOVED_PATHS: ReadonlyArray<string>;
  readonly KEPT_PATHS: ReadonlyArray<RegExp>;
  /**
   * Kept files that still follow their renamed directory, as a module's licence follows the
   * module: the file's name and text stay upstream's.
   */
  readonly KEPT_PATHS_FOLLOWING_DIRECTORY?: ReadonlyArray<RegExp>;
  readonly I18N_APPS: ReadonlyArray<{ readonly dir: string; readonly catalogs: string }>;
  /** Applied ahead of `CONTENT_RULES`, so they see upstream's text first. */
  readonly EXTRA_RULES?: ReadonlyArray<ContentRule>;
  readonly BUILT_ROOTS: ReadonlyArray<string>;
  readonly BUILT_EXTENSIONS: RegExp;
}
