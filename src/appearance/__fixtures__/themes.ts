import type { Theme } from "@melonsmasher/noli-presentation/themes";

import catppuccin from "./catppuccin.json";
import dracula from "./dracula.json";
import edgeCases from "./edge-cases.json";

// The theme fixtures as the Open VSX core returns them. JSON imports widen
// `appearance` to string, so they are typed here once.

/** Dracula 2.25.1 (MIT) as installed from open-vsx.org: two dark variants. */
export const DRACULA_THEME = dracula as unknown as Theme;
/** Catppuccin for VSCode 3.19.0 (MIT) as installed from open-vsx.org: three dark, one light. */
export const CATPPUCCIN_THEME = catppuccin as unknown as Theme;
/** Synthetic derivation edge cases (transparent focus, shorthand colours, pane-only). */
export const EDGE_CASES_THEME = edgeCases as unknown as Theme;
