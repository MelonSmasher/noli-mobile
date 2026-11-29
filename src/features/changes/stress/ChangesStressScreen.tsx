import type { FileChange, FileDiff } from "@melonsmasher/noli-contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useRoute } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { FileHeader, HunkRow, LineRow, NoticeRow, type LineSelection } from "../DiffRows";
import { diffVersion, Store, type DiffEntry } from "../feed";
import { FRAME_CLOCK, landOnKey, type JumpList } from "../jump";
import { LIST_TUNING, listModel, type ListItem } from "../list";
import { diffDigest, diffLineCount, RENDER_CAP, utf8Length } from "../model";

/*
 * A device perf and behaviour harness for the Changes list:
 * eight files shaped like the workspace that showed the bug (several
 * generated files of ~460 long, wrapping lines, then a small one last), in
 * the real rows and list tuning. "Jump" runs the screen's own jump to a file
 * and logs LegendList's state on every pass, to the screen and to the console.
 * Development and preview builds only (./routes).
 */

const WORDS =
  "the quick brown fox jumps over the lazy dog while the compiler emits generated code".split(" ");

function bigDiff(path: string, lines: number, seed: number): string {
  const body = Array.from({ length: lines }, (_, at) => {
    const length = 20 + ((at * 37 + seed) % 140);
    let text = "";
    for (let word = at + seed; text.length < length; word++)
      text += `${WORDS[word % WORDS.length]} `;
    return `+${text.trimEnd()}`;
  });
  return `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines} @@\n${body.join("\n")}\n`;
}

const SHAPE: readonly [string, number][] = [
  [".svelte-kit/ambient.d.ts", 460],
  [".svelte-kit/generated/client/app.js", 30],
  [".svelte-kit/generated/client/matchers.js", 4],
  [".svelte-kit/generated/client/nodes/0.js", 3],
  [".svelte-kit/generated/root.svelte", 70],
  [".svelte-kit/generated/server/internal.js", 40],
  [".svelte-kit/non-ambient.d.ts", 40],
  [".svelte-kit/tsconfig.json", 50],
];

function fixture(): { files: FileChange[]; diffs: Map<string, DiffEntry> } {
  const workspace = { thread_id: "stress", changes: [], checked_ms: 1, content_id: "stress" };
  const version = diffVersion(workspace);
  const files: FileChange[] = [];
  const diffs = new Map<string, DiffEntry>();
  SHAPE.forEach(([path, lines], seed) => {
    const text = bigDiff(path, lines, seed * 7);
    const diff: FileDiff = { path, diff: text, binary: false };
    const bytes = utf8Length(text);
    const count = diffLineCount(text);
    files.push({ path, kind: "untracked", additions: lines, deletions: 0 });
    diffs.set(path, {
      state: "loaded",
      version,
      diff,
      digest: diffDigest(text),
      overCap:
        bytes > RENDER_CAP.bytes || count > RENDER_CAP.lines ? { bytes, lines: count } : null,
    });
  });
  return { files, diffs };
}

/** How long a diff takes to "arrive" after it's requested, like a remote read over the mesh. */
const LOAD_MS = 900;
/** A deep-linked jump starts this long after the screen mounts, as a person opens Files and taps. */
const AUTO_JUMP_DELAY_MS = 400;
/** Loaded up front, as the screen prefetches its first files. */
const PREFETCH = 3;

export function ChangesStressScreen() {
  const { colors } = useTheme();
  const { files, diffs: all } = useMemo(() => fixture(), []);
  // Like the feed: the first files are loaded, the rest load once they're asked for.
  const [diffs, setDiffs] = useState<ReadonlyMap<string, DiffEntry>>(
    () => new Map([...all].slice(0, PREFETCH)),
  );
  const request = useCallback(
    (path: string) =>
      setTimeout(
        () =>
          setDiffs((current) =>
            current.has(path) ? current : new Map([...current, [path, all.get(path)!]]),
          ),
        LOAD_MS,
      ),
    [all],
  );
  const model = useMemo(
    () => listModel({ files, diffs, viewed: {}, expanded: {} }),
    [files, diffs],
  );
  const anchor = useRef<string | null>(null);
  // What's loaded now, for the jump's loop (it runs across renders).
  const loaded = useRef(diffs);
  useEffect(() => {
    loaded.current = diffs;
  }, [diffs]);
  const maintainPosition = useMemo(
    () => ({
      data: true,
      size: true,
      shouldRestorePosition: (item: ListItem) => item.key === anchor.current,
    }),
    [],
  );

  const selection = useMemo(() => new Store<LineSelection | null>(null), []);
  const list = useRef<LegendListRef>(null);
  /** Height of the list header, as on the real screen where the overview sits above the rows. */
  const headerHeight = useRef(0);
  const [log, setLog] = useState<string[]>([]);
  const note = useCallback((line: string) => {
    // The device log (Metro / os_log) carries the trace too; warn is the allowed channel.
    console.warn(`[changes-stress] ${line}`);
    setLog((current) => [...current.slice(-30), line]);
  }, []);

  const jump = useCallback(
    async (path: string) => {
      const handle = list.current;
      const index = model.headerIndex.get(path);
      note(`tap ${path}: handle=${handle ? "set" : "null"} index=${String(index)}`);
      request(path);
      if (!handle || index === undefined) return;
      const describe = () => {
        const state = handle.getState();
        const now = state.indexByKey(`f:${path}`) ?? -1;
        return `scroll=${Math.round(state.scroll)} start=${state.start} end=${state.end} atEnd=${state.isAtEnd} index=${now} target@${Math.round(state.positionAtIndex(now))} content=${Math.round(state.contentLength)}`;
      };
      note(`jump ${path} index=${index} items=${model.items.length} | ${describe()}`);
      // The screen's jump, with every call it makes logged.
      const logged: JumpList = {
        scrollToIndex: async (params) => {
          note(`  scrollToIndex(${params.index}) before | ${describe()}`);
          await handle.scrollToIndex(params);
          note(`  scrollToIndex resolved | ${describe()}`);
        },
        getState: () => handle.getState(),
        startOffset: () => headerHeight.current,
      };
      const started = Date.now();
      // As the screen: only the target and its neighbours load; the target is anchored.
      const at = SHAPE.findIndex(([name]) => name === path);
      const neighbours = SHAPE.slice(Math.max(0, at - 1), at + 2).map(([name]) => name);
      for (const name of neighbours) request(name);
      anchor.current = `f:${path}`;
      const outcome = await landOnKey(
        logged,
        `f:${path}`,
        FRAME_CLOCK,
        () => true,
        () => neighbours.some((name) => !loaded.current.has(name)),
      );
      note(
        `${outcome} in ${Date.now() - started} ms, header=${Math.round(headerHeight.current)} | ${describe()}`,
      );
    },
    [model, note, request],
  );

  const onViewable = useCallback(
    ({ viewableItems }: { viewableItems: { item: ListItem }[] }) => {
      for (const token of viewableItems)
        if (token.item?.type === "notice") request(token.item.path);
    },
    [request],
  );

  // A fresh open that jumps straight away (`settings/ChangesStress?jump=last`), as
  // when the Files sheet is used before the other diffs have loaded.
  const params = useRoute().params as { jump?: string } | undefined;
  const autoJump =
    params?.jump === "last" ? SHAPE.at(-1)![0] : params?.jump === "middle" ? SHAPE[3]![0] : null;
  const jumped = useRef(false);
  useEffect(() => {
    if (!autoJump || jumped.current || !list.current) return;
    jumped.current = true;
    const timer = setTimeout(() => void jump(autoJump), AUTO_JUMP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [autoJump, jump]);

  const renderItem = useCallback(
    ({ item }: { item: ListItem }) => {
      switch (item.type) {
        case "file":
          return (
            <FileHeader
              file={item.file}
              expanded={item.expanded}
              viewed={item.viewed}
              onToggle={() => undefined}
              onViewed={() => undefined}
            />
          );
        case "hunk":
          return (
            <HunkRow
              path={item.path}
              row={item.row}
              index={item.index}
              onInsert={() => undefined}
              canInsert
            />
          );
        case "line":
          return (
            <LineRow
              path={item.path}
              row={item.row}
              index={item.index}
              digits={item.digits}
              plan={item.plan}
              selection={selection}
              onTap={() => undefined}
            />
          );
        case "notice":
          return <NoticeRow path={item.path} title={item.title} detail={item.detail} />;
      }
    },
    [selection],
  );

  return (
    <View
      collapsable={false}
      style={[styles.screen, { backgroundColor: colors.screen }]}
      testID="changesStress.screen"
    >
      <View style={styles.bar}>
        <Button
          label="Jump to last"
          onPress={() => void jump(SHAPE.at(-1)![0])}
          testID="changesStress.last"
        />
        <Button
          label="Jump to middle"
          tone="neutral"
          onPress={() => void jump(SHAPE[3]![0])}
          testID="changesStress.middle"
        />
        <Button
          label="Clear log"
          tone="neutral"
          onPress={() => setLog([])}
          testID="changesStress.clear"
        />
      </View>
      {/* A plain View: a ScrollView in a form sheet gets the whole sheet's frame (RNScreens). */}
      <View style={[styles.log, { borderColor: colors.border }]} testID="changesStress.log">
        <AppText variant="micro" mono testID="changesStress.logText">
          {log.slice(-12).join("\n")}
        </AppText>
      </View>
      <LegendList
        ref={list}
        data={model.items}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.type}
        renderItem={renderItem}
        {...LIST_TUNING}
        stickyHeaderIndices={[...model.sticky]}
        maintainVisibleContentPosition={maintainPosition}
        onScrollBeginDrag={() => {
          anchor.current = null;
        }}
        onViewableItemsChanged={onViewable}
        // A header like the real overview (totals, actions, linked reviews), measured as it lays out.
        ListHeaderComponent={
          <View
            onLayout={(event) => {
              headerHeight.current = event.nativeEvent.layout.height;
            }}
            style={[styles.header, { backgroundColor: colors.card }]}
            testID="changesStress.header"
          >
            <AppText variant="footnote" tone="muted">
              8 files · overview stand-in
            </AppText>
          </View>
        }
        testID="changesStress.list"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs, padding: SPACE.sm },
  header: { height: 320, padding: SPACE.md, justifyContent: "flex-end" },
  log: { maxHeight: 160, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: SPACE.sm },
});
