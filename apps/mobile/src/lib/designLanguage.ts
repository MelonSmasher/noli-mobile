/**
 * Noli's design language for what the app draws itself (noli/docs/internals/11_design-language.md).
 * Colours are theme tokens (`--color-instrument-*` in mobileTheme.ts); these are the rest. The
 * golden test pins every value here to the desktop's stylesheet, noli/apps/web/src/index.css.
 */

/** Hard edges: 2px controls, 3px cards, 4px floating surfaces. Only real circles stay round. */
export const NOLI_RADIUS = { control: 2, card: 3, floating: 4 } as const;

/** A keycap's lip: a darker 2px edge inside the bottom of the control, dropped when pressed. */
export const KEYCAP_LIP = { height: 2, shadeAlpha: 0.24 } as const;

/** Focus is one mark: a 2px dotted rectangle inside the control, in `--color-instrument-focus`. */
export const FOCUS_MARK = { width: 2, style: "dotted" } as const;

/** Where the platform requires glass over the conversation, it is at least this opaque. */
export const GLASS_OPACITY_FLOOR = 0.85;

/** The keycap lip as a React Native inset shadow: a button carries it at rest and drops it pressed. */
export const KEYCAP_LIP_SHADOW = [
  {
    offsetX: 0,
    offsetY: -KEYCAP_LIP.height,
    blurRadius: 0,
    spreadDistance: 0,
    color: `rgba(0, 0, 0, ${KEYCAP_LIP.shadeAlpha})`,
    inset: true,
  },
] as const;
