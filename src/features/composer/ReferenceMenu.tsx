import type { CommandOption } from "@melonsmasher/noli-contracts";
import {
  fileReferenceSource,
  type ComposerTrigger,
} from "@melonsmasher/noli-presentation/composer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { RADII, SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { makeStyles } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import type { ComposerPort, ReferenceServer } from "./port";
import {
  captureThreadReference,
  resultOf,
  slashMatches,
  threadCandidates,
  type ThreadCandidate,
} from "./references";

/** Desktop debounces workspace file search this long after the last keystroke. */
export const FILE_SEARCH_DELAY_MS = 120;

export interface ReferenceMenuProps {
  readonly port: ComposerPort;
  readonly trigger: ComposerTrigger;
  /** Replaces `at` in `base` (the full source it was read from) with `source` plus a space. */
  readonly onAccept: (source: string, at: ComposerTrigger, base: string) => void;
  /** The composer's full source text as it is now (not the rendered snapshot). */
  readonly getText: () => string;
}

/**
 * The `/`, `@` and `#` menu above the box (desktop `Composer.svelte:908-968`):
 * Noli and OMP slash commands and skills; workspace files
 * (`workspace.search_files`); unsettled threads on connected machines,
 * captured from their history when chosen.
 */
export function ReferenceMenu({ port, trigger, onAccept, getText }: ReferenceMenuProps) {
  const styles = useStyles();
  return (
    <View style={styles.menu} testID="composer.menu">
      {trigger.kind === "slash" || trigger.kind === "skill" ? (
        <SlashList port={port} trigger={trigger} onAccept={onAccept} getText={getText} />
      ) : trigger.kind === "file" ? (
        <FileList port={port} trigger={trigger} onAccept={onAccept} getText={getText} />
      ) : (
        <ThreadList port={port} trigger={trigger} onAccept={onAccept} getText={getText} />
      )}
    </View>
  );
}

function Option({
  title,
  detail,
  meta,
  onPress,
  accessibilityLabel,
  testID,
}: {
  readonly title: string;
  readonly detail?: string | null;
  readonly meta?: string;
  readonly onPress: () => void;
  readonly accessibilityLabel: string;
  readonly testID?: string;
}) {
  const styles = useStyles();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={styles.option}
      testID={testID}
    >
      <View style={styles.optionText}>
        <AppText variant="footnote" tone="accent" weight="semibold" numberOfLines={1}>
          {title}
        </AppText>
        {detail ? (
          <AppText variant="caption" tone="text2" numberOfLines={1}>
            {detail}
          </AppText>
        ) : null}
      </View>
      {meta ? (
        <AppText variant="micro" tone="muted">
          {meta.toUpperCase()}
        </AppText>
      ) : null}
    </Touchable>
  );
}

function Status({
  children,
  alert = false,
}: {
  readonly children: string;
  readonly alert?: boolean;
}) {
  const styles = useStyles();
  return (
    <AppText
      variant="caption"
      tone={alert ? "bad" : "muted"}
      accessibilityRole={alert ? "alert" : "text"}
      style={styles.status}
    >
      {children}
    </AppText>
  );
}

/** The port's `call`, read from effects without re-running them when the port object changes. */
function useCall(port: ComposerPort) {
  const call = useRef(port.call);
  useLayoutEffect(() => {
    call.current = port.call;
  });
  return call;
}

function SlashList({ port, trigger, onAccept, getText }: ReferenceMenuProps) {
  const key = `${port.machineId}\n${port.threadId}\n${port.commandsRevision}`;
  // Results are keyed by the request they answer; a newer key shows as loading.
  const [loaded, setLoaded] = useState<{
    key: string;
    native: readonly CommandOption[] | null;
  } | null>(null);
  const call = useCall(port);
  useEffect(() => {
    let cancelled = false;
    call
      .current(port.machineId, { command: "session.commands", thread_id: port.threadId })
      .then((result) => resultOf(result, "session.commands").result)
      // Without the native list, Noli's own commands still match.
      .catch(() => null)
      .then((native) => {
        if (!cancelled) setLoaded({ key, native });
      });
    return () => {
      cancelled = true;
    };
  }, [call, key, port.machineId, port.threadId]);
  const loading = loaded?.key !== key;
  const native = loaded?.key === key ? loaded.native : null;
  const matches = slashMatches(native, trigger);
  if (!matches.length)
    return (
      <Status>
        {loading
          ? "Loading commands…"
          : trigger.kind === "skill"
            ? "No matching enabled skills."
            : "No matching commands or enabled skills."}
      </Status>
    );
  return (
    <ScrollView
      keyboardShouldPersistTaps="always"
      accessibilityLabel={trigger.kind === "skill" ? "Skills" : "Slash commands"}
    >
      {matches.map((command) => (
        <Option
          key={command.name}
          title={`${command.source === "skill" ? "◈ " : ""}/${command.name.replace(/^skill:/, "")}${command.hint ? ` ${command.hint}` : ""}`}
          detail={command.description}
          meta={command.source}
          accessibilityLabel={`/${command.name}${command.description ? `, ${command.description}` : ""}`}
          onPress={() => onAccept(`/${command.name}`, trigger, getText())}
          testID={`composer.menu.slash.${command.name}`}
        />
      ))}
    </ScrollView>
  );
}

function FileList({ port, trigger, onAccept, getText }: ReferenceMenuProps) {
  const key = `${port.machineId}\n${port.threadId}\n${trigger.query}`;
  const [found, setFound] = useState<{
    key: string;
    paths: readonly string[];
    truncated: boolean;
    error: string;
  } | null>(null);
  const call = useCall(port);
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      call
        .current(port.machineId, {
          command: "workspace.search_files",
          thread_id: port.threadId,
          query: trigger.query,
        })
        .then((result) => {
          const search = resultOf(result, "workspace.search_files").result;
          if (!cancelled)
            setFound({ key, paths: search.paths, truncated: search.truncated, error: "" });
        })
        .catch((cause: unknown) => {
          if (!cancelled)
            setFound({
              key,
              paths: [],
              truncated: false,
              error: cause instanceof Error ? cause.message : String(cause),
            });
        });
    }, FILE_SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [call, key, port.machineId, port.threadId, trigger.query]);
  const current = found?.key === key ? found : null;
  const loading = current === null;
  const error = current?.error ?? "";
  const paths = current?.paths ?? [];
  const truncated = current?.truncated ?? false;
  if (!port.online)
    return <Status>{`${port.machineLabel} is offline; workspace files can't be searched.`}</Status>;
  if (loading) return <Status>Searching workspace files…</Status>;
  if (error) return <Status alert>{error}</Status>;
  if (!paths.length) return <Status>No matching workspace files.</Status>;
  return (
    <ScrollView keyboardShouldPersistTaps="always" accessibilityLabel="Workspace files">
      {paths.map((path) => (
        <Option
          key={path}
          title={`▤ ${path}`}
          accessibilityLabel={`File ${path}`}
          onPress={() => onAccept(fileReferenceSource(path), trigger, getText())}
        />
      ))}
      {truncated ? <Status>More files available — refine your search.</Status> : null}
    </ScrollView>
  );
}

function ThreadList({ port, trigger, onAccept, getText }: ReferenceMenuProps) {
  const [servers, setServers] = useState<readonly ReferenceServer[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  // A capture completes against current state, never this render's snapshot.
  const latest = useRef({
    servers,
    getText,
    trigger,
    machineId: port.machineId,
    threadId: port.threadId,
  });
  useLayoutEffect(() => {
    latest.current = {
      servers,
      getText,
      trigger,
      machineId: port.machineId,
      threadId: port.threadId,
    };
  });
  // Leaving the menu (or the conversation) abandons a capture in flight.
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  // A new query or trigger drops a capture in flight and its error.
  const triggerKey = `${trigger.start}\n${trigger.query}`;
  const [shownTrigger, setShownTrigger] = useState(triggerKey);
  if (shownTrigger !== triggerKey) {
    setShownTrigger(triggerKey);
    setCapturing(false);
    setError("");
  }
  const currentServer =
    servers.find((server) => server.machineId === port.machineId)?.serverId ?? null;
  const matches = threadCandidates(
    servers,
    { machineId: port.machineId, threadId: port.threadId, serverId: currentServer },
    trigger.query,
  );
  const loadingServers = servers.some((server) => server.online && !server.synced && !server.error);
  const serverErrors = servers
    .filter((server) => server.online && server.error)
    .map((server) => server.error)
    .join(" · ");

  const accept = async (candidate: ThreadCandidate) => {
    if (capturing) return;
    const id = ++request.current;
    const at = trigger;
    const base = getText();
    const scope = { machineId: port.machineId, threadId: port.threadId };
    const live = () => {
      const now = latest.current;
      return (
        id === request.current &&
        now.machineId === scope.machineId &&
        now.threadId === scope.threadId &&
        // Typing (or another insert) since the choice invalidates it, and so
        // does moving to another trigger in the same text.
        now.getText() === base &&
        now.trigger.kind === at.kind &&
        now.trigger.start === at.start &&
        now.trigger.end === at.end &&
        now.trigger.query === at.query &&
        now.servers.some(
          (server) =>
            server.machineId === candidate.machineId &&
            server.online &&
            server.serverId === candidate.serverId &&
            server.threads.some(
              (thread) =>
                thread.id === candidate.thread.id &&
                thread.binding_id === candidate.thread.binding_id &&
                thread.state !== "archived" &&
                !thread.settlement.settled,
            ),
        )
      );
    };
    setCapturing(true);
    setError("");
    try {
      const source = await captureThreadReference(
        candidate,
        (machineId, command) => port.call(machineId, command),
        live,
      );
      if (live()) onAccept(source, at, base);
    } catch (cause) {
      if (id === request.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (id === request.current) setCapturing(false);
    }
  };

  return (
    <>
      <port.ThreadSources onChange={setServers} />
      {capturing ? (
        <Status>Capturing thread context…</Status>
      ) : (
        <>
          {error || serverErrors ? <Status alert>{error || serverErrors}</Status> : null}
          {loadingServers ? <Status>Loading connected threads…</Status> : null}
          {matches.length ? (
            <ScrollView
              keyboardShouldPersistTaps="always"
              accessibilityLabel="Threads across connected devices"
            >
              {matches.map((candidate) => (
                <Option
                  key={candidate.key}
                  title={`# ${candidate.thread.title || "Untitled"}`}
                  detail={`${candidate.device} · ${candidate.status}${candidate.snoozed ? " · Snoozed" : ""}`}
                  accessibilityLabel={`Thread ${candidate.thread.title || "Untitled"} on ${candidate.device}, ${candidate.status}`}
                  onPress={() => void accept(candidate)}
                  testID={`composer.menu.thread.${candidate.key}`}
                />
              ))}
            </ScrollView>
          ) : !loadingServers ? (
            <Status>
              No matching recorded, unsettled threads on connected devices. Threads without a
              recorded conversation cannot be referenced.
            </Status>
          ) : null}
        </>
      )}
    </>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    menu: {
      maxHeight: 280,
      marginHorizontal: SPACE.xs,
      marginBottom: SPACE.xs,
      padding: 4,
      borderRadius: RADII.input,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder,
      backgroundColor: colors.card,
    },
    option: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xs,
      minHeight: TOUCH_TARGET,
      paddingHorizontal: SPACE.xs,
      borderRadius: 8,
    },
    optionText: { flex: 1, minWidth: 0 },
    status: { paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs },
  }),
);
