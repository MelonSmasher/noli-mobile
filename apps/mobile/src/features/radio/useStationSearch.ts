import { searchStations, type RadioNetwork } from "./core";
import { useEffect, useState } from "react";

import { savableResults, type Station } from "./stations";

/** Typing pause before Radio Browser is queried (desktop: 350 ms). */
export const SEARCH_DEBOUNCE_MS = 350;
/** Shorter queries only filter the presets and favourites. */
export const SEARCH_MIN_LENGTH = 2;

export interface StationSearch {
  readonly results: readonly Station[];
  readonly searching: boolean;
  readonly failed: boolean;
}

const IDLE: StationSearch = { results: [], searching: false, failed: false };
const SEARCHING: StationSearch = { results: [], searching: true, failed: false };

/**
 * Radio Browser results for `query` while `enabled`: debounced, the previous
 * request aborted when the query changes, nothing sent for fewer than two
 * characters or while the radio is off.
 */
export function useStationSearch(
  query: string,
  enabled: boolean,
  network: RadioNetwork,
): StationSearch {
  const text = query.trim();
  const active = enabled && text.length >= SEARCH_MIN_LENGTH;
  // The answer for one query; any other query is still searching.
  const [answer, setAnswer] = useState<{
    readonly text: string;
    readonly results: readonly Station[];
    readonly failed: boolean;
  } | null>(null);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- the debounced Radio Browser request and its abort, while the query is typed
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchStations(text, controller.signal, network).then(
        (results) => {
          if (!controller.signal.aborted) {
            setAnswer({ text, results: savableResults(results), failed: false });
          }
        },
        () => {
          if (!controller.signal.aborted) setAnswer({ text, results: [], failed: true });
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, active, network]);
  if (!active) return IDLE;
  if (answer?.text !== text) return SEARCHING;
  return { results: answer.results, searching: false, failed: answer.failed };
}
