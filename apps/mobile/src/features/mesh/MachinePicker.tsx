import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";

import { NoliMesh, type NodeStatus } from "../../../modules/noli-mesh";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SettingsSection } from "../settings/components/SettingsSection";
import type { MeshCommands } from "./hooks";
import { pickerList } from "./pairing";

/**
 * Step 3 of pairing: the machines already paired, then the Noli machines discovery found on the
 * tailnet, each with Pair. Opening the list is the user asking to look, once; it never repeats
 * on its own.
 */
export function MachinePicker(props: {
  readonly status: NodeStatus;
  readonly commands: MeshCommands;
  readonly onPair: (peerId: string) => void;
  /** Offers "Scan a pairing code" when set. */
  readonly onScanCode?: (() => void) | undefined;
  /**
   * Probes the tailnet as the list opens; false while a Pair again is about to start, which the
   * probe would hold up as busy. Its own button probes after.
   */
  readonly lookFirst?: boolean;
}) {
  const gt = useGT();
  const { commands } = props;
  const [searched, setSearched] = useState(false);
  const [pairingWith, setPairingWith] = useState<string | null>(null);
  const list = pickerList(props.status);
  const searching = commands.busy === "discover";

  const discover = () =>
    void commands.run("discover", () => NoliMesh.discover()).then((ok) => ok && setSearched(true));
  // Once, by itself: a probe that fails leaves the list's own button, not a retry loop.
  const looked = useRef(false);
  const lookOnce = useEffectEvent(() => {
    if (looked.current || searched) return;
    looked.current = true;
    discover();
  });
  // Not while a Pair again it held back for is about to start, nor while another command runs
  // (the probe would be refused as busy, and not asked again).
  const mayLook = props.lookFirst !== false && commands.busy === null;
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- asks the native node to probe the tailnet once, when the list opens or as soon as it may
  useEffect(() => {
    if (mayLook) lookOnce();
  }, [mayLook]);

  const presence = (online: boolean | null) =>
    online === true
      ? gt({ context: "a machine seen on the tailnet now" })`Online`
      : online === false
        ? gt({ context: "a machine not on the tailnet now" })`Offline`
        : gt`Not seen on the tailnet`;

  return (
    <View className="gap-6">
      {list.paired.length > 0 ? (
        <SettingsSection title={gt({ context: "machines already paired with this phone" })`Paired`}>
          {list.paired.map((machine) => (
            <ListRowLayout
              key={machine.instanceId}
              icon="desktopcomputer"
              label={machine.name}
              description={presence(machine.online)}
            />
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection
        title={gt`Noli machines on your tailnet`}
        footer={
          searched && !searching && list.discovered.length === 0
            ? gt`None found. A machine shows here only while Noli runs on it, with Noli Mesh on in its Settings › Environments › Noli Mesh. Check too that your tailnet lets this device reach it.`
            : gt`Each machine approves this device in its own Noli app. Pairing one grants nothing on the others.`
        }
      >
        {list.discovered.map((machine) => (
          <ListRowLayout
            key={machine.instanceId}
            icon="desktopcomputer"
            label={machine.name}
            description={
              machine.matches === null
                ? undefined
                : machine.matchOnline
                  ? gt`Same name or tailnet device as the paired ${{ machine: machine.matches }}, which answers too, so this is another machine.`
                  : gt`Same name or tailnet device as the paired ${{ machine: machine.matches }}, with a new key. Pair it only if Noli was reset or reinstalled there.`
            }
            accessory={
              <Button
                size="compact"
                tone={machine.matches === null || machine.matchOnline ? "primary" : "secondary"}
                label={gt`Pair`}
                accessibilityLabel={gt`Pair with ${{ machine: machine.name }}`}
                disabled={commands.busy !== null}
                loading={commands.busy === "pair" && pairingWith === machine.peerId}
                onPress={() => {
                  setPairingWith(machine.peerId);
                  props.onPair(machine.peerId);
                }}
              />
            }
          />
        ))}
        {searching ? (
          <ListRowLayout
            label={gt`Looking for Noli machines…`}
            accessory={<AppActivityIndicator />}
          />
        ) : (
          <ListActionRow
            icon="magnifyingglass"
            label={gt`Look for machines again`}
            disabled={commands.busy !== null}
            onPress={discover}
          />
        )}
        {props.onScanCode === undefined ? null : (
          <ListActionRow
            icon="qrcode.viewfinder"
            label={gt`Scan a pairing code`}
            disabled={commands.busy === "pair"}
            onPress={props.onScanCode}
          />
        )}
      </SettingsSection>
    </View>
  );
}
