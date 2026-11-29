/**
 * The app-wide "dictation is recording" signal (voice input raises it; the
 * radio ducks while it is set, desktop's `noli:dictation-recording` event).
 * Voice input calls `setDictationRecording(true)` when the microphone opens and
 * `false` when it closes; the development build can raise it from the radio
 * sheet to test ducking without dictation.
 */
let recording = false;
const listeners = new Set<(recording: boolean) => void>();

export function setDictationRecording(value: boolean): void {
  if (value === recording) return;
  recording = value;
  for (const listener of [...listeners]) listener(value);
}

export function isDictationRecording(): boolean {
  return recording;
}

export function subscribeDictationRecording(listener: (recording: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
