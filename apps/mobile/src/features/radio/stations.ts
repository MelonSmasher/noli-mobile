import { PRESETS, sameStation, uniqueStations, validStation, type Station } from "./core";

export type { Station };

/** The station the radio starts on when nothing was played before: the first preset. */
export const DEFAULT_STATION: Station = PRESETS[0]!;

/** Volume on a fresh install (desktop `player.ts`), 0–100. */
export const DEFAULT_VOLUME = 25;

/** More favourites than anyone pins; keeps a corrupt or hostile file bounded. */
export const MAX_FAVORITES = 200;

function httpsHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * A stored or searched station reduced to the fields the radio reads, or null
 * when it is not playable (`validStation`: string id and name, credential-free
 * HTTPS stream). A homepage is kept only when it is a credential-free HTTPS
 * URL, because it is opened in the system browser.
 */
export function cleanStation(value: unknown): Station | null {
  if (!validStation(value)) return null;
  // Directory rows are bounded too, so 200 favourites stay well inside the saved settings' budget.
  if (value.id.length > 128 || value.url.length > 1024) return null;
  const homepage = httpsHref(value.homepage);
  const station: Station = {
    id: value.id,
    name: value.name.slice(0, 120),
    url: value.url,
    ...(typeof value.description === "string"
      ? { description: value.description.slice(0, 200) }
      : {}),
    ...(typeof value.provider === "string" ? { provider: value.provider.slice(0, 80) } : {}),
    homepage: homepage && homepage.length <= 1024 ? homepage : null,
  };
  // Escaping can grow a field when saved: bound the saved size, not only the lengths.
  return JSON.stringify(station).length <= 4096 ? station : null;
}

/** Valid stored favourites, one per id and URL, in their saved order. */
export function cleanFavorites(value: unknown): Station[] {
  if (!Array.isArray(value)) return [];
  const stations = value.map(cleanStation).filter((item): item is Station => item !== null);
  return uniqueStations(stations).slice(0, MAX_FAVORITES);
}

/**
 * Search results as favourites would keep them: a result too long to save is left out, so
 * every star shown can be set.
 */
export function savableResults(results: readonly Station[]): Station[] {
  return results.map(cleanStation).filter((item): item is Station => item !== null);
}

/** A volume in 0–100; anything that is not a finite number is the default. */
export function clampVolume(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : DEFAULT_VOLUME;
}

/**
 * The order Next walks (desktop `player.ts:349`): favourites, then presets,
 * then the current station when it is neither.
 */
export function stationQueue(favorites: readonly Station[], station: Station): Station[] {
  return uniqueStations([...favorites, ...PRESETS, station]);
}

/** The station after `station` in its queue, wrapping to the first. */
export function nextStation(favorites: readonly Station[], station: Station): Station {
  const queue = stationQueue(favorites, station);
  const index = queue.findIndex((item) => sameStation(item, station));
  return queue[(index + 1) % queue.length]!;
}

/** Adds `station` to the favourites, or removes it when it is already one. */
export function toggleFavorite(favorites: readonly Station[], station: Station): Station[] {
  return favorites.some((item) => sameStation(item, station))
    ? favorites.filter((item) => !sameStation(item, station))
    : [...favorites, station].slice(0, MAX_FAVORITES);
}

/**
 * The picker's list (desktop `RadioBar.svelte`): favourites, presets and search
 * results, one per id and URL, filtered by name, description or provider.
 */
export function pickerStations(
  favorites: readonly Station[],
  results: readonly Station[],
  query: string,
): Station[] {
  const text = query.trim().toLowerCase();
  return uniqueStations([...favorites, ...PRESETS, ...results]).filter((item) =>
    [item.name, item.description, item.provider].some((value) =>
      value?.toLowerCase().includes(text),
    ),
  );
}

export { PRESETS, sameStation };
