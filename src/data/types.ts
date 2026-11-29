import type {
  AccountView,
  ErrorClass,
  FleetGrantView,
  LiveState,
  LiveUsage,
  LoginView,
  MessageQueue,
  PolicyView,
  PricingStatus,
  Project,
  ServerInfo,
  ThreadSummary,
  TimelineItem,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";
import type { LiveOrder, StreamDraft } from "@melonsmasher/noli-presentation/timeline";

import type { MachineConnection } from "../../modules/noli-runtime";
import type { NoticeEvent } from "./live-state";

/** A failure as screens show it: the server's or facade's class and code, verbatim. */
export interface UiErrorLike {
  readonly class: ErrorClass;
  readonly code: string;
  readonly message: string;
}

/**
 * Where a stream is: `idle` not subscribed, `connecting` opening,
 * `live` receiving, `paused` closed for the per-server cap or while the app
 * is in the background, `offline` its machine isn't connected, `ended` the
 * server ended it (thread deleted), `failed` with `error`.
 */
export type Liveness = "idle" | "connecting" | "live" | "paused" | "offline" | "ended" | "failed";

/** Whether data on screen came from the cache or from the server since it was opened. */
export type DataSource = "none" | "cache" | "live";

export type ServerConnection = MachineConnection | { readonly state: "offline" };

export interface ServerEntry {
  /** Mesh instance id; the facade's machine id. Route param everywhere. */
  readonly machineId: string;
  /** Display only; never identity. */
  readonly label: string;
  readonly connection: ServerConnection;
  /** `ServerDescriptor.server_id` while connected, or the last one bound. */
  readonly serverId: string | null;
  readonly features: readonly string[];
  /**
   * What `serverId` granted when it was last connected in this run
   * (`features` while connected; kept while it is away): what a screen
   * offers, disabled, until it is back. Empty until it has connected, and
   * again once another server answers for the machine, until that one connects.
   */
  readonly lastFeatures: readonly string[];
  readonly online: boolean;
  /** Bumps each time the machine becomes connected in this run: a reconnect is a new one. */
  readonly connectionGeneration: number;
  /** When its inbox was last saved: what offline data is dated by. */
  readonly cachedAtMs: number | null;
}

export interface InboxState {
  readonly source: DataSource;
  readonly liveness: Liveness;
  /** By name. */
  readonly projects: readonly Project[];
  /** Inbox order: most recent activity first. Archived threads are never in the inbox. */
  readonly threads: readonly ThreadSummary[];
  readonly savedMs: number | null;
  readonly error: UiErrorLike | null;
}

export interface ThreadWindowState {
  readonly thread: ThreadSummary | null;
  /** Oldest first, the current binding's on-path items; immutable, replaced on change. */
  readonly items: readonly TimelineItem[];
  /** The server-owned queue as last reported (read-only; edit through `mutate`). */
  readonly queued: MessageQueue | null;
  readonly live: LiveState | null;
  readonly drafts: readonly StreamDraft[];
  readonly order: LiveOrder;
  readonly notices: readonly NoticeEvent[];
  readonly editorText: string | null;
  readonly commandsRevision: number;
  /** Older items exist: cached rows not shown yet, or the server's `before`. */
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  loadEarlier(): Promise<void>;
  readonly source: DataSource;
  readonly liveness: Liveness;
  /** The stream reached its `synced` marker since it was opened. */
  readonly synced: boolean;
  readonly deleted: boolean;
  readonly savedMs: number | null;
  readonly error: UiErrorLike | null;
}

export interface ServerInfoState {
  readonly info: ServerInfo | null;
  readonly savedMs: number | null;
  readonly source: DataSource;
}

export interface GatewayState {
  readonly accounts: readonly AccountView[] | null;
  readonly login: LoginView | null;
  readonly live: LiveUsage | null;
  readonly policy: PolicyView | null;
  readonly pricing: PricingStatus | null;
  readonly fleet: readonly FleetGrantView[] | null;
  readonly liveness: Liveness;
  readonly error: UiErrorLike | null;
}

export type MutationOutcome =
  | {
      readonly state: "succeeded";
      readonly commandId: string;
      /** `null` when it ran but the server no longer keeps its result: read the current state. */
      readonly result: UiCommandResult | null;
    }
  /** Refused: a send's text and files are back in the draft as a recovered send with the reason. */
  | { readonly state: "failed"; readonly commandId: string; readonly error: UiErrorLike }
  /** The result was lost; it is settled from the server's receipt (`useOperations`), never resent. */
  | { readonly state: "unresolved"; readonly commandId: string };

export interface SubscribeOptions {
  /** Subscribe only while true (e.g. while the screen is focused); default true. */
  readonly enabled?: boolean;
}
