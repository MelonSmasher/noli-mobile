import { AppText } from "./AppText";

export interface MonoMetaProps {
  /** Joined with " · "; empty or missing parts are dropped, not shown as blanks. */
  readonly parts: readonly (string | null | undefined)[];
  readonly testID?: string;
  /** Caps text scaling below the mono role's own cap (a fixed-height bar). */
  readonly maxFontSizeMultiplier?: number;
}

/** The small mono meta line (branch · machine) that gives rows their dev-tool texture. */
export function MonoMeta({ parts, testID, maxFontSizeMultiplier }: MonoMetaProps) {
  const text = parts.filter((part): part is string => Boolean(part)).join(" · ");
  if (text === "") return null;
  return (
    <AppText
      variant="caption"
      tone="muted"
      mono
      numberOfLines={1}
      {...(maxFontSizeMultiplier !== undefined ? { maxFontSizeMultiplier } : {})}
      ellipsizeMode="middle"
      testID={testID}
    >
      {text}
    </AppText>
  );
}
