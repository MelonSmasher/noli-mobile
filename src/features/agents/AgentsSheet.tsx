import type { SubagentInfo, UsageTotals } from "@melonsmasher/noli-contracts";
import { compactNumber, money, tokens, totalTokens } from "@melonsmasher/noli-presentation/metrics";
import { agentTotals } from "@melonsmasher/noli-presentation/timeline";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useGateway, useServer } from "../../data";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { NotPairedState } from "../../screens/NotPairedState";
import type { ThreadParams } from "../../screens/ThreadScreen";
import { AppText } from "../../ui/AppText";
import { EmptyState } from "../../ui/EmptyState";
import { RADII, SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { SheetScreen } from "../../ui/Screen";
import { SearchField } from "../../ui/SearchField";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { StaleLabel } from "../../ui/StaleLabel";
import { makeStyles } from "../../ui/theme";
import { duration } from "../conversation/rows/format";
import { AgentRow } from "./AgentRow";
import {
  defaultFilter,
  emptyLabel,
  filterCounts,
  readOnlyReason,
  rosterRows,
  type AgentScope,
  type RosterFilter,
} from "./model";
import { useRoster } from "./useRoster";

export interface AgentsViewProps {
  /** Every observed agent, the main session included. */
  readonly all: readonly SubagentInfo[];
  /** Children only. */
  readonly agents: readonly SubagentInfo[];
  readonly scope: AgentScope;
  /** The roster is the saved copy from this time. */
  readonly savedMs: number | null;
  readonly error: string | null;
  /** The Gateway ledger's totals for the thread (root and children counted once); null when unknown. */
  readonly ledger: UsageTotals | null;
  readonly onOpen: (agent: SubagentInfo) => void;
}

/**
 * The roster's content (desktop `AgentHub`, T3 `ThreadAgentsSheet`):
 * recorded totals, the Running · Done · All filter, search, and every child
 * under its parent. One view of the roster: lineage is always shown.
 */
export function AgentsView({
  all,
  agents,
  scope,
  savedMs,
  error,
  ledger,
  onOpen,
}: AgentsViewProps) {
  const styles = useStyles();
  const [query, setQuery] = useState("");
  // Null keeps the default responsive to children found later; a choice sticks.
  const [chosen, setChosen] = useState<RosterFilter | null>(null);
  const filter = chosen ?? defaultFilter(agents, scope.rootLive);
  const counts = filterCounts(agents, scope.rootLive);
  const rows = rosterRows(all, { filter, query, rootLive: scope.rootLive });
  const totals = agentTotals(agents);
  const ledgerTokens = ledger ? totalTokens(ledger) : null;
  const notice = readOnlyReason(scope);
  return (
    <View style={styles.body} testID="agents.roster">
      {error ? <Notice tone="bad" title="Couldn't refresh the roster" detail={error} /> : null}
      {notice ? (
        <Notice tone="info" title="Read-only" detail={notice} testID="agents.readOnly" />
      ) : null}
      {savedMs !== null ? <StaleLabel at={savedMs} testID="agents.saved" /> : null}
      <View style={styles.totals} accessibilityLabel="Recorded agent totals" testID="agents.totals">
        <Total label="Tokens" value={ledgerTokens ? tokens(ledgerTokens) : "—"} />
        <Total label="API charges" value={ledger ? money(ledger.api_charges_usd) : "—"} />
        <Total label="Tool calls" value={agents.length ? compactNumber(totals.tools) : "—"} />
        <Total label="Agent time" value={agents.length ? duration(totals.duration) : "—"} />
      </View>
      <SegmentedControl
        segments={[
          { value: "running", label: `Running ${counts.running}` },
          { value: "done", label: `Done ${counts.done}` },
          { value: "all", label: `All ${counts.all}` },
        ]}
        value={filter}
        onChange={setChosen}
        accessibilityLabel="Agent status filter"
        testID="agents.filter"
      />
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder="Find an agent, task or parent"
        accessibilityLabel="Find an agent"
        testID="agents.search"
      />
      {query.trim() && rows.length ? (
        <AppText variant="caption" tone="muted" accessibilityLiveRegion="polite">
          {`${rows.length} of ${agents.length} match`}
        </AppText>
      ) : null}
      {rows.length ? (
        <View style={styles.list} accessibilityLabel="Agents" testID="agents.list">
          {rows.map((row) => (
            <AgentRow
              key={row.agent.id}
              agent={row.agent}
              depth={row.depth}
              rootLive={scope.rootLive}
              onOpen={onOpen}
            />
          ))}
        </View>
      ) : (
        <EmptyState
          title={emptyLabel(filter, query)}
          detail={
            agents.length
              ? "Other agents of this thread are under another filter."
              : "Agents this thread starts appear here as they launch."
          }
          {...(query || filter !== "all"
            ? {
                action: {
                  label: "Show all agents",
                  onPress: () => {
                    setQuery("");
                    setChosen("all");
                  },
                  testID: "agents.showAll",
                },
              }
            : {})}
          testID="agents.empty"
        />
      )}
    </View>
  );
}

function Total({ label, value }: { readonly label: string; readonly value: string }) {
  const styles = useStyles();
  return (
    <View
      style={styles.total}
      accessible
      accessibilityLabel={`${label}: ${value === "—" ? "unavailable" : value}`}
    >
      <AppText variant="caption" tone="muted">
        {label}
      </AppText>
      <AppText variant="body" mono>
        {value}
      </AppText>
    </View>
  );
}

/**
 * Agents sheet: the thread's sub-agent roster from the header capsule.
 * `agents.list` is polled only while this sheet is on screen, the root is
 * live and the app is in the foreground; live events keep it current
 * otherwise. A row replaces the sheet with the child's pushed conversation.
 */
export function AgentsSheetScreen({ route }: StaticScreenProps<ThreadParams>) {
  const navigation = useNavigation();
  const { machine, thread } = route.params;
  const server = useServer(machine);
  return (
    <SheetScreen title="Agents" onClose={() => navigation.goBack()} testID="agents.sheet">
      {server ? (
        <AgentsSheetBody machine={machine} thread={thread} online={server.online} />
      ) : (
        <NotPairedState
          machine={machine}
          subject="this thread's agents"
          testID="agents.unavailable"
        />
      )}
    </SheetScreen>
  );
}

function AgentsSheetBody({
  machine,
  thread,
  online,
}: {
  readonly machine: string;
  readonly thread: string;
  readonly online: boolean;
}) {
  const navigation = useNavigation();
  const visible = useRouteVisible();
  const roster = useRoster(machine, thread, { visible, poll: true });
  const gateway = useGateway(machine, { enabled: visible && online });
  const ledger =
    online && gateway.liveness === "live"
      ? (gateway.live?.threads.find((usage) => usage.thread_id === thread)?.totals ?? null)
      : null;
  const binding = roster.window.thread?.binding_id ?? null;
  return (
    <AgentsView
      all={roster.all}
      agents={roster.agents}
      scope={roster.scope}
      savedMs={roster.savedMs}
      error={roster.error}
      ledger={ledger}
      onOpen={(agent) =>
        // The sheet is a leaf: the child belongs in the thread's stack (T3 replaces it too).
        navigation.dispatch(
          StackActions.replace("ChildThread", { machine, thread, child: agent.id, binding }),
        )
      }
    />
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    body: { gap: SPACE.sm },
    totals: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: SPACE.md,
      padding: SPACE.md,
      borderRadius: RADII.groupedSection,
      backgroundColor: colors.groupedSection,
    },
    total: { minWidth: 72, gap: 2 },
    list: {
      borderRadius: RADII.groupedSection,
      backgroundColor: colors.groupedSection,
      overflow: "hidden",
    },
  }),
);
