import { SymbolView, type AndroidSymbol, type SFSymbol } from "expo-symbols";

/**
 * The composer's control glyphs: SF Symbols on iOS, Material Symbols on
 * Android, like the shared `ui/Icon` map (kept here so the composer's set
 * does not collide with other features' additions).
 */
export const COMPOSER_ICONS = {
  send: { ios: "arrow.up", android: "arrow_upward" },
  steer: { ios: "arrow.turn.up.right", android: "turn_right" },
  queue: { ios: "text.badge.plus", android: "playlist_add" },
  stop: { ios: "stop.fill", android: "stop" },
  play: { ios: "play.fill", android: "play_arrow" },
  check: { ios: "checkmark", android: "check" },
  close: { ios: "xmark", android: "close" },
  attach: { ios: "paperclip", android: "attach_file" },
  camera: { ios: "camera", android: "photo_camera" },
  photo: { ios: "photo.on.rectangle", android: "photo_library" },
  document: { ios: "doc", android: "description" },
  paste: { ios: "doc.on.clipboard", android: "content_paste" },
  mic: { ios: "mic", android: "mic" },
  micFill: { ios: "mic.fill", android: "mic" },
  globe: { ios: "globe", android: "public" },
  pencil: { ios: "pencil", android: "edit" },
  trash: { ios: "trash", android: "delete" },
  grip: { ios: "line.3.horizontal", android: "drag_handle" },
  chevronDown: { ios: "chevron.down", android: "expand_more" },
  chevronUp: { ios: "chevron.up", android: "expand_less" },
  sendNow: { ios: "arrow.uturn.right", android: "redo" },
  restore: { ios: "arrow.uturn.backward", android: "undo" },
  offline: { ios: "icloud.slash", android: "cloud_off" },
  context: { ios: "text.quote", android: "format_quote" },
  file: { ios: "doc.text", android: "article" },
  thread: { ios: "number", android: "tag" },
  skill: { ios: "sparkles", android: "auto_awesome" },
  shield: { ios: "checkmark.shield", android: "verified_user" },
  wand: { ios: "wand.and.stars", android: "auto_fix_high" },
  expand: { ios: "arrow.up.left.and.arrow.down.right", android: "open_in_full" },
  walk: { ios: "figure.walk", android: "directions_walk" },
  brain: { ios: "brain", android: "psychology" },
  star: { ios: "star", android: "star" },
  search: { ios: "magnifyingglass", android: "search" },
  warning: { ios: "exclamationmark.triangle", android: "warning" },
  list: { ios: "list.bullet", android: "list" },
  clock: { ios: "clock", android: "schedule" },
  pause: { ios: "pause", android: "pause" },
} as const satisfies Record<string, { ios: SFSymbol; android: AndroidSymbol }>;

export type ComposerIconName = keyof typeof COMPOSER_ICONS;

export function ComposerIcon({
  name,
  color,
  size = 18,
}: {
  readonly name: ComposerIconName;
  readonly color: string;
  readonly size?: number;
}) {
  return <SymbolView name={COMPOSER_ICONS[name]} tintColor={color} size={size} type="monochrome" />;
}
