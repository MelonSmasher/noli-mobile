import type {
  RequestPage,
  UsageBucket,
  UsageOverview,
  UsagePoint,
  UsageProject,
  UsageQuery,
  UsageRow,
} from "@melonsmasher/noli-contracts";

import { errorText } from "./format";
import { uiErrorCode, type GatewayRead, type GatewayReadResult } from "./gateway-read";
import { BREAKDOWN_LIMIT, RECENT_LIMIT, type BreakdownDimension } from "./periods";
import { isProjectUsageKey } from "./usage-projects";

/** Everything one Metrics selection shows, as answered by its machine. */
export interface UsagePage {
  readonly overview: UsageOverview;
  readonly series: readonly UsagePoint[];
  readonly rows: readonly UsageRow[];
  readonly fleetRows: readonly UsageRow[];
  readonly projects: readonly UsageProject[];
  readonly query: UsageQuery;
}

export type UsagePart = "overview" | "series" | "rows" | "fleetRows" | "projects";

export interface UsagePageState {
  /** The selection this state answers. */
  readonly key: string;
  readonly overview: UsageOverview | null;
  readonly series: readonly UsagePoint[];
  readonly rows: readonly UsageRow[];
  readonly fleetRows: readonly UsageRow[];
  readonly projects: readonly UsageProject[];
  /** The query the shown parts answered. */
  readonly query: UsageQuery | null;
  /** Nothing is shown yet and the overview is on its way. */
  readonly loading: boolean;
  /** A previous answer stays on screen (dimmed) while its replacement loads. */
  readonly switching: boolean;
  /** Parts still on their way after the overview arrived. */
  readonly filling: Readonly<Record<Exclude<UsagePart, "overview">, boolean>>;
  /** Per-part failures of the latest load; other parts still render. */
  readonly failed: Readonly<Partial<Record<UsagePart, string>>>;
  /** The server has no usage ledger yet (`gateway.unavailable`). */
  readonly unavailable: boolean;
  /** `live` answers come from a connected machine; `snapshot` is the last known page. */
  readonly source: "none" | "live" | "snapshot";
  /** When a snapshot was saved. */
  readonly savedMs: number | null;
}

export interface RecentState {
  readonly page: RequestPage | null;
  readonly loading: boolean;
  readonly error: string;
}

export type GatewayReader = <R extends GatewayRead>(
  machineId: string,
  request: R,
) => Promise<GatewayReadResult<R["op"]>>;

export interface UsagePageHost {
  readonly read: GatewayReader;
  /** The newest last-known page for this selection on any server, if any. */
  readSnapshot(key: string): Promise<{ value: UsagePage; savedMs: number } | null>;
  writeSnapshot(machineId: string, key: string, page: UsagePage): void;
  publish(state: UsagePageState): void;
  publishRecent(state: RecentState): void;
}

export interface UsageSelection {
  readonly key: string;
  /** The connected machine that answers, or null when none is connected. */
  readonly machineId: string | null;
  readonly query: UsageQuery;
  readonly bucket: UsageBucket;
  readonly dimension: BreakdownDimension;
}

const NOT_FILLING = { series: false, rows: false, fleetRows: false, projects: false } as const;

export function emptyUsageState(key: string): UsagePageState {
  return {
    key,
    overview: null,
    series: [],
    rows: [],
    fleetRows: [],
    projects: [],
    query: null,
    loading: false,
    switching: false,
    filling: NOT_FILLING,
    failed: {},
    unavailable: false,
    source: "none",
    savedMs: null,
  };
}

/** Recently answered selections, newest last: a reopened page shows its answer at once. */
const REMEMBERED = 32;

/**
 * One Metrics view's usage requests (desktop `UsageView.svelte` load logic).
 * Each part renders as it lands; a newer selection, refresh or machine change
 * supersedes every earlier response; a failure in one part leaves the others.
 */
export class UsagePageLoader {
  #host: UsagePageHost;
  readonly #remembered = new Map<string, UsagePage>();
  #state: UsagePageState = emptyUsageState("");
  #recent: RecentState = { page: null, loading: false, error: "" };
  #generation = 0;
  #recentGeneration = 0;
  #recentOpen = false;
  #selection: UsageSelection | null = null;
  #released = false;

  constructor(host: UsagePageHost) {
    this.#host = host;
  }

  /** New read and snapshot sources (the data layer or the server list changed). */
  rebind(source: Pick<UsagePageHost, "read" | "readSnapshot" | "writeSnapshot">): void {
    this.#host = { ...this.#host, ...source };
  }

  get state(): UsagePageState {
    return this.#state;
  }

  get recent(): RecentState {
    return this.#recent;
  }

  #set(next: Partial<UsagePageState>) {
    this.#state = { ...this.#state, ...next };
    if (!this.#released) this.#host.publish(this.#state);
  }

  #setRecent(next: Partial<RecentState>) {
    this.#recent = { ...this.#recent, ...next };
    if (!this.#released) this.#host.publishRecent(this.#recent);
  }

  /**
   * Shows `selection`. With `quietly`, the current page stays as it is while
   * the new answer loads (live refresh); otherwise a remembered answer for the
   * same selection shows at once and refreshes in place.
   */
  async load(selection: UsageSelection, quietly = false): Promise<void> {
    this.#released = false;
    const generation = ++this.#generation;
    // Any recent-requests read in flight answers an older page: drop it.
    this.#recentGeneration++;
    const previous = this.#selection;
    this.#selection = selection;
    const moved = previous?.key !== selection.key || previous.machineId !== selection.machineId;
    this.#setRecent(moved ? { page: null, loading: false, error: "" } : { loading: false });
    const { key, machineId } = selection;

    if (machineId === null) {
      // Offline: the last known page, dated; never current-looking and never zero.
      this.#set({ ...emptyUsageState(key), loading: true });
      const snapshot = await this.#host.readSnapshot(key).catch(() => null);
      if (generation !== this.#generation) return;
      this.#set(
        snapshot
          ? {
              ...emptyUsageState(key),
              ...snapshot.value,
              source: "snapshot",
              savedMs: snapshot.savedMs,
            }
          : emptyUsageState(key),
      );
      return;
    }

    const remembered = this.#remembered.get(key);
    const sameKey = this.#state.key === key && this.#state.overview !== null;
    const soft = quietly || !!remembered || sameKey;
    if (remembered && !quietly) {
      this.#set({ ...emptyUsageState(key), ...remembered, source: "live", switching: true });
    } else if (!soft) {
      this.#set({
        ...emptyUsageState(key),
        loading: true,
        filling: {
          series: true,
          rows: true,
          fleetRows: true,
          projects: selection.dimension === "project",
        },
      });
    } else {
      this.#set({ key, switching: !quietly, failed: {} });
    }

    const { query, bucket, dimension } = selection;
    const read = this.#host.read;
    const rows = read(machineId, {
      op: "usage.breakdown",
      query,
      by: dimension,
      limit: BREAKDOWN_LIMIT,
    });
    const projectMetadata: UsageProject[] = [];
    const requests = {
      overview: read(machineId, { op: "usage.overview", query }),
      series: read(machineId, { op: "usage.series", query, bucket }),
      rows,
      projects:
        dimension === "project"
          ? rows.then(
              async (values) => {
                const keys = [...new Set(values.map((row) => row.key).filter(isProjectUsageKey))];
                for (let offset = 0; offset < keys.length; offset += 64) {
                  if (generation !== this.#generation) return [];
                  const batch = await read(machineId, {
                    op: "usage.projects",
                    keys: keys.slice(offset, offset + 64),
                  });
                  if (generation !== this.#generation) return [];
                  projectMetadata.push(...batch);
                }
                return projectMetadata;
              },
              () => [],
            )
          : Promise.resolve([]),
      fleetRows: read(machineId, {
        op: "usage.breakdown",
        query: { ...query, machines: { scope: "fleet" } },
        by: "machine",
        limit: BREAKDOWN_LIMIT,
      }),
    } satisfies Record<UsagePart, Promise<unknown>>;

    const landed: Partial<Omit<UsagePage, "query">> = {};
    let complete = true;
    const land = async <K extends UsagePart>(part: K) => {
      try {
        const value = await requests[part];
        if (generation !== this.#generation) return;
        Object.assign(landed, { [part]: value });
        this.#set({
          [part]: value,
          ...(part === "projects"
            ? {}
            : { query, source: "live" as const, savedMs: null, unavailable: false }),
          ...(part === "overview"
            ? { loading: false }
            : { filling: { ...this.#state.filling, [part]: false } }),
        });
      } catch (error) {
        if (generation !== this.#generation) return;
        if (part === "projects") {
          Object.assign(landed, { projects: projectMetadata });
          this.#set({
            projects: projectMetadata,
            filling: { ...this.#state.filling, projects: false },
            ...(uiErrorCode(error) === "feature.unsupported"
              ? {}
              : {
                  failed: {
                    ...this.#state.failed,
                    projects: `Project names and icons: ${errorText(error)}`,
                  },
                }),
          });
          return;
        }
        complete = false;
        if (uiErrorCode(error) === "gateway.unavailable") {
          this.#set({ unavailable: true, loading: false });
          return;
        }
        // A failed part shows its error, never a stale answer for another query.
        this.#set({
          [part]: part === "overview" ? null : [],
          failed: {
            ...this.#state.failed,
            [part]: errorText(error),
          },
          ...(part === "overview"
            ? { loading: false }
            : { filling: { ...this.#state.filling, [part]: false } }),
        });
      }
    };
    await Promise.all([
      land("overview"),
      land("series"),
      land("rows"),
      land("fleetRows"),
      land("projects"),
    ]);
    if (generation !== this.#generation) return;
    this.#set({ loading: false, switching: false, filling: NOT_FILLING });
    // An open recent-requests section follows the page it belongs to (desktop UsageView).
    if (this.#recentOpen) void this.loadRecent();
    if (!complete) return;
    const page: UsagePage = {
      overview: landed.overview!,
      series: landed.series!,
      rows: landed.rows!,
      fleetRows: landed.fleetRows!,
      projects: landed.projects!,
      query,
    };
    this.#remembered.delete(key);
    this.#remembered.set(key, page);
    for (const oldest of this.#remembered.keys()) {
      if (this.#remembered.size <= REMEMBERED) break;
      this.#remembered.delete(oldest);
    }
    this.#host.writeSnapshot(machineId, key, page);
  }

  /**
   * Shows or hides the recent-requests section. Opening it reads the shown
   * selection's requests if none are loaded; every later page load
   * refreshes them while it stays open.
   */
  setRecentOpen(open: boolean): void {
    this.#recentOpen = open;
    if (!open) {
      this.#recentGeneration++;
      this.#setRecent({ loading: false });
      return;
    }
    if (
      !this.#recent.page &&
      !this.#recent.loading &&
      this.#state.source === "live" &&
      !this.#state.loading
    ) {
      void this.loadRecent();
    }
  }

  /**
   * Recent requests for the shown selection. Raw request detail is kept for
   * 90 days; an expired range shows an empty page, not an error.
   */
  async loadRecent(): Promise<void> {
    const selection = this.#selection;
    if (!selection?.machineId) return;
    const generation = ++this.#recentGeneration;
    const pageGeneration = this.#generation;
    this.#setRecent({ loading: true, error: "" });
    const stale = () =>
      generation !== this.#recentGeneration || pageGeneration !== this.#generation;
    try {
      const page = await this.#host
        .read(selection.machineId, {
          op: "usage.requests",
          query: this.#state.query ?? selection.query,
          before: null,
          limit: RECENT_LIMIT,
        })
        .catch((error: unknown) => {
          if (uiErrorCode(error) === "gateway.usage_detail_expired") return { rows: [] };
          throw error;
        });
      if (stale()) return;
      this.#setRecent({ page, loading: false, error: "" });
    } catch (error) {
      if (stale()) return;
      this.#setRecent({ page: null, loading: false, error: errorText(error) });
    }
  }

  /** The view stopped showing; responses still in flight are dropped. */
  release(): void {
    this.#generation++;
    this.#recentGeneration++;
    this.#released = true;
  }
}
