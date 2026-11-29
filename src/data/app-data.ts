import type {
  ImageAttachment,
  PromptDelivery,
  StreamRequest,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";

import {
  ClientError,
  MeshError,
  parseOperation,
  type AdmittedOperation,
  type ClientCall,
  type FacadeClient,
  type MachinesSnapshot,
  type MeshState,
  type OpenStreamOptions,
  type OperationStatus,
  type StatusSnapshot,
} from "../../modules/noli-runtime";
import type { AttachmentMeta, AttachmentRecord } from "../storage/attachments";
import type { NamespaceHandle } from "../storage/context";
import type { Draft, DraftContent, DraftKey } from "../storage/drafts";
import { composeRestore, keyColumns } from "../storage/drafts";
import type { CacheDiscard, OpenedAppStorage } from "../storage/native/app-storage";
import type { OperationRecord } from "../storage/operations";
import type {
  ProjectIconWrite,
  SharedProjectIcon,
  StoredProjectIcon,
} from "../storage/project-icons";
import { toPosition } from "../storage/position";
import type { CacheUsage, DraftPolicy, Storage } from "../storage/storage";
import { BatchCommitter } from "./committer";
import { DraftLane } from "./draft-lane";
import { uuidV7 } from "./ids";
import { Observable, systemClock, type Clock } from "./observable";
import {
  DEFAULT_DATA_LIMITS,
  GatewaySlot,
  ServerInfoSlot,
  ServerSession,
  type Slot,
  ShellSlot,
  ThreadSlot,
  toUiError,
  type DataLimits,
  type SessionContext,
} from "./session";
import type { Liveness, MutationOutcome, ServerEntry, UiErrorLike } from "./types";

export type DataState = "opening" | "ready" | "locked" | "unavailable" | "failed";

export interface DataStatus {
  readonly state: DataState;
  /** The protected cache was wiped and a new key made. */
  readonly discarded: CacheDiscard;
  readonly error: Error | null;
}

/** The mesh status this layer reads: the phone's own identity. */
export interface StatusSource {
  latest(): StatusSnapshot | null;
  subscribe(listener: (snapshot: StatusSnapshot) => void): () => void;
}

/** Foreground/background transitions (React Native `AppState`). */
export interface Lifecycle {
  subscribe(listener: (active: boolean) => void): () => void;
}

/** Device network changes as the native runtime reports them to the node. */
export interface NetworkSource {
  subscribe(listener: () => void): () => void;
}

/**
 * How long network changes must stop before waiting machines are woken:
 * Android reports each step of a handover (a new network, then its link
 * properties), and one wake per settled change is enough.
 */
export const NETWORK_SETTLE_MS = 1000;

export interface AppDataOptions {
  readonly client: FacadeClient;
  readonly status: StatusSource;
  readonly openStorage: () => Promise<OpenedAppStorage>;
  readonly lifecycle?: Lifecycle;
  readonly network?: NetworkSource;
  readonly clock?: Clock;
  readonly limits?: Partial<DataLimits>;
  /** Random bytes for ids (expo-crypto in the app). */
  readonly randomBytes: (count: number) => Uint8Array;
  readonly onError?: (error: unknown) => void;
}

export interface SendRequest {
  readonly threadId: string;
  readonly draftKey: DraftKey;
  /** The wire text (with any generated context appendix). */
  readonly text: string;
  /** The user's source text when it differs from `text`; what a failed send restores. */
  readonly contextSource?: string | null;
  /** Draft attachment ids, sent as images. */
  readonly attachments: readonly number[];
  /** `turns.send` delivery, or `queue` for the server-owned queue (`queued.add`). */
  readonly delivery: PromptDelivery | "queue";
  /** `turns.send`'s turn id; generated when omitted. */
  readonly turnId?: string;
  /** The thread revision the composer last saw. */
  readonly expected?: number | string | null;
}

export interface DownloadRequest {
  readonly threadId: string;
  readonly attachmentId: string;
  readonly name: string;
  readonly mimeType: string;
}

export interface DownloadOptions {
  readonly onProgress?: (received: number, total: number | null) => void;
  readonly signal?: AbortSignal;
}

export interface StoredValue<T = unknown> {
  readonly value: T;
  readonly savedMs: number;
}

/** What Clear cache did once its transaction committed. */
export interface ClearCacheReport {
  /** Files whose rows were deleted but whose removal failed (removed at the next start). */
  readonly filesLeft: number;
  /** The in-memory refresh after the commit failed (namespaces, streams, drafts, operations); disk is cleared. */
  readonly refreshError: Error | null;
}

/** A composer draft's live value and its edits. */
export interface DraftHandle {
  readonly state: Observable<Draft | null>;
  /**
   * Whether the store's draft for the handle's current namespace has been
   * read: `false` until the first read completes, and again after a
   * namespace change, so "still loading" isn't taken for "nothing saved".
   */
  readonly loaded: Observable<boolean>;
  setText(text: string): void;
  addAttachment(file: AttachmentMeta & { readonly bytes: Uint8Array }): Promise<AttachmentRecord>;
  removeAttachment(id: number): void;
  restoreRecovery(id: number): Promise<void>;
  discardRecovery(id: number): Promise<void>;
}

/** A draft handle with what keeps it consistent with the store. */
interface LiveDraft extends DraftHandle {
  readonly machineId: string;
  readonly key: DraftKey;
  /** The namespace its state belongs to. */
  nsId: number | null;
  /** Counts local edits (and rebinds). */
  revision: number;
  /** The revision whose state equals the store's. */
  clean: number;
}

function offline(label: string): ClientError {
  const error = {
    class: "unavailable" as const,
    code: "machine.offline",
    message: `${label} is offline.`,
  };
  return new ClientError(error, JSON.stringify(error));
}

/**
 * Dispatch failures that are not the command's outcome: the facade read
 * the receipt and found the result pruned (`command.result_expired`, which
 * a command that succeeded gets too), or found the server never received
 * it (`operation.not_received`; the send-once dispatch leaves it to the
 * user). Both settle through `operation_status`, never as a rejection.
 */
const RECEIPT_CODES: ReadonlySet<string> = new Set([
  "command.result_expired",
  "operation.not_received",
]);

/** A journal record's `class/code` as a failure to show. */
function errorOf(classCode: string | null, message: string): UiErrorLike {
  const [errorClass, code] = (classCode ?? "internal/unknown").split("/", 2);
  return { class: errorClass as UiErrorLike["class"], code: code ?? "unknown", message };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.byteLength; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function draftId(machineId: string, key: DraftKey): string {
  return `${machineId}\u0000${keyColumns(key).join("\u0000")}`;
}

function isStorageLocked(error: unknown): DataState | null {
  if (typeof error !== "object" || error === null || !("state" in error)) return null;
  const state = error.state;
  return state === "locked" || state === "unavailable" ? state : null;
}

/**
 * The phone's data layer: the store, the facade's machines and streams,
 * server sessions with their shared streams, the operation journal and
 * drafts. One per app process (`DataProvider`).
 */
export class AppData {
  readonly status: Observable<DataStatus>;
  readonly servers: Observable<readonly ServerEntry[]>;
  /** Operations whose outcome the user must see: never received or uncertain. */
  readonly operations: Observable<readonly OperationRecord[]>;
  /**
   * Counts shared streams made or dropped (first use, idle expiry, forget):
   * a passive view follows it to find the slot it shows without opening it.
   */
  readonly slotRevision: Observable<number>;
  private slotBump = false;
  /**
   * Counts committed Clear caches: bumped as soon as the clearing
   * transaction commits, before the refresh after it, never when it didn't
   * commit. `peek()` has the new count at once; listeners hear it on the next
   * frame. A feature holding its own copy of cached data (the connection
   * log) drops it then.
   */
  readonly cacheCleared: Observable<number>;
  readonly limits: DataLimits;
  private readonly clock: Clock;
  private storage: Storage | null = null;
  private committer: BatchCommitter | null = null;
  private readonly lanes = new Map<string, DraftLane>();
  private readonly sessions = new Map<string, ServerSession>();
  private readonly draftHandles = new Map<string, LiveDraft>();
  private readonly draftThreads = new Map<string, Observable<ReadonlySet<string>>>();
  private appIdentity = "";
  private machines: MachinesSnapshot | null = null;
  private readonly unsubscribe: (() => void)[] = [];
  private opening: Promise<void> | null = null;
  private stopped = false;
  private foreground = true;
  /**
   * Whether waiting machines were woken for the node's current run of
   * `online`: cleared when it leaves `online` and when the app leaves the
   * foreground (where the node is suspended, whether or not this runtime
   * saw that status before it was frozen).
   */
  private meshOnline = false;
  private networkWake: unknown = null;
  private readonly onError: (error: unknown) => void;
  /** Running operations asked about again until they settle. */
  private readonly polling = new Set<string>();

  constructor(private readonly options: AppDataOptions) {
    this.clock = options.clock ?? systemClock;
    this.limits = { ...DEFAULT_DATA_LIMITS, ...options.limits };
    this.onError = options.onError ?? ((error) => console.warn("Noli data", error));
    this.status = new Observable<DataStatus>(
      { state: "opening", discarded: null, error: null },
      this.clock,
    );
    this.servers = new Observable<readonly ServerEntry[]>([], this.clock);
    this.operations = new Observable<readonly OperationRecord[]>([], this.clock);
    this.slotRevision = new Observable(0, this.clock);
    this.cacheCleared = new Observable(0, this.clock);
  }

  /** Opens the store and follows the mesh status and machines. */
  start(): Promise<void> {
    this.unsubscribe.push(
      this.options.status.subscribe((snapshot) => {
        void this.identity(snapshot.status.instance_id);
        this.meshStatus(snapshot.status.state);
      }),
      this.options.client.subscribeMachines((snapshot) => this.machinesChanged(snapshot)),
    );
    if (this.options.lifecycle) {
      this.unsubscribe.push(this.options.lifecycle.subscribe((active) => this.lifecycle(active)));
    }
    if (this.options.network) {
      this.unsubscribe.push(this.options.network.subscribe(() => this.networkChanged()));
    }
    return this.retryOpen();
  }

  /** Opens the store again after it was locked or unavailable. */
  retryOpen(): Promise<void> {
    if (this.storage) return Promise.resolve();
    this.opening ??= (async () => {
      this.status.set({ ...this.status.peek(), state: "opening", error: null });
      try {
        const { storage, discarded } = await this.options.openStorage();
        if (this.stopped) {
          await storage.close();
          return;
        }
        this.storage = storage;
        this.committer = new BatchCommitter(storage.cache, this.onError);
        this.status.set({ state: "ready", discarded, error: null });
        const identity = this.options.status.latest()?.status.instance_id ?? this.appIdentity;
        this.appIdentity = "";
        await this.identity(identity);
      } catch (error) {
        this.status.set({
          state: isStorageLocked(error) ?? "failed",
          discarded: null,
          error: error instanceof Error ? error : new Error(String(error)),
        });
      } finally {
        this.opening = null;
      }
    })();
    return this.opening;
  }

  /** Tears down (tests, provider unmount). Pending drafts are written first. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
    this.cancelNetworkWake();
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
    await this.flushDrafts().catch(this.onError);
    await this.committer?.idle();
    await this.storage?.close();
    this.storage = null;
  }

  // ---- servers ------------------------------------------------------------

  session(machineId: string): ServerSession | null {
    return this.sessions.get(machineId) ?? null;
  }

  private context(): SessionContext {
    return {
      client: this.options.client,
      storage: this.storage!,
      clock: this.clock,
      committer: this.committer!,
      limits: this.limits,
      appIdentity: this.appIdentity,
      onBound: (session) => {
        void this.reconcile(session);
        this.publishServers();
      },
      onSlotsChanged: () => this.slotsChanged(),
      onError: this.onError,
    };
  }

  /**
   * A hook makes its slot while rendering: the bump waits for a microtask,
   * after that render, so no other component is updated during it whatever
   * the clock's frame does. Changes in one task coalesce into one bump.
   */
  private slotsChanged(): void {
    if (this.slotBump) return;
    this.slotBump = true;
    queueMicrotask(() => {
      this.slotBump = false;
      this.slotRevision.set(this.slotRevision.peek() + 1);
    });
  }

  private async identity(appIdentity: string): Promise<void> {
    if (!this.storage || !appIdentity || appIdentity === this.appIdentity) return;
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
    this.appIdentity = appIdentity;
    const cached = await this.storage.listServers(appIdentity);
    if (this.appIdentity !== appIdentity) return;
    for (const server of cached) {
      let session = this.sessions.get(server.handle.instanceId);
      if (!session) {
        session = new ServerSession(
          server.handle.instanceId,
          server.label ?? server.handle.instanceId,
          this.context(),
        );
        this.sessions.set(session.machineId, session);
      }
      session.adopt(server.handle);
      session.cachedAtMs = server.shellSavedMs;
      session.fill();
    }
    if (this.machines) this.machinesChanged(this.machines);
    this.publishServers();
    await this.refreshOperations();
  }

  private machinesChanged(snapshot: MachinesSnapshot): void {
    this.machines = snapshot;
    if (!this.storage || !this.appIdentity) return;
    const listed = new Set<string>();
    for (const machine of snapshot.machines) {
      listed.add(machine.id);
      let session = this.sessions.get(machine.id);
      if (!session) {
        session = new ServerSession(machine.id, machine.label, this.context());
        this.sessions.set(machine.id, session);
      }
      if (!this.foreground) session.paused = true;
      session.setConnection(machine.connection, machine.label);
    }
    for (const [machineId, session] of this.sessions) {
      if (listed.has(machineId)) continue;
      if (session.ns) session.setConnection({ state: "offline" }, session.label);
      else {
        session.dispose();
        this.sessions.delete(machineId);
      }
    }
    this.publishServers();
  }

  private publishServers(): void {
    const entries: ServerEntry[] = [];
    for (const session of this.sessions.values()) {
      const saved = this.shellOf(session).state.peek().savedMs;
      const connection = session.connection;
      entries.push({
        machineId: session.machineId,
        label: session.label,
        connection,
        serverId: session.serverId,
        features: connection.state === "connected" ? connection.features : [],
        lastFeatures: session.lastFeatures,
        online: connection.state === "connected",
        connectionGeneration: session.connectionGeneration,
        cachedAtMs: saved ?? session.cachedAtMs,
      });
    }
    entries.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    this.servers.set(entries);
  }

  /** Retries a machine now (offline), or reopens its inbox from its checkpoint (online). */
  async refresh(machineId: string): Promise<void> {
    const session = this.sessions.get(machineId);
    if (!session) return;
    if (!session.online) {
      await this.options.client.reconnect(machineId);
      return;
    }
    const shell = this.shellOf(session);
    if (shell.refs > 0) shell.reopen();
  }

  reconnect(machineId: string): Promise<void> {
    return this.options.client.reconnect(machineId);
  }

  // ---- shared streams -----------------------------------------------------
  //
  // Lookups don't subscribe: hooks read a slot's state, and `acquire` it
  // while mounted (and enabled). Null until the machine is known.

  shell(machineId: string): ShellSlot | null {
    const session = this.sessions.get(machineId);
    return session ? this.shellOf(session) : null;
  }

  thread(machineId: string, threadId: string): ThreadSlot | null {
    const session = this.sessions.get(machineId);
    if (!session) return null;
    return session.slot(`thread/${threadId}`, () => new ThreadSlot(session, threadId));
  }

  serverInfo(machineId: string): ServerInfoSlot | null {
    const session = this.sessions.get(machineId);
    return session ? session.slot("server", () => new ServerInfoSlot(session)) : null;
  }

  gateway(machineId: string): GatewaySlot | null {
    const session = this.sessions.get(machineId);
    return session ? session.slot("gateway", () => new GatewaySlot(session)) : null;
  }

  /** A shared stream that exists now (`shell`, `server`, `gateway`, `thread/<id>`), without creating it. */
  existingSlot(machineId: string, key: string): Slot | null {
    return this.sessions.get(machineId)?.existing(key) ?? null;
  }

  /** Subscribes to a shared stream; returns the release. */
  acquire(slot: Slot): () => void {
    return slot.session.acquire(slot);
  }

  private shellOf(session: ServerSession): ShellSlot {
    return session.slot("shell", () => {
      const slot = new ShellSlot(session);
      // A server's "last saved" date follows its inbox.
      slot.state.subscribe(() => this.publishServers());
      return slot;
    });
  }

  /** Escape-hatch streams (terminal, workspace, settings, …), counted in the per-server cap. */
  readonly streams = {
    open: async (
      machineId: string,
      request: StreamRequest,
      options: OpenStreamOptions & {
        readonly onLiveness?: (liveness: Liveness, error: UiErrorLike | null) => void;
      },
    ): Promise<{ close(): void }> => {
      const session = this.sessions.get(machineId);
      if (!session?.online) throw offline(session?.label ?? machineId);
      return session.openRaw(request, options, options.onLiveness);
    },
  };

  // ---- calls and mutations ------------------------------------------------

  /** A read, or an ephemeral command (terminal input): never journaled. */
  call(machineId: string, call: ClientCall): Promise<UiCommandResult> {
    const session = this.sessions.get(machineId);
    if (!session?.online) return Promise.reject(offline(session?.label ?? machineId));
    return this.options.client.call(machineId, call);
  }

  /**
   * A mutation through the journal: admitted, recorded (identifiers only),
   * then dispatched. A lost result is settled from the server's receipt;
   * nothing is resent by itself. `owner`: the draft it is made for (a new
   * thread's `threads.create`), found again with `ownedOperations`.
   */
  async mutate(
    machineId: string,
    command: UiCommand,
    options: { readonly expected?: number | string | null; readonly owner?: DraftKey | null } = {},
  ): Promise<MutationOutcome> {
    const { session } = await this.connected(machineId);
    const call: ClientCall = { command, expected: options.expected ?? null };
    const operation = await this.options.client.admit(machineId, call);
    const bound = await session.bind(operation.serverId);
    await this.storage!.operations.record(bound, operation.commandId, command, {
      operation: operation.json,
      expected: call.expected == null ? null : toPosition(call.expected),
      owner: options.owner ?? null,
    });
    return this.dispatch(operation, call);
  }

  /** Every operation made for a draft (any state, newest first); owned ones stay until dismissed. */
  async ownedOperations(machineId: string, owner: DraftKey): Promise<OperationRecord[]> {
    const ns = this.sessions.get(machineId)?.ns;
    if (!ns) return [];
    return this.requireStorage().operations.owned(ns, owner);
  }

  /**
   * Asks a journaled operation's server what became of it
   * (`operation_status`) and applies the receipt to the journal. Never
   * sends it. `result` only when it succeeded and the server still keeps it.
   */
  async operationStatus(
    commandId: string,
  ): Promise<{ readonly record: OperationRecord; readonly result: UiCommandResult | null }> {
    const journal = this.requireStorage().operations;
    const record = await journal.get(commandId);
    if (!record) throw new MeshError("state", `Operation ${commandId} is not journaled.`);
    if (!record.operation) return { record, result: null };
    const operation = parseOperation(record.operation);
    const session = this.sessions.get(operation.machineId);
    if (!session?.online) throw offline(session?.label ?? operation.machineId);
    const status = await this.options.client.operationStatus(operation);
    // The journal decides: a dispatch or reconcile that settled it while
    // the receipt was asked keeps its outcome.
    await this.applyStatus(commandId, status);
    await this.refreshOperations();
    // A settled send's held content became a recovered send, or left.
    await this.reloadDrafts(operation.machineId);
    const settled = (await journal.get(commandId)) ?? record;
    // Still running: asked again until it settles.
    if (settled.state === "pending") this.keepAsking(operation.machineId, commandId);
    return {
      record: settled,
      result: status.state === "succeeded" && settled.state === "succeeded" ? status.result : null,
    };
  }

  /** Asks about a running operation again after a pause, until it settles. */
  private keepAsking(machineId: string, commandId: string): void {
    const first = this.polling.size === 0;
    this.polling.add(commandId);
    if (first) void this.settleLater(machineId);
  }

  /**
   * Sends a prompt (`turns.send`) or queues it on the server (`queued.add`).
   * The draft's content moves into a held send with the journal record, so
   * the composer clears; a refused or uncertain send comes back as a
   * recovered send with the reason.
   */
  async send(machineId: string, request: SendRequest): Promise<MutationOutcome> {
    // Taken before any await: what is typed from here on was not part of
    // this send, so it stays in the composer and is saved.
    const live = this.draftHandles.get(draftId(machineId, request.draftKey));
    const since = live?.revision ?? null;
    const { session } = await this.connected(machineId);
    const storage = this.storage!;
    const images = await this.images(request.attachments);
    const contextSource = request.contextSource ?? null;
    const command: UiCommand =
      request.delivery === "queue"
        ? {
            command: "queued.add",
            id: this.newId(),
            thread_id: request.threadId,
            text: request.text,
            context_source: contextSource,
            images,
          }
        : {
            command: "turns.send",
            thread_id: request.threadId,
            turn_id: request.turnId ?? this.newId(),
            text: request.text,
            context_source: contextSource,
            delivery: request.delivery,
            images,
          };
    const call: ClientCall = { command, expected: request.expected ?? null };
    const operation = await this.options.client.admit(machineId, call);
    const bound = await session.bind(operation.serverId);
    const lane = this.lane(machineId, request.draftKey);
    const withoutImages = JSON.stringify({ ...call, command: { ...command, images: [] } });
    await lane.run(async () => {
      // The held send replaces the draft: its pending save must not bring
      // the text back. What was typed after the send was taken (`since`)
      // stays in the composer and is saved again.
      lane.cancel();
      await storage.beginSend(
        bound,
        request.draftKey,
        operation.commandId,
        command,
        { text: contextSource ?? request.text, attachments: request.attachments },
        {
          operation: operation.json,
          expected: call.expected == null ? null : toPosition(call.expected),
          owner: request.draftKey,
        },
        withoutImages,
      );
      if (!live) return;
      this.rebindDraft(live);
      await this.hydrate(live, since);
      if (live.revision !== since && live.nsId === bound.id) {
        lane.save(bound, {
          text: live.state.peek()?.text ?? "",
          attachments: live.state.peek()?.attachments ?? [],
        });
      }
    });
    if (this.draftThreads.has(machineId)) await this.reloadDrafts(machineId);
    const outcome = await this.dispatch(operation, call);
    // The outcome only changes recovered sends: text typed meanwhile stays.
    await this.reloadDraft(machineId, request.draftKey, null);
    return outcome;
  }

  /**
   * The user's informed retry of an operation that was not received or is
   * uncertain: the same operation and the same call (a send's call is held
   * with its draft), so a command the server did run is not run twice.
   */
  async retry(commandId: string, call?: ClientCall): Promise<MutationOutcome> {
    const storage = this.requireStorage();
    const record = await storage.operations.get(commandId);
    if (!record?.operation)
      throw new MeshError("state", "This operation can't be retried; do it again.");
    const operation = parseOperation(record.operation);
    let exact = call;
    if (!exact) {
      const held = await storage.heldCall(commandId);
      if (!held) throw new MeshError("state", "Only sends can be retried from here; do it again.");
      const parsed = JSON.parse(held.call) as ClientCall;
      const images = await this.images(held.attachments);
      exact = { ...parsed, command: { ...parsed.command, images } as UiCommand };
    }
    const session = this.sessions.get(operation.machineId);
    if (!session?.online) throw offline(session?.label ?? operation.machineId);
    await storage.operations.retry(commandId, { informed: true });
    const outcome = await this.dispatch(operation, exact);
    await this.reloadDrafts(operation.machineId);
    return outcome;
  }

  async dismiss(commandId: string): Promise<void> {
    await this.requireStorage().operations.dismiss(commandId);
    await this.refreshOperations();
  }

  private async dispatch(operation: AdmittedOperation, call: ClientCall): Promise<MutationOutcome> {
    const journal = this.storage!.operations;
    const commandId = operation.commandId;
    try {
      const result = await this.options.client.dispatch(operation, call);
      const settled = await journal.settle(commandId, { ok: true });
      if (settled.state === "succeeded") return { state: "succeeded", commandId, result };
      // A receipt (never received, or the server changed) settled it first:
      // that outcome stands, and its recovered send with it.
      await this.refreshOperations();
      return this.outcomeOf(operation, settled, null);
    } catch (error) {
      const failure = toUiError(error);
      if (RECEIPT_CODES.has(failure.code)) {
        // Not the command's own outcome: its result expired, or the server
        // never received it. The receipt says what happened.
        await journal.settle(commandId, {
          ok: false,
          error: { class: "unavailable", code: failure.code, message: failure.message },
        });
        return this.settleByReceipt(operation);
      }
      const settled = await journal.settle(commandId, { ok: false, error: failure });
      await this.refreshOperations();
      // Its own failure, unless a receipt settled it first: that outcome stands.
      if (settled.state === "failed" && settled.errorCode === `${failure.class}/${failure.code}`) {
        return { state: "failed", commandId, error: failure };
      }
      return this.outcomeOf(operation, settled, null);
    }
  }

  /** Asks an unresolved operation's receipt (`operation_status`) and reports what it settled to. */
  private async settleByReceipt(operation: AdmittedOperation): Promise<MutationOutcome> {
    const journal = this.storage!.operations;
    const commandId = operation.commandId;
    let result: UiCommandResult | null = null;
    try {
      const status = await this.options.client.operationStatus(operation);
      if (status.state === "succeeded") result = status.result;
      await this.applyStatus(commandId, status);
    } catch (error) {
      // Offline again: it stays unresolved for the next reconcile.
      this.onError(error);
    }
    await this.refreshOperations();
    return this.outcomeOf(operation, await journal.get(commandId), result);
  }

  /** What a journal record says a mutation came to; one still open is asked about again later. */
  private outcomeOf(
    operation: AdmittedOperation,
    record: OperationRecord | null,
    result: UiCommandResult | null,
  ): MutationOutcome {
    const commandId = operation.commandId;
    switch (record?.state) {
      case "succeeded":
        return { state: "succeeded", commandId, result };
      case "failed":
        return {
          state: "failed",
          commandId,
          error: errorOf(record.errorCode, "The server refused it."),
        };
      default:
        if (record?.state === "pending") this.keepAsking(operation.machineId, commandId);
        else if (record?.state === "unresolved") void this.settleLater(operation.machineId);
        return { state: "unresolved", commandId };
    }
  }

  private async connected(
    machineId: string,
  ): Promise<{ session: ServerSession; ns: NamespaceHandle }> {
    this.requireStorage();
    const session = this.sessions.get(machineId);
    if (!session?.online || session.serverId === null) throw offline(session?.label ?? machineId);
    const ns = await session.bind(session.serverId);
    return { session, ns };
  }

  private async images(ids: readonly number[]): Promise<ImageAttachment[]> {
    const storage = this.requireStorage();
    const images: ImageAttachment[] = [];
    for (const id of ids) {
      const record = await storage.attachments.get(id);
      const bytes = record ? await storage.attachments.read(id) : null;
      if (!record || !bytes) throw new MeshError("state", `Attachment ${id} is missing.`);
      images.push({ name: record.name, mime_type: record.mimeType, data: base64(bytes) });
    }
    return images;
  }

  private newId(): string {
    return uuidV7(this.clock.now(), this.options.randomBytes(10));
  }

  // ---- receipts -----------------------------------------------------------

  /**
   * Settles the session's unresolved operations from their servers'
   * receipts (`operation_status`). Never sends one.
   */
  async reconcile(session: ServerSession): Promise<void> {
    const storage = this.storage;
    const ns = session.ns;
    if (!storage || !ns || !session.online) return;
    const journal = storage.operations;
    for (const record of await journal.unresolved(ns)) {
      try {
        if (!record.operation) {
          await journal.markUncertain(record.commandId, "process_ended");
          continue;
        }
        const status = await this.options.client.operationStatus(record.operation);
        await this.applyStatus(record.commandId, status);
        if (status.state === "running") this.polling.add(record.commandId);
      } catch (error) {
        // Offline again, or the facade refused: it stays unresolved for the next try.
        this.onError(error);
      }
    }
    await this.refreshOperations();
    await this.reloadDrafts(session.machineId);
    if (this.polling.size > 0) void this.settleLater(session.machineId);
  }

  private async applyStatus(commandId: string, status: OperationStatus): Promise<void> {
    const journal = this.storage!.operations;
    switch (status.state) {
      case "running":
        await journal.applyStatus(commandId, { state: "running" });
        return;
      case "succeeded":
        await journal.applyStatus(commandId, { state: "succeeded", result: status.result });
        return;
      case "failed":
        await journal.applyStatus(commandId, { state: "failed", error: status.error });
        return;
      case "uncertain":
        switch (status.reason.kind) {
          case "not_received":
            await journal.applyStatus(commandId, { state: "not_received" });
            return;
          case "result_expired":
            await journal.applyStatus(commandId, {
              state: "finished",
              succeeded: status.reason.succeeded,
            });
            return;
          case "server_changed":
            await journal.markUncertain(commandId, "server_reset");
            return;
        }
    }
  }

  /** Asks again, after a pause, about operations that were running or lost. */
  private async settleLater(machineId: string): Promise<void> {
    await new Promise<void>((resolve) => this.clock.setTimeout(resolve, this.limits.retryMs));
    const session = this.sessions.get(machineId);
    const storage = this.storage;
    if (!session || !storage) return;
    for (const commandId of [...this.polling]) {
      const record = await storage.operations.get(commandId);
      if (!record || record.state !== "pending") {
        this.polling.delete(commandId);
        continue;
      }
      if (!record.operation || !session.online) continue;
      try {
        const status = await this.options.client.operationStatus(record.operation);
        await this.applyStatus(commandId, status);
        if (status.state !== "running") this.polling.delete(commandId);
      } catch (error) {
        this.onError(error);
      }
    }
    await this.reconcile(session);
  }

  private async refreshOperations(): Promise<void> {
    if (!this.storage) return;
    this.operations.set(await this.storage.operations.needingAttention());
  }

  // ---- drafts and attachments ---------------------------------------------

  /** A composer draft; its state loads from the store and edits save within 500 ms. */
  draft(machineId: string, key: DraftKey): DraftHandle {
    const id = draftId(machineId, key);
    const existing = this.draftHandles.get(id);
    if (existing) {
      this.rebindDraft(existing);
      return existing;
    }
    const state = new Observable<Draft | null>(null, this.clock);
    const lane = this.lane(machineId, key);
    const live: LiveDraft = {
      machineId,
      key,
      nsId: this.sessions.get(machineId)?.ns?.id ?? null,
      revision: 0,
      clean: 0,
      state,
      loaded: new Observable<boolean>(false, this.clock),
      setText: (text) => edit({ ...content(), text }),
      addAttachment: async (file) => {
        const record = await this.requireStorage().attachments.addDraftFile(ns(), file.bytes, {
          name: file.name,
          mimeType: file.mimeType,
        });
        const current = content();
        edit({ ...current, attachments: [...current.attachments, record.id] });
        return record;
      },
      removeAttachment: (attachmentId) => {
        const current = content();
        edit({ ...current, attachments: current.attachments.filter((a) => a !== attachmentId) });
      },
      restoreRecovery: (recoveryId) =>
        lane.run(async () => {
          const handle = ns();
          // The restore writes the composer's content itself, merged with
          // the recovered send in one transaction; a save queued meanwhile
          // takes whatever this leaves.
          lane.cancel();
          const captured = live.revision;
          let restored;
          try {
            restored = await this.requireStorage().drafts.restoreRecovery(
              handle,
              key,
              recoveryId,
              content(),
            );
          } catch (error) {
            // Put the save back, unless the server changed meanwhile: then
            // the new namespace's own save is pending, and this one is stale.
            if (live.nsId === handle.id && live.revision !== live.clean) {
              lane.save(handle, content());
            }
            throw error;
          }
          if (live.nsId !== handle.id) return;
          if (live.revision === captured) {
            live.revision++;
            live.clean = live.revision;
            state.set(restored.draft);
            return;
          }
          // Typed while the transaction ran: the recovered content goes in
          // front of the newest text, as it went in front of the captured
          // text in the store, and that is saved.
          const current = state.peek();
          state.set({
            text: current?.text ?? "",
            attachments: current?.attachments ?? [],
            updatedMs: current?.updatedMs ?? null,
            recoveries: restored.draft?.recoveries ?? [],
          });
          edit(composeRestore(restored.recovered, content()));
        }),
      discardRecovery: (recoveryId) =>
        lane.run(async () => {
          await this.requireStorage().drafts.discardRecovery(ns(), key, recoveryId);
          await this.hydrate(live, null);
        }),
    };
    const ns = () => {
      this.rebindDraft(live);
      const current = this.sessions.get(machineId)?.ns;
      if (!current) throw new MeshError("state", "This server has no cached data yet.");
      return current;
    };
    const content = (): DraftContent => {
      const current = state.peek();
      return { text: current?.text ?? "", attachments: current?.attachments ?? [] };
    };
    const edit = (next: DraftContent) => {
      const handle = ns();
      live.revision++;
      const current = state.peek();
      state.set({
        text: next.text,
        attachments: next.attachments,
        recoveries: current?.recoveries ?? [],
        updatedMs: this.clock.now(),
      });
      lane.save(handle, next);
      this.updateDraftThreads(machineId, key, next.text !== "" || next.attachments.length > 0);
    };
    this.draftHandles.set(id, live);
    const since = live.revision;
    void lane.run(() => this.hydrate(live, since)).catch(this.onError);
    return live;
  }

  /**
   * Moves a draft (a new-thread draft to the thread just created); refuses if
   * `to` has one. A move onto the same key changes nothing.
   */
  async moveDraft(machineId: string, from: DraftKey, to: DraftKey): Promise<void> {
    const ns = this.sessions.get(machineId)?.ns;
    if (!ns) throw new MeshError("state", "This server has no cached data yet.");
    if (draftId(machineId, from) === draftId(machineId, to)) return;
    // The store is authoritative for both keys from here; later typing stays.
    const handleOf = (key: DraftKey) => this.draftHandles.get(draftId(machineId, key));
    const sinceFrom = handleOf(from)?.revision ?? null;
    const sinceTo = handleOf(to)?.revision ?? null;
    const fromLane = this.lane(machineId, from);
    const toLane = this.lane(machineId, to);
    // Both lanes, always taken in the same order, so two moves can't wait on each other.
    const [first, second] =
      draftId(machineId, from) < draftId(machineId, to) ? [fromLane, toLane] : [toLane, fromLane];
    await first.run(() =>
      second.run(async () => {
        await fromLane.write();
        await toLane.write();
        await this.requireStorage().drafts.move(ns, from, to);
        const fromLive = handleOf(from);
        const toLive = handleOf(to);
        if (fromLive) await this.hydrate(fromLive, sinceFrom);
        if (toLive) await this.hydrate(toLive, sinceTo);
      }),
    );
    if (this.draftThreads.has(machineId)) await this.reloadDrafts(machineId);
  }

  /**
   * Adds a share to a draft, after any typing still queued
   * for it: stores `images` as draft attachments, then writes the draft
   * `merge` returns and records the share as applied, in one transaction.
   * `false`, changing nothing, when the share was already applied (its inbox
   * copy outlived a crash). Never sends anything.
   */
  async applyShare(
    machineId: string,
    key: DraftKey,
    share: {
      readonly id: string;
      /** The images to add, given the draft as stored. */
      readonly images: (
        current: DraftContent,
      ) => readonly (AttachmentMeta & { readonly bytes: Uint8Array })[];
      readonly merge: (current: DraftContent, imageIds: readonly number[]) => DraftContent;
    },
  ): Promise<boolean> {
    const ns = this.sessions.get(machineId)?.ns;
    if (!ns) throw new MeshError("state", "This server has no cached data yet.");
    const storage = this.requireStorage();
    const lane = this.lane(machineId, key);
    const applied = await lane.run(async () => {
      await lane.write();
      const live = this.draftHandles.get(draftId(machineId, key));
      const since = live?.revision ?? null;
      if (await storage.drafts.shareApplied(share.id)) return false;
      const stored = await storage.drafts.load(ns, key);
      const current = { text: stored?.text ?? "", attachments: stored?.attachments ?? [] };
      const ids: number[] = [];
      try {
        for (const image of share.images(current)) {
          const record = await storage.attachments.addDraftFile(ns, image.bytes, {
            name: image.name,
            mimeType: image.mimeType,
          });
          ids.push(record.id);
        }
        const done = await storage.drafts.applyShare(
          ns,
          key,
          share.id,
          share.merge(current, ids),
          ids,
        );
        if (live) await this.hydrate(live, since);
        return done;
      } catch (error) {
        await storage.drafts.discardUnreferenced(ids).catch(this.onError);
        throw error;
      }
    });
    if (applied) this.updateDraftThreads(machineId, key, true);
    return applied;
  }

  /** Whether share `shareId` was already applied to a draft on this phone. */
  async shareApplied(shareId: string): Promise<boolean> {
    // Async, so a store that isn't open yet rejects rather than throwing at the call.
    return this.requireStorage().drafts.shareApplied(shareId);
  }

  /** Threads of a machine with a non-empty draft or a recovered send. */
  draftThreadIds(machineId: string): Observable<ReadonlySet<string>> {
    let observable = this.draftThreads.get(machineId);
    if (!observable) {
      observable = new Observable<ReadonlySet<string>>(new Set(), this.clock);
      this.draftThreads.set(machineId, observable);
      void this.reloadDrafts(machineId).catch(this.onError);
    }
    return observable;
  }

  private updateDraftThreads(machineId: string, key: DraftKey, present: boolean): void {
    const observable = this.draftThreads.get(machineId);
    if (!observable || key.kind !== "thread") return;
    const current = observable.peek();
    if (current.has(key.threadId) === present) return;
    const next = new Set(current);
    if (present) next.add(key.threadId);
    else next.delete(key.threadId);
    observable.set(next);
  }

  /**
   * A handle follows its server's current namespace: after a reset, a new
   * identity or a forget, what it showed belonged to another namespace, so
   * it starts over from what the new one holds.
   */
  private rebindDraft(live: LiveDraft): void {
    const nsId = this.sessions.get(live.machineId)?.ns?.id ?? null;
    if (nsId === live.nsId) return;
    live.nsId = nsId;
    live.revision++;
    live.clean = live.revision;
    live.state.set(null);
    live.loaded.set(false);
    const since = live.revision;
    void this.lane(live.machineId, live.key)
      .run(() => this.hydrate(live, since))
      .catch(this.onError);
  }

  /** The serial lane of one draft, made on first use. */
  private lane(machineId: string, key: DraftKey): DraftLane {
    const id = draftId(machineId, key);
    let lane = this.lanes.get(id);
    if (!lane) {
      lane = new DraftLane(key, () => this.requireStorage().drafts, this.clock, this.onError);
      this.lanes.set(id, lane);
    }
    return lane;
  }

  /**
   * Loads a handle's draft from the store, never over edits the store
   * doesn't have; only from inside the draft's lane, so no save, send,
   * restore or move is half done while it reads. The stored draft replaces
   * the handle's whole state when the handle is clean, or when the store
   * became authoritative at revision `since` (after a send began, a move, a
   * rebind) and nothing was typed after it; and only if nothing was typed
   * while the read was pending. Otherwise the handle keeps its text and
   * files and takes only the recovered sends, which only the store changes.
   */
  private async hydrate(live: LiveDraft, since: number | null): Promise<void> {
    const ns = this.sessions.get(live.machineId)?.ns;
    if (!ns || !this.storage || ns.id !== live.nsId) return;
    const revision = live.revision;
    const whole = revision === since || revision === live.clean;
    const draft = await this.storage.drafts.load(ns, live.key);
    if (live.nsId !== ns.id) return;
    if (whole && live.revision === revision) {
      live.clean = revision;
      live.state.set(draft);
    } else {
      const current = live.state.peek();
      const recoveries = draft?.recoveries ?? [];
      if (current || recoveries.length > 0) {
        live.state.set({
          text: current?.text ?? "",
          attachments: current?.attachments ?? [],
          updatedMs: current?.updatedMs ?? null,
          recoveries,
        });
      }
    }
    // The handle's draft for this namespace has been read (after its state).
    live.loaded.set(true);
  }

  /** Reloads a draft handle; `since`: the revision the store became authoritative at, if any. */
  private async reloadDraft(machineId: string, key: DraftKey, since: number | null): Promise<void> {
    const live = this.draftHandles.get(draftId(machineId, key));
    if (live) {
      this.rebindDraft(live);
      await this.lane(machineId, key).run(() => this.hydrate(live, since));
    }
    if (this.draftThreads.has(machineId)) await this.reloadDrafts(machineId);
  }

  /**
   * Reloads a machine's draft handles and its threads with drafts; resolves
   * once the handles are reloaded. A handle's failed reload goes into
   * `failures` when given, and is reported otherwise.
   */
  private async reloadDrafts(machineId: string, failures?: unknown[]): Promise<void> {
    const ns = this.sessions.get(machineId)?.ns;
    if (!ns || !this.storage) return;
    const reloads: Promise<void>[] = [];
    for (const live of this.draftHandles.values()) {
      if (live.machineId !== machineId) continue;
      this.rebindDraft(live);
      reloads.push(
        this.lane(machineId, live.key)
          .run(() => this.hydrate(live, null))
          .catch((error: unknown) => {
            if (failures) failures.push(error);
            else this.onError(error);
          }),
      );
    }
    const drafts = await this.storage.drafts.list(ns);
    const observable = this.draftThreads.get(machineId);
    if (observable) {
      const ids = new Set<string>();
      for (const { key, draft } of drafts) {
        if (key.kind !== "thread") continue;
        if (draft.text !== "" || draft.attachments.length > 0 || draft.recoveries.length > 0) {
          ids.add(key.threadId);
        }
      }
      observable.set(ids);
    }
    await Promise.all(reloads);
  }

  readonly attachments = {
    get: (id: number): Promise<AttachmentRecord | null> =>
      this.requireStorage().attachments.get(id),
    read: (id: number): Promise<Uint8Array | null> => this.requireStorage().attachments.read(id),
    /**
     * Downloads a thread attachment (`attachments.read`, ≤256 KiB per chunk)
     * into the bounded cache; a cached copy is returned without a request.
     */
    download: async (
      machineId: string,
      request: DownloadRequest,
      options: DownloadOptions = {},
    ): Promise<AttachmentRecord> => {
      const storage = this.requireStorage();
      const { ns } = await this.connected(machineId);
      const remoteId = `${request.threadId}/${request.attachmentId}`;
      const cached = await storage.attachments.findDownload(ns, remoteId);
      if (cached) return cached;
      const checkAborted = () => {
        if (options.signal?.aborted) {
          throw new DOMException("The download was aborted.", "AbortError");
        }
      };
      const chunk = async (offset: number) => {
        checkAborted();
        const result = await this.options.client.call(machineId, {
          command: {
            command: "attachments.read",
            thread_id: request.threadId,
            attachment_id: request.attachmentId,
            offset,
          },
        });
        checkAborted();
        if (result.command !== "attachments.read") {
          throw new MeshError("internal", `attachments.read answered ${result.command}.`);
        }
        return result.result;
      };
      const first = await chunk(0);
      const total = Number(first.total);
      const writer = await storage.attachments.beginDownload(ns, remoteId, total, {
        name: request.name,
        mimeType: request.mimeType,
      });
      try {
        let received = 0;
        let current = first;
        for (;;) {
          const bytes = fromBase64(current.data);
          await writer.append(bytes);
          received += bytes.byteLength;
          options.onProgress?.(received, total);
          checkAborted();
          if (received >= total || bytes.byteLength === 0) break;
          current = await chunk(received);
        }
        // Cancelled during the last write or progress report: nothing is kept.
        checkAborted();
        return await writer.commit();
      } catch (error) {
        await writer.abort();
        throw error;
      }
    },
  };

  // ---- last-known values ----------------------------------------------------

  readonly snapshots = {
    get: async <T = unknown>(machineId: string, key: string): Promise<StoredValue<T> | null> => {
      const ns = this.sessions.get(machineId)?.ns;
      if (!ns) return null;
      return this.requireStorage().snapshots.get<T>(ns, key);
    },
    put: async (machineId: string, key: string, value: unknown): Promise<void> => {
      const ns = this.sessions.get(machineId)?.ns;
      if (!ns) return;
      await this.requireStorage().snapshots.put(ns, key, value);
    },
  };

  // ---- project icons -------------------------------------------------------

  /**
   * Each checkout's last `projects.icon` answer, kept so badges show offline
   * and on a cold start. Read-only towards the machines: nothing here writes
   * their icon caches.
   */
  readonly projectIcons = {
    /**
     * Which cache `machineId`'s icons belong to: this phone's identity and the
     * server answering as the machine; null once it is forgotten. A change
     * means stored icons of the old one no longer apply.
     */
    namespace: (machineId: string): string | null => {
      const session = this.sessions.get(machineId);
      return session && this.appIdentity
        ? JSON.stringify([this.appIdentity, session.serverId])
        : null;
    },
    /** Stored observations of up to PROJECT_ICON_BATCH projects on `machineId`'s cache, in one read. */
    load: async (
      machineId: string,
      projectIds: readonly string[],
    ): Promise<Map<string, StoredProjectIcon>> => {
      const ns = this.sessions.get(machineId)?.ns;
      if (!ns) return new Map();
      return this.requireStorage().projectIcons.load(ns, projectIds);
    },
    /** The newest icon `accept` takes for the repository, on any paired machine, with its supplier. */
    shared: async (
      machineId: string,
      repositoryKey: string,
      accept: (asset: unknown) => boolean,
    ): Promise<SharedProjectIcon | null> => {
      const ns = this.sessions.get(machineId)?.ns;
      if (!ns) return null;
      return this.requireStorage().projectIcons.shared(ns, repositoryKey, accept);
    },
    put: async (machineId: string, projectId: string, write: ProjectIconWrite): Promise<void> => {
      const ns = this.sessions.get(machineId)?.ns;
      if (!ns) return;
      await this.requireStorage().projectIcons.put(ns, projectId, write);
    },
    /** Drops the icons of projects `machineId` no longer lists. */
    prune: async (machineId: string, projectIds: readonly string[]): Promise<void> => {
      const ns = this.sessions.get(machineId)?.ns;
      if (!ns) return;
      await this.requireStorage().projectIcons.prune(ns, projectIds);
    },
  };

  // ---- hygiene --------------------------------------------------------------

  /**
   * What the protected cache holds, as saved (writes still queued for the
   * next commit aren't in it yet). Rejects while the store isn't open.
   */
  async cacheUsage(): Promise<CacheUsage> {
    return this.requireStorage().usage();
  }

  /**
   * Clear cache: every cached read model and file; drafts as chosen. Remote
   * data is untouched. Rejects only when the clearing transaction did not
   * commit (nothing on disk was removed); once it committed this resolves,
   * with the files left behind and any failure of the refresh after it.
   */
  async clearCache(options: { readonly drafts: DraftPolicy }): Promise<ClearCacheReport> {
    const storage = this.requireStorage();
    // Deleted drafts must not come back from a save still queued.
    if (options.drafts === "keep") await this.flushDrafts();
    else await this.dropDrafts();
    await this.committer?.idle();
    let filesLeft: number;
    try {
      ({ filesLeft } = await storage.clearCache(options.drafts));
    } catch (error) {
      // Nothing was deleted: the composers' saves dropped above go out again.
      if (options.drafts === "delete") this.saveDirtyDrafts();
      throw error;
    }
    this.cacheCleared.set(this.cacheCleared.peek() + 1);
    let refreshError: Error | null = null;
    const step = async (run: () => void | Promise<void>) => {
      try {
        await run();
      } catch (error) {
        refreshError ??= error instanceof Error ? error : new Error(String(error));
      }
    };
    for (const session of this.sessions.values()) {
      await step(async () => {
        session.ns = await storage.currentNamespace(this.appIdentity, session.machineId);
        // Streams reopen without a resume point and rebuild from snapshots.
        session.resetAll();
      });
    }
    for (const live of this.draftHandles.values()) {
      if (options.drafts === "delete") {
        live.revision++;
        live.clean = live.revision;
        live.state.set(null);
      }
    }
    for (const machineId of this.sessions.keys()) {
      await step(async () => {
        const failures: unknown[] = [];
        await this.reloadDrafts(machineId, failures);
        if (failures.length > 0) throw failures[0];
      });
    }
    await step(() => this.publishServers());
    await step(() => this.refreshOperations());
    return { filesLeft, refreshError };
  }

  /** Schedules a save for every composer whose content the store doesn't have. */
  private saveDirtyDrafts(): void {
    for (const live of this.draftHandles.values()) {
      const ns = this.sessions.get(live.machineId)?.ns;
      const current = live.state.peek();
      if (!ns || ns.id !== live.nsId || live.revision === live.clean || !current) continue;
      this.lane(live.machineId, live.key).save(ns, {
        text: current.text,
        attachments: current.attachments,
      });
    }
  }

  /** Removes a server from this phone (after Forget): its cache, files and journal; drafts as chosen. */
  async forgetServer(machineId: string, options: { readonly drafts: DraftPolicy }): Promise<void> {
    const storage = this.requireStorage();
    if (options.drafts === "keep") await this.flushDrafts(machineId);
    else await this.dropDrafts(machineId);
    await this.committer?.idle();
    const session = this.sessions.get(machineId);
    session?.dispose();
    this.sessions.delete(machineId);
    for (const id of [...this.draftHandles.keys()]) {
      if (id.startsWith(`${machineId}\u0000`)) this.draftHandles.delete(id);
    }
    for (const id of [...this.lanes.keys()]) {
      if (id.startsWith(`${machineId}\u0000`)) this.lanes.delete(id);
    }
    this.draftThreads.delete(machineId);
    await storage.forgetServer(this.appIdentity, machineId, options.drafts);
    this.publishServers();
    await this.refreshOperations();
  }

  /** Writes pending drafts and cache commits now (the app is leaving the foreground). */
  async flush(): Promise<void> {
    await this.flushDrafts();
    await this.committer?.idle();
  }

  /** Writes every pending draft save (of one machine, or all). */
  private async flushDrafts(machineId?: string): Promise<void> {
    await Promise.all(this.lanesOf(machineId).map((lane) => lane.flush()));
  }

  /** Drops pending draft saves and waits for the ones running (the drafts are being deleted). */
  private async dropDrafts(machineId?: string): Promise<void> {
    const lanes = this.lanesOf(machineId);
    for (const lane of lanes) lane.cancel();
    await Promise.all(lanes.map((lane) => lane.run(() => Promise.resolve())));
  }

  private lanesOf(machineId?: string): DraftLane[] {
    return [...this.lanes]
      .filter(([id]) => machineId === undefined || id.startsWith(`${machineId}\u0000`))
      .map(([, lane]) => lane);
  }

  private lifecycle(active: boolean): void {
    if (active === this.foreground) return;
    this.foreground = active;
    if (!active) {
      // The node is suspended in the background: nothing is woken there,
      // and its next `online` wakes again.
      this.meshOnline = false;
      this.cancelNetworkWake();
      for (const session of this.sessions.values()) session.pause();
      void this.flush().catch(this.onError);
      return;
    }
    // Back in the foreground: receipts first, then the streams resume.
    for (const session of this.sessions.values()) {
      void this.reconcile(session).finally(() => session.resume());
    }
    this.wakeWaiting();
  }

  /**
   * The node reached `online` (resumed after the foreground, enabled, signed
   * in): machines that failed while it was stopped (`mesh.offline`) wait for
   * this. A foreground wake can run before the native resume does, so this
   * one is what reconnects them then.
   */
  private meshStatus(state: MeshState): void {
    if (state !== "online") {
      this.meshOnline = false;
      return;
    }
    if (this.meshOnline || !this.foreground) return;
    this.meshOnline = true;
    this.wakeWaiting();
  }

  private networkChanged(): void {
    if (!this.foreground) return;
    this.cancelNetworkWake();
    this.networkWake = this.clock.setTimeout(() => {
      this.networkWake = null;
      this.wakeWaiting();
    }, NETWORK_SETTLE_MS);
  }

  private cancelNetworkWake(): void {
    if (this.networkWake === null) return;
    this.clock.clearTimeout(this.networkWake);
    this.networkWake = null;
  }

  /**
   * Wakes every machine. The client decides
   * (`NoliClient::wake`): it retries only a machine on its backoff or
   * waiting for the node (`mesh.offline`), holds one retry for an attempt
   * in flight, and never redials a failure only the user's `reconnect` ends
   * (revoked, denied, incompatible). Callers wake only in the foreground (a
   * pending network wake is cancelled on leaving it): the background has no
   * wakeups, so a suspended app makes no attempts.
   */
  private wakeWaiting(): void {
    if (this.stopped) return;
    for (const machine of this.machines?.machines ?? []) {
      void this.options.client.wake(machine.id).catch(this.onError);
    }
  }

  private requireStorage(): Storage {
    if (!this.storage) throw new MeshError("state", "The local store isn't open.");
    return this.storage;
  }
}
