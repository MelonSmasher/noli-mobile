import type { LegendListRef, ViewToken } from "@legendapp/list/react-native";
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import { answerText, findMatches, type FindMatch } from "@melonsmasher/noli-presentation/timeline";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";

import { NoliIcon } from "../../brand";
import { useJumpToLatestShortcut } from "../../navigation/shortcuts";
import { useWindowLayout } from "../../ui/layout";
import { ViewabilityStore, ViewableRow } from "../../brand/clock/visibility";
import { AppText } from "../../ui/AppText";
import { playHaptic, StreamingHaptics } from "../../ui/haptics";
import { Icon } from "../../ui/Icon";
import { SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { SearchField } from "../../ui/SearchField";
import { useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import {
  ConversationEnvironmentProvider,
  type ConversationEnvironment,
} from "./conversation-context";
import { resolveLiveFollow, type LiveFollowEvent } from "./feed/live-follow";
import {
  entryType,
  FOLD_HEIGHT,
  WORKING_HEIGHT,
  seedItemSize,
  type ConversationInput,
  type FeedEntry,
} from "./feed/projector";
import { useTapDismissesKeyboard, type TapDismissesKeyboard } from "./feed/keyboard-dismiss";
import { KeyboardDragArea, TIMELINE_KEYBOARD, type KeyboardDrag } from "./feed/keyboard-drag";
import { useThrottledDrafts } from "./feed/throttle";
import { useConversationFeed } from "./feed/useConversationFeed";
import { LinkActionsContext, type LinkActions } from "./markdown/Markdown";
import { revealWorkEntry } from "./rows/ActivityDrawer";
import { FeedRow } from "./rows/FeedRow";
import { ConversationStateProvider, createConversationState } from "./state/timeline-state";

export interface HistoryControls {
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  readonly loadEarlier: () => Promise<void>;
}

export interface ConversationFeedProps {
  readonly input: ConversationInput;
  readonly environment: ConversationEnvironment;
  readonly history: HistoryControls;
  /** Shown instead of rows while the conversation has none. */
  readonly empty?: ReactNode;
  /** Space the docked composer covers at the bottom (the composer reports it). */
  readonly bottomInset?: number;
  /**
   * Space a transparent header covers at the top (useGlassHeaderOverlap): the
   * find bar and the preparing line sit below it. The list insets itself.
   */
  readonly topInset?: number;
  /**
   * Space below the list that the keyboard covers without lifting the feed:
   * the in-flow composer rides the keyboard less its bottom safe area, so the
   * feed lifts by `keyboardHeight - keyboardOffset` (KeyboardChatScrollView `offset`).
   */
  readonly keyboardOffset?: number;
  readonly links?: LinkActions;
  readonly onListLoad?: (elapsedMs: number) => void;
  /**
   * The composer docked below the feed: a drag down the timeline takes the
   * keyboard with the finger once it reaches it (see feed/keyboard-drag.tsx).
   */
  readonly keyboardDrag?: KeyboardDrag;
  /**
   * Whether the find bar shows. The screen's header opens it;
   * the bar's own close button calls `onCloseFind`.
   */
  readonly findOpen?: boolean;
  readonly onCloseFind?: () => void;
  /** The hardware-keyboard "jump to latest" shortcut reaches this feed (it's in front). */
  readonly jumpShortcut?: boolean;
}

/** T3 `ThreadFeed.tsx`: horizontal feed padding on a phone. */
const GUTTER = 16;
/** How long after a drag ends native momentum may still announce itself (T3: 160 ms). */
const MOMENTUM_GRACE_MS = 160;
const VIEWABILITY = { itemVisiblePercentThreshold: 0 };
const BUTTON = 36;

/**
 * The conversation timeline: a virtualized, non-inverted LegendList that
 * opens at the end and follows the live end only while the reader is there
 * (T3 thread-feed live-follow state machine): a drag stops following before
 * its first scroll event, reaching the end re-arms it, and jump-to-latest
 * re-pins. Opening or closing a disclosure suspends end-following and keeps
 * the toggled row anchored until layout settles over two frames; loading
 * earlier history keeps the visible row in place. Away from the end, a
 * jump-to-latest button rides above the composer and the keyboard (T3
 * `FloatingWorkingControl`'s scroll-to-end).
 */
export function ConversationFeed({
  input,
  environment,
  history,
  empty,
  bottomInset = 0,
  topInset = 0,
  keyboardOffset = 0,
  links,
  onListLoad,
  keyboardDrag,
  findOpen = false,
  onCloseFind,
  jumpShortcut = false,
}: ConversationFeedProps) {
  const { colors } = useTheme();
  const { width } = useWindowLayout();
  const listRef = useRef<LegendListRef>(null);
  // One presentation state per conversation; a new conversation starts closed.
  const [scoped, setScoped] = useState(() => ({
    key: input.key,
    state: createConversationState(),
  }));
  let state = scoped.state;
  if (scoped.key !== input.key) {
    state = createConversationState();
    setScoped({ key: input.key, state });
  }
  // A streaming answer reaches the rows at most every DRAFT_COMMIT_MS (see throttle.ts).
  const drafts = useThrottledDrafts(input.drafts);
  const feedInput = useMemo(() => ({ ...input, drafts }), [input, drafts]);
  const feed = useConversationFeed(feedInput);
  const [viewability] = useState(() => new ViewabilityStore());

  // Live follow (T3 resolveThreadFeedLiveFollow).
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  const userScroll = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const transition = useCallback((event: LiveFollowEvent) => {
    const next = resolveLiveFollow(followRef.current, event);
    if (next === followRef.current) return;
    followRef.current = next;
    setFollow(next);
  }, []);
  const isAtEnd = useCallback(() => listRef.current?.getState().isAtEnd ?? false, []);

  // A different conversation always opens at its end.
  useLayoutEffect(() => {
    userScroll.current = false;
    transition({ type: "reset" });
  }, [input.key, transition]);

  // Disclosure anchoring (T3 suspendEndScrollMaintenanceForDisclosure / scrollAnchor).
  const [settling, setSettling] = useState(false);
  const anchor = useRef<string | null>(null);
  const frames = useRef<[number, number]>([0, 0]);
  const settle = useCallback(() => {
    cancelAnimationFrame(frames.current[0]);
    cancelAnimationFrame(frames.current[1]);
    frames.current[0] = requestAnimationFrame(() => {
      frames.current[1] = requestAnimationFrame(() => {
        transition({
          type: "disclosure-settled",
          isAtEnd: isAtEnd(),
          userScrollSessionActive: userScroll.current,
        });
        anchor.current = null;
        setSettling(false);
      });
    });
  }, [transition, isAtEnd]);
  state.onDisclosure = (rowId) => {
    anchor.current = rowId;
    setSettling(true);
  };
  useLayoutEffect(() => {
    if (anchor.current !== null || settling) settle();
  });
  useEffect(
    () => () => {
      cancelAnimationFrame(frames.current[0]);
      cancelAnimationFrame(frames.current[1]);
      clearTimeout(settleTimer.current);
    },
    [],
  );

  // Streaming ticks (T3 useStreamingHaptics).
  const [haptics] = useState(() => new StreamingHaptics());
  const streaming = input.drafts.findLast((draft) => !draft.ended && draft.role === "assistant");
  const streamingLength = streaming?.blocks.reduce((sum, block) => sum + block.text.length, 0) ?? 0;
  useEffect(() => {
    if (
      haptics.observe(
        input.key,
        streaming ? { id: streaming.messageId, textLength: streamingLength } : null,
        Date.now(),
      )
    )
      playHaptic("streamingTick");
  }, [haptics, input.key, streaming, streamingLength]);

  // Find.
  const preparing = feed.preparing && input.items.length > 0;
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const matches = useMemo(
    () => (findOpen ? findMatches(feed.rows, query) : []),
    [findOpen, feed.rows, query],
  );

  const reveal = (match: FindMatch) => {
    const rowId = match.id;
    transition({ type: "user-scroll-begin" });
    // Every fold holding the match opens, its anchor included: a closed fold shows only
    // its header in the anchor's place, so the anchor row has no index until it opens
    // (desktop ThreadView `unfoldFor`). A failed tool can be that anchor.
    const folds = [...feed.turns.folds.values()].filter((fold) => fold.rows.has(rowId));
    feed.unfold(folds.map((fold) => fold.id));
    // An entry inside a work group (or behind the live Thinking row) opens it at that entry.
    const row = match.entry ? feed.rows.find((candidate) => candidate.id === rowId) : undefined;
    if (match.entry && row?.kind === "worklog") {
      const shown = feed.entries.find((entry) => entry.id === rowId);
      revealWorkEntry(state, row, match.entry, shown?.kind === "row" ? shown.live : null);
    }
    // After the unfold commits, the row has an index to scroll to.
    requestAnimationFrame(() => {
      const index = listRef.current?.getState().indexByKey(rowId);
      if (index !== undefined)
        void listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0 });
    });
  };
  // A fold's `+a −d ›` shows its turn's changed files: the card that ends the
  // turn's answer row, brought to the bottom of the screen (the answer stays outside the fold).
  const openFiles = useCallback(
    (rowId: string) => {
      transition({ type: "user-scroll-begin" });
      const index = listRef.current?.getState().indexByKey(rowId);
      if (index !== undefined)
        void listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 1 });
    },
    [transition],
  );
  const showMatch = (step: number) => {
    if (!matches.length) return;
    const next =
      (Math.min(matchIndex, matches.length - 1) + step + matches.length) % matches.length;
    setMatchIndex(next);
    reveal(matches[next]!);
  };

  const jumpToLatest = () => {
    userScroll.current = false;
    transition({ type: "reset" });
    void listRef.current?.scrollToEnd({ animated: true });
  };
  useJumpToLatestShortcut(jumpShortcut, jumpToLatest);
  const loadEarlier = useCallback(() => {
    // Keep the row being read in place while earlier rows are added above it.
    transition({ type: "user-scroll-begin" });
    void history.loadEarlier();
  }, [transition, history]);

  // Seeded once per conversation from the rows it opens on; rows report real heights after.
  const [seed, setSeed] = useState<{ key: string; size: number } | null>(null);
  if (feed.entries.length > 0 && seed?.key !== input.key)
    setSeed({ key: input.key, size: seedItemSize(feed.entries, width - GUTTER * 2) });
  const estimate = seed?.key === input.key ? seed.size : seedItemSize([], width);
  const files = feed.turns.files;
  // Each finished turn's final answer carries Copy and its time (T3's terminal
  // assistant message): `TurnPresentation.terminal`. The projector updates that
  // set in place, so a copy is kept, the same set while its members are
  // unchanged, so streaming leaves rows alone.
  const derivedTerminal = feed.turns.terminal;
  const [terminal, setTerminal] = useState<ReadonlySet<string>>(() => new Set(derivedTerminal));
  if (
    terminal.size !== derivedTerminal.size ||
    [...derivedTerminal].some((id) => !terminal.has(id))
  )
    setTerminal(new Set(derivedTerminal));
  state.replyText = (rowId) => {
    if (!terminal.has(rowId)) return null;
    const row = feed.rows.find((candidate) => candidate.id === rowId);
    const item =
      row?.kind === "message" ? input.items.find((source) => source.id === row.item.id) : undefined;
    return item ? answerText(item) : null;
  };
  const toggleFold = feed.toggleFold;
  const onToggleFold = useCallback(
    (foldId: string) => {
      state.onDisclosure(`fold:${foldId}`);
      toggleFold(foldId);
    },
    [state, toggleFold],
  );
  // Everything the list receives is stable while an answer streams, so only
  // its changed rows re-render (the list itself is memoized on these props).
  const maintainScrollAtEnd = useMemo(
    () =>
      settling || !follow
        ? (false as const)
        : { animated: false, on: { dataChange: true, itemLayout: true, layout: true } },
    [settling, follow],
  );
  const maintainVisibleContentPosition = useMemo(
    () =>
      follow && !settling
        ? (false as const)
        : {
            data: true,
            size: true,
            shouldRestorePosition: (entry: FeedEntry) =>
              anchor.current === null || entry.id === anchor.current,
          },
    [follow, settling],
  );
  // Shared by the list and the empty timeline, so a tap on either puts the keyboard away.
  const dismissOnTap = useTapDismissesKeyboard();
  const handlers = useMemo<ListHandlers>(
    () => ({
      onItemSizeChanged: () => {
        if (anchor.current !== null) settle();
      },
      onScroll: () =>
        transition({
          type: "scroll",
          isAtEnd: isAtEnd(),
          userScrollSessionActive: userScroll.current,
        }),
      onScrollBeginDrag: () => {
        clearTimeout(settleTimer.current);
        userScroll.current = true;
        transition({ type: "user-scroll-begin" });
      },
      onScrollEndDrag: () => {
        clearTimeout(settleTimer.current);
        const releaseAtEnd = isAtEnd();
        settleTimer.current = setTimeout(() => {
          const active = userScroll.current;
          userScroll.current = false;
          transition({
            type: "user-scroll-end",
            isAtEnd: releaseAtEnd,
            userScrollSessionActive: active,
          });
        }, MOMENTUM_GRACE_MS);
      },
      onMomentumScrollBegin: () => {
        dismissOnTap.momentumBegan();
        if (userScroll.current) clearTimeout(settleTimer.current);
      },
      onMomentumScrollEnd: () => {
        dismissOnTap.momentumEnded();
        const active = userScroll.current;
        userScroll.current = false;
        transition({
          type: "user-scroll-end",
          isAtEnd: isAtEnd(),
          userScrollSessionActive: active,
        });
      },
      onViewableItemsChanged: ({ viewableItems }: { viewableItems: ViewToken<FeedEntry>[] }) =>
        viewability.update(viewableItems.map((token) => token.key)),
    }),
    [settle, transition, isAtEnd, viewability, dismissOnTap],
  );
  const renderItem = useCallback(
    ({ item }: { item: FeedEntry }) => (
      <ViewableRow store={viewability} rowKey={item.id}>
        <FeedRow
          entry={item}
          files={item.kind === "row" ? files.get(item.id) : undefined}
          terminal={item.kind === "row" && terminal.has(item.id)}
          onToggleFold={onToggleFold}
          onOpenFiles={openFiles}
        />
      </ViewableRow>
    ),
    [viewability, files, terminal, onToggleFold, openFiles],
  );
  const { hasEarlier, loadingEarlier } = history;
  const header = useMemo(
    () =>
      hasEarlier ? (
        // T3's load-earlier control: a centred text button between hairlines.
        <Touchable
          accessibilityRole="button"
          accessibilityState={{ busy: loadingEarlier, disabled: loadingEarlier }}
          disabled={loadingEarlier}
          onPress={loadEarlier}
          style={styles.earlier}
          testID="conversation.load-earlier"
        >
          <View style={[styles.hairline, { backgroundColor: colors.border }]} />
          <AppText variant="caption" tone="muted">
            {loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
          </AppText>
          <View style={[styles.hairline, { backgroundColor: colors.border }]} />
        </Touchable>
      ) : null,
    [hasEarlier, loadingEarlier, loadEarlier, colors.border],
  );
  return (
    <ConversationEnvironmentProvider value={environment}>
      <ConversationStateProvider state={state}>
        <LinkActionsContext value={links ?? NO_LINKS}>
          <View style={styles.feed} testID="conversation.feed">
            {findOpen || preparing ? (
              // Laid out above the list, so a transparent header would cover it.
              <View style={{ paddingTop: topInset }} testID="conversation.top">
                {findOpen ? (
                  <View
                    style={[styles.find, { borderBottomColor: colors.separator }]}
                    testID="conversation.find.bar"
                  >
                    <View style={styles.flex}>
                      <SearchField
                        value={query}
                        onChangeText={(text) => {
                          setQuery(text);
                          setMatchIndex(0);
                        }}
                        placeholder="Find in conversation"
                        accessibilityLabel="Find in conversation"
                        testID="conversation.find.field"
                      />
                    </View>
                    <AppText
                      variant="caption"
                      tone="muted"
                      accessibilityLiveRegion="polite"
                      testID="conversation.find.count"
                    >
                      {query.trim()
                        ? matches.length
                          ? `${Math.min(matchIndex, matches.length - 1) + 1} of ${matches.length}`
                          : "No matches"
                        : ""}
                    </AppText>
                    <FloatingButton
                      label="Previous match"
                      onPress={() => showMatch(-1)}
                      disabled={!matches.length}
                    >
                      <View style={styles.up}>
                        <NoliIcon name="chevron" size={14} color={colors.text} />
                      </View>
                    </FloatingButton>
                    <FloatingButton
                      label="Next match"
                      onPress={() => showMatch(1)}
                      disabled={!matches.length}
                    >
                      <NoliIcon name="chevron" size={14} color={colors.text} />
                    </FloatingButton>
                    <FloatingButton
                      label="Close find"
                      onPress={() => {
                        setQuery("");
                        onCloseFind?.();
                      }}
                    >
                      <Icon name="close" color={colors.text} size={16} />
                    </FloatingButton>
                  </View>
                ) : null}
                {preparing ? (
                  <AppText
                    variant="footnote"
                    tone="muted"
                    accessibilityRole="text"
                    accessibilityLiveRegion="polite"
                    style={styles.status}
                  >
                    Preparing conversation history…
                  </AppText>
                ) : null}
              </View>
            ) : null}
            {/* One gesture area for the empty timeline and the list alike: it stays
                mounted when the first row arrives, so the keyboard's composer
                extension (iOS) is registered before that first send. */}
            <KeyboardDragArea drag={keyboardDrag}>
              {!feed.preparing && feed.entries.length === 0 ? (
                <View
                  style={styles.empty}
                  onTouchStart={dismissOnTap.onTouchStart}
                  onTouchEnd={dismissOnTap.onTouchEnd}
                  testID="conversation.empty"
                >
                  {empty}
                </View>
              ) : (
                <FeedList
                  listRef={listRef}
                  listKey={input.key}
                  entries={feed.entries}
                  estimate={estimate}
                  bottomInset={bottomInset}
                  keyboardOffset={keyboardOffset}
                  maintainScrollAtEnd={maintainScrollAtEnd}
                  maintainVisibleContentPosition={maintainVisibleContentPosition}
                  handlers={handlers}
                  renderItem={renderItem}
                  header={header}
                  onListLoad={onListLoad}
                  dismissOnTap={dismissOnTap}
                />
              )}
            </KeyboardDragArea>
            {!follow ? (
              // Rides the keyboard as the composer does, so neither covers it.
              <KeyboardStickyView
                offset={{ closed: 0, opened: keyboardOffset }}
                style={[styles.floating, { bottom: bottomInset + SPACE.sm }]}
                pointerEvents="box-none"
                testID="conversation.jump-latest.dock"
              >
                <FloatingButton
                  label="Jump to latest"
                  onPress={jumpToLatest}
                  testID="conversation.jump-latest"
                  prominent
                >
                  <View style={styles.up}>
                    <NoliIcon name="up" size={16} color={colors.onAccent} />
                  </View>
                </FloatingButton>
              </KeyboardStickyView>
            ) : null}
          </View>
        </LinkActionsContext>
      </ConversationStateProvider>
    </ConversationEnvironmentProvider>
  );
}

const NO_LINKS: LinkActions = {};

interface ListHandlers {
  readonly onItemSizeChanged: () => void;
  readonly onScroll: () => void;
  readonly onScrollBeginDrag: () => void;
  readonly onScrollEndDrag: () => void;
  readonly onMomentumScrollBegin: () => void;
  readonly onMomentumScrollEnd: () => void;
  readonly onViewableItemsChanged: (info: { viewableItems: ViewToken<FeedEntry>[] }) => void;
}

const keyOf = (entry: FeedEntry) => entry.id;
const fixedSize = (entry: FeedEntry) =>
  entry.kind === "fold" ? FOLD_HEIGHT : entry.kind === "working" ? WORKING_HEIGHT : undefined;

/**
 * The virtualized list. Memoized: the feed re-renders on every live change,
 * but unless its rows, end-following or anchoring changed, the list (and its
 * native scroll view) are left alone.
 */
const FeedList = memo(function FeedList({
  listRef,
  listKey,
  entries,
  estimate,
  bottomInset,
  keyboardOffset,
  maintainScrollAtEnd,
  maintainVisibleContentPosition,
  handlers,
  renderItem,
  header,
  onListLoad,
  dismissOnTap,
}: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly listKey: string;
  readonly entries: readonly FeedEntry[];
  readonly estimate: number;
  readonly bottomInset: number;
  readonly keyboardOffset: number;
  readonly maintainScrollAtEnd:
    | false
    | { animated: boolean; on: { dataChange: boolean; itemLayout: boolean; layout: boolean } };
  readonly maintainVisibleContentPosition:
    false | { data: boolean; size: boolean; shouldRestorePosition: (entry: FeedEntry) => boolean };
  readonly handlers: ListHandlers;
  readonly renderItem: (info: { item: FeedEntry }) => ReactNode;
  readonly header: ReactElement | null;
  readonly onListLoad: ((elapsedMs: number) => void) | undefined;
  readonly dismissOnTap: TapDismissesKeyboard;
}) {
  const inset = useMemo(() => ({ bottom: bottomInset }), [bottomInset]);
  const onLoad = useMemo(
    () =>
      onListLoad
        ? ({ elapsedTimeInMs }: { elapsedTimeInMs: number }) => onListLoad(elapsedTimeInMs)
        : undefined,
    [onListLoad],
  );
  return (
    <KeyboardAwareLegendList<FeedEntry>
      ref={listRef}
      key={listKey}
      style={styles.flex}
      data={entries}
      keyExtractor={keyOf}
      getItemType={entryType}
      getFixedItemSize={fixedSize}
      estimatedItemSize={estimate}
      drawDistance={500}
      recycleItems={false}
      initialScrollAtEnd
      alignItemsAtEnd
      maintainScrollAtEnd={maintainScrollAtEnd}
      maintainVisibleContentPosition={maintainVisibleContentPosition}
      onItemSizeChanged={handlers.onItemSizeChanged}
      // The header is transparent (Liquid Glass on iOS 26+); UIKit insets the feed under it.
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="always"
      // A drag takes the keyboard down with the finger (feed/keyboard-drag.tsx).
      keyboardDismissMode={TIMELINE_KEYBOARD.dismissMode}
      // A tap on the timeline puts it away too, without taking the tap from rows.
      onTouchStart={dismissOnTap.onTouchStart}
      onTouchEnd={dismissOnTap.onTouchEnd}
      keyboardLiftBehavior="whenAtEnd"
      keyboardOffset={keyboardOffset}
      contentInset={inset}
      scrollEventThrottle={16}
      onScroll={handlers.onScroll}
      onScrollBeginDrag={handlers.onScrollBeginDrag}
      onScrollEndDrag={handlers.onScrollEndDrag}
      onMomentumScrollBegin={handlers.onMomentumScrollBegin}
      onMomentumScrollEnd={handlers.onMomentumScrollEnd}
      viewabilityConfig={VIEWABILITY}
      onViewableItemsChanged={handlers.onViewableItemsChanged}
      renderItem={renderItem}
      ListHeaderComponent={header}
      contentContainerStyle={styles.content}
      testID="conversation.list"
      {...(onLoad ? { onLoad } : {})}
    />
  );
});

function FloatingButton({
  label,
  onPress,
  disabled = false,
  prominent = false,
  children,
  testID,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly prominent?: boolean;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        {
          backgroundColor: prominent ? colors.accent : colors.groupedSection,
          borderColor: colors.border,
        },
        disabled && styles.disabled,
      ]}
      testID={testID}
    >
      {children}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  feed: { flex: 1 },
  flex: { flex: 1 },
  content: { paddingHorizontal: GUTTER, paddingTop: SPACE.sm, paddingBottom: SPACE.md },
  empty: { flex: 1, justifyContent: "center", padding: SPACE.xl },
  status: { textAlign: "center", padding: SPACE.sm },
  earlier: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.sm,
    minHeight: TOUCH_TARGET,
    marginBottom: SPACE.sm,
  },
  hairline: { flex: 1, height: StyleSheet.hairlineWidth },
  floating: { position: "absolute", right: SPACE.md, gap: SPACE.xs, alignItems: "center" },
  button: {
    width: BUTTON,
    height: BUTTON,
    borderRadius: BUTTON / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  disabled: { opacity: 0.4 },
  up: { transform: [{ rotate: "180deg" }] },
  find: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
