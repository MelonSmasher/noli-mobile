import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { NoliMesh } from "../../../modules/noli-mesh";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Notice } from "../../components/ui/Notice";
import { turnOffMesh, turnOnMesh } from "../../connection/mesh/machines";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { confirmDiscardState } from "./confirmations";
import { type MeshCommands, type NodeView, settled } from "./hooks";
import type { MeshAction, Problem } from "./problems";
import { stageCopy } from "./stage";
import { THIS_DEVICE_SYMBOL } from "../../lib/thisDeviceSymbol";
import { MESH_PRODUCT } from "./product";

interface StageAction {
  readonly action: MeshAction;
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly run: () => void;
}

/** A failed command: what failed, why, and the error's own words. */
export function ProblemNotice(props: {
  readonly problem: Problem | null;
  readonly onDismiss: () => void;
}) {
  if (props.problem === null) return null;
  const { title, detail, raw } = props.problem;
  return (
    <Notice
      tone="danger"
      icon="exclamationmark.triangle"
      message={[`${title}. ${detail}`, raw].filter(Boolean).join("\n")}
      onDismiss={props.onDismiss}
    />
  );
}

/**
 * This phone's node: its stage, what it means, and what to do next (section 7 of
 * .noli-port/PORT-PLAN.md), with Turn off Noli Mesh while it is on.
 */
export function NodeSection(props: { readonly view: NodeView; readonly commands: MeshCommands }) {
  const gt = useGT();
  const resolve = useMessages();
  const { view, commands } = props;
  const { stage, status } = view;
  const turnOff = useAtomCommand(turnOffMesh, "mesh turn off");
  const turnOn = useAtomCommand(turnOnMesh, "mesh turn on");
  const copy = stageCopy(stage, status?.name || null, resolve);
  const authUrl = stage.kind === "signIn" ? stage.authUrl : null;

  const restart = () =>
    void commands.run("restart", async () => {
      await settled(turnOff(undefined));
      await settled(turnOn(undefined));
    });
  const actions: StageAction[] = [];
  switch (stage.kind) {
    case "startFailed":
      if (stage.failure.code === "state_unreadable") {
        actions.push({
          action: "discard",
          label: gt`Discard and start fresh`,
          icon: "trash",
          run: () =>
            confirmDiscardState(
              () =>
                void commands.run("discard", async () => {
                  await NoliMesh.discardProtectedState();
                  await view.retryStart();
                }),
            ),
        });
      } else if (stage.failure.code !== "abi_mismatch" && stage.failure.code !== "unsupported") {
        actions.push({
          action: "start",
          label: gt`Try again`,
          icon: "arrow.clockwise",
          run: () => void commands.run("start", view.retryStart),
        });
      }
      break;
    case "off":
      actions.push({
        action: "turnOn",
        label: gt`Turn on ${{ product: MESH_PRODUCT }}`,
        icon: "bolt.circle",
        run: () => void commands.run("turnOn", () => settled(turnOn(undefined))),
      });
      break;
    case "signIn": {
      // `login` asks Tailscale for a sign-in link; the status carries it, and it opens in the browser.
      const newLink: StageAction = {
        action: "newLink",
        label: authUrl === null ? gt`Get a sign-in link` : gt`Get a new sign-in link`,
        icon: "arrow.clockwise",
        run: () => void commands.run("newLink", () => NoliMesh.login()),
      };
      if (authUrl === null) {
        actions.push(newLink);
        break;
      }
      actions.push(
        {
          action: "signIn",
          label: gt`Sign in to Tailscale`,
          icon: "globe",
          run: () =>
            void commands.run("signIn", async () => {
              if (!(await tryOpenExternalUrl(authUrl, "provider-auth"))) {
                throw new Error("The browser did not open.");
              }
            }),
        },
        newLink,
      );
      break;
    }
    case "policy":
    case "failed":
      actions.push({
        action: "restart",
        label: gt`Try again`,
        icon: "arrow.triangle.2.circlepath",
        run: restart,
      });
      break;
  }
  const waiting =
    stage.kind === "starting" ||
    stage.kind === "approval" ||
    (stage.kind === "signIn" && authUrl === null);
  const canTurnOff = status?.enabled === true && stage.kind !== "startFailed";

  return (
    <View className="gap-3">
      <SettingsSection title={gt`This device`} footer={copy.body}>
        <ListRowLayout
          icon={THIS_DEVICE_SYMBOL}
          label={copy.title}
          description={status?.name || undefined}
          accessory={waiting ? <AppActivityIndicator /> : undefined}
        />
        {copy.detail ? (
          <View className="px-4 pb-3">
            <Text selectable textRole="caption" className="font-mono text-foreground-muted">
              {copy.detail}
            </Text>
          </View>
        ) : null}
        {actions.map((action) => (
          <ListActionRow
            key={action.action + action.label}
            icon={action.icon}
            label={action.label}
            loading={commands.busy === action.action}
            disabled={commands.busy !== null}
            onPress={action.run}
          />
        ))}
        {canTurnOff ? (
          <ListActionRow
            icon="slash.circle"
            label={gt`Turn off ${{ product: MESH_PRODUCT }}`}
            description={gt`Every machine disconnects until you turn it on again.`}
            loading={commands.busy === "turnOff"}
            disabled={commands.busy !== null}
            onPress={() => void commands.run("turnOff", () => settled(turnOff(undefined)))}
          />
        ) : null}
      </SettingsSection>
    </View>
  );
}
