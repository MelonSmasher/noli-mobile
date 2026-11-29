import { NativeModule, requireNativeModule } from "expo";

/**
 * Voice input for the composer: the platform's built-in
 * speech recognition only, never a downloaded model.
 *
 * iOS: the Speech framework (`SFSpeechRecognizer` fed from an `AVAudioEngine`
 * input tap) with `requiresOnDeviceRecognition` set whenever the session is
 * on-device. Android: `SpeechRecognizer.createOnDeviceSpeechRecognizer`
 * (API 31+) for on-device sessions and the default recognizer for network
 * sessions. Native code never chooses between them: a session asked to be
 * on-device fails with `on_device_unavailable` rather than reaching the
 * network.
 */

export type VoicePermission = "granted" | "denied" | "undetermined";

export interface VoicePermissions {
  /** Microphone: `NSMicrophoneUsageDescription` / `RECORD_AUDIO`. */
  readonly microphone: VoicePermission;
  /** iOS speech recognition (`NSSpeechRecognitionUsageDescription`); Android has none and reports `granted`. */
  readonly speech: VoicePermission;
  /** False once the system will not show its prompt again: only the Settings app can grant it. */
  readonly canAskAgain: boolean;
}

/**
 * - `installed`: recognizes on this phone now.
 * - `not_installed`: on-device recognition exists for the language but its
 *   system language pack is not on the phone (Android); the app never
 *   downloads it, the user installs it in the system settings.
 * - `none`: no on-device recognition for the language.
 * - `unknown`: the platform cannot say before a session starts (Android 12,
 *   API 31–32, has the on-device recognizer but no language check).
 */
export type OnDeviceSupport = "installed" | "not_installed" | "none" | "unknown";

export interface VoiceLanguage {
  /** BCP 47 tag, e.g. `en-US`. */
  readonly tag: string;
  /** The language's name in the phone's language, e.g. "English (United States)". */
  readonly name: string;
  readonly onDevice: OnDeviceSupport;
  /** The platform recognizer can recognize it over the network (Apple's or Google's servers). */
  readonly network: boolean;
}

export interface VoiceSupport {
  /** The phone has a speech recognizer at all. */
  readonly available: boolean;
  /** The system language as a BCP 47 tag. */
  readonly systemLanguage: string;
  readonly languages: readonly VoiceLanguage[];
}

export interface VoiceStartOptions {
  readonly language: string;
  /** True: on-device only (iOS `requiresOnDeviceRecognition`, Android's on-device recognizer). */
  readonly onDevice: boolean;
  /** The native backstop for the recording limit; JavaScript stops it at the same time. */
  readonly maxMs: number;
  /**
   * iOS: another audio user (the radio) is playing, so ending the session
   * restores the audio category but leaves the session active.
   */
  readonly keepSessionActive: boolean;
}

/**
 * Why a session ended.
 * - `stopped`: `stop()`; the final transcript was delivered first.
 * - `cancelled`: `cancel()`; nothing more is delivered.
 * - `limit`: the native time limit.
 * - `interrupted`: a call, Siri or another app took the audio session (iOS) or the microphone (Android).
 * - `route`: the input device went away (headset unplugged).
 * - `background`: the app left the foreground.
 * - `error`: recognition failed; `code` and `message` say why.
 */
export type VoiceEndReason =
  "stopped" | "cancelled" | "limit" | "interrupted" | "route" | "background" | "error";

/**
 * - `no_recognizer`: the phone has no speech recognizer.
 * - `on_device_unavailable`: an on-device session for a language without
 *   on-device recognition now (or its language pack is missing).
 * - `language_unsupported`: the recognizer does not know the language.
 * - `permission`: microphone or speech permission is not granted.
 * - `busy`: another session is running, or the recognizer is busy.
 * - `audio`: the microphone could not be opened or failed.
 * - `network`: a network session could not reach the recognizer.
 * - `recognizer`: any other recognizer failure.
 */
export type VoiceErrorCode =
  | "no_recognizer"
  | "on_device_unavailable"
  | "language_unsupported"
  | "permission"
  | "busy"
  | "audio"
  | "network"
  | "recognizer";

export interface VoiceTranscriptEvent {
  readonly session: number;
  /** The whole transcript so far (not a delta). */
  readonly text: string;
  /** The recognizer's last result for the session. */
  readonly final: boolean;
}

export interface VoiceLevelEvent {
  readonly session: number;
  /** Input level, 0–1, about ten a second. */
  readonly level: number;
}

export interface VoiceEndEvent {
  readonly session: number;
  readonly reason: VoiceEndReason;
  readonly code: VoiceErrorCode | null;
  readonly message: string | null;
}

type NoliVoiceEvents = {
  onTranscript(event: VoiceTranscriptEvent): void;
  onLevel(event: VoiceLevelEvent): void;
  onEnd(event: VoiceEndEvent): void;
};

declare class NoliVoiceNativeModule extends NativeModule<NoliVoiceEvents> {
  /** Languages and their on-device and network support; creates no recorder. */
  support(): Promise<VoiceSupport>;
  permissions(): Promise<VoicePermissions>;
  /** Shows the system prompts still undecided; resolves with the result. */
  requestPermissions(): Promise<VoicePermissions>;
  /**
   * Opens the microphone and starts recognizing; resolves with the session
   * number once audio is flowing. Rejects with a `VoiceErrorCode` as `code`.
   */
  start(options: VoiceStartOptions): Promise<number>;
  /** Ends the audio and delivers the final transcript, then `onEnd` `stopped`. */
  stop(session: number): void;
  /** Ends the session and discards its transcript; `onEnd` `cancelled`. */
  cancel(session: number): void;
  /** Updates `keepSessionActive` for the running session (the radio started or stopped). */
  setKeepSessionActive(keep: boolean): void;
}

let module: NoliVoiceNativeModule | null = null;

/**
 * The native module, resolved on first use: the composer and Settings → Voice
 * ask for it from an effect, never while rendering, and a session's recorder
 * and recognizer are only created by `start`.
 */
export function loadNoliVoice(): NoliVoiceNativeModule {
  module ??= requireNativeModule<NoliVoiceNativeModule>("NoliVoice");
  return module;
}
export type { NoliVoiceNativeModule };
