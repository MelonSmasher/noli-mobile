import { ActivityIndicator, Alert, StyleSheet, View } from "react-native";

import type { MeshError } from "../../../modules/noli-runtime";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ConnectionStatusPill } from "../../ui/ConnectionStatusPill";
import { SPACE } from "../../ui/metrics";
import { useTheme } from "../../ui/theme";
import type { CommandState } from "./hooks";
import type { MeshPort } from "./port";
import { describeProblem, type MeshAction } from "./problems";
import { NODE_PILL, type NodeStage } from "./stage";

interface Action {
  readonly action: MeshAction;
  readonly label: string;
  readonly run: () => void;
  readonly testID: string;
  readonly tone?: "accent" | "neutral";
}

interface Panel {
  readonly title: string;
  readonly body: string;
  /** The runtime's own words (status error, rejection), shown verbatim. */
  readonly raw?: string | null;
  readonly actions: readonly Action[];
  readonly spinner?: boolean;
}

export interface NodePanelProps {
  readonly stage: NodeStage;
  /** This phone's name on the tailnet (status `name`). */
  readonly phoneName: string | null;
  readonly port: MeshPort;
  readonly command: CommandState;
  /** Opens the node again after a failed start. */
  readonly retryStart: () => Promise<void>;
}

/** Discarding unreadable state is destructive: it always asks first. */
function confirmDiscard(onConfirm: () => void) {
  Alert.alert(
    "Discard saved state?",
    "Noli Mesh deletes this phone's unreadable state and its keys, then starts with a new identity. You'll sign in and pair your machines again; each keeps this phone's old grant until you revoke it there.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: onConfirm },
    ],
  );
}

function startFailedPanel(error: MeshError, props: NodePanelProps): Panel {
  const { port, command, retryStart } = props;
  const problem = describeProblem("start", error);
  const tryAgain: Action = {
    action: "start",
    label: "Try again",
    run: () => void command.run("start", retryStart),
    testID: "node.retryStart",
  };
  switch (error.code) {
    case "key_locked":
      return {
        title: "Unlock this phone",
        body: problem.detail,
        raw: problem.raw,
        actions: [tryAgain],
      };
    case "state_unreadable":
      return {
        title: "Saved state can't be read",
        body: problem.detail,
        raw: problem.raw,
        actions: [
          {
            action: "discard",
            label: "Discard and start fresh",
            run: () =>
              confirmDiscard(
                () =>
                  void command.run("discard", async () => {
                    await port.discardProtectedState();
                    await retryStart();
                  }),
              ),
            testID: "node.discard",
          },
        ],
      };
    case "reset_incomplete":
      return {
        title: "Finish the reset",
        body: problem.detail,
        raw: problem.raw,
        actions: [tryAgain],
      };
    case "abi_mismatch":
      return {
        title: "This build can't run Noli Mesh",
        body: problem.detail,
        raw: problem.raw,
        actions: [],
      };
    default:
      return { title: problem.title, body: problem.detail, raw: problem.raw, actions: [tryAgain] };
  }
}

function panelFor(props: NodePanelProps): Panel {
  const { stage, phoneName, port, command } = props;
  const phone = phoneName ?? "this phone";
  // `policy_requires_logs` and `error` end the node's run: turn it off and on again.
  const restart: Action = {
    action: "retry",
    label: "Try again",
    run: () =>
      void command.run("retry", async () => {
        await port.disconnect();
        await port.enable();
      }),
    testID: "node.retry",
  };
  switch (stage.kind) {
    case "starting":
      return {
        title: "Starting Noli Mesh",
        body: "This phone is bringing up its own Noli Mesh node. No VPN profile or system Tailscale is involved.",
        actions: [],
        spinner: true,
      };
    case "startFailed":
      return startFailedPanel(stage.error, props);
    case "networkUnavailable":
      return {
        title: "No network",
        body: "Connect this phone to Wi-Fi or mobile data. Noli Mesh carries on from where it was once the network is back.",
        actions: [],
      };
    case "off":
      return {
        title: "Join Noli Mesh",
        body: "This phone gets its own Noli Mesh node on your Tailscale tailnet. There's no VPN profile, and nothing else on the phone goes through it.",
        actions: [
          {
            action: "join",
            label: "Join Noli Mesh",
            run: () => void command.run("join", port.enable),
            testID: "node.join",
          },
        ],
      };
    case "signIn": {
      const newLink: Action = {
        action: "newLink",
        label: "Get a new sign-in link",
        run: () => void command.run("newLink", port.login),
        testID: "node.newLink",
        tone: "neutral",
      };
      const url = stage.authUrl;
      if (url === null) {
        return {
          title: "Sign in to Tailscale",
          body: "Waiting for Tailscale's sign-in link. If it doesn't arrive, ask for a new one.",
          actions: [newLink],
          spinner: true,
        };
      }
      return {
        title: "Sign in to Tailscale",
        body: `Sign in with your Tailscale account in the browser (${new URL(url).hostname}), then come back. Noli continues by itself; if the link expired, get a new one.`,
        actions: [
          {
            action: "signIn",
            label: "Continue in browser",
            run: () => void command.run("signIn", () => port.openSignIn(url)),
            testID: "node.signIn",
          },
          newLink,
        ],
      };
    }
    case "approval":
      return {
        title: "Waiting for tailnet approval",
        body: `Your tailnet requires an admin to approve new devices. In the Tailscale admin console, open Machines, find ${phone} and approve it. This is separate from approving the phone in Noli; Noli continues by itself.`,
        actions: [],
        spinner: true,
      };
    case "policy":
      return {
        title: "Your tailnet requires flow logs",
        body: "The tailnet's policy turns on network flow logging, which Noli Mesh refuses to send. An admin can exclude this device from flow logs in the Tailscale admin console; then try again.",
        raw: stage.detail,
        actions: [restart],
      };
    case "failed":
      return {
        title: "Noli Mesh stopped",
        body: "Noli Mesh hit an error on this phone.",
        raw: stage.detail,
        actions: [restart],
      };
    case "suspended":
      return {
        title: "Paused",
        body: "Noli Mesh pauses while the app is in the background and resumes when you come back.",
        actions: [],
      };
    case "online":
      return {
        title: "On your tailnet",
        body: `${phone} is on your tailnet. Being on the tailnet grants nothing by itself: each machine approves this phone when you pair.`,
        actions: [],
      };
  }
}

/** This phone's node at its current stage, what it means, and the one thing to do next. */
export function NodePanel(props: NodePanelProps) {
  const { colors } = useTheme();
  const panel = panelFor(props);
  const { stage, command } = props;
  return (
    <Card testID={`node.stage.${stage.kind}`}>
      <View style={styles.body}>
        <View style={styles.head}>
          <AppText variant="headline" weight="bold" accessibilityRole="header" style={styles.title}>
            {panel.title}
          </AppText>
          <ConnectionStatusPill status={NODE_PILL[stage.kind]} testID="node.pill" />
        </View>
        <AppText tone="text2">{panel.body}</AppText>
        {panel.raw ? (
          <AppText variant="caption" tone="muted" mono selectable testID="node.raw">
            {panel.raw}
          </AppText>
        ) : null}
        {panel.spinner ? <ActivityIndicator color={colors.accent} /> : null}
        {panel.actions.length > 0 ? (
          <View style={styles.actions}>
            {panel.actions.map((action) => (
              <Button
                key={action.testID}
                label={action.label}
                tone={action.tone ?? "accent"}
                busy={command.busy === action.action}
                disabled={command.busy !== null}
                onPress={action.run}
                testID={action.testID}
              />
            ))}
          </View>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { gap: SPACE.sm },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  title: { flexShrink: 1 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
});
