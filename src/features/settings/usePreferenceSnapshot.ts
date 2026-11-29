import type { PreferencesSnapshot } from "@melonsmasher/noli-contracts";
import { type Dispatch, type SetStateAction, useContext, useEffect, useRef, useState } from "react";

import { AppDataContext } from "../../data";

/** Saved with the server's other snapshots, so it goes with forget and Clear cache. */
export const PREFERENCES_SNAPSHOT_KEY = "settings.preferences";

export interface PreferenceState {
  readonly snapshot: PreferencesSnapshot | null;
  /** When the shown snapshot arrived (live) or was saved (cache). */
  readonly savedMs: number | null;
  /**
   * "live" only while the stream that delivered it stays open. "cache" is the
   * last snapshot known: read from this phone's cache, or a live one whose
   * stream then closed (the machine went away, the page was hidden, the
   * stream ended).
   */
  readonly source: "none" | "cache" | "live";
  /** Why the live stream couldn't open or stopped. */
  readonly error: string | null;
}

const NONE: PreferenceState = { snapshot: null, savedMs: null, source: "none", error: null };

/** The state of one machine; another machine's state never shows under this one's name. */
interface Held {
  readonly machineId: string;
  readonly state: PreferenceState;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function lastKnown(state: PreferenceState, error: string | null): PreferenceState {
  return { ...state, source: state.source === "live" ? "cache" : state.source, error };
}

/**
 * Changes `machineId`'s state. A change for another machine than the one
 * held starts from nothing: the previous machine's values never carry over.
 */
function updater(setHeld: Dispatch<SetStateAction<Held>>, machineId: string) {
  return (change: (current: PreferenceState) => PreferenceState) =>
    setHeld((current) => ({
      machineId,
      state: change(current.machineId === machineId ? current.state : NONE),
    }));
}

/** The wait before reopening after an overflow: doubles per overflow up to the cap, until a snapshot arrives. */
export const OVERFLOW_FIRST_MS = 1000;
export const OVERFLOW_MAX_MS = 30_000;

/**
 * A machine's effective preferences (`StreamRequest::Preferences`), read
 * only: the last saved snapshot first, then the live stream while `active`
 * (the machine is connected, the page is focused and the app is in the
 * foreground). The stream counts in the server's stream cap and isn't
 * paused with the app, so it closes whenever `active` turns false. An
 * ended stream is reopened while the page stays active: after an overflow
 * with a backoff (OVERFLOW_FIRST_MS doubling to OVERFLOW_MAX_MS, reset once
 * a snapshot arrives), after the data layer's retry wait when it was
 * cancelled or failed; a completed one stays closed.
 */
export function usePreferenceSnapshot(machineId: string, active: boolean): PreferenceState {
  // Null in render tests: nothing is read and nothing is opened.
  const data = useContext(AppDataContext);
  const [held, setHeld] = useState<Held>({ machineId, state: NONE });
  const [attempt, setAttempt] = useState(0);
  /** The last overflow's wait; 0 once a snapshot arrived. */
  const overflowWait = useRef(0);
  const state = held.machineId === machineId ? held.state : NONE;

  useEffect(() => {
    const update = updater(setHeld, machineId);
    overflowWait.current = 0;
    if (!data) return;
    let alive = true;
    data.snapshots.get<PreferencesSnapshot>(machineId, PREFERENCES_SNAPSHOT_KEY).then(
      (saved) => {
        if (!alive || !saved) return;
        update((current) =>
          current.source === "none"
            ? { snapshot: saved.value, savedMs: saved.savedMs, source: "cache", error: null }
            : current,
        );
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [data, machineId]);

  useEffect(() => {
    if (!active || !data) return;
    const update = updater(setHeld, machineId);
    let alive = true;
    let close: (() => void) | null = null;
    // A timer that fires after the cleanup finds `alive` false and does nothing.
    const reopen = (afterMs: number) =>
      setTimeout(() => {
        if (alive) setAttempt((count) => count + 1);
      }, afterMs);
    data.streams
      .open(
        machineId,
        { stream: "preferences" },
        {
          onEnvelope: (envelope) => {
            if (!alive) return;
            const event = envelope.event;
            switch (event.kind) {
              case "interrupted":
                // The machine went away: the facade reopens the stream when it's back.
                update((current) => lastKnown(current, event.reason));
                return;
              case "ended":
                // The slot is released after this event and is never reopened for us.
                switch (event.end.reason) {
                  case "overflow": {
                    update((current) => lastKnown(current, current.error));
                    const wait =
                      overflowWait.current === 0
                        ? OVERFLOW_FIRST_MS
                        : Math.min(overflowWait.current * 2, OVERFLOW_MAX_MS);
                    overflowWait.current = wait;
                    reopen(wait);
                    return;
                  }
                  case "cancelled":
                    update((current) => lastKnown(current, "The machine stopped sending."));
                    reopen(data.limits.retryMs);
                    return;
                  case "failed": {
                    const reason = event.end.error.message;
                    update((current) => lastKnown(current, reason));
                    reopen(data.limits.retryMs);
                    return;
                  }
                  case "completed":
                    update((current) => lastKnown(current, current.error));
                    return;
                }
                return;
              case "items": {
                const latest = event.items.findLast((item) => item.stream === "preferences");
                if (!latest || latest.stream !== "preferences") return;
                const snapshot = latest.item;
                overflowWait.current = 0;
                update(() => ({ snapshot, savedMs: Date.now(), source: "live", error: null }));
                return data.snapshots
                  .put(machineId, PREFERENCES_SNAPSHOT_KEY, snapshot)
                  .catch(() => undefined);
              }
            }
          },
          onStopped: (error) => {
            if (alive) update((current) => lastKnown(current, message(error)));
          },
        },
      )
      .then(
        (handle) => {
          if (alive) close = () => void handle.close();
          else void handle.close();
        },
        (error: unknown) => {
          if (alive) update((current) => lastKnown(current, message(error)));
        },
      );
    return () => {
      alive = false;
      close?.();
      // What was live is now the last snapshot known, dated when it arrived.
      update((current) => lastKnown(current, current.error));
    };
  }, [data, machineId, active, attempt]);

  return state;
}
