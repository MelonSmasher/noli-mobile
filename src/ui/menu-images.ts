import type { ForgeKind } from "@melonsmasher/noli-contracts";

/**
 * Native images for menu items, generated at prebuild by
 * plugins/withMenuIcons.cjs from Noli's icons: the forge
 * marks and Tasks glyph, the thread menu's Find (`search`),
 * Terminal (`terminal`), Agents (`ghost`, desktop's agents tool), Session
 * (`brain`, desktop's session controls) and Radio (desktop's radio), and the
 * Changes screen's Git menu: the branch (`branch`), Commit
 * (`check`) and Push (`up`), the Noli glyphs for T3's checkmark and up-arrow,
 * and Create review (`pr`).
 */
export const MENU_IMAGES = {
  gitlab: "noli_menu_gitlab",
  github: "noli_menu_github",
  tasks: "noli_menu_tasks",
  find: "noli_menu_search",
  terminal: "noli_menu_terminal",
  agents: "noli_menu_ghost",
  session: "noli_menu_brain",
  radio: "noli_menu_radio",
  branch: "noli_menu_branch",
  commit: "noli_menu_check",
  push: "noli_menu_up",
  review: "noli_menu_pr",
} as const satisfies Record<
  | ForgeKind
  | "tasks"
  | "find"
  | "terminal"
  | "agents"
  | "session"
  | "radio"
  | "branch"
  | "commit"
  | "push"
  | "review",
  string
>;
