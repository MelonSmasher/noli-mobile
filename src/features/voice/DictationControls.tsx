import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { SPACE } from "../../ui/metrics";
import { useReducedMotion } from "../../ui/motion";
import { makeStyles, useTheme } from "../../ui/theme";
import { ComposerButton } from "../composer/controls";
import { ComposerIcon } from "../composer/icons";
import { MAX_RECORDING_MS } from "./dictation";
import { NETWORK_PROVIDER } from "./engine";
import { useDictationController, type ComposerDictation } from "./useComposerDictation";

function micLabel(dictation: ComposerDictation): string {
  const push = dictation.mode === "push";
  const base =
    dictation.phase === "recording"
      ? push
        ? "Release to finish dictation"
        : "Stop dictation"
      : dictation.phase === "starting"
        ? "Starting microphone"
        : dictation.phase === "finishing"
          ? "Finishing transcript"
          : push
            ? "Hold to dictate"
            : "Start dictation";
  return dictation.engine === "network"
    ? `${base}, recognized by ${NETWORK_PROVIDER}'s servers`
    : base;
}

/**
 * The composer's microphone, beside Attach (desktop: only while dictation
 * is enabled). Toggle mode starts and stops on tap; push-to-talk records
 * while held, and screen readers activate it as a toggle. A globe marks a
 * language recognized over the network.
 */
export function DictationButton({
  dictation,
  testID,
}: {
  readonly dictation: ComposerDictation;
  readonly testID: string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  if (!dictation.visible && dictation.phase === "idle") return null;
  const active = dictation.phase === "starting" || dictation.phase === "recording";
  const push = dictation.mode === "push";
  return (
    <View>
      <ComposerButton
        icon={active ? (push ? "micFill" : "stop") : "mic"}
        tone={active ? "danger" : "neutral"}
        accessibilityLabel={micLabel(dictation)}
        accessibilityHint={
          push ? "Records while you hold it. Double-tap starts or stops." : undefined
        }
        selected={active}
        disabled={dictation.disabled}
        busy={dictation.phase === "finishing"}
        onPress={push ? () => undefined : dictation.toggle}
        onPressIn={push ? dictation.pressIn : undefined}
        onPressOut={push ? dictation.pressOut : undefined}
        accessibilityActions={push ? [{ name: "activate" }] : undefined}
        onAccessibilityAction={
          push
            ? (event) => {
                if (event.nativeEvent.actionName === "activate") dictation.toggle();
              }
            : undefined
        }
        testID={testID}
      />
      {dictation.engine === "network" ? (
        <View pointerEvents="none" style={styles.badge} testID={`${testID}.network`}>
          <ComposerIcon name="globe" color={colors.warnText} size={10} />
        </View>
      ) : null}
    </View>
  );
}

/** Five bars following the input level; a still dot under reduced motion. */
function LevelMeter({ live }: { readonly live: boolean }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const controller = useDictationController();
  const reduced = useReducedMotion();
  const [level, setLevel] = useState(0);
  const moving = live && !reduced;
  useEffect(() => {
    if (!moving) return;
    return controller.subscribeLevel(setLevel);
  }, [controller, moving]);
  if (!moving)
    return (
      <View
        style={[styles.dot, { backgroundColor: live ? colors.badText : colors.muted }]}
        testID="dictation.level.still"
      />
    );
  return (
    <View style={styles.meter} testID="dictation.level">
      {[0.35, 0.7, 1, 0.7, 0.35].map((weight, index) => (
        <View
          key={index}
          style={[
            styles.bar,
            {
              backgroundColor: colors.badText,
              height: 4 + Math.round(12 * Math.min(1, level * weight * 1.4)),
            },
          ]}
        />
      ))}
    </View>
  );
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Milliseconds since `startedAt`, re-rendering once a second only while recording. */
function useElapsed(startedAt: number | null): number {
  const controller = useDictationController();
  const [, setTick] = useState(0);
  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : controller.now() - startedAt;
}

/**
 * While this composer records: the level, how speech is recognized, the
 * time against the 2-minute limit and Cancel, which takes the transcript
 * back out of the draft.
 */
export function DictationStrip({ dictation }: { readonly dictation: ComposerDictation }) {
  const styles = useStyles();
  const elapsed = useElapsed(dictation.phase === "recording" ? dictation.startedAt : null);
  if (dictation.phase === "idle") return null;
  const where = dictation.engine === "network" ? `sent to ${NETWORK_PROVIDER}` : "on this phone";
  const status =
    dictation.phase === "starting"
      ? "Starting microphone…"
      : dictation.phase === "finishing"
        ? "Finishing transcript…"
        : `Listening · ${where}`;
  return (
    <View style={styles.strip} testID="dictation.strip">
      <LevelMeter live={dictation.phase === "recording"} />
      <AppText
        variant="caption"
        tone={dictation.engine === "network" ? "warn" : "muted"}
        numberOfLines={1}
        style={styles.status}
        accessibilityLiveRegion="polite"
      >
        {status}
      </AppText>
      {dictation.phase === "recording" ? (
        <AppText
          variant="caption"
          tone="muted"
          mono
          accessibilityLabel={`${Math.floor(elapsed / 1000)} seconds of ${MAX_RECORDING_MS / 1000}`}
        >
          {`${clock(elapsed)} / ${clock(MAX_RECORDING_MS)}`}
        </AppText>
      ) : null}
      <ComposerButton
        icon="close"
        compact
        accessibilityLabel="Cancel dictation"
        accessibilityHint="Removes the dictated text"
        onPress={dictation.cancel}
        testID="dictation.cancel"
      />
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    badge: {
      position: "absolute",
      right: 4,
      bottom: 6,
      width: 14,
      height: 14,
      borderRadius: 7,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.warnSoft,
    },
    strip: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xs,
      paddingLeft: SPACE.md,
      paddingRight: SPACE.xxs,
    },
    status: { flex: 1, minWidth: 0 },
    meter: { flexDirection: "row", alignItems: "center", gap: 2, height: 16 },
    bar: { width: 3, borderRadius: 1.5 },
    dot: { width: 8, height: 8, borderRadius: 4 },
  }),
);
