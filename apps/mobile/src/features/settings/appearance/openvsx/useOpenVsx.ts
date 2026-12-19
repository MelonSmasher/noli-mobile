// Carried from 0.1's src/appearance/useOpenVsx.ts (PORT-PLAN.md §9.2): search, listing icons and
// the installer. Every request starts from a user's search or install, never at launch.
import { msg, type Msg } from "gt-react-native";
import { createContext, use, useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "../../../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { AsyncResult } from "effect/reactivity";
import {
  installTheme,
  searchThemes,
  type InstallProgress as InstallProgressListener,
  type ThemeListing,
  type ThemeSort,
} from "./core";
import { OpenVsxError } from "./errors";
import type { OpenVsxIo } from "./io";
import { nativeOpenVsxIo } from "./native-io";
import { installProblem, installThemePatch, removeThemePatch } from "./selection";
import { installedThemeOf, type CapacityProblem, type InstalledTheme } from "./store";

/** The desktop's suggestion chips; tapping one searches it. Theme names, not copy. */
export const THEME_SUGGESTIONS = [
  "Catppuccin",
  "Dracula",
  "Nord",
  "Tokyo Night",
  "GitHub",
  "Rosé Pine",
] as const;

export const THEME_SORTS: readonly { readonly value: ThemeSort; readonly label: string | Msg }[] = [
  { value: "relevance", label: msg({ context: "sort search results" })`Relevance` },
  { value: "downloadCount", label: msg({ context: "sort search results" })`Downloads` },
  { value: "rating", label: msg({ context: "sort search results" })`Rating` },
  { value: "timestamp", label: msg({ context: "sort search results" })`Updated` },
];

/** The platform I/O Open VSX uses. */
export const OpenVsxIoContext = createContext<OpenVsxIo>(nativeOpenVsxIo);

/** Typing pause before Open VSX is asked (desktop and 0.1: 350 ms). */
export const SEARCH_DELAY_MS = 350;

/** A finished search: what it was for and what it found or why it failed. */
interface SearchOutcome {
  readonly key: string;
  readonly results: readonly ThemeListing[] | null;
  readonly error: unknown;
}

export interface ThemeSearch {
  readonly query: string;
  setQuery(query: string): void;
  readonly sort: ThemeSort;
  setSort(sort: ThemeSort): void;
  /** Null until a query has results (or none). */
  readonly results: readonly ThemeListing[] | null;
  readonly searching: boolean;
  /** Why the search failed, for `openVsxErrorMessage`; null when it did not. */
  readonly error: unknown;
}

/**
 * Debounced Open VSX search: a newer query or sort aborts the one in flight, and nothing is sent
 * for an empty query.
 */
export function useThemeSearch(): ThemeSearch {
  const io = use(OpenVsxIoContext);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ThemeSort>("relevance");
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  const text = query.trim();
  const key = `${sort}\n${text}`;

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- the debounced Open VSX request and its abort, while the query is typed
  useEffect(() => {
    if (!text) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchThemes(io.host, text, sort, controller.signal).then(
        (results) => {
          if (!controller.signal.aborted) setOutcome({ key, results, error: null });
        },
        (error: unknown) => {
          if (!controller.signal.aborted) setOutcome({ key, results: null, error });
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [io, key, sort, text]);

  const current = text !== "" && outcome?.key === key ? outcome : null;
  return {
    query,
    setQuery,
    sort,
    setSort,
    results: current?.results ?? null,
    searching: text !== "" && current === null,
    error: current?.error ?? null,
  };
}

/** One icon load, kept with the URL it was for. */
interface LoadedIcon {
  readonly url: string;
  readonly uri: string | null;
}

/**
 * A listing icon fetched through the Open VSX I/O (checked redirects, size cap) and shown from
 * memory as a data URI, so the Image never requests anything itself. Null until it arrives.
 */
export function useListingIcon(url: string | null): string | null {
  const io = use(OpenVsxIoContext);
  const [loaded, setLoaded] = useState<LoadedIcon | null>(null);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- the icon request for a listing on screen, aborted when it leaves
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void io.icon(url, controller.signal).then((uri) => {
      if (!controller.signal.aborted) setLoaded({ url, uri });
    });
    return () => controller.abort();
  }, [io, url]);
  return loaded?.url === url ? loaded.uri : null;
}

/** An install in flight: how much of its package has arrived. */
export interface InstallProgress {
  readonly id: string;
  readonly received: number;
  readonly total: number | null;
}

/** Why an install did not happen: an Open VSX refusal (an error) or full theme storage. */
export type InstallFailure =
  | { readonly id: string; readonly kind: "error"; readonly cause: unknown }
  | { readonly id: string; readonly kind: "storage"; readonly problem: CapacityProblem };

export interface ThemeInstaller {
  /** The listing being installed, if any; one install runs at a time. */
  readonly installing: InstallProgress | null;
  readonly failure: InstallFailure | null;
  install(listing: ThemeListing): void;
  remove(themeId: string): void;
}

/**
 * Installs `listing` through the core (every guard) and hands the validated theme to `save` when
 * it fits beside the installed ones. Resolves why it did not, or null.
 */
async function installAndSave(
  io: OpenVsxIo,
  listing: ThemeListing,
  options: { readonly signal: AbortSignal; readonly onProgress: InstallProgressListener },
  save: (theme: InstalledTheme) => Promise<AsyncResult.AsyncResult<unknown, unknown>>,
): Promise<InstallFailure | null> {
  let theme: InstalledTheme;
  try {
    theme = installedThemeOf(await installTheme(io.host, listing, options));
  } catch (cause) {
    return { id: listing.id, kind: "error", cause };
  }
  const stored = appAtomRegistry.get(mobilePreferencesAtom);
  const problem = installProblem(AsyncResult.isSuccess(stored) ? stored.value : {}, theme);
  if (problem) return { id: listing.id, kind: "storage", problem };
  const saved = await save(theme);
  if (!AsyncResult.isSuccess(saved)) {
    return { id: listing.id, kind: "error", cause: new OpenVsxError({ code: "save-failed" }) };
  }
  return null;
}

/** Installs listings one at a time, and removes installed themes. */
export function useThemeInstaller(): ThemeInstaller {
  const io = use(OpenVsxIoContext);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [installing, setInstalling] = useState<InstallProgress | null>(null);
  const [failure, setFailure] = useState<InstallFailure | null>(null);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- stops an install's download when the section unmounts
  useEffect(() => () => request.current?.abort(), []);

  const run = async (listing: ThemeListing) => {
    const controller = new AbortController();
    request.current = controller;
    setInstalling({ id: listing.id, received: 0, total: null });
    setFailure(null);
    const failed = await installAndSave(
      io,
      listing,
      {
        signal: controller.signal,
        onProgress: (received, total) => {
          if (!controller.signal.aborted && request.current === controller) {
            setInstalling({ id: listing.id, received, total });
          }
        },
      },
      (theme) => savePreferences({ transform: (latest) => installThemePatch(latest, theme) }),
    );
    if (!controller.signal.aborted) setFailure(failed);
    if (request.current === controller) {
      request.current = null;
      setInstalling(null);
    }
  };

  return {
    installing,
    failure,
    install: (listing) => {
      if (request.current) return;
      void run(listing);
    },
    remove: (themeId) => {
      void savePreferences({ transform: (latest) => removeThemePatch(latest, themeId) });
    },
  };
}
