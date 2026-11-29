import { SymbolView, type AndroidSymbol, type SFSymbol } from "expo-symbols";

/**
 * System icons for native chrome (header items, capsule, sheet controls, row
 * chevrons): SF Symbols on iOS, Material Symbols on Android. Content
 * icons are Noli's own.
 */
export const ICONS = {
  settings: { ios: "gearshape", android: "settings" },
  search: { ios: "magnifyingglass", android: "search" },
  filter: { ios: "line.3.horizontal.decrease.circle", android: "filter_list" },
  /** The filter button while any filter is on (T3 HomeHeader: the filled glyph). */
  filterActive: { ios: "line.3.horizontal.decrease.circle.fill", android: "filter_alt" },
  compose: { ios: "square.and.pencil", android: "edit_square" },
  /** Home's top bar: usage and fleet metrics. */
  metrics: { ios: "chart.bar", android: "bar_chart" },
  /** New thread's "No project" row (T3 NewTaskRouteScreen: text.bubble). */
  chat: { ios: "text.bubble", android: "chat_bubble" },
  more: { ios: "ellipsis.circle", android: "more_vert" },
  terminal: { ios: "apple.terminal", android: "terminal" },
  changes: { ios: "plusminus", android: "difference" },
  close: { ios: "xmark", android: "close" },
  /** The Changes screen's Git menu (T3 ThreadGitControls' glyph). */
  git: { ios: "point.topleft.down.curvedto.point.bottomright.up", android: "commit" },
  chevronRight: { ios: "chevron.right", android: "chevron_right" },
  chevronDown: { ios: "chevron.down", android: "expand_more" },
  chevronUp: { ios: "chevron.up", android: "expand_less" },
  chevronLeft: { ios: "chevron.left", android: "chevron_left" },
  stop: { ios: "stop.circle", android: "stop_circle" },
  add: { ios: "plus", android: "add" },
  check: { ios: "checkmark", android: "check" },
  radio: { ios: "radio", android: "radio" },
  pair: { ios: "qrcode.viewfinder", android: "qr_code_scanner" },
  machine: { ios: "desktopcomputer", android: "computer" },
  warning: { ios: "exclamationmark.triangle", android: "warning" },
  info: { ios: "info.circle", android: "info" },
  clock: { ios: "clock", android: "schedule" },
  files: { ios: "list.bullet", android: "list" },
  viewed: { ios: "checkmark.circle.fill", android: "check_circle" },
  unviewed: { ios: "circle", android: "radio_button_unchecked" },
  addToMessage: { ios: "text.bubble", android: "add_comment" },
} as const satisfies Record<string, { ios: SFSymbol; android: AndroidSymbol }>;

export type IconName = keyof typeof ICONS;

export interface IconProps {
  readonly name: IconName;
  readonly color: string;
  readonly size?: number;
}

export function Icon({ name, color, size = 20 }: IconProps) {
  return <SymbolView name={ICONS[name]} tintColor={color} size={size} type="monochrome" />;
}
