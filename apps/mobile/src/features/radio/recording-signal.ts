// "Dictation is recording" (desktop's `noli:dictation-recording`): voice input raises it while the
// microphone is open and the radio ducks; the development build can raise it from the player.
let recording = false;
const listeners = new Set<(recording: boolean) => void>();

export function setDictationRecording(value: boolean): void {
  if (value === recording) return;
  recording = value;
  for (const listener of Array.from(listeners)) listener(value);
}

export function isDictationRecording(): boolean {
  return recording;
}

export function subscribeDictationRecording(listener: (recording: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
