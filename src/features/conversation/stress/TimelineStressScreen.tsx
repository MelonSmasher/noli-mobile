import { useNavigation, useRoute } from "@react-navigation/native";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useFrameCallback, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MONO_FONT_FAMILY } from "../../../fonts";
import { useGlassHeaderOverlap } from "../../../navigation/options";
import { makeStyles } from "../../../ui/theme";
import { TYPE_SCALE } from "../../../ui/typography";
import { ConversationFeed } from "../ConversationFeed";
import type { ConversationEnvironment } from "../conversation-context";
import { useKeyboardDrag } from "../feed/keyboard-drag";
import type { ConversationInput } from "../feed/projector";
import { frameMeter } from "../../../../modules/noli-frame-meter";
import { SHOWCASE_RUNNING, showcaseItems, type ShowcaseLive } from "./showcase";
import { syntheticDraft, syntheticItems } from "./synthetic";

/** Rows in the stress conversation: the ≥ 2,000-row thread of the timeline perf gate. */
export const STRESS_ITEMS = 2400;
/** A streamed answer grows by this much per update, about 60 updates a second. */
const STREAM_STEP = 24;
const STREAM_MS = 16;
/** Default stream length; `?seconds=N` on the route sets another (the pinning flow streams longer). */
const STREAM_SECONDS = 20;

function streamSeconds(params: unknown): number {
  const value = Number((params as { seconds?: string } | undefined)?.seconds);
  return Number.isFinite(value) && value > 0 ? value : STREAM_SECONDS;
}

/**
 * `?scene=showcase` swaps the stress thread for the T3 spec's showcase
 * (`showcase.ts`), for captures beside T3's; `&live=running|thinking` adds
 * its active turn, running a command or only thinking.
 */
function showcase(params: unknown): { live: ShowcaseLive | null } | null {
  const { scene, live } = (params ?? {}) as { scene?: string; live?: string };
  if (scene !== "showcase") return null;
  return { live: live === "running" || live === "thinking" ? live : null };
}
const ENVIRONMENT: ConversationEnvironment = {
  machineId: "stress",
  threadId: "stress",
  live: null,
  agents: [],
  readOnly: true,
};
const HISTORY = { hasEarlier: false, loadingEarlier: false, loadEarlier: async () => undefined };

interface Sample {
  /** JS-thread frames lost this second (a 60 Hz tick that ran late counts each frame it missed). */
  readonly jsDropped: number;
  /** Longest the JS thread was busy this second, in ms. */
  readonly jsStall: number;
  /** Reanimated frame callbacks this second (under-counts while React commits). */
  readonly ui: number;
  /** Frames the main thread presented this second (native display link), or null without the meter. */
  readonly presented: number | null;
  /** Refresh intervals without a presented frame. */
  readonly missed: number;
  /** Longest gap between presented frames, ms. */
  readonly gapMs: number;
}

const FRAME_MS = 1000 / 60;

/**
 * Per-second JS-thread frame drops and longest stall (from how late a 60 Hz
 * timer fires; requestAnimationFrame cannot be counted reliably under the new
 * architecture) and UI-thread frame rate, since the last reset.
 */
function useFrameMeter() {
  const uiFrames = useSharedValue(0);
  useFrameCallback(() => {
    "worklet";
    uiFrames.value += 1;
  });
  const [samples, setSamples] = useState<Sample[]>([]);
  // Frozen at the end of a stream, so the numbers shown are that stream's alone.
  const [frozen, setFrozen] = useState(false);
  const frozenRef = useRef(false);
  useEffect(() => {
    const native = frameMeter();
    native?.start();
    let dropped = 0;
    let stall = 0;
    let lastTick = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      const gap = now - lastTick;
      lastTick = now;
      dropped += Math.max(0, Math.round(gap / FRAME_MS) - 1);
      stall = Math.max(stall, gap);
    }, FRAME_MS);
    let last = performance.now();
    let lastUi = uiFrames.value;
    const timer = setInterval(() => {
      const now = performance.now();
      const seconds = (now - last) / 1000;
      const ui = uiFrames.value;
      const js = {
        jsDropped: dropped,
        jsStall: Math.round(stall),
        ui: Math.round((ui - lastUi) / seconds),
      };
      dropped = 0;
      stall = 0;
      last = now;
      lastUi = ui;
      const record = (sample: Sample) => {
        if (!frozenRef.current) setSamples((previous) => [...previous.slice(-119), sample]);
      };
      if (!native) record({ ...js, presented: null, missed: 0, gapMs: 0 });
      else
        void native.sample().then((frames) =>
          record({
            ...js,
            presented: Math.round(frames.frames / Math.max(frames.seconds, 0.001)),
            missed: frames.missed,
            gapMs: Math.round(frames.longestGapMs),
          }),
        );
    }, 1000);
    return () => {
      clearInterval(ticker);
      clearInterval(timer);
      native?.stop();
    };
  }, [uiFrames]);
  return {
    samples,
    frozen,
    freeze: () => {
      frozenRef.current = true;
      setFrozen(true);
    },
    reset: () => {
      frozenRef.current = false;
      setSamples([]);
      setFrozen(false);
    },
  };
}

/**
 * Performance check for the timeline: a synthetic 2,400-item
 * conversation (development and preview builds only), its cold-open time,
 * per-second JS/UI frame rates while scrolling, and a 20 s streamed answer
 * at ~60 updates a second. Each second's numbers are also logged with the
 * `[timeline-stress]` tag for device runs.
 */
export function TimelineStressScreen() {
  const navigation = useNavigation();
  const params = useRoute().params;
  const seconds = streamSeconds(params);
  const [scene] = useState(() => showcase(params));
  const styles = useStyles();
  const headerOverlap = useGlassHeaderOverlap();
  const insets = useSafeAreaInsets();
  const keyboardDrag = useKeyboardDrag();
  const items = useMemo(
    () => (scene ? showcaseItems(scene.live) : syntheticItems(STRESS_ITEMS)),
    [scene],
  );
  const [mounted] = useState(() => performance.now());
  const [coldOpen, setColdOpen] = useState<{ list: number; total: number } | null>(null);
  const [streamed, setStreamed] = useState<number | null>(null);
  const meter = useFrameMeter();
  const phase = streamed !== null ? "stream" : meter.frozen ? "streamed" : "scroll";

  useEffect(() => {
    if (streamed === null) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > seconds * 1000) {
        clearInterval(timer);
        setStreamed(null);
        meter.freeze();
        return;
      }
      setStreamed((length) => (length === null ? null : length + STREAM_STEP));
    }, STREAM_MS);
    return () => clearInterval(timer);
  }, [streamed === null]); // eslint-disable-line react-hooks/exhaustive-deps -- restart only when a stream starts

  const input = useMemo<ConversationInput>(
    () => ({
      key: "stress",
      items,
      runningTools: scene?.live === "running" ? [SHOWCASE_RUNNING] : [],
      drafts: streamed === null ? [] : [syntheticDraft(streamed)],
      agents: [],
      running: !!scene?.live,
    }),
    [items, streamed, scene],
  );

  // A swipe through history must scroll the feed, not dismiss the Settings sheet it is in.
  useLayoutEffect(() => {
    const sheet = navigation.getParent();
    sheet?.setOptions({ gestureEnabled: false });
    return () => sheet?.setOptions({ gestureEnabled: true });
  }, [navigation]);

  const samples = meter.samples;
  const latest = samples.at(-1);
  const summary = {
    phase,
    rows: items.length,
    coldOpenListMs: coldOpen ? Math.round(coldOpen.list) : null,
    coldOpenTotalMs: coldOpen ? Math.round(coldOpen.total) : null,
    seconds: samples.length,
    jsDropped: samples.reduce((sum, sample) => sum + sample.jsDropped, 0),
    jsDroppedWorstSecond: Math.max(0, ...samples.map((sample) => sample.jsDropped)),
    jsStallMaxMs: Math.max(0, ...samples.map((sample) => sample.jsStall)),
    ui: latest?.ui ?? 0,
    uiMin: samples.length ? Math.min(...samples.map((sample) => sample.ui)) : 0,
    uiSlowSeconds: samples.filter((sample) => sample.ui < 55).length,
    // Native display-link counts: what the screen actually presented.
    presented: latest?.presented ?? null,
    presentedMin: Math.min(...samples.map((sample) => sample.presented ?? Infinity)),
    presentedMean: samples.length
      ? Math.round(
          samples.reduce((sum, sample) => sum + (sample.presented ?? 0), 0) / samples.length,
        )
      : 0,
    missed: samples.reduce((sum, sample) => sum + sample.missed, 0),
    gapMaxMs: Math.max(0, ...samples.map((sample) => sample.gapMs)),
  };
  useEffect(() => {
    // warn reaches the device log (logcat ReactNativeJS, the simulator log) in release builds too.
    if (summary.seconds) console.warn(`[timeline-stress] ${JSON.stringify(summary)}`);
  }, [summary.seconds]); // eslint-disable-line react-hooks/exhaustive-deps -- once per sample

  // Laid out like a thread: the feed at the top under the glass header (its
  // find bar offset past it), and docked below it where the composer sits, a
  // text field and the meter riding the keyboard as the composer does, so a
  // drag down the feed takes the keyboard with it.
  return (
    <View style={styles.screen}>
      <ConversationFeed
        input={input}
        environment={ENVIRONMENT}
        history={HISTORY}
        topInset={headerOverlap}
        keyboardOffset={insets.bottom}
        keyboardDrag={keyboardDrag.drag}
        onListLoad={(list) => setColdOpen({ list, total: performance.now() - mounted })}
      />
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
        <View
          style={[styles.dock, { paddingBottom: insets.bottom }]}
          onLayout={(event) => keyboardDrag.onComposerHeight(event.nativeEvent.layout.height)}
          testID="timeline.stress.dock"
        >
          <TextInput
            nativeID={keyboardDrag.inputNativeID}
            style={styles.input}
            placeholder="Type here, then drag the feed down"
            placeholderTextColor={styles.meter.color}
            accessibilityLabel="Keyboard check"
            testID="timeline.stress.input"
          />
          <View style={styles.bar}>
            <Text style={styles.meter} testID="timeline.stress.meter">
              {`synthetic ${items.length} items · ${phase} ${summary.seconds}s · open ${summary.coldOpenTotalMs ?? "…"} ms (list ${summary.coldOpenListMs ?? "…"})\nJS dropped ${summary.jsDropped} (worst s ${summary.jsDroppedWorstSecond}, stall ${summary.jsStallMaxMs} ms) · RA ${summary.ui} fps (min ${summary.uiMin})\n${summary.presented === null ? "no native frame meter" : `presented ${summary.presentedMean} fps (min ${summary.presentedMin}, missed ${summary.missed}, gap ${summary.gapMaxMs} ms)`}`}
            </Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={12}
              onPress={() => {
                meter.reset();
                setStreamed((length) => (length === null ? 0 : null));
              }}
              testID="timeline.stress.stream"
            >
              <Text style={styles.action}>{streamed === null ? "Stream" : "Stop"}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardStickyView>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.screen },
    dock: {
      backgroundColor: colors.screen,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.separator,
    },
    input: {
      marginHorizontal: 14,
      marginTop: 6,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 10,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.separator,
      color: colors.text,
      fontSize: TYPE_SCALE.body.fontSize,
    },
    bar: { flexDirection: "row", alignItems: "center", paddingRight: 14 },
    meter: {
      flex: 1,
      fontFamily: MONO_FONT_FAMILY,
      fontSize: TYPE_SCALE.micro.fontSize,
      lineHeight: TYPE_SCALE.micro.lineHeight,
      color: colors.muted,
      paddingHorizontal: 14,
      paddingVertical: 6,
    },
    action: { fontSize: TYPE_SCALE.body.fontSize, color: colors.accentText },
  }),
);
