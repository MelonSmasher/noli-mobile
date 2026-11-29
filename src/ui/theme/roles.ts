import {
  paletteFor,
  type Appearance,
  type ThemeVariant,
} from "@melonsmasher/noli-presentation/themes";

import {
  contrastRatio,
  mix,
  over,
  parseColor,
  requireColor,
  toHex,
  toRgba,
  withContrast,
  type Rgba,
} from "./color";

/** Minimum WCAG contrast for every text role on every surface. */
export const TEXT_CONTRAST = 4.5;

/**
 * Dark cards sit between the screen and grouped sections (T3's order
 * screen < card < groupedSection). `--panel-raised` is mix(bg, fg, 0.07); half
 * of that keeps the card visibly lifted off the screen without matching the
 * section fill.
 */
export const DARK_CARD_MIX = 0.035;

/** Opacity of the separator line over its surface (T3: border at 55 %). */
const SEPARATOR_ALPHA = 0.55;
/** Tint over which native blur or Liquid Glass shows content (T3: 22 %). */
const GLASS_TINT_ALPHA = 0.22;

export type StatusTone = "ok" | "warn" | "bad" | "info" | "merged";

/**
 * Mobile colour roles. Every value is a colour string React Native and native
 * views accept. `*Text` roles are guaranteed TEXT_CONTRAST on screen,
 * groupedSection and card (and, for status and accent text, on their soft
 * fills over those surfaces).
 */
export interface MobileColors {
  readonly appearance: Appearance;
  readonly screen: string;
  readonly groupedSection: string;
  readonly card: string;
  readonly text: string;
  readonly text2: string;
  readonly muted: string;
  /** Decorative only (icons, rules); never for text. */
  readonly faint: string;
  readonly border: string;
  readonly separator: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly accentSoft: string;
  readonly accentText: string;
  readonly ok: string;
  readonly okSoft: string;
  readonly okText: string;
  readonly warn: string;
  readonly warnSoft: string;
  readonly warnText: string;
  readonly bad: string;
  readonly badSoft: string;
  readonly badText: string;
  readonly info: string;
  readonly infoSoft: string;
  readonly infoText: string;
  readonly merged: string;
  readonly mergedSoft: string;
  readonly mergedText: string;
  readonly userBubble: string;
  readonly userBubbleText: string;
  readonly composerBackground: string;
  readonly composerBorder: string;
  readonly composerBorderFocus: string;
  readonly glassTint: string;
  /** Shadow colour for light cards and glass floaters. */
  readonly shadow: string;
  readonly logoBody: string;
  readonly logoAccent: string;
  /** Code blocks and inline code (palette --panel-raised). */
  readonly codeBackground: string;
  /** Blockquote rules and strong dividers (palette --border-strong). */
  readonly borderStrong: string;
  /** Diff rows (palette --diff-*): translucent fills over the code background. */
  readonly diffAdd: string;
  readonly diffAddText: string;
  readonly diffDel: string;
  readonly diffDelText: string;
  readonly diffHunk: string;
  /** Hunk headers: muted, kept readable on the hunk fill. */
  readonly diffHunkText: string;
}

/** The roles that render text, for the contrast guarantee and its test. */
export const TEXT_ROLES = [
  "text",
  "text2",
  "muted",
  "accentText",
  "okText",
  "warnText",
  "badText",
  "infoText",
  "mergedText",
  "userBubbleText",
  "diffAddText",
  "diffDelText",
  "diffHunkText",
] as const satisfies readonly (keyof MobileColors)[];

/** The surfaces text roles must be readable on. */
export const TEXT_SURFACES = [
  "screen",
  "groupedSection",
  "card",
] as const satisfies readonly (keyof MobileColors)[];

/**
 * Maps a theme variant to the mobile roles (the mobile token table) and
 * enforces text contrast. Pure: any OpenVSX theme variant can be passed at
 * runtime.
 */
export function mobileColorsFor(variant: ThemeVariant): MobileColors {
  const palette = paletteFor(variant);
  const read = (name: string) => {
    const value = palette[name];
    if (value === undefined) throw new Error(`paletteFor() did not return ${name}`);
    return requireColor(value, name);
  };
  const dark = variant.appearance === "dark";

  const screen = read("--bg");
  const fg = read("--text");
  const groupedSection = dark ? read("--panel-raised") : read("--panel");
  const card = dark ? mix(screen, fg, DARK_CARD_MIX) : screen;
  const surfaces = [screen, groupedSection, card];

  const text = withContrast(fg, surfaces, fg, TEXT_CONTRAST);
  const readable = (color: Rgba, on: readonly Rgba[] = surfaces) =>
    toHex(withContrast(color, on, text, TEXT_CONTRAST));
  // A tone's soft fill is translucent; text on a pill sits on it over any surface.
  const softOver = (soft: Rgba) => surfaces.map((surface) => over(soft, surface));

  const tone = (name: StatusTone) => {
    const color = read(`--${name}`);
    const soft = read(`--${name}-soft`);
    return {
      color: toHex(color),
      soft: toRgba(soft),
      text: readable(color, [...surfaces, ...softOver(soft)]),
    };
  };
  const ok = tone("ok");
  const warn = tone("warn");
  const bad = tone("bad");
  const info = tone("info");
  const merged = tone("merged");

  const accent = read("--accent");
  const accentSoft = read("--accent-soft");
  const userBubble = read("--user-bubble");
  const codeBackground = read("--panel-raised");
  const diffAdd = read("--diff-add");
  const diffDel = read("--diff-del");
  const diffHunk = read("--diff-hunk");
  const logo = (name: string) => {
    const raw = palette[name];
    // Theme files may use any VS Code colour form; React Native needs a parsed one.
    const parsed = raw === undefined ? null : parseColor(raw);
    return parsed ? toRgba(parsed) : toHex(fg);
  };

  return {
    appearance: variant.appearance,
    screen: toHex(screen),
    groupedSection: toHex(groupedSection),
    card: toHex(card),
    text: toHex(text),
    text2: readable(read("--text-2")),
    muted: readable(read("--muted")),
    faint: toHex(read("--faint")),
    border: toHex(read("--border")),
    separator: toRgba(read("--border"), SEPARATOR_ALPHA),
    accent: toHex(accent),
    onAccent: toHex(withContrast(read("--accent-text"), [accent], text, TEXT_CONTRAST)),
    accentSoft: toRgba(accentSoft),
    accentText: readable(accent, [...surfaces, ...softOver(accentSoft)]),
    ok: ok.color,
    okSoft: ok.soft,
    okText: ok.text,
    warn: warn.color,
    warnSoft: warn.soft,
    warnText: warn.text,
    bad: bad.color,
    badSoft: bad.soft,
    badText: bad.text,
    info: info.color,
    infoSoft: info.soft,
    infoText: info.text,
    merged: merged.color,
    mergedSoft: merged.soft,
    mergedText: merged.text,
    userBubble: toHex(userBubble),
    userBubbleText: readable(read("--user-bubble-text"), [userBubble, ...surfaces]),
    composerBackground: toHex(read("--composer-bg")),
    composerBorder: toHex(read("--composer-border")),
    composerBorderFocus: toHex(read("--composer-border-focus")),
    glassTint: toRgba(screen, GLASS_TINT_ALPHA),
    // Light themes shade with the foreground (palette --shadow); dark ones with black.
    // React Native takes the opacity separately (shadowOpacity).
    shadow: dark ? toHex({ r: 0, g: 0, b: 0, a: 1 }) : toHex(fg),
    logoBody: logo("--noli-logo-body"),
    logoAccent: logo("--noli-logo-accent"),
    codeBackground: toHex(codeBackground),
    borderStrong: toHex(read("--border-strong")),
    diffAdd: toRgba(diffAdd),
    // Diff text sits on its fill over the code background.
    diffAddText: readable(read("--diff-add-text"), [...surfaces, over(diffAdd, codeBackground)]),
    diffDel: toRgba(diffDel),
    diffDelText: readable(read("--diff-del-text"), [...surfaces, over(diffDel, codeBackground)]),
    diffHunk: toRgba(diffHunk),
    diffHunkText: readable(read("--muted"), [...surfaces, over(diffHunk, codeBackground)]),
  };
}

/** Contrast of a text role on a surface, both as MobileColors values. */
export function roleContrast(foreground: string, background: string): number {
  return contrastRatio(
    requireColor(foreground, "foreground"),
    requireColor(background, "background"),
  );
}
