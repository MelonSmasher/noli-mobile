import type { Project, TimelineItem } from "@melonsmasher/noli-contracts";
import type { ContextReference } from "@melonsmasher/noli-presentation/composer";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useMemo, useState, type ReactNode } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { useAppData, useInbox, useServer, useThread, type AppData } from "../../data";
import { useGlassHeaderOverlap } from "../../navigation/options";
import { NotPairedState } from "../../screens/NotPairedState";
import { AppText } from "../../ui/AppText";
import { EmptyState } from "../../ui/EmptyState";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import type { AttachmentActions } from "./attachments";
import { ContextDetails } from "./ContextDetails";
import { ConversationFeed, type ConversationFeedProps } from "./ConversationFeed";
import type { LinkActions } from "./markdown/Markdown";
import type { ConversationEnvironment } from "./conversation-context";
import { threadRunning } from "../composer/delivery";
import type { ConversationInput } from "./feed/projector";
import { clockTime } from "./rows/format";

/** Thread activities during which history must not be rewound (desktop ThreadView `canBranch`). */
const BUSY = ["starting", "running", "waiting", "settling", "needs_input"];

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  zip: "application/zip",
};

/** Agent-returned files have a name, not a type; the type is what its extension says. */
export function mimeTypeFor(name: string): string {
  return MIME[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

function attachmentActions(data: AppData, machineId: string, threadId: string): AttachmentActions {
  return {
    fetch: async (body, { onProgress, signal }) => {
      const mimeType = mimeTypeFor(body.name);
      const record = await data.attachments.download(
        machineId,
        { threadId, attachmentId: body.attachment_id, name: body.name, mimeType },
        { onProgress: (received) => onProgress(received), signal },
      );
      return { recordId: record.id, mimeType: record.mimeType };
    },
    read: (file) => data.attachments.read(file.recordId),
    share: async (file, name) => {
      const bytes = await data.attachments.read(file.recordId);
      if (!bytes) return false;
      // Lazy like DataProvider's storage: expo-file-system's native module
      // does not load under Jest, and only a share needs it.
      const { shareBytes } = await import("./share");
      await shareBytes(bytes, name, file.mimeType);
      return true;
    },
  };
}

export interface ConversationScreenProps extends Pick<
  ConversationFeedProps,
  "keyboardDrag" | "findOpen" | "onCloseFind"
> {
  readonly machineId: string;
  readonly threadId: string;
  /**
   * Thread-level cards docked between the feed and the composer: the agent's
   * thread-open proposal and a scheduled finish.
   */
  readonly notices?: ReactNode;
  /** The docked composer, rendered below the feed. */
  readonly composer?: ReactNode;
  /** Passed to the feed: how much of the keyboard the composer's own bottom inset absorbs. */
  readonly keyboardOffset?: number;
}

/**
 * A thread's conversation from the data layer: the cached window first,
 * then the live stream while the screen is focused. Offline, archived or
 * cached history is read-only: no branch, download or cancel controls.
 */
export function ConversationScreen({
  machineId,
  threadId,
  notices,
  composer,
  keyboardOffset = 0,
  keyboardDrag,
  findOpen,
  onCloseFind,
}: ConversationScreenProps) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  // The Thread route's GLASS_HEADER: on iOS 26+ the screen starts under it.
  const headerOverlap = useGlassHeaderOverlap();
  const data = useAppData();
  const server = useServer(machineId);
  const window = useThread(machineId, threadId, { enabled: focused });
  const online = server?.online ?? false;
  const thread = window.thread;
  const readOnly =
    !online || window.source !== "live" || thread?.state === "archived" || window.deleted;

  const running = threadRunning(thread, window.live);
  const compacting = running && window.live?.session?.activity === "compacting";
  const input = useMemo<ConversationInput>(
    () => ({
      key: `${machineId}/${threadId}/${thread?.binding_id ?? ""}`,
      items: window.items,
      runningTools: window.live?.running_tools ?? [],
      drafts: window.drafts,
      order: window.order,
      agents: window.live?.subagents ?? [],
      running,
      compacting,
    }),
    [
      machineId,
      threadId,
      thread?.binding_id,
      window.items,
      window.live,
      window.drafts,
      window.order,
      running,
      compacting,
    ],
  );

  const canBranch =
    !readOnly &&
    !!window.live?.capabilities.includes("branch") &&
    !BUSY.includes(thread?.activity ?? "idle");

  const environment = useMemo<ConversationEnvironment>(() => {
    const openBranch = (item: TimelineItem) => {
      if (!item.entry_id) return;
      const entryId = item.entry_id;
      Alert.alert(
        "Branch from this message?",
        "The conversation continues from here on a new branch. Files in the workspace are not rewound.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Branch",
            onPress: () => {
              void data
                .mutate(machineId, {
                  command: "threads.branch",
                  thread_id: threadId,
                  entry_id: entryId,
                })
                .then((outcome) => {
                  if (outcome.state === "failed")
                    Alert.alert("Couldn't branch", outcome.error.message);
                  else if (outcome.state === "unresolved")
                    Alert.alert(
                      "Branch not confirmed",
                      "The machine didn't confirm the branch. Check the thread before trying again.",
                    );
                })
                .catch((error: unknown) =>
                  Alert.alert(
                    "Couldn't branch",
                    error instanceof Error ? error.message : String(error),
                  ),
                );
            },
          },
        ],
      );
    };
    return {
      machineId,
      threadId,
      live: window.live,
      agents: window.live?.subagents ?? [],
      readOnly,
      // The child keeps the session it was opened under; a replaced session makes it read-only.
      openAgent: (child) =>
        navigation.navigate("ChildThread", {
          machine: machineId,
          thread: threadId,
          child,
          binding: thread?.binding_id ?? null,
        }),
      ...(online ? { attachments: attachmentActions(data, machineId, threadId) } : {}),
      ...(canBranch ? { openBranch } : {}),
    };
  }, [
    machineId,
    threadId,
    window.live,
    thread?.binding_id,
    readOnly,
    online,
    canBranch,
    data,
    navigation,
  ]);

  const history = useMemo(
    () => ({
      hasEarlier: window.hasEarlier,
      loadingEarlier: window.loadingEarlier,
      loadEarlier: window.loadEarlier,
    }),
    [window.hasEarlier, window.loadingEarlier, window.loadEarlier],
  );

  // A tapped `noli-context:` reference opens its details (desktop ContextDetails).
  const [context, setContext] = useState<ContextReference | null>(null);
  const links = useMemo<LinkActions>(
    () => ({ context: (target) => setContext(target.reference) }),
    [],
  );

  if (!server)
    return <NotPairedState machine={machineId} subject="this thread" testID="thread.unavailable" />;
  if (window.deleted)
    return (
      <EmptyState
        title="Thread deleted"
        detail="This thread was deleted on its machine."
        testID="thread.deleted"
      />
    );

  const loading = window.source === "none";
  const offline = window.source === "cache" && !online;
  const archived = thread?.state === "archived";
  // Whatever sits first at the top goes below a transparent header:
  // these notices when one shows, otherwise the feed's own find bar.
  const noticesOnTop = offline || archived || Boolean(window.error);
  return (
    <View style={styles.screen} testID="conversation.screen">
      {noticesOnTop ? (
        <View style={{ paddingTop: headerOverlap }} testID="conversation.notices">
          {offline ? (
            <Notice
              tone="warn"
              title="Offline"
              detail={`Showing saved history${window.savedMs ? ` from ${clockTime(window.savedMs)}` : ""}. Nothing can be changed until ${server.label} reconnects.`}
            />
          ) : null}
          {archived ? (
            <Notice
              tone="info"
              title="Archived"
              detail="This thread is archived; its history is read-only."
            />
          ) : null}
          {window.error ? (
            <Notice
              tone="bad"
              title="Couldn't load the conversation"
              detail={window.error.message}
            />
          ) : null}
        </View>
      ) : null}
      <ConversationFeed
        input={input}
        environment={environment}
        history={history}
        topInset={noticesOnTop ? 0 : headerOverlap}
        links={links}
        keyboardDrag={keyboardDrag}
        findOpen={findOpen}
        onCloseFind={onCloseFind}
        keyboardOffset={keyboardOffset}
        jumpShortcut={focused}
        empty={
          <AppText
            variant="footnote"
            tone="muted"
            style={styles.empty}
            accessibilityLiveRegion="polite"
          >
            {loading ? "Loading conversation…" : "No messages yet."}
          </AppText>
        }
      />
      {notices}
      {composer}
      {context ? (
        <ContextDetails
          reference={context}
          machineId={machineId}
          threadId={threadId}
          onClose={() => setContext(null)}
        />
      ) : null}
    </View>
  );
}

/**
 * The thread's project, from the machine's inbox. `enabled` is the
 * screen's focus, like its thread stream: a covered screen holds no inbox
 * subscription.
 */
export function useThreadProject(
  machineId: string,
  projectId: string | null | undefined,
  { enabled }: { readonly enabled: boolean },
): Project | null {
  const inbox = useInbox(machineId, { enabled: enabled && !!projectId });
  return projectId ? (inbox.projects.find((project) => project.id === projectId) ?? null) : null;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  empty: { textAlign: "center", padding: SPACE.md },
});
