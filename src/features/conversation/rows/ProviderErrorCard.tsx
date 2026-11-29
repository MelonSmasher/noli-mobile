import { providerError } from "@melonsmasher/noli-presentation/timeline";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { MONO } from "../../../ui/typography";
import { ActivityIcon, LABEL_INSET, RowHead } from "../parts";
import { useDisclosure } from "../state/timeline-state";

/**
 * A provider or turn error as T3's error row (`TimelineWorkEntryRow`
 * `:205-260`): the message itself is the headline, in the danger colour
 * beside the warning glyph, with what to do next beneath it at the label's
 * inset. A usage limit or credential cooldown takes the warning colour, as
 * T3's usage limit does. Opening it shows the original diagnostic verbatim:
 * desktop links to Settings → Diagnostics, and the phone has no diagnostics
 * screen (diagnostics are Admin).
 */
export function ProviderErrorCard({
  id,
  error,
  retryable = false,
}: {
  /** Keeps the disclosure open across windowed remounts. */
  readonly id: string;
  readonly error: string;
  readonly retryable?: boolean;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useDisclosure(`error:${id}`);
  const parsed = providerError(error);
  const headline =
    parsed?.message ??
    error.trim().split(/\r?\n/).find(Boolean) ??
    "The agent stopped with an error";
  const tone = parsed ? "warn" : "bad";
  const hints = [parsed?.retry, retryable ? "You can send again to retry." : null].filter(
    (hint): hint is string => !!hint,
  );
  return (
    <View testID={`error.${id}`}>
      <RowHead
        icon={<ActivityIcon name="warn" color={colors[tone]} />}
        status={null}
        open={open}
        onToggle={() => setOpen(!open)}
        accessibilityLabel={`${parsed?.title ?? "Error"}: ${headline}`}
      >
        <AppText
          variant="footnote"
          weight="medium"
          tone={tone}
          numberOfLines={3}
          style={styles.headline}
        >
          {headline}
        </AppText>
      </RowHead>
      {hints.length || open ? (
        <View style={styles.body}>
          {hints.map((hint) => (
            <AppText key={hint} variant="footnote" tone="text2">
              {hint}
            </AppText>
          ))}
          {open ? (
            <>
              <AppText variant="caption" tone="muted">
                Original diagnostic
              </AppText>
              <AppText variant="caption" selectable style={styles.diagnostic}>
                {error}
              </AppText>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  headline: { flex: 1 },
  body: {
    gap: SPACE.xs,
    paddingLeft: LABEL_INSET,
    paddingRight: SPACE.sm,
    paddingBottom: SPACE.xs,
  },
  diagnostic: { fontFamily: MONO.fontFamily },
});
