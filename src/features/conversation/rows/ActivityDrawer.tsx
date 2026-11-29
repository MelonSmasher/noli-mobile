import {
  activityCategory,
  activityLine,
  disclosure,
  isForgeChangeEntry,
  toolAction,
  workEntryLabel,
  workLog,
  type ActivityCategory,
  type ActivityEntry,
  type ToolAction,
  type WorkLogItem,
  type WorkLogKind,
  type WorkLogRow,
} from "@melonsmasher/noli-presentation/timeline";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";

import type { IconName } from "../../../brand";
import { svgIdPrefix } from "../../../brand/svg-node";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { EditPreviewHolds } from "../feed/edit-preview";
import type { LiveWork } from "../feed/projector";
import { Markdown } from "../markdown/Markdown";
import { ActivityIcon, LABEL_INSET, ROW_HEIGHT, RowHead } from "../parts";
import {
  useConversationState,
  useDisclosure,
  type ConversationState,
} from "../state/timeline-state";
import { ForgeChangeEntryRow } from "./ForgeChanges";
import { ShimmerText, ThoughtBrain, ThoughtLine } from "./LiveRows";
import { TimelineItemView } from "./TimelineItemView";
import { attention, ToolCallCard } from "./ToolCallCard";

/** Noli's icon for each work-log action (spec 3.4); thoughts use the effort brain instead. */
export const WORK_ICONS: Readonly<Record<ToolAction, IconName>> = {
  read: "folder",
  edit: "pencil",
  command: "terminal",
  "code-search": "search",
  search: "network",
  delegate: "layers",
  skill: "book-open",
  memory: "database",
  wait: "clock",
  update: "list",
  forge: "pr",
  other: "gear",
};

/** A group header's icon: its one action's, or `layers` for a mix. Null for thoughts only, which show the effort brain. */
export function workGroupIcon(kind: WorkLogKind): IconName | null {
  return kind === "thought" ? null : kind === "mixed" ? "layers" : WORK_ICONS[kind];
}

/** What each kind of entry is, for screen readers. */
export const CATEGORY_LABEL: Record<ActivityCategory, string> = {
  tools: "Tools",
  waiting: "Task waits",
  edits: "Edits",
  skills: "Skills",
  memory: "Memory",
  thinking: "Thinking",
  advisor: "Advisor",
  coordination: "Coordination",
  notes: "Notes",
  forge: "Forge changes",
};

/** Icons of notes, advisories and coordination, which have no tool action. */
const DETAIL_ICON: Partial<Record<ActivityCategory, IconName>> = {
  advisor: "shield",
  coordination: "chat",
  notes: "list",
};

/** T3 mobile's open-group list: at most 256 px tall, with 12 px fades at its scrolled edges. */
export const GROUP_LIST_MAX = 256;
const EDGE_FADE = 12;
/** Parts of an open list mounted beyond its viewport, in points. */
const GROUP_LIST_MARGIN = 240;
/** T3's open thought list (`max-h-96`). */
const THOUGHTS_MAX = 384;

const ATTENTION_SEVERITY = /concern|warning|error|critical/i;
const ATTENTION_TEXT = /(?:failed with exit code|process failed|fatal error)/i;

/** The latest thought in a log's parts, for its effort brain. */
function latestThought(parts: readonly (readonly ActivityEntry[])[]): ActivityEntry | null {
  for (let at = parts.length - 1; at >= 0; at--) {
    const found = parts[at]!.findLast((entry) => activityCategory(entry) === "thinking");
    if (found) return found;
  }
  return null;
}

/** A note, advisory or thought as a work row; open, its text (a thought's trace). */
function DetailEntry({
  entry,
  category,
}: {
  readonly entry: Extract<ActivityEntry, { kind: "detail" }>;
  readonly category: ActivityCategory;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useDisclosure(entry.id);
  const line = activityLine(entry);
  const label = workEntryLabel(entry, { expanded: open });
  const warn =
    !!entry.error ||
    ATTENTION_SEVERITY.test(entry.severity ?? "") ||
    ATTENTION_TEXT.test(entry.text);
  return (
    <View>
      <RowHead
        icon={
          category === "thinking" ? (
            <ThoughtBrain entry={entry} />
          ) : (
            <ActivityIcon
              name={DETAIL_ICON[category] ?? "list"}
              {...(category === "advisor" || warn ? { color: colors.warn } : {})}
            />
          )
        }
        status={attention(line)}
        open={open}
        onToggle={() => setOpen(!open)}
        accessibilityLabel={
          category === "thinking" ? label : `${CATEGORY_LABEL[category]}. ${label}`
        }
        testID={`detail.${entry.id}`}
      >
        <AppText
          variant="footnote"
          tone={warn ? "warn" : "muted"}
          numberOfLines={1}
          style={styles.label}
        >
          {label}
        </AppText>
      </RowHead>
      {open ? (
        <View style={styles.detailBody}>
          {entry.guidance ? (
            <AppText variant="footnote" tone="warn">
              {entry.guidance}
            </AppText>
          ) : null}
          <Markdown source={entry.text} settled={!entry.active} variant="footnote" />
        </View>
      ) : null}
    </View>
  );
}

/** One entry of a work log as its row: a tool call, a shell command, a forge write or a note. */
function EntryView({
  entry,
  label = workEntryLabel(entry),
  live = false,
  held = false,
}: {
  readonly entry: ActivityEntry;
  /** The row's label; an entry's own (`workEntryLabel`) unless it stands for its log. */
  readonly label?: string;
  /** The active turn's live row. */
  readonly live?: boolean;
  /** An edit in its grace period after it lands (EditPreviewHolds): its preview stays open. */
  readonly held?: boolean;
}) {
  const category = activityCategory(entry);
  if (isForgeChangeEntry(entry)) return <ForgeChangeEntryRow entry={entry} />;
  const line = activityLine(entry);
  if (entry.kind === "tool")
    return (
      <ToolCallCard
        id={entry.id}
        name={entry.block.name}
        label={label}
        line={line}
        intent={entry.block.intent?.trim() ? line.text : null}
        icon={WORK_ICONS[toolAction(entry)]}
        args={entry.block.arguments}
        result={entry.block.result}
        running={entry.running}
        live={live}
        livePreview={category === "edits"}
        keepPreviewOpen={held}
        kind={CATEGORY_LABEL[category]}
      />
    );
  if (entry.kind === "item") {
    const body = entry.item.body;
    if (body.kind === "bash")
      return (
        <ToolCallCard
          id={entry.id}
          name="bash"
          label={label}
          line={line}
          icon="terminal"
          args={{ command: body.command }}
          result={{ text: body.output, is_error: body.exit_code != null && body.exit_code !== 0 }}
          live={live}
          kind="Shell command"
        />
      );
    if (body.kind === "tool_result")
      return (
        <ToolCallCard
          id={entry.id}
          name={body.tool}
          label={label}
          line={line}
          icon={WORK_ICONS[toolAction(entry)]}
          args={null}
          result={{ text: body.text, is_error: body.is_error, interruption: body.interruption }}
          live={live}
          livePreview={category === "edits"}
          kind={CATEGORY_LABEL[category]}
        />
      );
    return <TimelineItemView item={entry.item} />;
  }
  return <DetailEntry entry={entry} category={category} />;
}

/** Each open list's scroll position (or its end) by group id, per conversation. */
const scrolls = new WeakMap<ConversationState, Map<string, number | "end">>();
/**
 * Each list's measurements by group id, per conversation: its parts' heights,
 * each measured entry's top within its part, and the entries each part held
 * when measured. Kept while the list is unmounted, so a saved offset and a
 * reveal read the same layout the reader left; a part whose entries changed
 * since (the projector replaces a changed entry) loses them.
 */
type Measures = {
  readonly parts: Map<number, number>;
  readonly entries: Map<string, number>;
  readonly members: Map<number, readonly ActivityEntry[]>;
};
const measures = new WeakMap<ConversationState, Map<string, Measures>>();
/** Entries find asked a closed group to open at, by group id, per conversation. */
const pending = new WeakMap<ConversationState, Map<string, string>>();
/** How each open list scrolls to one of its entries, by group id, per conversation. */
const scrollers = new WeakMap<ConversationState, Map<string, (entry: string) => void>>();

function perConversation<V>(
  maps: WeakMap<ConversationState, Map<string, V>>,
  state: ConversationState,
): Map<string, V> {
  let map = maps.get(state);
  if (!map) maps.set(state, (map = new Map()));
  return map;
}

/** The disclosure of the live fallback's Thinking row standing in for `item`. */
const thinkingId = (item: WorkLogItem) => (item.kind === "group" ? item.id : `thinking:${item.id}`);

/**
 * Brings a found entry of a work log into view (desktop's find reveal): the
 * disclosure holding it (a group, or the live Thinking row standing in for
 * the log's latest item) opens, its list scrolled to the entry. A single row
 * needs nothing beyond its row being on screen.
 */
export function revealWorkEntry(
  state: ConversationState,
  row: WorkLogRow,
  entryId: string,
  live: LiveWork | null = null,
): void {
  const item = workLog(row).find((candidate) =>
    candidate.kind === "group"
      ? candidate.parts.some((part) => part.some((entry) => entry.id === entryId))
      : candidate.entry.id === entryId,
  );
  if (!item) return;
  const id =
    live?.fallback === "thinking" && live.liveItemId === item.id
      ? thinkingId(item)
      : item.kind === "group"
        ? item.id
        : null;
  if (id === null) return;
  const scroll = scrollers.get(state)?.get(id);
  if (scroll && state.open.has(id)) return scroll(entryId);
  perConversation(pending, state).set(id, entryId);
  const [open, write] = disclosure(state, id);
  if (open()) return;
  state.onDisclosure(row.id);
  write(true);
}

/** The entry find asked the closed list `id` to open at, taken once. */
function takePending(state: ConversationState, id: string): string | null {
  const requests = perConversation(pending, state);
  const entry = requests.get(id);
  requests.delete(id);
  return entry ?? null;
}

/** A list's measurements, kept by the conversation while it is unmounted. */
function useMeasures(id: string): Measures {
  const state = useConversationState();
  const [kept] = useState(() => {
    const store = perConversation(measures, state);
    let found = store.get(id);
    if (!found)
      store.set(id, (found = { parts: new Map(), entries: new Map(), members: new Map() }));
    return found;
  });
  return kept;
}

/** How long a find reveal may wait for its target's layout before it lapses. */
export const REVEAL_TTL_MS = 2000;
/** How far an offset may sit from where a reveal scrolled and still be that scroll. */
const REVEAL_SLOP = 4;

/**
 * Where a reveal's target is: absent from the list (null), or present at `y`
 * (null until it can be placed), `exact` once its current layout is known.
 */
type RevealTarget = { readonly y: number | null; readonly exact: boolean } | null;

/**
 * Find's reveal inside an open list (desktop's one-shot reveal): the entry it
 * opened at (`initial`), or one find asks it to scroll to while open, is
 * scrolled to at once from what is known (`locate`), then once more when its
 * layout is measured (`settle`, from the list's layout callbacks). It ends:
 * - once its target's current layout is known (exact);
 * - when the target is no longer in the list (not when it is merely unmeasured);
 * - on any scroll it didn't make: a drag (`cancel`), scroll-to-top, or an
 *   offset away from where it scrolled while none of its scrolls is moving
 *   (`onScroll`);
 * - after `REVEAL_TTL_MS`, so it can never pull the reader back later.
 * `note` records the list's own other scrolls (restoring, following its end).
 */
function useEntryReveal(
  id: string,
  list: RefObject<ComponentRef<typeof ScrollView> | null>,
  initial: string | null,
  locate: (entry: string) => RevealTarget,
  onReveal: () => void,
) {
  const state = useConversationState();
  const target = useRef(initial);
  const latest = useRef({ locate, onReveal });
  useEffect(() => {
    latest.current = { locate, onReveal };
  });
  /** The offset the list's last programmatic scroll aims at, and whether it is still moving. */
  const aim = useRef<{ y: number; moving: boolean } | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancel = useCallback(() => {
    target.current = null;
    clearTimeout(expiry.current);
  }, []);
  const start = useCallback(
    (entry: string) => {
      target.current = entry;
      clearTimeout(expiry.current);
      expiry.current = setTimeout(cancel, REVEAL_TTL_MS);
    },
    [cancel],
  );
  const note = useCallback((y: number, animated: boolean) => {
    aim.current = { y, moving: animated };
  }, []);
  const go = useCallback(
    (entry: string, animated: boolean) => {
      const at = latest.current.locate(entry);
      if (!at || at.exact) cancel();
      if (!at || at.y === null) return;
      latest.current.onReveal();
      note(at.y, animated);
      list.current?.scrollTo({ y: at.y, animated });
    },
    [list, cancel, note],
  );
  useEffect(() => {
    if (initial !== null) start(initial);
    return () => clearTimeout(expiry.current);
  }, [initial, start]);
  useEffect(() => {
    const map = perConversation(scrollers, state);
    const scroll = (entry: string) => {
      start(entry);
      go(entry, true);
    };
    map.set(id, scroll);
    return () => {
      if (map.get(id) === scroll) map.delete(id);
    };
  }, [state, id, go, start]);
  const settle = useCallback(() => {
    if (target.current !== null) go(target.current, false);
  }, [go]);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (target.current === null) return;
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const aimed = aim.current;
      if (aimed) {
        // A scroll past the end stops at the end.
        const max = Math.max(0, contentSize.height - layoutMeasurement.height);
        if (Math.abs(contentOffset.y - Math.min(Math.max(aimed.y, 0), max)) <= REVEAL_SLOP) {
          aimed.moving = false;
          return;
        }
        if (aimed.moving) return;
      }
      cancel();
    },
    [cancel],
  );
  return { settle, cancel, note, onScroll };
}

/** A part's height before it is measured: its closed rows. */
const estimate = (part: readonly ActivityEntry[]) => part.length * ROW_HEIGHT;

/** The parts of an open list within `GROUP_LIST_MARGIN` of the viewport at `offset`. */
function nearParts(
  parts: readonly (readonly ActivityEntry[])[],
  heights: ReadonlyMap<number, number>,
  offset: number,
  viewport: number,
): ReadonlySet<number> {
  const near = new Set<number>();
  let top = 0;
  for (let index = 0; index < parts.length; index++) {
    const height = heights.get(index) ?? estimate(parts[index]!);
    if (top + height >= offset - GROUP_LIST_MARGIN && top <= offset + viewport + GROUP_LIST_MARGIN)
      near.add(index);
    top += height;
  }
  return near;
}

/** A 12 px fade from the feed's colour at one scrolled edge of an open list. */
function EdgeFade({ edge }: { readonly edge: "top" | "bottom" }) {
  const { colors } = useTheme();
  const id = `${svgIdPrefix(useId())}fade`;
  return (
    <View
      pointerEvents="none"
      style={[styles.fade, edge === "top" ? styles.fadeTop : styles.fadeBottom]}
    >
      <Svg width="100%" height={EDGE_FADE}>
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <Stop offset={0} stopColor={colors.screen} stopOpacity={edge === "top" ? 1 : 0} />
            <Stop offset={1} stopColor={colors.screen} stopOpacity={edge === "top" ? 0 : 1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height={EDGE_FADE} fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/**
 * An open work group's entries (T3 `ThreadWorkGroupList`): a list at most
 * 256 px tall, with 12 px fades at its scrolled edges, that remembers where
 * the reader left it and keeps to its end while entries arrive there. A long
 * log mounts only the bounded parts (#326) near its viewport; the others hold
 * their measured (or estimated) height. Measurements outlive the list, so a
 * reopened list reads its saved offset against the layout it was saved in.
 */
function GroupList({
  id,
  parts,
  held,
}: {
  readonly id: string;
  readonly parts: readonly (readonly ActivityEntry[])[];
  readonly held: (id: string) => boolean;
}) {
  const state = useConversationState();
  const positions = perConversation(scrolls, state);
  const measured = useMeasures(id);
  const heights = measured.parts;
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  /** Entries laid out since their part last mounted in this list: their tops are current. */
  const [fresh] = useState(() => new Set<string>());
  // A part whose entries changed since it was measured (a result arrived, output
  // streamed) no longer has the height or tops it was measured at.
  for (const [index, members] of measured.members) {
    const part = parts[index];
    if (part && part.length === members.length && part.every((entry, at) => entry === members[at]))
      continue;
    heights.delete(index);
    for (const entry of members) {
      measured.entries.delete(entry.id);
      fresh.delete(entry.id);
    }
    measured.members.delete(index);
  }
  const measure = (index: number, entry: ActivityEntry | null, value: number) => {
    measured.members.set(index, parts[index]!);
    if (entry) {
      measured.entries.set(entry.id, value);
      fresh.add(entry.id);
    } else heights.set(index, value);
  };
  /**
   * An entry's top in the list as rendered: each part above at its measured
   * height or, windowed out, at the height its gap is drawn with; plus the
   * entry's top in its part (else its closed rows'). Exact once the entry was
   * laid out since its part mounted and every part `mounted` above it is
   * measured, whatever offscreen gaps hold, so a reveal completes on the
   * target's own current layout.
   */
  const offsetOf = (entryId: string, mounted: ReadonlySet<number>) => {
    let top = 0;
    let known = true;
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]!;
      const at = part.findIndex((entry) => entry.id === entryId);
      if (at !== -1) {
        const within = measured.entries.get(entryId);
        return within === undefined
          ? { y: top + at * ROW_HEIGHT, exact: false }
          : { y: top + within, exact: known && fresh.has(entryId) };
      }
      if (mounted.has(index)) known &&= heights.has(index);
      top += heights.get(index) ?? estimate(part);
    }
    return null;
  };
  // Where the list opens: at an entry find asked for, else where the reader left it.
  const [initial] = useState(() => takePending(state, id));
  const [saved] = useState(() =>
    initial === null ? positions.get(id) : (offsetOf(initial, new Set())?.y ?? positions.get(id)),
  );
  const metrics = useRef({ offset: 0, viewport: GROUP_LIST_MAX, content: 0, restored: false });
  const atEnd = useRef(saved === undefined || saved === "end");
  const [near, setNear] = useState(() => {
    if (saved === undefined) return nearParts(parts, heights, 0, GROUP_LIST_MAX);
    const total = parts.reduce(
      (sum, part, index) => sum + (heights.get(index) ?? estimate(part)),
      0,
    );
    return nearParts(parts, heights, saved === "end" ? total : saved, GROUP_LIST_MAX);
  });
  const reveal = useEntryReveal(
    id,
    list,
    initial,
    (entry) => offsetOf(entry, near),
    () => {
      atEnd.current = false;
    },
  );
  const [fades, setFades] = useState({ top: false, bottom: false });

  const update = () => {
    const { offset, viewport, content } = metrics.current;
    atEnd.current = content - offset - viewport <= 4;
    positions.set(id, atEnd.current ? "end" : offset);
    const next = nearParts(parts, heights, offset, viewport);
    setNear((previous) =>
      previous.size === next.size && [...previous].every((index) => next.has(index))
        ? previous
        : next,
    );
    const top = offset > 0;
    const bottom = !atEnd.current;
    setFades((previous) =>
      previous.top === top && previous.bottom === bottom ? previous : { top, bottom },
    );
  };
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    metrics.current = {
      ...metrics.current,
      offset: contentOffset.y,
      viewport: layoutMeasurement.height,
      content: contentSize.height,
    };
    reveal.onScroll(event);
    update();
  };
  const onContentSizeChange = (_: number, height: number) => {
    metrics.current.content = height;
    const restore = !metrics.current.restored;
    metrics.current.restored = true;
    // Reopened at the entry find asked for (as now measured) or where the reader
    // left it; a list left at its end follows appended entries.
    const opening = restore && initial !== null ? offsetOf(initial, near)?.y : undefined;
    const start = opening ?? saved;
    if (restore && typeof start === "number") {
      reveal.note(start, false);
      list.current?.scrollTo({ y: start, animated: false });
    } else if (atEnd.current && (!restore || saved === "end")) {
      reveal.note(Number.POSITIVE_INFINITY, false);
      list.current?.scrollToEnd({ animated: false });
    }
    update();
  };
  const onLayout = (event: LayoutChangeEvent) => {
    metrics.current.viewport = event.nativeEvent.layout.height;
    update();
  };

  return (
    <View style={styles.groupList}>
      <ScrollView
        ref={list}
        style={styles.groupScroll}
        nestedScrollEnabled
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        onScrollBeginDrag={reveal.cancel}
        onScrollToTop={reveal.cancel}
        onContentSizeChange={onContentSizeChange}
        onLayout={onLayout}
        accessibilityRole="list"
        testID={`work.${id}.list`}
      >
        {parts.map((part, index) => {
          if (near.has(index))
            return (
              <View
                key={part[0]?.id ?? index}
                onLayout={(event) => {
                  measure(index, null, event.nativeEvent.layout.height);
                  reveal.settle();
                }}
                testID={`work.${id}.part.${index}`}
              >
                {part.map((entry) => (
                  <View
                    key={entry.id}
                    onLayout={(event) => {
                      measure(index, entry, event.nativeEvent.layout.y);
                      reveal.settle();
                    }}
                    testID={`work.${id}.entry.${entry.id}`}
                  >
                    <EntryView entry={entry} held={held(entry.id)} />
                  </View>
                ))}
              </View>
            );
          // Windowed out, its entries' tops are known again only once it mounts and lays out.
          for (const entry of part) fresh.delete(entry.id);
          return (
            <View
              key={part[0]?.id ?? index}
              style={{ height: heights.get(index) ?? estimate(part) }}
              testID={`work.${id}.gap.${index}`}
            />
          );
        })}
      </ScrollView>
      {fades.top ? <EdgeFade edge="top" /> : null}
      {fades.bottom ? <EdgeFade edge="bottom" /> : null}
    </View>
  );
}

/**
 * An open thoughts-only group (T3): the thoughts themselves, at most 384 px
 * tall, scrolled to a thought find reveals once that thought is laid out.
 */
function ThoughtList({
  id,
  parts,
}: {
  readonly id: string;
  readonly parts: readonly (readonly ActivityEntry[])[];
}) {
  const state = useConversationState();
  // Every thought is mounted, so its top is re-measured whenever it moves: this mount's tops are current.
  const [tops] = useState(() => new Map<string, number>());
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const [initial] = useState(() => takePending(state, id));
  const reveal = useEntryReveal(
    id,
    list,
    initial,
    // Present while it is one of the thoughts; placed once it is laid out.
    (entry) => {
      if (!parts.some((part) => part.some((thought) => thought.id === entry))) return null;
      const y = tops.get(entry);
      return y === undefined ? { y: null, exact: false } : { y, exact: true };
    },
    () => undefined,
  );
  return (
    <ScrollView
      ref={list}
      style={styles.thoughts}
      nestedScrollEnabled
      scrollEventThrottle={16}
      onScroll={reveal.onScroll}
      onScrollBeginDrag={reveal.cancel}
      onScrollToTop={reveal.cancel}
      testID={`work.${id}.thoughts`}
    >
      {parts.flat().map((entry) =>
        entry.kind === "detail" ? (
          <View
            key={entry.id}
            onLayout={(event) => {
              tops.set(entry.id, event.nativeEvent.layout.y);
              reveal.settle();
            }}
            testID={`work.${id}.entry.${entry.id}`}
          >
            <Markdown source={entry.text} settled={!entry.active} variant="footnote" />
          </View>
        ) : null,
      )}
    </ScrollView>
  );
}

/**
 * T3's work-toggle header (`TimelineWorkGroupRows`): one summary row, closed
 * by default, with a ✕ when the group's latest tool failed; open, its entries.
 * As the live row it shimmers its present-tense label with the spinner.
 */
function WorkGroup({
  id,
  label,
  icon,
  failed,
  live = false,
  thoughts,
  parts,
  held,
}: {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly failed: boolean;
  readonly live?: boolean;
  /** Thoughts only: open, the thoughts themselves rather than their rows. */
  readonly thoughts: boolean;
  readonly parts: readonly (readonly ActivityEntry[])[];
  readonly held: (id: string) => boolean;
}) {
  const [open, setOpen] = useDisclosure(id);
  return (
    <View>
      <RowHead
        icon={icon}
        status={
          failed
            ? { kind: "failed", label: "A tool call failed" }
            : live
              ? { kind: "running", label: "In progress" }
              : null
        }
        open={open}
        onToggle={() => setOpen(!open)}
        accessibilityLabel={failed ? `${label}, a tool call failed` : label}
        testID={`work.${id}`}
      >
        {live ? (
          <ShimmerText>{label}</ShimmerText>
        ) : (
          <AppText variant="footnote" tone="muted" numberOfLines={1} style={styles.label}>
            {label}
          </AppText>
        )}
      </RowHead>
      {open ? (
        thoughts ? (
          <ThoughtList id={id} parts={parts} />
        ) : (
          <GroupList id={id} parts={parts} held={held} />
        )
      ) : null}
    </View>
  );
}

/**
 * One work log (T3 `MessagesTimeline.logic.ts` work groups, desktop
 * ActivityDrawer.svelte; spec 3.4): a group with one visible tool is a single
 * row with T3's label, anything else one summary header, closed by default
 * (`workLog`). With `live`, it holds the active turn's live row (spec 3.6):
 * the log collapses into one shimmering present-tense row under the latest
 * thought, or, when its latest tool failed, into a Thinking row that opens
 * the failed group. A landed edit keeps its proposed diff open for the grace
 * period (EditPreviewHolds). Expansion lives in the conversation state, so it
 * survives windowing and paging.
 */
export const ActivityDrawer = memo(function ActivityDrawer({
  row,
  live = null,
}: {
  readonly row: WorkLogRow;
  readonly live?: LiveWork | null;
}) {
  const items = workLog(row);
  const [, changed] = useReducer((count: number) => count + 1, 0);
  const [holds] = useState(() => new EditPreviewHolds(changed));
  // Live edits are at the log's end, so only its last bounded part is read (#326).
  const edits = (row.parts.at(-1) ?? []).flatMap((entry) =>
    activityCategory(entry) === "edits"
      ? [{ id: entry.id, running: entry.kind === "tool" && !!entry.running && !entry.block.result }]
      : [],
  );
  // After commit, so a discarded render never starts a grace timer.
  useLayoutEffect(() => holds.observe(edits));
  useEffect(() => () => holds.dispose(), [holds]);
  const held = (id: string) => holds.has(id);
  return (
    <View style={styles.stream} accessibilityLabel="Work log">
      {items.map((item) => {
        const parts = item.kind === "group" ? item.parts : [[item.entry]];
        if (live && live.liveItemId === item.id) {
          const thought = latestThought(parts);
          const fallback = live.fallback === "thinking";
          const groupIcon = item.kind === "group" ? workGroupIcon(item.icon) : null;
          return (
            <View key={item.id} testID={`live.${item.id}`}>
              {live.thought ? <ThoughtLine text={live.thought} entry={thought} /> : null}
              {fallback || item.kind === "group" ? (
                <WorkGroup
                  id={fallback ? thinkingId(item) : item.id}
                  label={live.label}
                  icon={
                    fallback || !groupIcon ? (
                      <ThoughtBrain entry={thought} />
                    ) : (
                      <ActivityIcon name={groupIcon} />
                    )
                  }
                  failed={false}
                  live
                  thoughts={!fallback && item.kind === "group" && item.icon === "thought"}
                  parts={parts}
                  held={held}
                />
              ) : (
                <EntryView entry={item.entry} label={live.label} live held={held(item.entry.id)} />
              )}
            </View>
          );
        }
        if (item.kind === "single")
          return (
            <EntryView
              key={item.id}
              entry={item.entry}
              label={item.label}
              held={held(item.entry.id)}
            />
          );
        const groupIcon = workGroupIcon(item.icon);
        return (
          <WorkGroup
            key={item.id}
            id={item.id}
            label={item.summary}
            icon={
              groupIcon ? (
                <ActivityIcon name={groupIcon} />
              ) : (
                <ThoughtBrain entry={latestThought(item.parts)} />
              )
            }
            failed={item.failed}
            thoughts={item.icon === "thought"}
            parts={item.parts}
            held={held}
          />
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  stream: { minWidth: 0 },
  label: { flex: 1, minWidth: 0 },
  detailBody: {
    paddingLeft: LABEL_INSET,
    paddingRight: SPACE.sm,
    paddingBottom: SPACE.xs,
    gap: SPACE.xs,
  },
  groupList: { paddingLeft: LABEL_INSET - 2 },
  groupScroll: { maxHeight: GROUP_LIST_MAX },
  fade: { position: "absolute", left: LABEL_INSET - 2, right: 0, height: EDGE_FADE },
  fadeTop: { top: 0 },
  fadeBottom: { bottom: 0 },
  thoughts: { maxHeight: THOUGHTS_MAX, marginLeft: LABEL_INSET, paddingBottom: SPACE.xs },
});
