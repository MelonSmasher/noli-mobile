// Why the radio ducks: dictation has the microphone open (desktop's `noli:dictation-recording`; the
// development build can raise it from the player), or read aloud is reading. It ducks while any
// reason holds and comes back once none does.
type DuckReason = "dictation" | "readAloud";
type ReadAloudStatus = "idle" | "loading" | "playing" | "paused" | "error";
const reasons = new Set<DuckReason>();
const listeners = new Set<(ducked: boolean, yieldFocus: boolean, watchFocus: boolean) => void>();
/** What listeners were last told, and whether a check to let the radio back up is queued. */
let announced = false;
let announcedWatch = false;
let releaseQueued = false;
/** The queued release follows read aloud being paused by another app's audio. */
let yieldQueued = false;
/**
 * Read aloud plays through a player of Noli's own, which takes audio focus (the generated voice).
 * Not while it loads, nor with the system voice, which takes none: the held radio watches then.
 */
let readAloudTakesFocus = false;

/**
 * Whether the radio, held, should watch for another app taking focus: while what holds it takes
 * no lasting focus of its own (dictation, the system voice). A Noli player's focus would look like
 * another app's, so a generated reading relies on its own pause instead (`yieldRadioToOtherAudio`).
 */
function watching(): boolean {
  return reasons.size > 0 && !(reasons.has("readAloud") && readAloudTakesFocus);
}

function announce(ducked: boolean, yieldFocus = false): void {
  const watch = ducked && watching();
  if (!yieldFocus && ducked === announced && watch === announcedWatch) return;
  announced = ducked;
  announcedWatch = watch;
  for (const listener of Array.from(listeners)) {
    // A listener changed it again: the newer announcement has reached every listener.
    if (announced !== ducked || announcedWatch !== watch) return;
    // Another listener unsubscribed it during this announcement.
    if (!listeners.has(listener)) continue;
    // One listener's failure must not keep the rest ducked, or end the app from a queued release.
    try {
      listener(ducked, yieldFocus, watch);
    } catch (error) {
      console.warn("A radio duck listener failed", error);
    }
  }
}

function setReason(reason: DuckReason, active: boolean): void {
  if (active) reasons.add(reason);
  else reasons.delete(reason);
  // The next reading loads watched again, until its player is about to take focus.
  if (!active && reason === "readAloud") readAloudTakesFocus = false;
  // Ducking is immediate: the hold must be set before the reason's audio takes focus. Coming back
  // waits a microtask and looks again, so a reason that ends and another (or the same) that starts in
  // the same call stack (read aloud restarting, or dictation pausing it) never lets the radio up.
  if (reasons.size > 0) {
    // Still ducked, or ducked again: no release follows, so nothing yields.
    yieldQueued = false;
    announce(true);
    return;
  }
  // Already up, or a check is queued: nothing more to let go.
  if (!announced || releaseQueued) return;
  releaseQueued = true;
  queueMicrotask(() => {
    releaseQueued = false;
    const yieldFocus = yieldQueued;
    yieldQueued = false;
    announce(reasons.size > 0, yieldFocus);
  });
}

export function setDictationRecording(value: boolean): void {
  setReason("dictation", value);
}

export function isDictationRecording(): boolean {
  return reasons.has("dictation");
}

/** Read aloud's own player is about to take focus (true), or it reads with the system voice (false). */
export function setReadAloudTakesFocus(value: boolean): void {
  if (!reasons.has("readAloud") || readAloudTakesFocus === value) return;
  readAloudTakesFocus = value;
  if (announced && reasons.size > 0) announce(true);
}

export function setReadAloudReading(value: boolean): void {
  setReason("readAloud", value);
}

/**
 * Read aloud was paused by other audio (another app or Noli player took focus, or the system
 * stopped its voice): the radio, held through the reading, yields to it as a focus loss would
 * have made it, rather than taking focus back. It plays again when the user plays it.
 */
export function yieldRadioToOtherAudio(): void {
  if (!reasons.has("readAloud")) return;
  if (reasons.size > 1) {
    // Dictation still holds it, but the other app has taken focus already, where a watch cannot see
    // it: the radio yields now, still held.
    reasons.delete("readAloud");
    readAloudTakesFocus = false;
    announce(true, true);
    return;
  }
  yieldQueued = true;
  setReason("readAloud", false);
}

/** Read aloud ducks the radio while it fetches or speaks a part, and not once paused, stopped or failed. */
export function readAloudDucks(status: ReadAloudStatus): boolean {
  return status === "loading" || status === "playing";
}

/** Whether the held radio watches for another app taking focus, as its listeners were last told. */
export function isRadioWatchingFocus(): boolean {
  return announcedWatch;
}

/** Whether the radio is ducked, as its listeners were last told. */
export function isRadioDucked(): boolean {
  return announced;
}

export function subscribeRadioDuck(
  listener: (ducked: boolean, yieldFocus: boolean, watchFocus: boolean) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Ducks the radio while `reader` reads and lets it back up once it is done; returns the
 * unsubscribe, which lets it back up too.
 */
export function duckRadioWhileReading(reader: {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => { readonly status: ReadAloudStatus };
}): () => void {
  const sync = () => setReadAloudReading(readAloudDucks(reader.getSnapshot().status));
  const unsubscribe = reader.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    setReadAloudReading(false);
  };
}
