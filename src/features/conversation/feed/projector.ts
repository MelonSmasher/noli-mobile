import type { RunningTool, SubagentInfo, TimelineItem } from "@melonsmasher/noli-contracts";
import {
  applyProjectedLive,
  deriveDurableConversation,
  deriveHistoricalProjection,
  estimateRowHeight,
  mergeWorkLogs,
  RowDerivationCache,
  rowGap,
  subagentCards,
  TurnPresentationProjector,
  type ConversationContext,
  type ConversationItem,
  type DurableConversation,
  type GroupedConversationRow,
  type HistoricalProjection,
  type LiveActivity,
  type LiveOrder,
  type StreamDraft,
  type TimelineRow,
  type TurnFiles,
  type TurnFold,
  type TurnPresentation,
} from "@melonsmasher/noli-presentation/timeline";

import { childCompletions, subagentNotifications, type SubagentNotification } from "./completions";

/** Everything the feed is derived from; all of it comes from the data layer (`useThread`). */
export interface ConversationInput {
  /** Conversation identity: a change starts the feed over. */
  readonly key: string;
  /** Durable items, oldest first; immutable objects, replaced on change. */
  readonly items: readonly TimelineItem[];
  readonly runningTools: readonly RunningTool[];
  readonly drafts: readonly StreamDraft[];
  readonly order?: LiveOrder;
  readonly agents: readonly SubagentInfo[];
  /**
   * A sub-agent's own conversation: who it is and who its
   * parent is, so exchanges read from its side and only its descendants'
   * launches appear inline. Absent for the root conversation.
   */
  readonly child?: { readonly agentId: string; readonly context: ConversationContext };
  /**
   * The agent is mid-turn (composer `threadRunning`): the active turn shows
   * its Working-for header and one live row (spec 3.6). Absent or false for
   * history and a sub-agent's conversation.
   */
  readonly running?: boolean;
  /** The agent is compacting its context: the header reads `Compacting…`. */
  readonly compacting?: boolean;
}

/** Below this many items history is derived in one go, as desktop does. */
export const SYNC_HISTORY_ITEMS = 1000;
/** Per-frame budget for longer histories (desktop ThreadView: 4 ms). */
export const HISTORY_FRAME_MS = 4;

const EMPTY_TURNS: TurnPresentation = { folds: new Map(), files: new Map(), terminal: new Set() };

interface Plan {
  readonly durable: DurableConversation;
  readonly signature: string;
  readonly projection: HistoricalProjection;
  readonly turns: TurnPresentation;
}

type Work =
  | {
      readonly stage: "durable";
      readonly items: readonly TimelineItem[];
      readonly run: Generator<void, DurableConversation>;
    }
  | {
      readonly stage: "plan";
      readonly durable: DurableConversation;
      readonly signature: string;
      readonly run: Generator<void, { projection: HistoricalProjection; turns: TurnPresentation }>;
    };

function contextFor(agents: readonly SubagentInfo[]): ConversationContext {
  const main = agents.find((agent) => agent.kind === "main");
  return {
    ...(main ? { agentId: main.id } : {}),
    agentName: main?.agent ?? "Parent",
    agents: agents.map((agent) => ({ id: agent.id, name: agent.agent })),
    parentId: null,
    parentName: null,
  };
}

/**
 * The desktop ThreadView pipeline, outside any view: durable rows are derived
 * once per immutable item (presentation `RowDerivationCache`), completed
 * history is grouped and frozen (`deriveHistoricalProjection`, turn folds),
 * and each live change only re-applies running tools and drafts to the
 * frozen plan (`applyProjectedLive`). Rows of settled history keep their
 * object identity across live updates, which is what lets memoized rows skip
 * rendering while a reply streams.
 */
export class ConversationProjector {
  readonly cache = new RowDerivationCache();
  readonly #turns = new TurnPresentationProjector();
  #durable: { items: readonly TimelineItem[]; value: DurableConversation } | null = null;
  #plan: Plan | null = null;
  #work: Work | null = null;
  #last: {
    plan: Plan;
    live: boolean;
    tools: readonly RunningTool[];
    drafts: readonly StreamDraft[];
    order: LiveOrder | undefined;
    grouped: GroupedConversationRow[];
    rows: TimelineRow[];
  } | null = null;
  /** History plans installed, for tests and profiling. */
  plans = 0;

  /** Turn folds and recorded files of the installed plan. */
  get turns(): TurnPresentation {
    return this.#plan?.turns ?? EMPTY_TURNS;
  }

  /** True once history for `input` is fully derived. */
  current(input: ConversationInput): boolean {
    return (
      this.#durable?.items === input.items &&
      this.#plan?.durable === this.#durable.value &&
      this.#plan.signature === this.#signature(input)
    );
  }

  /** False until any history has been installed (the feed shows "Preparing…"). */
  get ready(): boolean {
    return this.#plan !== null;
  }

  #notifications(input: ConversationInput): SubagentNotification[] {
    return subagentNotifications(input.agents, childCompletions(input.items));
  }

  #signature(input: ConversationInput): string {
    return JSON.stringify({
      agents: input.agents,
      notifications: this.#notifications(input),
      child: input.child ?? null,
    });
  }

  /**
   * Advances history derivation for at most `budgetMs` (Infinity: to the
   * end). Returns true when something new was installed. Earlier complete
   * history stays installed until its replacement finishes, so rows,
   * measurements and open disclosures survive a history change.
   */
  advance(input: ConversationInput, budgetMs: number, now: () => number = Date.now): boolean {
    const until = now() + budgetMs;
    let installed = false;
    for (;;) {
      if (this.#durable?.items !== input.items) {
        if (this.#work?.stage !== "durable" || this.#work.items !== input.items) {
          this.#work = {
            stage: "durable",
            items: input.items,
            run: deriveDurableConversation(input.items as ConversationItem[], this.cache),
          };
        }
        const step = this.#step(this.#work.run, until, now);
        if (!step) return installed;
        this.#durable = { items: input.items, value: step.value };
        this.#work = null;
      }
      const durable = this.#durable.value;
      const signature = this.#signature(input);
      if (this.#plan?.durable === durable && this.#plan.signature === signature) return installed;
      if (
        this.#work?.stage !== "plan" ||
        this.#work.durable !== durable ||
        this.#work.signature !== signature
      ) {
        const items = input.items as ConversationItem[];
        const agents = input.agents as SubagentInfo[];
        const child = input.child ?? null;
        const notifications = this.#notifications(input);
        const order = input.order;
        const turns = this.#turns;
        const key = input.key;
        this.#work = {
          stage: "plan",
          durable,
          signature,
          run: (function* () {
            const projection = yield* deriveHistoricalProjection(
              durable,
              items,
              child ? child.context : contextFor(agents),
              child !== null,
              agents,
              child ? child.agentId : null,
              notifications,
              order,
            );
            // Only the cards' placement and liveness reach the folds: a sub-agent's
            // progress reads no rows there, and a card's change only its own turn's.
            const plan = yield* turns.project(
              applyProjectedLive(projection, [], [], order),
              items,
              key,
              subagentCards(agents, child ? child.agentId : null, notifications),
            );
            return { projection, turns: plan };
          })(),
        };
      }
      const step = this.#step(this.#work.run, until, now);
      if (!step) return installed;
      this.#plan = {
        durable,
        signature,
        projection: step.value.projection,
        turns: step.value.turns,
      };
      this.#work = null;
      this.plans++;
      installed = true;
    }
  }

  #step<T>(run: Generator<void, T>, until: number, now: () => number): { value: T } | null {
    let step = run.next();
    while (!step.done) {
      if (now() >= until) return null;
      step = run.next();
    }
    return { value: step.value };
  }

  /**
   * The rows to show: the installed plan with the current running tools and
   * drafts applied, each work log merged into one row (`mergeWorkLogs`, spec
   * 3.4). The same plan, tools, drafts and order return the same array, as
   * does a plan with nothing live; an unchanged log keeps its row object.
   */
  rows(input: ConversationInput): TimelineRow[] {
    const plan = this.#plan;
    if (!plan) return [];
    const live = input.runningTools.length > 0 || input.drafts.length > 0;
    const last = this.#last;
    if (
      last?.plan === plan &&
      (live
        ? last.tools === input.runningTools &&
          last.drafts === input.drafts &&
          last.order === input.order
        : !last.live)
    )
      return last.rows;
    const grouped = reuseUnchanged(
      last?.plan === plan ? last.grouped : [],
      applyProjectedLive(
        plan.projection,
        input.runningTools as RunningTool[],
        input.drafts as StreamDraft[],
        input.order,
      ),
    );
    const rows = mergeWorkLogs(grouped);
    this.#last = {
      plan,
      live,
      tools: input.runningTools,
      drafts: input.drafts,
      order: input.order,
      grouped,
      rows,
    };
    return rows;
  }
}

/** How deep `sameShape` compares before treating differing references as a change. */
const SHAPE_DEPTH = 4;

/** Structural equality to a bounded depth; leaves compare by identity. */
function sameShape(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true;
  if (depth === 0 || typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) =>
    sameShape((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth - 1),
  );
}

/**
 * `applyProjectedLive` rebuilds the live turn's rows on every update. A row
 * the update did not change (its activity, sub-agents) keeps the previous
 * object, so its memoized view skips the render; only the rows that grew get
 * new objects.
 */
function reuseUnchanged(
  previous: readonly GroupedConversationRow[],
  next: GroupedConversationRow[],
): GroupedConversationRow[] {
  if (previous.length === 0) return next;
  const byId = new Map(previous.map((row) => [row.id, row]));
  return next.map((row) => {
    const before = byId.get(row.id);
    return before && sameShape(before, row, SHAPE_DEPTH) ? before : row;
  });
}

/** The part of `liveActivity` a work log shows when it holds the active turn's live row. */
export type LiveWork = Pick<LiveActivity, "liveItemId" | "label" | "thought" | "fallback">;

/** A folded turn's recorded changes, for the fold row's `+a −d ›`: its answer row and totals. */
export interface FoldFiles {
  readonly rowId: string;
  readonly count: number;
  readonly additions: number;
  readonly removals: number;
}

/** One item of the virtualized feed. */
export type FeedEntry =
  | {
      readonly kind: "row";
      readonly id: string;
      readonly row: TimelineRow;
      /** The row holds the active turn's live row. */
      readonly live: LiveWork | null;
    }
  | {
      readonly kind: "fold";
      readonly id: string;
      readonly fold: TurnFold;
      readonly open: boolean;
      readonly files: FoldFiles | null;
    }
  /** T3's Working-for header after the active prompt (spec 3.6). */
  | {
      readonly kind: "working";
      readonly id: string;
      readonly startedMs: number | null;
      readonly compacting: boolean;
    }
  /** T3's Thinking row when nothing else is live. */
  | { readonly kind: "thinking"; readonly id: string; readonly thought: string | null };

/** A fold header's fixed height (T3 `thread-feed-item-size.ts` TURN_FOLD_HEIGHT; rows are measured). */
export const FOLD_HEIGHT = 42;
/** The Working-for header's fixed height: one line over a bottom rule, then the fold gap. */
export const WORKING_HEIGHT = 36;

const rowEntries = new WeakMap<TimelineRow, FeedEntry>();
const liveEntries = new WeakMap<TimelineRow, Extract<FeedEntry, { kind: "row" }>>();
const foldEntries = new WeakMap<
  TurnFold,
  { files: FoldFiles | null; open: FeedEntry; closed: FeedEntry }
>();
/** Each turn's recorded changes as the fold row shows them, kept per `TurnFiles`. */
const foldFiles = new WeakMap<TurnFiles, FoldFiles>();

/**
 * Feed entries from rows, turn folds and the live activity (desktop
 * ThreadView fold selection; spec 3.1, 3.6): a closed fold shows one
 * "Worked for …" header in place of its rows, with its turn's recorded
 * changes; an open one shows the header above them. The active turn gets its
 * Working-for header after its prompt, its live row, and the Thinking row
 * when nothing else is live. Entries are cached per row object, so an
 * unchanged row hands the list the same item and its view skips render.
 */
export function feedEntries(
  rows: readonly TimelineRow[],
  turns: TurnPresentation,
  unfolded: ReadonlySet<string>,
  live: LiveActivity | null = null,
): FeedEntry[] {
  const anchors = new Map<string, TurnFold>();
  const hidden = new Set<string>();
  for (const fold of turns.folds.values()) {
    anchors.set(fold.anchor, fold);
    if (!unfolded.has(fold.id)) for (const id of fold.rows) hidden.add(id);
  }
  // Each fold's changes are its turn's answer's: the first row after it with recorded files.
  const folded = new Map<TurnFold, FoldFiles>();
  let pending: TurnFold | null = null;
  for (const row of rows) {
    const fold = anchors.get(row.id);
    if (fold) pending = fold;
    else if (pending && !pending.rows.has(row.id)) {
      const files = turns.files.get(row.id);
      if (files?.files.length) {
        let totals = foldFiles.get(files);
        if (!totals) {
          let additions = 0;
          let removals = 0;
          for (const file of files.files) {
            additions += file.additions;
            removals += file.removals;
          }
          totals = { rowId: row.id, count: files.files.length, additions, removals };
          foldFiles.set(files, totals);
        }
        folded.set(pending, totals);
        pending = null;
      } else if (
        row.kind === "message" &&
        (row.item.body.kind === "prompt" || row.item.body.kind === "user_message")
      )
        pending = null;
    }
  }
  const entries: FeedEntry[] = [];
  for (const row of rows) {
    const fold = anchors.get(row.id);
    if (fold) {
      const files = folded.get(fold) ?? null;
      let cached = foldEntries.get(fold);
      if (cached?.files !== files) {
        const id = `fold:${fold.id}`;
        cached = {
          files,
          open: { kind: "fold", id, fold, open: true, files },
          closed: { kind: "fold", id, fold, open: false, files },
        };
        foldEntries.set(fold, cached);
      }
      const open = unfolded.has(fold.id);
      entries.push(open ? cached.open : cached.closed);
      if (!open) continue;
    } else if (hidden.has(row.id)) continue;
    if (live?.liveRowId === row.id) {
      // The live row's entry changes only with what it shows.
      let entry = liveEntries.get(row);
      const work = entry?.live;
      if (
        !entry ||
        !work ||
        work.liveItemId !== live.liveItemId ||
        work.label !== live.label ||
        work.thought !== live.thought ||
        work.fallback !== live.fallback
      ) {
        const { liveItemId, label, thought, fallback } = live;
        entry = { kind: "row", id: row.id, row, live: { liveItemId, label, thought, fallback } };
        liveEntries.set(row, entry);
      }
      entries.push(entry);
    } else {
      let entry = rowEntries.get(row);
      if (!entry) {
        entry = { kind: "row", id: row.id, row, live: null };
        rowEntries.set(row, entry);
      }
      entries.push(entry);
    }
    if (live?.header && live.header.afterRowId === row.id)
      entries.push({
        kind: "working",
        id: "live:working",
        startedMs: live.header.startedMs,
        compacting: live.fallback === "compacting",
      });
  }
  if (live?.fallback === "thinking" && !live.liveRowId)
    entries.push({ kind: "thinking", id: "live:thinking", thought: live.thought });
  return entries;
}

/** LegendList item type: pooled views are reused only between rows of one shape. */
export function entryType(entry: FeedEntry): string {
  if (entry.kind !== "row") return entry.kind;
  const row = entry.row;
  if (row.kind === "message") return `message:${row.item.body.kind}`;
  return row.kind;
}

/** Estimated height (gap included) of a never-measured entry at `width`. */
export function entryHeight(entry: FeedEntry, width: number): number {
  if (entry.kind === "fold") return FOLD_HEIGHT;
  if (entry.kind === "working") return WORKING_HEIGHT;
  // The Thinking row, under its thought's line.
  if (entry.kind === "thinking") return (entry.thought ? 64 : 32) + 8;
  return estimateRowHeight(entry.row, width) + rowGap(entry.row);
}

/**
 * The list's starting size estimate: the median estimate of the entries it
 * opens on (the end of the feed), so the first layout is close before rows
 * report their real heights.
 */
export function seedItemSize(entries: readonly FeedEntry[], width: number): number {
  const tail = entries.slice(-40).map((entry) => entryHeight(entry, width));
  if (!tail.length) return 120;
  tail.sort((a, b) => a - b);
  return Math.max(24, Math.round(tail[Math.floor(tail.length / 2)]!));
}
