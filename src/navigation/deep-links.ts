import {
  getStateFromPath as getStateFromPathDefault,
  type NavigationState,
  type PartialState,
} from "@react-navigation/native";

import { EXTRA_ROUTES, type ExtraRoute } from "./extensions";

/*
 * Links into the app: `<variant scheme>://<path>`. React
 * Navigation's default parser accepts any path its patterns match and turns
 * every query parameter into a route param, so a forged link could hand a
 * screen params it never expects. Links are parsed strictly instead: the
 * path must resolve to a route on this allowlist, every param must be one
 * the route declares, and every value must have the shape of a stable
 * identifier (machine instance id, thread id, number, commit). Anything
 * else opens the Not found screen, which says the link was refused; nothing
 * is selected, approved, answered, sent or changed by opening a link.
 */

/** Longest link accepted; real ones are well under 300 characters. */
export const MAX_LINK_LENGTH = 1024;

/** An opaque stable identifier: no spaces, slashes, percent escapes or control characters. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$/;
const NUMBER = /^[1-9][0-9]{0,9}$/;
/** An exact commit: 40 (SHA-1) or 64 (SHA-256) lower-case hex digits. */
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A licence entry: `npm`, `cargo`, `go`… and a package name and version as the list encodes them. */
const LICENCE_KIND = /^[a-z][a-z0-9-]{0,31}$/;
const PACKAGE = /^[@A-Za-z0-9][@A-Za-z0-9._/+~-]{0,213}$/;

const VALUE: Readonly<Record<string, RegExp>> = {
  machine: ID,
  thread: ID,
  child: ID,
  attachment: ID,
  project: ID,
  attempt: ID,
  operation: ID,
  input: ID,
  number: NUMBER,
  sha: SHA,
  kind: LICENCE_KIND,
  name: PACKAGE,
  version: PACKAGE,
};

/**
 * The params each linkable route accepts. A route missing here can't be
 * opened by a link (the share sheet, sheets reached only from a screen).
 * nav-map.test checks this against the navigator's link patterns.
 */
export const LINK_PARAMS: Readonly<Record<string, readonly string[]>> = {
  Home: [],
  // `input`: a request in the thread the link points at (an agent asking).
  // It is only located and described; answering stays in the thread.
  Thread: ["machine", "thread", "input"],
  ChildThread: ["machine", "thread", "child"],
  SessionSheet: ["machine", "thread"],
  Agents: ["machine", "thread"],
  Changes: ["machine", "thread"],
  ChangesFiles: ["machine", "thread"],
  CreateReview: ["machine", "thread"],
  Terminal: ["machine", "thread"],
  AttachmentViewer: ["machine", "thread", "attachment"],
  Tasks: ["machine", "project"],
  TaskIssue: ["machine", "project", "number"],
  TaskAttempt: ["machine", "project", "attempt"],
  TaskBoard: ["machine", "project"],
  TaskReview: ["machine", "project", "number"],
  TaskCi: ["machine", "project", "sha"],
  TaskCiLog: ["machine", "project", "sha"],
  ForgeApprovals: [],
  ForgeApproval: ["machine", "operation"],
  NewThreadMachine: [],
  NewThreadProject: ["machine"],
  NewThreadDraft: ["machine", "project"],
  SettingsHome: [],
  Appearance: [],
  Machines: [],
  Machine: ["machine"],
  ConnectionLog: ["machine"],
  Metrics: [],
  TaskProjects: [],
  Radio: [],
  Voice: [],
  VoiceLanguages: [],
  Privacy: [],
  Storage: [],
  ArchivedThreads: [],
  About: [],
  Licences: [],
  Licence: ["kind", "name", "version"],
  RadioPlayer: [],
  Onboarding: [],
  Pair: [],
  Share: [],
};

/** Marks a route opened by a link, so machine-scoped screens can require a current pairing. */
export const LINKED = "link";

type State = PartialState<NavigationState>;
type Route = State["routes"][number];

const NOT_FOUND: State = { routes: [{ name: "Home" }, { name: "NotFound" }] } as State;

function leafOf(state: State): Route | null {
  let route = state.routes[state.index ?? state.routes.length - 1] ?? null;
  while (route?.state) {
    const nested = route.state as State;
    route = nested.routes[nested.index ?? nested.routes.length - 1] ?? null;
  }
  return route;
}

/** A development route's query value: a short word or phrase. */
const EXTRA_VALUE = /^[A-Za-z0-9 ._~:-]{0,64}$/;

/** Development and preview routes registered in the Settings stack, with their query params. */
const EXTRA_PARAMS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(EXTRA_ROUTES as Readonly<Record<string, ExtraRoute>>).map(([name, route]) => [
    name,
    route.linkParams ?? [],
  ]),
);

/** Whether every param of `route` is one it declares, shaped as that param must be. */
function validParams(route: Route): boolean {
  const declared = LINK_PARAMS[route.name];
  const extra = declared ? null : EXTRA_PARAMS[route.name];
  if (!declared && !extra) return false;
  for (const [key, value] of Object.entries((route.params ?? {}) as Record<string, unknown>)) {
    // An optional path param the link left out (`new/:machine/draft/:project?`).
    if (value === undefined) continue;
    if (typeof value !== "string") return false;
    if (declared) {
      const shape = VALUE[key];
      if (!declared.includes(key) || !shape?.test(value)) return false;
    } else if (!extra!.includes(key) || !EXTRA_VALUE.test(value)) {
      return false;
    }
  }
  return true;
}

/**
 * The state a link opens, or the Not found screen for a refused link.
 * Params are checked after React Navigation decodes them, so an escaped
 * slash or space in an identifier is refused like a literal one.
 */
export function getLinkedState(
  path: string,
  options?: Parameters<typeof getStateFromPathDefault>[1],
): State {
  if (path.length > MAX_LINK_LENGTH) return NOT_FOUND;
  // Android's share intent arrives as `<scheme>://expo-sharing` (expo-sharing's listener).
  if (path === "expo-sharing" || path === "/expo-sharing") path = "share";
  if (/[\s\u0000-\u001f\u007f\\#]/.test(path)) return NOT_FOUND;
  let state: State | undefined;
  try {
    state = getStateFromPathDefault(path, options) as State | undefined;
  } catch {
    return NOT_FOUND;
  }
  if (!state) return NOT_FOUND;
  const leaf = leafOf(state);
  if (!leaf || leaf.name === "NotFound") return NOT_FOUND;
  if (!validParams(leaf)) return NOT_FOUND;
  return markLinked(state);
}

/** Adds the link marker to the leaf route's params. */
function markLinked(state: State): State {
  const index = state.index ?? state.routes.length - 1;
  return {
    ...state,
    routes: state.routes.map((route, at) => {
      if (at !== index) return route;
      if (route.state) return { ...route, state: markLinked(route.state as State) };
      return { ...route, params: { ...(route.params ?? {}), [LINKED]: "1" } };
    }),
  } as State;
}

/** Whether a route's params say it was opened by a link. */
export function openedByLink(params: object | undefined): boolean {
  return (params as Record<string, unknown> | undefined)?.[LINKED] === "1";
}
