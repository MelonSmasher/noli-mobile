/**
 * Noli brand marks, icons and motion: renderers for the
 * geometry, frame tables and clock constants of @melonsmasher/noli-presentation,
 * driven by one shared animation clock.
 */
export { BrailleSpinner, OmpProgress, StreamingCursor } from "./Braille";
export {
  BrandClockProvider,
  MotionVisibility,
  useClockStatus,
  type ManualFrameSource,
} from "./clock/BrandClock";
export { EffortBrain } from "./EffortBrain";
export { Glow, TimelineSweep } from "./Glow";
export { NoliIcon, ProviderMark, type IconName, type ProviderMarkName } from "./NoliIcon";
export { NoliMark, NoliWordmark } from "./NoliLogo";
export { SubagentAvatar } from "./SubagentAvatar";
export {
  STATUS_GLYPH_SIZE,
  STATUS_KINDS,
  STATUS_TEXT,
  StatusGlyph,
  type StatusGlyphProps,
  type StatusKind,
} from "./StatusGlyph";
export { TaskGlyph } from "./TaskGlyph";
export { ThreadStatusGlyph, type ThreadStatusProps } from "./ThreadStatusGlyph";
