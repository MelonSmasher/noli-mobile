import {
  installTheme,
  searchThemes,
  type ThemeListing,
  type ThemeSort,
} from "@melonsmasher/noli-presentation/themes";
import { createContext, use, useCallback, useEffect, useRef, useState } from "react";

import { toRecord, type ThemeRecord } from "../ui/theme";
import { nativeOpenVsxIo } from "./native-io";
import { openVsxHost, type OpenVsxIo } from "./openvsx-host";

/** Desktop's suggestion chips (ThemeSettings.svelte); tapping one searches it. */
export const THEME_SUGGESTIONS = [
  "Catppuccin",
  "Dracula",
  "Nord",
  "Tokyo Night",
  "GitHub",
  "Rosé Pine",
] as const;

export const THEME_SORTS: readonly { readonly value: ThemeSort; readonly label: string }[] = [
  { value: "relevance", label: "Relevance" },
  { value: "downloadCount", label: "Downloads" },
  { value: "rating", label: "Rating" },
  { value: "timestamp", label: "Updated" },
];

/** The platform I/O Open VSX uses; render tests provide a fake. */
export const OpenVsxIoContext = createContext<OpenVsxIo>(nativeOpenVsxIo);

const SEARCH_DELAY_MS = 350;

export interface ThemeSearch {
  readonly query: string;
  setQuery(query: string): void;
  readonly sort: ThemeSort;
  setSort(sort: ThemeSort): void;
  /** Null until a query has results (or none). */
  readonly results: readonly ThemeListing[] | null;
  readonly searching: boolean;
  readonly error: string | null;
}

/** A finished search: what it was for and what it found. */
interface SearchOutcome {
  readonly key: string;
  readonly results: readonly ThemeListing[] | null;
  readonly error: string | null;
}

/**
 * Debounced Open VSX search; a newer query or sort aborts the one in flight,
 * and earlier results stay until the new ones arrive (desktop behaviour).
 */
export function useThemeSearch(): ThemeSearch {
  const io = use(OpenVsxIoContext);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ThemeSort>("relevance");
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  const text = query.trim();
  const key = `${sort}\n${text}`;

  useEffect(() => {
    if (!text) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const found = await searchThemes(openVsxHost(io), text, sort, controller.signal);
        if (!controller.signal.aborted) setOutcome({ key, results: found, error: null });
      } catch (cause) {
        if (controller.signal.aborted) return;
        const error = cause instanceof Error ? cause.message : "Open VSX search failed.";
        setOutcome({ key, results: null, error });
      }
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [io, key, sort, text]);

  return {
    query,
    setQuery,
    sort,
    setSort,
    results: text ? (outcome?.results ?? null) : null,
    searching: text !== "" && outcome?.key !== key,
    error: text && outcome?.key === key ? outcome.error : null,
  };
}

/** What one icon load returned, kept with the URL it was for. */
interface LoadedIcon {
  readonly url: string;
  readonly uri: string | null;
}

/**
 * A listing icon fetched through the Open VSX I/O (checked redirects, size
 * cap) and shown from memory, so the Image never requests anything itself.
 * Null until it arrives, and when it is unavailable.
 */
export function useListingIcon(url: string | null): string | null {
  const io = use(OpenVsxIoContext);
  const [loaded, setLoaded] = useState<LoadedIcon | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    io.icon(url, controller.signal).then(
      (uri) => {
        if (!controller.signal.aborted) setLoaded({ url, uri });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [io, url]);
  return loaded?.url === url ? loaded.uri : null;
}

export interface ThemeInstaller {
  /** The listing being installed, if any; one install runs at a time. */
  readonly installing: string | null;
  readonly error: string | null;
  install(listing: ThemeListing): void;
}

/**
 * Installs a listing through the Open VSX core (every desktop guard) and hands
 * the validated, flattened record to `onInstalled`, which returns why it could
 * not keep it (theme storage full) or null.
 */
export function useThemeInstaller(
  onInstalled: (record: ThemeRecord) => string | null,
): ThemeInstaller {
  const io = use(OpenVsxIoContext);
  const [installing, setInstalling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const install = useCallback(
    async (listing: ThemeListing) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setInstalling(listing.id);
      setError(null);
      try {
        const theme = await installTheme(openVsxHost(io, listing.vsix), listing, controller.signal);
        if (!controller.signal.aborted) setError(onInstalled(toRecord(theme)));
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "That theme could not be installed.");
        }
      }
      if (request.current === controller) {
        request.current = null;
        setInstalling(null);
      }
    },
    [io, onInstalled],
  );

  return {
    installing,
    error,
    install: (listing) => void install(listing),
  };
}
