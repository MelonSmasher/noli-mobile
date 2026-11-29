import { reloadAppAsync } from "expo";
import { useCallback, useEffect, useState } from "react";
import { Alert } from "react-native";

import {
  CLIENT_MOBILE,
  type MachinesSnapshot,
  MESH_CORE,
  type NativeDiagnostics,
  NoliRuntime,
  type NodeStatus,
  type StatusSnapshot,
} from "../../../modules/noli-runtime";
import { ConnectionStatusPill } from "../../ui/ConnectionStatusPill";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Notice } from "../../ui/Notice";
import type { CommandState } from "./hooks";
import { MachinePicker } from "./MachinePicker";
import type { RecoveryOutcome } from "./outcomes";
import type { MeshPort } from "./port";
import { ProblemNotice } from "./ProblemNotice";
import { forgetMachine, type LocalData, resetPhone } from "./recovery";
import { RecoveryOutcomeCard } from "./RecoveryOutcomeCard";
import { NODE_PILL, type NodeStage, STATE_RESET_CONSEQUENCE, STATE_RESET_COPY } from "./stage";

/*
 * Settings → Machines & Noli Mesh's node, pairing, recovery and runtime
 * sections, composed by src/features/settings/MachinesScreen with its
 * paired machine rows.
 *
 * Each ListSection keeps a fixed set of rows: optional rows live in their own
 * sections that mount and unmount whole. ListSection keys rows by index, so
 * adding or removing a row inside a section shifts rows between slots and
 * swaps their element types, which crashed Fabric on Android ("Unable to
 * find parentView for tag") when the state changed.
 */

export interface NodeSectionProps {
  readonly port: MeshPort;
  readonly snapshot: StatusSnapshot | null;
  readonly stage: NodeStage;
  readonly command: CommandState;
}

/** This phone's node: its raw state and pill, on and off, sign-in, and what went wrong. */
export function MeshNodeSection({ port, snapshot, stage, command }: NodeSectionProps) {
  const status = snapshot?.status;
  const authUrl = status?.state === "needs_login" ? status.auth_url : null;
  const error = stage.kind === "startFailed" ? null : (status?.error ?? null);
  return (
    <>
      <ListSection title="Noli Mesh">
        <ListRow
          label="This phone"
          detail={status?.state ?? (stage.kind === "startFailed" ? "not started" : "starting")}
          detailTestID="mesh.state"
          accessory={<ConnectionStatusPill status={NODE_PILL[stage.kind]} />}
        />
        <ListRow
          label={status?.enabled ? "Turn off Noli Mesh" : "Turn on Noli Mesh"}
          disabled={!status || command.busy !== null}
          onPress={() => {
            if (!status) return;
            if (status.enabled) void command.run("turnOff", port.disconnect);
            else void command.run("join", port.enable);
          }}
          testID={status?.enabled ? "mesh.disconnect" : "mesh.enable"}
        />
      </ListSection>
      {authUrl ? (
        <ListSection
          title="Sign in"
          footer="Sign in with your Tailscale account in the browser, then come back; Noli continues by itself."
        >
          <ListRow
            label="Continue in browser"
            detail={new URL(authUrl).hostname}
            detailTestID="mesh.auth.host"
            onPress={() => void command.run("signIn", () => port.openSignIn(authUrl))}
            testID="mesh.auth"
          />
          <ListRow
            label="Get a new sign-in link"
            onPress={() => void command.run("newLink", port.login)}
            testID="mesh.login"
          />
        </ListSection>
      ) : null}
      {stage.kind === "approval" ? (
        <Notice
          tone="info"
          title="Waiting for tailnet approval"
          detail={`An admin must approve ${status?.name ?? "this phone"} in the Tailscale admin console (Machines). Noli continues by itself.`}
          testID="mesh.approval"
        />
      ) : null}
      {stage.kind === "networkUnavailable" ? (
        <Notice
          tone="warn"
          title="No network"
          detail="Connect this phone to Wi-Fi or mobile data."
          testID="mesh.network"
        />
      ) : null}
      {error ? (
        <ListSection title={stage.kind === "online" ? "Warning" : "Problem"}>
          <ListRow label="Noli Mesh reports" description={error} testID="mesh.error" />
        </ListSection>
      ) : null}
      {command.problem ? <ProblemNotice problem={command.problem} testID="mesh.failure" /> : null}
    </>
  );
}

/** Mesh Core replaced this phone's identity; shown until the user acknowledges it. */
export function StateResetNotice({
  port,
  status,
  command,
}: {
  port: MeshPort;
  status: NodeStatus;
  command: CommandState;
}) {
  if (!status.state_reset) return null;
  return (
    <Notice
      tone="warn"
      title="This phone has a new Noli Mesh identity"
      detail={`${STATE_RESET_COPY[status.state_reset]} ${STATE_RESET_CONSEQUENCE} Tap to dismiss.`}
      onPress={() => void command.run("acknowledge", port.acknowledgeStateReset)}
      testID="mesh.stateReset"
    />
  );
}

/** Mesh Core's nonfatal IPv4 note while online, with what to change. */
export function Ipv4Notice({ warning }: { warning: string | null }) {
  if (!warning || !/ipv4/i.test(warning)) return null;
  return (
    <Notice
      tone="warn"
      title="Some tailnet devices have no IPv4 address"
      detail="Noli Mesh reaches machines over Tailscale IPv4. Make sure IPv4 is enabled for your tailnet and its machines in the Tailscale admin console."
      testID="mesh.ipv4"
    />
  );
}

/** Forgetting is destructive: it always asks first, and says what it doesn't do. */
function confirmForget(name: string, onConfirm: () => void) {
  Alert.alert(
    `Forget ${name}?`,
    `This phone stops trusting ${name}, closes its connection, and deletes its cached threads and drafts here. It doesn't revoke this phone on ${name}: revoke it there to end its access. Threads on ${name} aren't touched.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Forget", style: "destructive", onPress: onConfirm },
    ],
  );
}

/**
 * Forget and reset, and the outcome of the last one. The screen owns it, not
 * the section a machine is listed in: forgetting the last machine removes
 * that section, and its outcome must still show.
 */
export interface RecoveryActions {
  readonly busy: boolean;
  readonly outcome: { readonly kind: "forget" | "reset"; readonly outcome: RecoveryOutcome } | null;
  readonly forget: (machine: { readonly instanceId: string; readonly name: string }) => void;
  readonly reset: () => void;
  readonly dismiss: () => void;
}

export function useRecoveryActions(port: MeshPort, data: LocalData): RecoveryActions {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<RecoveryActions["outcome"]>(null);
  const run = (kind: "forget" | "reset", work: () => Promise<RecoveryOutcome>) => {
    setBusy(true);
    setOutcome(null);
    void work()
      .then((result) => setOutcome({ kind, outcome: result }))
      .finally(() => setBusy(false));
  };
  return {
    busy,
    outcome,
    forget: (machine) =>
      confirmForget(machine.name, () => run("forget", () => forgetMachine(port, data, machine))),
    reset: () => confirmReset(() => run("reset", () => resetPhone(port, data))),
    dismiss: () => setOutcome(null),
  };
}

/** The last forget or reset: what it removed, what it left, what's still to do. */
export function RecoveryOutcomeSection({ recovery }: { recovery: RecoveryActions }) {
  if (!recovery.outcome) return null;
  return (
    <RecoveryOutcomeCard
      outcome={recovery.outcome.outcome}
      onDismiss={recovery.dismiss}
      testID={recovery.outcome.kind === "forget" ? "machines.forgotten" : "mesh.resetOutcome"}
    />
  );
}

/** Pairing more machines from Settings: discovery and pairing, once the node is online. */
export function PairingSection({
  port,
  status,
  machines,
}: {
  port: MeshPort;
  status: NodeStatus | undefined;
  machines: MachinesSnapshot | null;
}) {
  if (status?.state !== "online") {
    return (
      <ListSection
        title="Pair a machine"
        footer="Turn on Noli Mesh and sign in to find and pair machines."
      >
        <ListRow label="Find machines" disabled testID="pair.discover" />
      </ListSection>
    );
  }
  return <MachinePicker port={port} status={status} machines={machines} showPaired={false} />;
}

/** Resetting is destructive: it always asks first, and says what stays. */
function confirmReset(onConfirm: () => void) {
  Alert.alert(
    "Reset Noli Mesh on this phone?",
    "This phone gets a new identity: its keys, every pairing, its Tailscale sign-in and every cached thread and draft here are deleted. Threads on your machines aren't touched. Each machine keeps this phone's old grant until you revoke it there.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Reset", style: "destructive", onPress: onConfirm },
    ],
  );
}

/** Reset, and what to do about a lost phone. */
export function RecoverySection({
  status,
  recovery,
}: {
  status: NodeStatus | undefined;
  recovery: RecoveryActions;
}) {
  return (
    <ListSection
      title="Recovery"
      footer="Lost this phone? On each machine, revoke it in Noli → Settings → Connection (or run noli-server mesh revoke with the controller ID above), then remove it in the Tailscale admin console. A phone that's offline can't be erased from here, so don't count on its cache being gone."
    >
      <ListRow
        label="This phone's controller ID"
        detail={status?.instance_id || "–"}
        detailMono
        detailTestID="mesh.controller"
      />
      <ListRow
        label="Reset Noli Mesh on this phone"
        labelTone="bad"
        disabled={!status || recovery.busy}
        onPress={recovery.reset}
        testID="mesh.reset"
      />
    </ListSection>
  );
}

/** The native runtime's process-wide counters, for checking reloads and leaks. */
export function MeshRuntimeSection({ snapshot }: { snapshot: StatusSnapshot | null }) {
  const [diagnostics, setDiagnostics] = useState<NativeDiagnostics | null>(null);
  const refresh = useCallback(() => {
    NoliRuntime.diagnostics().then(setDiagnostics, () => setDiagnostics(null));
  }, []);
  useEffect(refresh, [refresh, snapshot?.seq]);
  // In-memory counters; polled so a reload's old runtime is seen going away.
  useEffect(() => {
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [refresh]);
  const count = (value: number | undefined) => (value === undefined ? "–" : String(value));
  return (
    <ListSection title="Runtime" footer="One mesh node per app process; a reload attaches to it.">
      <ListRow
        label="Node"
        detail={snapshot?.status.instance_id ?? "–"}
        detailMono
        detailTestID="mesh.instance"
      />
      <ListRow label="Status snapshot" detail={snapshot?.seq ?? "–"} detailTestID="mesh.seq" />
      <ListRow label="Node opens" detail={count(diagnostics?.opens)} detailTestID="mesh.opens" />
      <ListRow
        label="JavaScript runtimes"
        detail={count(diagnostics?.moduleInstances)}
        detailTestID="mesh.modules"
      />
      <ListRow
        label="Live JavaScript runtimes"
        detail={count(diagnostics?.liveModules)}
        detailTestID="mesh.live"
      />
      <ListRow
        label="Waiting status calls"
        detail={count(diagnostics?.waiters)}
        detailTestID="mesh.waiters"
      />
      <ListRow
        label="App lifecycle"
        detail={diagnostics?.lifecycle ?? "–"}
        detailTestID="mesh.lifecycle"
      />
      <ListRow
        label="Network"
        detail={
          diagnostics ? `${diagnostics.network} · ${diagnostics.networkReports} reports` : "–"
        }
        detailTestID="mesh.network.reports"
      />
      <ListRow label="Open files" detail={count(diagnostics?.openFds)} detailTestID="mesh.fds" />
      <ListRow
        label="Rust client"
        detail={
          diagnostics
            ? diagnostics.client
              ? `running · ${diagnostics.consumers} readers`
              : "not running"
            : "–"
        }
        detailTestID="mesh.client"
      />
      <ListRow
        label="Client release"
        detail={`${CLIENT_MOBILE.version} · C ABI ${CLIENT_MOBILE.mobileCAbi}`}
        detailTestID="mesh.client.release"
      />
      <ListRow
        label="Mesh Core"
        detail={`${MESH_CORE.version} · C ABI ${MESH_CORE.mobileCAbi}`}
        detailTestID="mesh.core"
      />
      <ListRow
        label="Reload interface"
        onPress={() => void reloadAppAsync("mesh diagnostics")}
        testID="mesh.reload"
      />
    </ListSection>
  );
}
