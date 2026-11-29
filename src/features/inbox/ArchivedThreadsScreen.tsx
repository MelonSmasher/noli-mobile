import type { ThreadSummary } from "@melonsmasher/noli-contracts";
import { useNavigation } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAppData, useInbox, useServers, type ServerEntry } from "../../data";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Screen } from "../../ui/Screen";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { asServerError, failureSentence } from "./model/errors";
import { relativeTime } from "./model/status";
import { ProjectIcon } from "../projects/ProjectIcon";
import { useThreadActions } from "./useThreadActions";
import { useNow } from "./useNow";

/** Threads per `threads.list_archived` page. */
export const ARCHIVED_PAGE = 50;

interface ArchivedPageState {
  readonly threads: readonly ThreadSummary[];
  /** Cursor for the next page; null once the last page arrived. */
  readonly before: string | null;
  /** Loading a page; the first page also loads while `loaded` is false. */
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly error: string | null;
}

const INITIAL: ArchivedPageState = {
  threads: [],
  before: null,
  loading: false,
  loaded: false,
  error: null,
};

/**
 * Settings → Archived threads: every connected machine's archived threads,
 * paged from the server (`threads.list_archived`), newest first, with
 * Unarchive. Archived threads are not cached on the phone, so an offline
 * machine's list waits for it.
 */
export function ArchivedThreadsScreen() {
  const servers = useServers();
  if (servers.length === 0) {
    return (
      <Screen centred testID="archived.screen">
        <EmptyState
          title="No archived threads"
          detail="Threads you archive on a paired machine are listed here."
          testID="archived.empty"
        />
      </Screen>
    );
  }
  return (
    <Screen testID="archived.screen">
      {servers.map((server) => (
        <MachineArchive key={server.machineId} server={server} />
      ))}
    </Screen>
  );
}

function MachineArchive({ server }: { readonly server: ServerEntry }) {
  const data = useAppData();
  const navigation = useNavigation();
  const actions = useThreadActions();
  const visible = useRouteVisible();
  const projects = useInbox(server.machineId, { enabled: visible }).projects;
  const [page, setPage] = useState<ArchivedPageState>(INITIAL);
  const generation = useRef(0);
  const now = useNow();

  /** Reads one page; never touches state, so the effect only sets it in the callback. */
  const fetchPage = useCallback(
    async (before: string | null): Promise<(state: ArchivedPageState) => ArchivedPageState> => {
      try {
        const result = await data.call(server.machineId, {
          command: { command: "threads.list_archived", before, limit: ARCHIVED_PAGE },
        });
        if (result.command !== "threads.list_archived") {
          throw new Error(`Unexpected answer: ${result.command}`);
        }
        return (state) => ({
          threads:
            before === null ? result.result.threads : [...state.threads, ...result.result.threads],
          before: result.result.before ?? null,
          loading: false,
          loaded: true,
          error: null,
        });
      } catch (error) {
        const refused = asServerError(error);
        const message = refused
          ? failureSentence("List archived threads", server.label, refused)
          : `Couldn't list archived threads on ${server.label}.`;
        return (state) => ({ ...state, loading: false, loaded: true, error: message });
      }
    },
    [data, server.machineId, server.label],
  );
  const load = (before: string | null) => {
    const current = ++generation.current;
    void fetchPage(before).then((apply) => {
      if (current === generation.current) setPage(apply);
    });
  };

  useEffect(() => {
    if (!server.online) return;
    const current = ++generation.current;
    void fetchPage(null).then((apply) => {
      if (current === generation.current) setPage(apply);
    });
  }, [server.online, fetchPage]);

  const unarchive = async (thread: ThreadSummary) => {
    const result = await actions.run(
      {
        machineId: server.machineId,
        serverId: server.serverId,
        machineLabel: server.label,
        thread,
        online: server.online,
      },
      { kind: "unarchive" },
    );
    if (result.state === "ok") {
      setPage((state) => ({
        ...state,
        threads: state.threads.filter((entry) => entry.id !== thread.id),
      }));
    }
  };

  const footer = !server.online
    ? `${server.label} is offline. Its archived threads are listed once it connects.`
    : (page.error ??
      (page.threads.length === 0 && !page.loading ? "Nothing archived." : undefined));
  return (
    <ListSection
      title={server.label}
      footer={footer}
      testID={`archived.machine.${server.machineId}`}
    >
      {page.threads.map((thread) => {
        const project = projects.find((entry) => entry.id === thread.project_id) ?? null;
        return (
          <ListRow
            key={thread.id}
            leading={
              <ProjectIcon
                machineId={server.machineId}
                project={project}
                fallbackId={thread.project_id ?? null}
              />
            }
            label={thread.title || "Untitled"}
            description={`${project?.name ?? (thread.project_id == null ? "No project" : thread.project_id)} · archived ${relativeTime(thread.archived_ms ?? thread.last_activity_ms, now)}`}
            onPress={() =>
              navigation.navigate("Thread", { machine: server.machineId, thread: thread.id })
            }
            accessory={
              <Button
                label="Unarchive"
                tone="neutral"
                disabled={!server.online}
                onPress={() => void unarchive(thread)}
                testID={`archived.unarchive.${thread.id}`}
              />
            }
            testID={`archived.row.${thread.id}`}
          />
        );
      })}
      {page.loading || (server.online && !page.loaded) ? (
        <ListRow label="Loading…" disabled />
      ) : null}
      {page.before !== null && !page.loading && server.online ? (
        <ListRow
          label="Load more"
          onPress={() => {
            setPage((state) => ({ ...state, loading: true, error: null }));
            void load(page.before);
          }}
          testID={`archived.more.${server.machineId}`}
        />
      ) : null}
    </ListSection>
  );
}
