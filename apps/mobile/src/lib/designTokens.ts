import { NOLI_RADIUS } from "./designLanguage";

/** Grouped lists are cards; toasts and glass surfaces float (Noli's hard edges). */
export const MOBILE_SHAPE = {
  group: { ios: NOLI_RADIUS.card, android: NOLI_RADIUS.card },
  toast: NOLI_RADIUS.floating,
  glass: NOLI_RADIUS.floating,
} as const;

export const MOBILE_MOTION = {
  adjust: 120,
  enter: 200,
  exit: 150,
} as const;
