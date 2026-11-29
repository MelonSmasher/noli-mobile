import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AccessibilityInfo, Alert, Platform } from "react-native";

import type { DictationController, DictationPhase, DictationTarget } from "./dictation";
import { findLanguage, networkNotice, showsMicrophone } from "./engine";
import type { VoiceMode } from "./settings";
import { getDictation } from "./voice";

/** Render tests provide their own controller; the app uses the process's dictation. */
export const DictationContext = createContext<DictationController | null>(null);

export function useDictationController(): DictationController {
  return useContext(DictationContext) ?? getDictation();
}

export interface ComposerDictationOptions {
  /** The composer can take dictation now (its draft is loaded and shown). */
  readonly allowed: boolean;
  /**
   * The conversation the composer shows. A change, `allowed` turning false or
   * unmounting stops a recording; its text stays in the draft it started in.
   */
  readonly scope: string;
  /** The draft to write into, read when a recording starts. */
  readonly target: () => DictationTarget;
  /** Where the transcript goes in the prose (the caret, or the end). */
  readonly caret: () => number;
}

export interface ComposerDictation {
  /** Voice is on and the phone can take the chosen language (or will ask about the network first). */
  readonly visible: boolean;
  /** This composer's recording; `idle` while another composer owns the microphone. */
  readonly phase: DictationPhase;
  /** How the current (or next) recording is recognized. */
  readonly engine: "on_device" | "network" | null;
  readonly mode: VoiceMode;
  /** Another composer is recording, or this one cannot take text now. */
  readonly disabled: boolean;
  readonly startedAt: number | null;
  /** Toggle mode (and screen readers in push mode): start, or stop and keep the text. */
  toggle(): void;
  /** Push mode: start on press, finish on release. */
  pressIn(): void;
  pressOut(): void;
  /** Ends the recording and removes its text from the draft. */
  cancel(): void;
}

const DENIED =
  Platform.OS === "ios"
    ? "Dictation needs microphone and speech recognition access. Turn them on in Settings → Noli."
    : "Dictation needs microphone access. Turn it on in Settings → Apps → Noli → Permissions.";

/**
 * The composer's microphone (desktop `Composer.svelte`
 * speech controls): start and stop or push-to-talk, the network notice
 * before a network-only language records, permission and failure notices
 * in the composer's message dock, and the screen-reader announcements.
 */
export function useComposerDictation(options: ComposerDictationOptions): ComposerDictation {
  const controller = useDictationController();
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const settings = useSyncExternalStore(controller.settings.subscribe, controller.settings.get);
  // This composer's identity as the recording's owner.
  const [owner] = useState(() => ({}));
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  // Push-to-talk: the button is down.
  const held = useRef(false);
  /**
   * Replaced whenever this composer stops being where a recording may start
   * (another conversation, `allowed` false, unmounted): a start still waiting
   * on the permission prompts then opens nothing.
   */
  const eligible = useRef<object>({});

  // The platform's languages load once, off the render path.
  useEffect(() => {
    if (settings.enabled) void controller.loadSupport();
  }, [controller, settings.enabled]);

  const owned = snapshot.owner === owner;
  const phase: DictationPhase = owned ? snapshot.phase : "idle";
  const next = controller.engine();
  const visible = settings.enabled && next !== null && showsMicrophone(next);

  // A new conversation, a closed draft or leaving the screen stops the
  // recording (text kept) and abandons a start still being prepared.
  const { scope, allowed } = options;
  useEffect(() => {
    if (!allowed) {
      eligible.current = {};
      controller.stop(owner, false);
    }
    return () => {
      eligible.current = {};
      controller.stop(owner, false);
    };
  }, [allowed, controller, owner, scope]);

  // Screen readers hear the microphone open and close.
  const previous = useRef<DictationPhase>("idle");
  useEffect(() => {
    if (phase === "recording" && previous.current !== "recording")
      AccessibilityInfo.announceForAccessibility("Dictation started");
    else if (phase === "idle" && previous.current !== "idle")
      AccessibilityInfo.announceForAccessibility("Dictation stopped");
    previous.current = phase;
  }, [phase]);

  const begin = useCallback(
    async (push: boolean) => {
      const { target, caret, allowed: allowedNow } = latest.current;
      if (!allowedNow) return;
      const mine = eligible.current;
      const current = () => eligible.current === mine && latest.current.allowed;
      const destination = target();
      const outcome = await controller.start(
        owner,
        destination,
        caret(),
        () => current() && (!push || held.current),
      );
      // The composer moved on while permissions were asked: say nothing there.
      if (!current()) return;
      switch (outcome.kind) {
        case "consent": {
          const support = controller.getSnapshot().support;
          const name =
            (support && findLanguage(support, outcome.language)?.name) ?? outcome.language;
          Alert.alert("Recognize speech online?", networkNotice(name), [
            {
              text: "Not now",
              style: "cancel",
              onPress: () => controller.settings.setNetworkConsent(outcome.language, "declined"),
            },
            {
              text: "Allow",
              onPress: () => controller.settings.setNetworkConsent(outcome.language, "accepted"),
            },
          ]);
          return;
        }
        case "denied":
          destination.notify(DENIED, "bad");
          return;
        case "unavailable":
        case "failed":
          destination.notify(outcome.message, "bad");
          return;
        default:
          return;
      }
    },
    [controller, owner],
  );

  const disabled = (!owned && snapshot.owner !== null) || (!owned && !allowed);
  return {
    visible,
    phase,
    engine: owned ? snapshot.engine : next?.kind === "network" ? "network" : "on_device",
    mode: settings.mode,
    disabled,
    startedAt: owned ? snapshot.startedAt : null,
    toggle: () => {
      if (phase === "starting" || phase === "recording") controller.stop(owner, true);
      else if (phase === "idle" && !disabled) void begin(false);
    },
    pressIn: () => {
      held.current = true;
      if (phase === "idle" && !disabled) void begin(true);
    },
    pressOut: () => {
      held.current = false;
      controller.stop(owner, true);
    },
    cancel: () => controller.cancel(owner),
  };
}
