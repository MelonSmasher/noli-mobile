import { StatusGlyph, type StatusKind } from "../../brand";
import {
  CONNECTION_VOCABULARY,
  type ConnectionKind,
  type ConnectionStatus,
} from "../../ui/ConnectionStatusPill";

/**
 * A connection state as the shared row glyph (one glyph per state):
 * attempts in progress run, states that wait on someone (an update, setup,
 * sign-in, approval) wait, a machine that is off or out of reach is stopped,
 * and refusals fail.
 */
export const CONNECTION_GLYPH: Readonly<Record<ConnectionKind, StatusKind>> = {
  connected: "done",
  connecting: "running",
  reconnecting: "running",
  upgradingDatabase: "running",
  offline: "stopped",
  sleeping: "stopped",
  needsSignIn: "waiting",
  awaitingApproval: "waiting",
  updateRequired: "waiting",
  setupNeeded: "waiting",
  revoked: "failed",
  keyChanged: "failed",
  connectionFailed: "failed",
  notSupported: "failed",
};

/** The one place Settings → Machines draws a machine's status in a row's trailing slot. */
export function MachineStatusMark({
  status,
  testID,
}: {
  readonly status: ConnectionStatus;
  readonly testID?: string;
}) {
  return (
    <StatusGlyph
      kind={CONNECTION_GLYPH[status.kind]}
      label={CONNECTION_VOCABULARY[status.kind].label}
      testID={testID}
    />
  );
}
