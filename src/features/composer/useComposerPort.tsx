import type { ThreadSummary } from "@melonsmasher/noli-contracts";
import type { ContextReference } from "@melonsmasher/noli-presentation/composer";
import { useCallback, useEffect, useMemo, useRef } from "react";

import {
  useAppData,
  useAttachmentRecords,
  useDraft,
  useGateway,
  useInboxes,
  useServer,
  useServerInfo,
  useServers,
  useThread,
  useThreadEvents,
  type AppData,
  type DraftHandle,
  type DraftKey,
} from "../../data";
import { systemClock, type Clock } from "../../data/observable";
import { insertReference } from "./chips";
import {
  EMPTY_DRAFT,
  type ComposerAttachment,
  type ComposerDraft,
  type ComposerPort,
  type ReferenceServer,
} from "./port";
import { jobCancelStore } from "../agents/useJobCancels";

/** The draft of a thread's root (`childId` null) or one child conversation (desktop `composer-drafts.ts:66`). */
export function threadDraftKey(
  thread: Pick<ThreadSummary, "id" | "binding_id"> | null,
  threadId: string,
  childId: string | null,
): DraftKey {
  return {
    kind: "thread",
    threadId: thread?.id ?? threadId,
    bindingId: thread?.binding_id ?? null,
    childId,
  };
}

/** Every machine's inbox while the `#` menu is open (mounted only then). */
function ThreadSources({
  onChange,
}: {
  readonly onChange: (servers: readonly ReferenceServer[]) => void;
}) {
  const servers = useServers();
  const ids = useMemo(() => servers.map((server) => server.machineId), [servers]);
  const inboxes = useInboxes(ids);
  useEffect(() => {
    onChange(
      servers.map((server) => {
        const inbox = inboxes.get(server.machineId);
        return {
          machineId: server.machineId,
          label: server.label,
          online: server.online,
          serverId: server.online ? server.serverId : null,
          synced: inbox?.source === "live",
          threads: inbox?.threads ?? [],
          error: inbox?.error?.message ?? null,
        };
      }),
    );
  }, [inboxes, onChange, servers]);
  return null;
}

/**
 * Binds the composer to the data layer (the composer port contract): the thread
 * window, server info, gateway policy and the conversation's draft.
 */
export function useComposerPort(
  machineId: string,
  threadId: string,
  childId: string | null,
  options: { readonly enabled?: boolean } = {},
): ComposerPort {
  // Subscribed only while the thread is in front (a covered screen holds no streams).
  const enabled = options.enabled ?? true;
  const data = useAppData();
  const server = useServer(machineId);
  const window = useThread(machineId, threadId, { enabled });
  const info = useServerInfo(machineId, { enabled });
  const gateway = useGateway(machineId, { enabled });
  const bindingId = window.thread?.binding_id ?? null;
  const key = useMemo<DraftKey>(
    () => ({ kind: "thread", threadId, bindingId, childId }),
    [bindingId, childId, threadId],
  );
  const draftHandle = useDraft(machineId, key);
  const ids = draftHandle.draft?.attachments ?? [];
  const records = useAttachmentRecords(ids);
  const attachments = useMemo(() => {
    const map = new Map<number, ComposerAttachment>();
    for (const [id, record] of records)
      map.set(id, { id, name: record.name, mimeType: record.mimeType, bytes: record.bytes });
    return map;
  }, [records]);
  return useMemo<ComposerPort>(
    () => ({
      machineId,
      machineLabel: server?.label ?? machineId,
      online: server?.online ?? false,
      threadId,
      childId,
      thread: window.thread,
      live: window.live,
      sessionLive: (server?.online ?? false) && window.liveness === "live" && window.live !== null,
      jobCancels: jobCancelStore(data, machineId, threadId, bindingId),
      queued: window.queued,
      items: window.items,
      serverInfo: info.info,
      features: server?.features ?? [],
      connectionGeneration: server?.connectionGeneration ?? 0,
      policy: gateway.policy?.policy ?? null,
      commandsRevision: window.commandsRevision,
      // `null` until the saved draft has loaded: the editor stays read-only so
      // typing can never win over stored text and attachments.
      draft: server && draftHandle.loaded ? (draftHandle.draft ?? EMPTY_DRAFT) : null,
      attachments,
      setText: draftHandle.setText,
      peekDraft: () => (server ? peekLoaded(data.draft(machineId, key)) : null),
      addAttachment: async (file) => {
        const record = await draftHandle.addAttachment(file);
        return { id: record.id, name: record.name, mimeType: record.mimeType, bytes: record.bytes };
      },
      removeAttachment: draftHandle.removeAttachment,
      readAttachment: (id) => data.attachments.read(id),
      restoreRecovery: draftHandle.restoreRecovery,
      discardRecovery: draftHandle.discardRecovery,
      send: (input) =>
        data.send(machineId, {
          threadId,
          draftKey: key,
          text: input.text,
          contextSource: input.contextSource,
          attachments: input.attachments,
          delivery: input.delivery,
          // No whole-thread revision: reference preparation may itself move the
          // thread (desktop sends turns.send / queued.add without one).
        }),
      mutate: (command) => data.mutate(machineId, command),
      call: (target, command) => data.call(target, { command, expected: null }),
      reconnect: () => void data.reconnect(machineId),
      ThreadSources,
    }),
    [
      attachments,
      bindingId,
      childId,
      data,
      draftHandle,
      gateway.policy,
      info.info,
      key,
      machineId,
      server,
      threadId,
      window,
    ],
  );
}

/**
 * An OMP `set_editor_text` replaces the root composer's text, once per event
 * (desktop Composer.svelte `editorReplacement`), in the draft of the binding
 * the event arrived under (a snapshot earlier in the same batch counts).
 *
 * Mounted only while the thread is in front: a thread covered past the idle
 * period loses its slot (and the slot its listeners), so returning mounts a
 * fresh subscription on the slot the screen re-acquires.
 */
export function EditorTextEvents({
  machineId,
  threadId,
}: {
  readonly machineId: string;
  readonly threadId: string;
}) {
  const data = useAppData();
  useThreadEvents(machineId, threadId, (event, context) => {
    if (event.event !== "editor_text") return;
    const owner = data.draft(machineId, {
      kind: "thread",
      threadId,
      bindingId: context.bindingId,
      childId: null,
    });
    whenLoaded(owner, () => owner.setText(event.text));
  });
  return null;
}

/** How long an insert may take to learn the conversation's draft before it gives up. */
export const INSERT_DEADLINE_MS = 10_000;
export const INSERT_UNREACHABLE = "Couldn't reach this conversation to add the reference.";
export const INSERT_CANCELLED = "The reference was not added: the screen closed.";
/** Desktop's `insertContext` wording, when the conversation's draft changed during the wait. */
export const INSERT_CHANGED = "The selected conversation changed. Capture this context again.";

type Timers = Pick<Clock, "setTimeout" | "clearTimeout">;

/**
 * For other features (timeline selection, terminal output, diff hunks): adds a
 * context reference to a conversation's draft (desktop `insertContext`).
 * Rejects with a displayable error when the reference is refused, when the
 * conversation cannot be reached within `INSERT_DEADLINE_MS`, when its draft
 * changed binding while it loaded, or when the calling screen unmounts first;
 * callers show it and stay where they are.
 * `timers` is the deadline's clock (tests pass the data layer's).
 */
export function useComposerInsert(
  machineId: string,
  threadId: string,
  childId: string | null,
  timers: Timers = systemClock,
): (reference: ContextReference) => Promise<void> {
  const data = useAppData();
  const server = useServer(machineId);
  const pending = useRef(new Set<(error: Error) => void>());
  useEffect(() => {
    const open = pending.current;
    return () => {
      for (const cancel of [...open]) cancel(new Error(INSERT_CANCELLED));
    };
  }, []);
  return useCallback(
    (reference: ContextReference) => {
      if (!server) {
        return Promise.reject(new Error("Draft storage is unavailable; context was not inserted."));
      }
      return new Promise<void>((resolve, reject) => {
        const insert = new PendingInsert(timers, resolve, reject);
        pending.current.add(insert.fail);
        insert.cleanup(() => pending.current.delete(insert.fail));
        void (async () => {
          const bindingId = await currentBinding(data, machineId, threadId, insert);
          if (insert.done) return;
          const handle = data.draft(machineId, { kind: "thread", threadId, bindingId, childId });
          // The text it is inserted into is the loaded draft, or an empty one if none is saved.
          // Its listener goes with the insert (deadline or unmount while the store reads).
          await new Promise<void>((loaded) => insert.cleanup(whenLoaded(handle, loaded)));
          if (insert.done) return;
          // The thread may have moved to another binding while its draft loaded (desktop
          // rechecks its composer scope after `composerDraftReady`): the composer now shows
          // another draft, so writing this one would report a reference nobody sees. The
          // insert's own subscription (or the screen holding the thread) keeps its slot.
          const slot = data.existingSlot(machineId, `thread/${threadId}`)
            ? data.thread(machineId, threadId)
            : null;
          const now = slot?.state.peek().thread;
          if (now && (now.binding_id ?? null) !== bindingId) {
            insert.fail(new Error(INSERT_CHANGED));
            return;
          }
          handle.setText(insertReference(handle.state.peek()?.text ?? "", reference));
          insert.succeed();
        })().catch((error: unknown) =>
          insert.fail(error instanceof Error ? error : new Error(String(error))),
        );
      });
    },
    [childId, data, machineId, server, threadId, timers],
  );
}

/**
 * One insert in flight: settles once (success, failure, deadline or
 * cancellation), and on settling runs its cleanups (the deadline timer, a
 * temporary subscription and its listener) in reverse order.
 */
class PendingInsert {
  done = false;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    timers: Timers,
    private readonly resolve: () => void,
    private readonly reject: (error: Error) => void,
  ) {
    const timer = timers.setTimeout(
      () => this.fail(new Error(INSERT_UNREACHABLE)),
      INSERT_DEADLINE_MS,
    );
    this.cleanup(() => timers.clearTimeout(timer));
  }

  /** Runs `cleanup` when the insert settles (at once if it already has). */
  cleanup(cleanup: () => void): void {
    if (this.done) cleanup();
    else this.cleanups.push(cleanup);
  }

  succeed(): void {
    if (this.finish()) this.resolve();
  }

  readonly fail = (error: Error): void => {
    if (this.finish()) this.reject(error);
  };

  private finish(): boolean {
    if (this.done) return false;
    this.done = true;
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
    return true;
  }
}

/** Liveness that, once the cache has been read, says the binding will not come sooner. */
const SETTLED: readonly string[] = ["live", "paused", "offline", "ended", "failed"];

/**
 * The binding the thread's composer keys its draft by, as the composer reads
 * it: the thread's cached state first (awaited, since a slot reports
 * `offline` or `paused` before its cache has loaded), then the stream. A slot
 * a screen holds (live or in the idle cache) answers without a stream of its
 * own; otherwise the thread is subscribed just long enough to know it, and
 * the subscription ends with `insert` (answer, deadline or cancellation).
 */
async function currentBinding(
  data: AppData,
  machineId: string,
  threadId: string,
  insert: PendingInsert,
): Promise<string | null> {
  // `thread()` returns the existing slot here (it creates one only when none exists).
  const existing = data.existingSlot(machineId, `thread/${threadId}`)
    ? data.thread(machineId, threadId)
    : null;
  if (existing) {
    await existing.prepare();
    const thread = existing.state.peek().thread;
    if (thread) return thread.binding_id ?? null;
  }
  if (insert.done) return null;
  const slot = data.thread(machineId, threadId);
  if (!slot) throw new Error("Draft storage is unavailable; context was not inserted.");
  insert.cleanup(data.acquire(slot));
  await slot.prepare();
  return new Promise<string | null>((resolve) => {
    const check = () => {
      const window = slot.state.peek();
      const settled =
        window.thread !== null || window.error !== null || SETTLED.includes(window.liveness);
      if (settled) resolve(window.thread?.binding_id ?? null);
      return settled;
    };
    if (insert.done || check()) return;
    let stop: (() => void) | null = slot.state.subscribe(() => {
      if (check()) {
        stop?.();
        stop = null;
      }
    });
    insert.cleanup(() => {
      stop?.();
      stop = null;
    });
  });
}

/** A loaded draft (`EMPTY_DRAFT` when none is saved), or `null` while it loads. */
export function peekLoaded(handle: DraftHandle): ComposerDraft | null {
  return handle.loaded.peek() ? (handle.state.peek() ?? EMPTY_DRAFT) : null;
}

/** Runs `then` once the draft's first store read has finished; returns the cancel. */
function whenLoaded(handle: DraftHandle, then: () => void): () => void {
  if (handle.loaded.peek()) {
    then();
    return () => undefined;
  }
  const stop = handle.loaded.subscribe(() => {
    if (!handle.loaded.peek()) return;
    stop();
    then();
  });
  return stop;
}
