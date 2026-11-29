import type { ContextMenuItem } from "../../ui/ContextMenu";
import type { TerminalStatus } from "./controller";
import { FONT_SIZES, stepFontSize, type TerminalPreferences } from "./preferences";

export type TerminalMenuId =
  /** The inline text-size group; never reported (ContextMenu reports leaves only). */
  | "textSize"
  | "smaller"
  | "larger"
  | `session:${number}`
  | "new"
  | "close"
  | "restart"
  | "adaptive"
  | "always"
  | "never"
  | "integration"
  | "about";

export interface TerminalMenuInput {
  readonly machineLabel: string;
  readonly online: boolean;
  readonly tabs: readonly { readonly id: number; readonly status: TerminalStatus }[];
  readonly active: number | null;
  readonly preferences: TerminalPreferences;
}

/** What a shell is doing, in the menu's session rows (T3 `getTerminalStatusLabel`). */
export function terminalStatusLabel(status: TerminalStatus): string {
  switch (status) {
    case "starting":
      return "Starting";
    case "live":
      return "Ready";
    case "reconnecting":
      return "Reconnecting";
    case "exited":
      return "Exited";
    case "missing":
      return "Closed by the machine";
    case "limit":
      return "Not started";
    case "failed":
      return "Error";
    case "closed":
      return "Closed";
  }
}

/**
 * The terminal options menu, laid out as T3's `ThreadTerminalRouteScreen`
 * header: text size first, then each shell (the selected one checked), then
 * "Open new terminal"; Noli's own shell and echo settings follow.
 */
export function terminalMenu({
  machineLabel,
  online,
  tabs,
  active,
  preferences,
}: TerminalMenuInput): ContextMenuItem<TerminalMenuId>[] {
  const { fontSize, prediction, shellIntegration } = preferences;
  const smallest = FONT_SIZES[0];
  const largest = FONT_SIZES[FONT_SIZES.length - 1]!;
  return [
    {
      id: "textSize",
      title: "Text size",
      inline: true,
      items: [
        {
          id: "smaller",
          title: `A- ${stepFontSize(fontSize, -1)} pt`,
          disabled: fontSize <= smallest,
        },
        {
          id: "larger",
          title: `A+ ${stepFontSize(fontSize, 1)} pt`,
          disabled: fontSize >= largest,
        },
      ],
    },
    ...tabs.map((tab, index): ContextMenuItem<TerminalMenuId> => ({
      id: `session:${tab.id}`,
      title: `Shell ${index + 1}`,
      subtitle: terminalStatusLabel(tab.status),
      checked: tab.id === active,
    })),
    {
      id: "new",
      title: "Open new terminal",
      subtitle: `Start another shell on ${machineLabel}`,
      disabled: !online,
    },
    { id: "close", title: "Close terminal", destructive: true, disabled: active === null },
    { id: "restart", title: "Restart shell", disabled: active === null || !online },
    {
      id: "adaptive",
      title: "Predict echo on slow links",
      checked: prediction === "adaptive",
    },
    { id: "always", title: "Always predict echo", checked: prediction === "always" },
    { id: "never", title: "Never predict echo", checked: prediction === "never" },
    {
      id: "integration",
      title: "Shell integration for new shells",
      checked: shellIntegration,
    },
    { id: "about", title: "About terminals" },
  ];
}
