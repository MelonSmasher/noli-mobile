import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@noli/contracts";
import { useIsFocused } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { requestMachineUpdate, serverUpdateAtom } from "../../connection/mesh/machines";
import { serverUpdateOffered } from "../../connection/mesh/server-update";
import { useAppForeground } from "../../lib/appState";
import { useAtomCommand } from "../../state/use-atom-command";
import { type MeshCommands, settled } from "./hooks";
import { serverUpdateText } from "./server-update-text";

interface ServerUpdateProps {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string;
  /** The version its session refused, as its version skew names it. */
  readonly refusedVersion: string;
  readonly machine: string;
  readonly commands: MeshCommands;
}

/**
 * Under a machine that runs an older Noli: its own update, and Update where it can start one.
 * Asked only while it shows, so a hidden screen or a backgrounded app polls nothing.
 */
export function ServerUpdate(props: ServerUpdateProps) {
  const focused = useIsFocused();
  const foreground = useAppForeground();
  return focused && foreground ? <FollowedServerUpdate {...props} /> : null;
}

function FollowedServerUpdate(props: ServerUpdateProps) {
  const gt = useGT();
  const resolve = useMessages();
  const registry = useContext(RegistryContext);
  const atom = serverUpdateAtom(props.environmentId, props.instanceId, props.refusedVersion);
  const result = useAtomValue(atom);
  const request = useAtomCommand(requestMachineUpdate, { reportFailure: false });
  // Commands run one at a time, but only this machine's button shows it is the one asked.
  const [asking, setAsking] = useState(false);
  if (!AsyncResult.isSuccess(result)) return null;
  const text = serverUpdateText(result.value, resolve);
  const offered = serverUpdateOffered(result.value);
  if (text === null && !offered) return null;
  const update = () =>
    void props.commands.run("update", () => {
      setAsking(true);
      // Read again either way: a refusal answers why, and a start is followed until it ends.
      return settled(request(props.instanceId)).finally(() => {
        setAsking(false);
        registry.refresh(atom);
      });
    });
  return (
    <View className="gap-2 pt-1">
      {text === null ? null : (
        <AppText textRole="footnote" className="text-foreground-muted">
          {text}
        </AppText>
      )}
      {offered ? (
        <View className="flex-row">
          <Button
            size="compact"
            tone="primary"
            label={gt`Update Noli`}
            accessibilityLabel={gt`Update Noli on ${{ machine: props.machine }}`}
            loading={asking}
            disabled={props.commands.busy !== null}
            onPress={update}
          />
        </View>
      ) : null}
    </View>
  );
}
