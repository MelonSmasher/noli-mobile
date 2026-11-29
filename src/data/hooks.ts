import type { LiveEvent } from "@melonsmasher/noli-contracts";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { AttachmentRecord } from "../storage/attachments";
import type { Draft, DraftKey } from "../storage/drafts";
import type { OperationRecord } from "../storage/operations";
import type { AppData, DataStatus, DraftHandle } from "./app-data";
import { newLiveOrder } from "@melonsmasher/noli-presentation/timeline";
import type { Observable } from "./observable";
import type {
  GatewaySlot,
  ServerInfoSlot,
  ShellSlot,
  Slot,
  ThreadEventContext,
  ThreadSlot,
} from "./session";
import type {
  GatewayState,
  InboxState,
  ServerEntry,
  ServerInfoState,
  SubscribeOptions,
  ThreadWindowState,
} from "./types";

/** The app's data layer; tests provide a fake through `AppDataContext.Provider`. */
export const AppDataContext = createContext<AppData | null>(null);

export function useAppData(): AppData {
  const data = useContext(AppDataContext);
  if (!data) throw new Error("useAppData needs a <DataProvider>.");
  return data;
}

const nothing = () => () => undefined;

function useObservable<T>(observable: Observable<T> | null | undefined, fallback: T): T {
  return useSyncExternalStore(
    observable?.subscribe ?? nothing,
    observable?.get ?? (() => fallback),
  );
}

const OPENING: DataStatus = { state: "opening", discarded: null, error: null };
const NO_SERVERS: readonly ServerEntry[] = [];

export function useDataStatus(): DataStatus {
  return useObservable(useContext(AppDataContext)?.status, OPENING);
}

export function useServers(): readonly ServerEntry[] {
  return useObservable(useContext(AppDataContext)?.servers, NO_SERVERS);
}

export function useServer(machineId: string): ServerEntry | null {
  const servers = useServers();
  return useMemo(
    () => servers.find((server) => server.machineId === machineId) ?? null,
    [servers, machineId],
  );
}

type SlotKind = "shell" | "server" | "gateway" | "thread";

/** The slot a hook key names; `thread` keys are `machineId\0threadId`. */
function resolveSlot(data: AppData, kind: SlotKind, key: string, create: boolean): Slot | null {
  const [machineId = "", threadId = ""] = key.split("\u0000");
  if (!create) return data.existingSlot(machineId, kind === "thread" ? `thread/${threadId}` : kind);
  switch (kind) {
    case "shell":
      return data.shell(machineId);
    case "server":
      return data.serverInfo(machineId);
    case "gateway":
      return data.gateway(machineId);
    case "thread":
      return data.thread(machineId, threadId);
  }
}

/**
 * The slots `keys` name, subscribed while mounted and enabled. Resolved
 * again when the keys, the known machines or `enabled` change: a slot
 * released for longer than the idle period is gone, and enabling resolves
 * (creates) its replacement. While disabled only an existing slot is
 * shown, never created or opened; it is looked for again whenever a shared
 * stream is made or dropped, so a passive view picks up the slot another
 * screen opens later.
 */
function useSlots<S extends Slot>(
  keys: readonly string[],
  kind: SlotKind,
  enabled: boolean,
): readonly (S | null)[] {
  const data = useContext(AppDataContext);
  const servers = useServers();
  const revision = useObservable(enabled ? null : data?.slotRevision, 0);
  const joined = keys.join("\u0001");
  const machines = servers.map((server) => server.machineId).join("\u0001");
  const slots = useMemo(() => {
    // Recomputed when a machine appears: only a known machine has slots.
    const known = new Set(machines.split("\u0001"));
    return (joined === "" ? [] : joined.split("\u0001")).map((key) =>
      data && known.has(key.split("\u0000")[0] ?? "")
        ? (resolveSlot(data, kind, key, enabled) as S | null)
        : null,
    );
    // `revision` is a dependency only: it says the slots may have changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, kind, joined, machines, enabled, revision]);
  useEffect(() => {
    if (!data || !enabled) return;
    const releases = slots.flatMap((slot) => (slot ? [data.acquire(slot)] : []));
    return () => {
      for (const release of releases) release();
    };
  }, [data, enabled, slots]);
  return slots;
}

const EMPTY_INBOX: InboxState = {
  source: "none",
  liveness: "idle",
  projects: [],
  threads: [],
  savedMs: null,
  error: null,
};

/** A machine's inbox (projects and threads), shared and cached; subscribed while enabled. */
export function useInbox(machineId: string, options: SubscribeOptions = {}): InboxState {
  const [slot] = useSlots<ShellSlot>([machineId], "shell", options.enabled ?? true);
  return useObservable(slot?.state, EMPTY_INBOX);
}

/** Several machines' inboxes (Home), by machine id. */
export function useInboxes(
  machineIds: readonly string[],
  options: SubscribeOptions = {},
): ReadonlyMap<string, InboxState> {
  const slots = useSlots<ShellSlot>(machineIds, "shell", options.enabled ?? true);
  return useCombined(
    machineIds,
    slots.map((slot) => slot?.state ?? null),
    EMPTY_INBOX,
  );
}

const EMPTY_SERVER_INFO: ServerInfoState = { info: null, savedMs: null, source: "none" };

/** The server's `ServerInfo` (the `server` stream), last value kept per server. */
export function useServerInfo(machineId: string, options: SubscribeOptions = {}): ServerInfoState {
  const [slot] = useSlots<ServerInfoSlot>([machineId], "server", options.enabled ?? true);
  return useObservable(slot?.state, EMPTY_SERVER_INFO);
}

export function useServerInfos(
  machineIds: readonly string[],
  options: SubscribeOptions = {},
): ReadonlyMap<string, ServerInfoState> {
  const slots = useSlots<ServerInfoSlot>(machineIds, "server", options.enabled ?? true);
  return useCombined(
    machineIds,
    slots.map((slot) => slot?.state ?? null),
    EMPTY_SERVER_INFO,
  );
}

const EMPTY_GATEWAY: GatewayState = {
  accounts: null,
  login: null,
  live: null,
  policy: null,
  pricing: null,
  fleet: null,
  liveness: "idle",
  error: null,
};

/** Gateway accounts, login, policy and live usage (the `gateway` stream); not saved. */
export function useGateway(machineId: string, options: SubscribeOptions = {}): GatewayState {
  const [slot] = useSlots<GatewaySlot>([machineId], "gateway", options.enabled ?? true);
  return useObservable(slot?.state, EMPTY_GATEWAY);
}

/** Several machines' Gateway states, shared and subscribed only while enabled. */
export function useGateways(
  machineIds: readonly string[],
  options: SubscribeOptions = {},
): ReadonlyMap<string, GatewayState> {
  const slots = useSlots<GatewaySlot>(machineIds, "gateway", options.enabled ?? true);
  return useCombined(
    machineIds,
    slots.map((slot) => slot?.state ?? null),
    EMPTY_GATEWAY,
  );
}

const noEarlier = () => Promise.resolve();

/** One thread's conversation window: cached first, then live; subscribed while enabled. */
export function useThread(
  machineId: string,
  threadId: string,
  options: SubscribeOptions = {},
): ThreadWindowState {
  const [slot] = useSlots<ThreadSlot>(
    [`${machineId}\u0000${threadId}`],
    "thread",
    options.enabled ?? true,
  );
  const empty = useMemo<ThreadWindowState>(
    () => ({
      thread: null,
      items: [],
      queued: null,
      live: null,
      drafts: [],
      order: newLiveOrder(),
      notices: [],
      editorText: null,
      commandsRevision: 0,
      hasEarlier: false,
      loadingEarlier: false,
      loadEarlier: noEarlier,
      source: "none",
      liveness: "idle",
      synced: false,
      deleted: false,
      savedMs: null,
      error: null,
    }),
    [],
  );
  return useObservable(slot?.state, empty);
}

/**
 * Live events of a mounted thread (child history changed, open URL,
 * compaction, editor text, …), each with the conversation binding the
 * thread had when it arrived (a snapshot earlier in the same batch counts).
 */
export function useThreadEvents(
  machineId: string,
  threadId: string,
  listener: (event: LiveEvent, context: ThreadEventContext) => void,
): void {
  const data = useContext(AppDataContext);
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  const servers = useServers();
  const known = servers.some((server) => server.machineId === machineId);
  useEffect(() => {
    const slot = known ? data?.thread(machineId, threadId) : null;
    return slot?.onEvent((event, context) => latest.current(event, context));
  }, [data, machineId, threadId, known]);
}

const NO_OPERATIONS: readonly OperationRecord[] = [];

/** Operations the user must decide on (never received, uncertain), with the explicit retry. */
export function useOperations(): {
  readonly needingAttention: readonly OperationRecord[];
  readonly retry: AppData["retry"];
  readonly dismiss: AppData["dismiss"];
} {
  const data = useAppData();
  const needingAttention = useObservable(data.operations, NO_OPERATIONS);
  return useMemo(
    () => ({
      needingAttention,
      retry: (commandId, call) => data.retry(commandId, call),
      dismiss: (commandId) => data.dismiss(commandId),
    }),
    [data, needingAttention],
  );
}

/**
 * A composer draft and its edits (saved within 500 ms, flushed on
 * background). `loaded`: the stored draft has been read for the server's
 * current namespace; until then `draft: null` means "not read yet", not
 * "nothing saved". A namespace change makes it `false` again, and a
 * different key (another binding) is a new handle that starts unloaded.
 */
export function useDraft(
  machineId: string,
  key: DraftKey,
): Omit<DraftHandle, "state" | "loaded"> & {
  readonly draft: Draft | null;
  readonly loaded: boolean;
} {
  const data = useAppData();
  const servers = useServers();
  const known = servers.some((server) => server.machineId === machineId);
  // Keyed by the key's contents, so a fresh key object each render is fine.
  const keyText = JSON.stringify(key);
  const handle = useMemo(
    () => (known ? data.draft(machineId, JSON.parse(keyText) as DraftKey) : null),
    [data, machineId, keyText, known],
  );
  const draft = useObservable(handle?.state, null);
  const loaded = useObservable(handle?.loaded, false);
  return useMemo(() => {
    const missing = () => Promise.reject(new Error("This server has no cached data yet."));
    return {
      draft,
      loaded,
      setText: (text: string) => handle?.setText(text),
      addAttachment: (file) => handle?.addAttachment(file) ?? missing(),
      removeAttachment: (id: number) => handle?.removeAttachment(id),
      restoreRecovery: (id: number) => handle?.restoreRecovery(id) ?? missing(),
      discardRecovery: (id: number) => handle?.discardRecovery(id) ?? missing(),
    };
  }, [draft, loaded, handle]);
}

const NO_IDS: ReadonlySet<string> = new Set();

/** Threads of a machine with a draft or a recovered send (the inbox draft chip). */
export function useDraftThreadIds(machineId: string): ReadonlySet<string> {
  // The list is keyed by its contents, so a fresh array each render is fine.
  return useDraftThreadIdsFor([machineId]).get(machineId) ?? NO_IDS;
}

export function useDraftThreadIdsFor(
  machineIds: readonly string[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const data = useContext(AppDataContext);
  const servers = useServers();
  const joined = machineIds.join("\u0001");
  const observables = useMemo(
    () =>
      (joined === "" ? [] : joined.split("\u0001")).map((id) =>
        data && servers.some((server) => server.machineId === id) ? data.draftThreadIds(id) : null,
      ),
    [data, joined, servers],
  );
  return useCombined(machineIds, observables, NO_IDS);
}

/** Attachment records (name, type, size) for draft attachment ids. */
export function useAttachmentRecords(
  ids: readonly number[],
): ReadonlyMap<number, AttachmentRecord> {
  const data = useAppData();
  const joined = ids.join(",");
  const [records, setRecords] = useState<ReadonlyMap<number, AttachmentRecord>>(() => new Map());
  useEffect(() => {
    let current = true;
    const wanted = joined === "" ? [] : joined.split(",").map(Number);
    void Promise.all(wanted.map((id) => data.attachments.get(id))).then((found) => {
      if (!current) return;
      const next = new Map<number, AttachmentRecord>();
      for (const record of found) if (record) next.set(record.id, record);
      setRecords(next);
    });
    return () => {
      current = false;
    };
  }, [data, joined]);
  return records;
}

/** Several observables as one map, recomputed only when one of them publishes. */
function useCombined<T>(
  keys: readonly string[],
  observables: readonly (Observable<T> | null)[],
  fallback: T,
): ReadonlyMap<string, T> {
  const cache = useRef<{ values: readonly T[]; map: ReadonlyMap<string, T> } | null>(null);
  const subscribe = useMemo(
    () => (listener: () => void) => {
      const stops = observables.map((observable) => observable?.subscribe(listener));
      return () => {
        for (const stop of stops) stop?.();
      };
    },
    [observables],
  );
  const read = () => {
    const values = observables.map((observable) => observable?.get() ?? fallback);
    const previous = cache.current;
    if (
      previous &&
      previous.values.length === values.length &&
      previous.values.every((value, index) => value === values[index]) &&
      previous.map.size === keys.length &&
      keys.every((key) => previous.map.has(key))
    ) {
      return previous.map;
    }
    const map = new Map(keys.map((key, index) => [key, values[index]!]));
    cache.current = { values, map };
    return map;
  };
  return useSyncExternalStore(subscribe, read);
}
