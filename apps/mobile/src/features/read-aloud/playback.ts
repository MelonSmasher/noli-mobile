import { m } from "../../i18n/messages";
import {
  createEnvironmentReadAloud,
  createReadAloudController,
  type SpeechPlayback,
  type SpokenWord,
} from "@noli/client-runtime/read-aloud";
import { speakSpeechMath } from "@noli/client-runtime/voice-input";
import { markdownMathRanges } from "@noli/shared/markdownMath";
import { spokenWordAt, type SpeakMath } from "@noli/shared/read-aloud";
import { getLocale, getNativeLocales, msg } from "gt-react-native";
import { AsyncResult } from "effect/reactivity";
import { createAudioPlayer } from "expo-audio";
import * as Speech from "expo-speech";
import * as Option from "effect/Option";
import { AppState, Platform } from "react-native";
import type { EnvironmentId, ReadAloudSettings } from "@noli/contracts";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentSession } from "../../state/session";
import { createAudioPlaybackSession, disposeAudioPlayer } from "../../lib/audioSession";
import { runSpeech } from "../voice-input/voiceDestination";
import {
  duckRadioWhileReading,
  setReadAloudTakesFocus,
  yieldRadioToOtherAudio,
} from "../radio/duck-signal";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "../../lib/foundation-fast-refresh";
import { systemVoiceFor } from "./systemVoices";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

/**
 * The language read aloud picks a system voice for: the chosen one, or the device's, which the
 * engine's own default followed. GT's getLocale() is the language the app is shown in.
 */
export const readAloudLanguage = (settings: ReadAloudSettings) =>
  settings.language !== "auto" ? settings.language : (getNativeLocales()[0] ?? getLocale());

function pauseInBackground(settings: ReadAloudSettings) {
  const shouldPause = !settings.backgroundPlayback && AppState.currentState !== "active";
  if (shouldPause) readAloudController.pause();
  return shouldPause;
}

function watchForeground(settings: ReadAloudSettings) {
  const subscription = AppState.addEventListener("change", (state) => {
    if (!settings.backgroundPlayback && state !== "active") readAloudController.pause();
  });
  return () => subscription.remove();
}

function systemPlayback(text: string, settings: ReadAloudSettings): SpeechPlayback {
  let done: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const finished = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  let started = false;
  let offset = 0;
  let generation = 0;
  const listeners = new Set<(word: SpokenWord | null) => void>();
  const player = {
    play() {
      if (pauseInBackground(settings)) return;
      if (started && Platform.OS === "ios") {
        void Speech.resume().catch(fail);
        return;
      }
      started = true;
      const current = ++generation;
      const start = offset;
      Speech.speak(text.slice(start), {
        ...(settings.voice ? { voice: settings.voice } : {}),
        ...(settings.language !== "auto" ? { language: settings.language } : {}),
        rate: settings.speed,
        useApplicationAudioSession: true,
        onBoundary: (event: { charIndex: number }) => {
          if (current !== generation) return;
          offset = start + event.charIndex;
          const word = spokenWordAt(text, offset);
          for (const listener of listeners) listener(word);
        },
        onDone: () => {
          if (current === generation) done();
        },
        // Stopped by something else (another app's speech, the system), not by Noli, which moves
        // the generation on first: pause, so the reading resumes from where it was, and the radio
        // yields to that audio rather than waiting on a part that will not finish.
        onStopped: () => {
          if (current !== generation) return;
          started = false;
          yieldRadioToOtherAudio();
          readAloudController.pause();
        },
        onError: (error) => {
          // Android reports a failed synthesis without a message, and the patch refuses in English.
          if (current === generation)
            fail(
              Platform.OS === "android" || !error.message
                ? new Error(m(msg("Could not read aloud with this voice.")))
                : error,
            );
        },
      });
    },
    pause() {
      if (Platform.OS === "ios") void Speech.pause().catch(fail);
      else {
        generation++;
        void Speech.stop().catch(fail);
      }
    },
  };
  const stopWatching = watchForeground(settings);
  const session = createAudioPlaybackSession(
    player,
    false,
    (requested, reason) => {
      if (requested) return;
      // Another Noli player took the session: the radio yields to it, as to another app.
      if (reason === "focus-loss") yieldRadioToOtherAudio();
      readAloudController.pause();
    },
    settings.backgroundPlayback,
  );
  return {
    play: async () => {
      if (pauseInBackground(settings)) return;
      // The system voice takes no audio focus: the held radio watches for another app's instead.
      setReadAloudTakesFocus(false);
      if (!(await session.play())) throw new Error("Finish recording before reading aloud.");
    },
    pause: () => session.pause(),
    stop: () => {
      stopWatching();
      session.pause();
      generation++;
      void Speech.stop().catch(() => {});
      done();
    },
    finished,
    words: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const connection = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
const environmentReadAloud = createEnvironmentReadAloud({ connection, run: runSpeech });

export const warmReadAloud = environmentReadAloud.warm;

/**
 * Words for the reply's formulas when replies render math, as screen readers say them. React Native
 * cannot run Speech Rule Engine, so the read-aloud environment reads them; without math rendering,
 * or without an environment, the reply's TeX is what is read.
 */
function prepareReadAloudMath(markdown: string): Promise<SpeakMath> | undefined {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences) || !preferences.value.mathRenderingEnabled)
    return undefined;
  const environmentId = preferences.value.readAloud?.environmentId;
  const prepared = environmentId ? connection(environmentId) : null;
  const formulas = markdownMathRanges(markdown);
  if (!prepared || formulas.length === 0) return undefined;
  return runSpeech(speakSpeechMath(prepared, formulas, getLocale())).then(
    ({ words }) => {
      const spoken = new Map(formulas.map((formula, index) => [formula.tex, words[index]]));
      return (tex: string) => spoken.get(tex) ?? undefined;
    },
    // An environment without formula speech reads the TeX, as the reply would without rendering.
    () => () => undefined,
  );
}

export const readAloudController = createReadAloudController(
  async (text, settings, signal, from) => {
    if (settings.provider === "system") {
      const voices =
        settings.voice || Platform.OS === "android" ? await Speech.getAvailableVoicesAsync() : [];
      signal.throwIfAborted();
      // Android reads only with a voice that speaks on the phone (systemVoices.ts).
      const voice = systemVoiceFor(
        voices,
        Platform.OS,
        settings.voice,
        readAloudLanguage(settings),
      );
      if (voice === null) {
        throw new Error(
          m(
            msg(
              "No voice on this device reads this language offline. Install one in Android’s text-to-speech settings, or read aloud with a paired machine.",
            ),
          ),
        );
      }
      return systemPlayback(text, { ...settings, voice });
    }
    const speech = await environmentReadAloud.start(text, settings, signal, from);
    const player = createAudioPlayer(speech.url, { updateInterval: 500 });
    if (speech.rate(settings.speed) !== 1) player.setPlaybackRate(speech.rate(settings.speed));
    // Where in the speech the player's audio starts: Android opens it again to seek.
    let opensAt = 0;
    const stopWatching = watchForeground(settings);
    const session = createAudioPlaybackSession(
      {
        play() {
          if (!pauseInBackground(settings)) player.play();
        },
        pause: (deactivateSession) => player.pause(deactivateSession),
      },
      false,
      (requested, reason) => {
        if (!requested) {
          if (reason !== "pause") player.setActiveForLockScreen(false);
          // Another Noli player took the session: the radio yields to it, as to another app.
          if (reason === "focus-loss") yieldRadioToOtherAudio();
          readAloudController.pause();
        }
      },
      settings.backgroundPlayback,
      // Native lock-screen Play bypasses JS, so a paused player must keep revocable ownership.
      settings.backgroundPlayback,
    );
    let timed: ReturnType<typeof speech.timedWords> | null = null;
    // The environment measures the loudness: iOS cannot tap a stream of unknown length, and
    // Android samples only with the microphone permission.
    const timedWords = () =>
      (timed ??= speech.timedWords(
        () => ({
          seconds: opensAt + player.currentTime,
          rate: player.playbackRate,
          playing: player.playing,
        }),
        true,
      ));
    let done: () => void = () => {};
    const finished = new Promise<void>((resolve, reject) => {
      done = resolve;
      player.addListener("playbackStatusUpdate", (status) => {
        timed?.refresh();
        if (status.didJustFinish) resolve();
        else if (status.error) reject(new Error("Could not play the generated speech."));
        else if (
          status.playing &&
          session.requested &&
          readAloudController.getSnapshot().status === "paused"
        )
          void readAloudController.resume();
        else if (
          session.requested &&
          status.isLoaded &&
          // ExoPlayer can be ready with no known duration for streamed speech.
          (Platform.OS === "android"
            ? status.playbackState === "ready"
            : status.duration > 0 && status.currentTime < status.duration) &&
          !status.playing &&
          !status.isBuffering &&
          status.timeControlStatus === "paused" &&
          readAloudController.getSnapshot().status === "playing"
        ) {
          // Paused outside Noli: another app's audio took focus (or the lock screen or a headset
          // paused it). The radio, held through the reading, yields rather than taking focus back.
          // expo-audio's own pause on leaving the app, without background playback, is not that.
          if (settings.backgroundPlayback || AppState.currentState === "active")
            yieldRadioToOtherAudio();
          readAloudController.pause();
        }
      });
    });
    return {
      play: async () => {
        if (pauseInBackground(settings)) return;
        // This player takes focus: its own pause tells the radio when another app's audio took over.
        setReadAloudTakesFocus(true);
        if (settings.backgroundPlayback)
          player.setActiveForLockScreen(true, { title: "Noli", artist: "Read aloud" });
        if (!(await session.play())) throw new Error("Finish recording before reading aloud.");
      },
      pause: () => session.pause(),
      stop: () => {
        timed?.stop();
        stopWatching();
        session.stop();
        disposeAudioPlayer(player);
        // Nothing of Noli's holds focus until the next part's player plays: the held radio watches.
        setReadAloudTakesFocus(false);
        done();
      },
      finished,
      words: (listener) => timedWords().subscribe(listener),
      seek: (at) => {
        const seconds = timed?.secondsAt(at);
        if (seconds === undefined) return false;
        if (Platform.OS === "android") {
          // ExoPlayer cannot seek a stream of unknown length; the environment opens it there.
          opensAt = seconds;
          player.replace(speech.urlAt(seconds));
          timed?.refresh();
        } else
          void player.seekTo(seconds).then(
            () => timed?.refresh(),
            () => {},
          );
        return true;
      },
      setSpeed: (speed) => {
        player.setPlaybackRate(speech.rate(speed));
        timed?.refresh();
      },
      levels: (listener) => timedWords().followLevels(listener),
    };
  },
  m,
  prepareReadAloudMath,
);

// The radio ducks while read aloud reads, as it does for dictation, and comes back once it pauses,
// stops or fails; paused by other audio, it yields to that audio instead. A hot reload replaces this
// module and its controller, so the old one stops reading and lets the radio go.
const releaseRadio = duckRadioWhileReading(readAloudController);
disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  releaseRadio();
  readAloudController.stop();
});
