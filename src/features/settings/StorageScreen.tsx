import { useNavigation } from "@react-navigation/native";
import { useContext, useEffect, useState, useSyncExternalStore } from "react";

import { useScreenFocused } from "../../brand/clock/BrandClock";
import { AppDataContext, type CacheUsage, type DataStatus, useDataStatus } from "../../data";
import { EmptyState } from "../../ui/EmptyState";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Screen } from "../../ui/Screen";
import { formatSize } from "../conversation/rows/format";

type Reading =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly usage: CacheUsage }
  | { readonly state: "failed"; readonly error: string };

const nothing = () => () => undefined;
const zero = () => 0;

/** How long a measurement may take before the page says it couldn't measure. */
export const MEASURE_TIMEOUT_MS = 10_000;

/** Why the cache can't be measured now, or null when it is open. */
function closedReason(status: DataStatus, present: boolean): string | null {
  if (!present) return "The protected cache isn't running, so nothing on it can be measured.";
  switch (status.state) {
    case "ready":
      return null;
    case "opening":
      return "Opening the protected cache…";
    case "locked":
      return "The protected cache is locked until this phone is unlocked; its size can't be read until then.";
    case "unavailable":
    case "failed":
      return `The protected cache isn't open${status.error ? ` (${status.error.message})` : ""}, so its size can't be read.`;
  }
}

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function sized(
  entry: { readonly count: number; readonly bytes: number },
  one: string,
  many: string,
) {
  return entry.count === 0
    ? "None"
    : `${count(entry.count, one, many)} · ${formatSize(entry.bytes)}`;
}

/**
 * Settings → Storage & cache: what the protected cache on
 * this phone holds and how big it is, read from the data layer whenever the
 * page is focused and again after Clear cache. Sizes are the database file
 * and the attachment files' contents; the footer says what isn't counted.
 *
 * The read is one query, so it isn't held back while the app is inactive (a
 * system alert over the page): it still shows what was measured. A read that
 * fails or doesn't answer within MEASURE_TIMEOUT_MS says why, with Retry.
 */
export function StorageScreen() {
  const navigation = useNavigation();
  const data = useContext(AppDataContext);
  const status = useDataStatus();
  const focused = useScreenFocused();
  const cleared = useSyncExternalStore(
    data?.cacheCleared.subscribe ?? nothing,
    data?.cacheCleared.get ?? zero,
  );
  const closed = closedReason(status, data !== null);
  const [reading, setReading] = useState<Reading>({ state: "reading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!data || closed !== null || !focused) return;
    let current = true;
    const fail = (error: string) => {
      if (current) setReading({ state: "failed", error });
      current = false;
    };
    const timer = setTimeout(
      () => fail(`no answer from the protected cache within ${MEASURE_TIMEOUT_MS / 1000} seconds.`),
      MEASURE_TIMEOUT_MS,
    );
    data.cacheUsage().then(
      (usage) => {
        if (current) setReading({ state: "read", usage });
        current = false;
        clearTimeout(timer);
      },
      (error: unknown) => {
        clearTimeout(timer);
        fail(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [data, closed, focused, cleared, attempt]);

  const clearCache = (
    <ListSection footer="Clear cache is in Privacy. It deletes what's listed here; threads on your machines aren't touched.">
      <ListRow
        label="Clear cache…"
        onPress={() => navigation.navigate("Settings", { screen: "Privacy" })}
        testID="storage.clear"
      />
    </ListSection>
  );

  if (closed !== null || reading.state !== "read") {
    const failed = closed === null && reading.state === "failed";
    const detail =
      closed ??
      (reading.state === "failed"
        ? `Couldn't measure: ${reading.error}`
        : "Measuring the protected cache…");
    return (
      <Screen testID="storage.screen">
        <EmptyState
          variant="card"
          title={closed !== null || failed ? "Size unavailable" : "Measuring…"}
          detail={detail}
          testID="storage.unavailable"
        />
        {failed ? (
          <ListSection>
            <ListRow
              label="Retry"
              onPress={() => {
                setReading({ state: "reading" });
                setAttempt((count) => count + 1);
              }}
              testID="storage.retry"
            />
          </ListSection>
        ) : null}
        {clearCache}
      </Screen>
    );
  }

  const { usage } = reading;
  const files = usage.downloads.bytes + usage.draftFiles.bytes;
  return (
    <Screen testID="storage.screen">
      <ListSection
        title="On this phone"
        footer="Encrypted with this phone's key. The database's write-ahead log and the file system's own overhead aren't counted, so the space used on disk is a little more."
        testID="storage.size"
      >
        <ListRow
          label="Total"
          detail={formatSize(usage.databaseBytes + files)}
          detailTestID="storage.total"
        />
        <ListRow
          label="Database"
          detail={formatSize(usage.databaseBytes)}
          detailTestID="storage.database"
        />
        <ListRow label="Attachment files" detail={formatSize(files)} detailTestID="storage.files" />
      </ListSection>
      <ListSection title="What's cached" testID="storage.contents">
        <ListRow
          label="Machines"
          detail={count(usage.servers, "machine", "machines")}
          detailTestID="storage.servers"
        />
        <ListRow
          label="Threads in inboxes"
          detail={count(usage.listedThreads, "thread", "threads")}
          detailTestID="storage.listed"
        />
        <ListRow
          label="Conversations for offline reading"
          detail={sized(usage.threads, "conversation", "conversations")}
          detailTestID="storage.threads"
        />
        <ListRow
          label="Downloaded attachments"
          detail={sized(usage.downloads, "file", "files")}
          detailTestID="storage.downloads"
        />
        <ListRow
          label="Drafts"
          detail={
            usage.drafts === 0 && usage.draftFiles.count === 0
              ? "None"
              : `${count(usage.drafts, "draft", "drafts")}${usage.draftFiles.count > 0 ? `, ${sized(usage.draftFiles, "file", "files")}` : ""}`
          }
          detailTestID="storage.drafts"
        />
        <ListRow
          label="Machine details and logs"
          detail={sized(usage.snapshots, "item", "items")}
          detailTestID="storage.snapshots"
        />
        <ListRow
          label="Project icons"
          detail={sized(usage.projectIcons, "icon", "icons")}
          detailTestID="storage.projectIcons"
        />
      </ListSection>
      {clearCache}
    </Screen>
  );
}
