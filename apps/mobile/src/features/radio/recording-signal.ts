// Why the radio ducks: dictation has the microphone open (desktop's `noli:dictation-recording`; the
// development build can raise it from the player), or read aloud is reading. It ducks while any
// reason holds and comes back once none does.
type DuckReason = "dictation" | "readAloud";
const reasons = new Set<DuckReason>();
const listeners = new Set<(ducked: boolean) => void>();

function setReason(reason: DuckReason, active: boolean): void {
  const before = reasons.size > 0;
  if (active) reasons.add(reason);
  else reasons.delete(reason);
  const ducked = reasons.size > 0;
  if (ducked === before) return;
  for (const listener of Array.from(listeners)) listener(ducked);
}

export function setDictationRecording(value: boolean): void {
  setReason("dictation", value);
}

export function isDictationRecording(): boolean {
  return reasons.has("dictation");
}

export function setReadAloudReading(value: boolean): void {
  setReason("readAloud", value);
}

/** Read aloud ducks the radio while it fetches or speaks a part, and not once paused, stopped or failed. */
export function readAloudDucks(
  status: "idle" | "loading" | "playing" | "paused" | "error",
): boolean {
  return status === "loading" || status === "playing";
}

export function isRadioDucked(): boolean {
  return reasons.size > 0;
}

export function subscribeRadioDuck(listener: (ducked: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
