import type {
  ImageAttachment,
  LiveState,
  MessageQueue,
  PolicyView,
  ServerInfo,
  ThreadSummary,
  TimelineItem,
  UiCommand,
  UiCommandResult,
  UiError,
} from "@melonsmasher/noli-contracts";
import type { ComponentType } from "react";
import type { JobCancelStore } from "../agents/useJobCancels";

/*
 * What the composer reads and does, as plain values and functions. The
 * production binding (`useComposerPort`) fills it from `src/data`; tests and
 * render baselines fill it from fixtures. Keeping the boundary here keeps
 * every composer component free of the data layer's hooks, so each one is a
 * pure function of a port.
 */

/** A server failure as the facade reported it (`class/code` plus display text). */
export type ComposerError = Pick<UiError, "class" | "code" | "message">;

/** Result of a journaled mutation (the data layer's operation journal). */
export type MutationOutcome =
  /** `result` is null when the command ran but the server pruned its result. */
  | { readonly state: "succeeded"; readonly result: UiCommandResult | null }
  | { readonly state: "failed"; readonly error: ComposerError }
  | { readonly state: "unresolved"; readonly commandId: string };

/** One stored draft file (`AttachmentRecord` subset). */
export interface ComposerAttachment {
  readonly id: number;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
}

export type RecoveryKind = "rejected" | "not_received" | "uncertain";

/** A send of this draft that did not go through (`RecoveredSend`). */
export interface ComposerRecovery {
  readonly id: number;
  /** The send's intent; `null` once its journal record is gone. */
  readonly commandId: string | null;
  readonly text: string;
  readonly attachments: readonly number[];
  readonly recovery: {
    readonly kind: RecoveryKind;
    readonly message: string | null;
    readonly code: string | null;
    readonly atMs: number;
  };
  readonly createdMs: number;
}

/** A conversation without a saved draft: the data layer reports it as `null`. */
export const EMPTY_DRAFT: ComposerDraft = { text: "", attachments: [], recoveries: [] };

export interface ComposerDraft {
  readonly text: string;
  readonly attachments: readonly number[];
  readonly recoveries: readonly ComposerRecovery[];
}

/** `queue` is the server-owned queue (`queued.add`); the rest are `turns.send` deliveries. */
export type SendDelivery = "prompt" | "steer" | "follow_up" | "queue";

export interface SendInput {
  /** Wire text: `formatContextDelivery(source)`. */
  readonly text: string;
  /** The canonical source when it differs from `text`; held as the recovery text. */
  readonly contextSource: string | null;
  /** Draft attachment ids, sent as `images`. */
  readonly attachments: readonly number[];
  readonly delivery: SendDelivery;
}

export interface PickedFile {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

/** A connected machine for `#` thread references (desktop `ThreadPickerServer`). */
export interface ReferenceServer {
  readonly machineId: string;
  readonly label: string;
  readonly online: boolean;
  /** `ServerDescriptor.server_id` while connected. */
  readonly serverId: string | null;
  /** The inbox has synced on the live stream. */
  readonly synced: boolean;
  readonly threads: readonly ThreadSummary[];
  readonly error: string | null;
}

export interface ComposerPort {
  readonly machineId: string;
  /** Display only. */
  readonly machineLabel: string;
  readonly online: boolean;
  readonly threadId: string;
  /** `null` for the root conversation. */
  readonly childId: string | null;
  readonly thread: ThreadSummary | null;
  readonly live: LiveState | null;
  /** `live` is current: a live session stream on a connected machine, not a retained value. */
  readonly sessionLive: boolean;
  /** This thread's background-job cancels, shared with the Session sheet. */
  readonly jobCancels: JobCancelStore;
  readonly queued: MessageQueue | null;
  /** Current binding's on-path items, oldest first. */
  readonly items: readonly TimelineItem[];
  readonly serverInfo: ServerInfo | null;
  /** Features the machine granted this connection; empty while it is offline. */
  readonly features: readonly string[];
  /** The machine's `ServerEntry.connectionGeneration`: a reconnect changes it. */
  readonly connectionGeneration: number;
  /** Effective gateway routing policy (auto-compaction / extended-context defaults). */
  readonly policy: PolicyView["policy"] | null;
  readonly commandsRevision: number;
  /**
   * The conversation's draft (`EMPTY_DRAFT` when none is saved); `null` only
   * while the machine has no cached data, when drafts cannot be stored.
   */
  readonly draft: ComposerDraft | null;
  readonly attachments: ReadonlyMap<number, ComposerAttachment>;

  setText(text: string): void;
  /**
   * The draft as it is now, read synchronously (not the rendered snapshot):
   * async completions compare it with what they captured before changing it.
   */
  peekDraft(): ComposerDraft | null;
  addAttachment(file: PickedFile): Promise<ComposerAttachment>;
  removeAttachment(id: number): void;
  readAttachment(id: number): Promise<Uint8Array | null>;
  restoreRecovery(id: number): Promise<void>;
  discardRecovery(id: number): Promise<void>;

  send(input: SendInput): Promise<MutationOutcome>;
  /** Journaled mutation of this thread's machine. */
  mutate(command: UiCommand): Promise<MutationOutcome>;
  /** Unjournaled read / ephemeral command on any machine. */
  call(machineId: string, command: UiCommand): Promise<UiCommandResult>;
  reconnect(): void;
  /**
   * Mounted only while the `#` menu is open: subscribes to every connected
   * machine's inbox and reports them (the inbox hooks cannot run in a loop).
   */
  readonly ThreadSources: ComponentType<{
    readonly onChange: (servers: readonly ReferenceServer[]) => void;
  }>;
}

/** Images carried by a queued message or a queue edit. */
export type QueueImages = readonly ImageAttachment[];
