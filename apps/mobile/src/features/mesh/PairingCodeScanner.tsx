import type { MeshPairingHintProblem } from "@noli/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Linking, View } from "react-native";

import {
  type CameraAccess,
  QrScannerView,
  requestCameraAccess,
} from "../../../modules/noli-qr-scanner";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { type CodeMatch, refusalCopy } from "./pairing-code";

/** Where a scan is: the camera, a code being looked for, or why it stopped. */
export type ScanState =
  | { readonly kind: "off" }
  /**
   * The scanned machine's pairing is starting, or started and not yet reported by status: the
   * machine list stays away meanwhile, so its discovery does not hold up the comparison.
   */
  | { readonly kind: "pairing"; readonly requestId: string | null }
  | { readonly kind: "camera" }
  | { readonly kind: "looking"; readonly instanceId: string; readonly expiresMs: number }
  | { readonly kind: "refused"; readonly problem: MeshPairingHintProblem };

/**
 * Scanning a machine's pairing code, in place of the machine list. The code only picks the
 * machine: the flow then pairs it, and the emoji comparison and the machine's approval still run.
 */
export function ScanPanel(props: {
  readonly state: Exclude<ScanState, { readonly kind: "off" } | { readonly kind: "pairing" }>;
  /** What the code names among the machines found, while looking. */
  readonly match: CodeMatch | null;
  readonly busy: boolean;
  readonly onCode: (text: string) => void;
  readonly onLookAgain: () => void;
  readonly onScanAgain: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { state, match } = props;
  const back = <Button tone="secondary" label={gt`Back to the list`} onPress={props.onClose} />;
  const scanAgain = (
    <Button tone="secondary" label={gt`Scan another code`} onPress={props.onScanAgain} />
  );

  return (
    <View className="gap-4">
      <View className="gap-1 px-1">
        <Text
          textRole="title"
          className="font-noli-bold text-foreground"
          accessibilityRole="header"
        >
          {gt`Scan a pairing code`}
        </Text>
        <Text textRole="body" className="text-foreground-muted">
          {gt`On the machine, open Settings › Environments › Noli Mesh and choose Show code under Pair a phone. The code only picks the machine: you still compare the emoji, and the machine approves this device.`}
        </Text>
      </View>
      {state.kind === "camera" ? (
        <CameraStage onCode={props.onCode} onClose={props.onClose} />
      ) : null}
      {state.kind === "refused" ? (
        <View className="gap-3">
          <Notice tone="danger" message={refusalCopy(state.problem, resolve)} />
          <View className="flex-row flex-wrap gap-3">
            <Button tone="primary" label={gt`Scan again`} onPress={props.onScanAgain} />
            {back}
          </View>
        </View>
      ) : null}
      {state.kind === "looking" &&
      (match === null || match.kind === "looking" || match.kind === "found") ? (
        <View className="gap-3">
          <View className="flex-row items-center gap-3 px-1 py-4">
            <AppActivityIndicator />
            <Text textRole="body" className="text-foreground">
              {gt`Looking for that machine on your tailnet…`}
            </Text>
          </View>
          <View className="flex-row flex-wrap gap-3">{back}</View>
        </View>
      ) : null}
      {state.kind === "looking" && match?.kind === "paired" ? (
        <View className="gap-3">
          <Notice message={gt`This device is already paired with ${{ machine: match.name }}.`} />
          <View className="flex-row flex-wrap gap-3">
            {scanAgain}
            {back}
          </View>
        </View>
      ) : null}
      {state.kind === "looking" && match?.kind === "notFound" ? (
        <View className="gap-3">
          <Notice
            message={gt`That machine isn't on your tailnet right now. Noli must be running on it with Noli Mesh on, and your tailnet must let this device reach it.`}
          />
          <View className="flex-row flex-wrap gap-3">
            <Button
              tone="primary"
              label={gt`Look again`}
              disabled={props.busy}
              onPress={props.onLookAgain}
            />
            {scanAgain}
            {back}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Asks for the camera when the user chose to scan, never before, then reads one code. */
function CameraStage(props: {
  readonly onCode: (text: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [access, setAccess] = useState<CameraAccess | "asking">("asking");
  // The camera's own error text is not translated: it is noted, and worded here.
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- asks the system for the camera once, when the user chose to scan
  useEffect(() => {
    let current = true;
    void requestCameraAccess().then(
      (answer) => current && setAccess(answer),
      () => current && setAccess("unavailable"),
    );
    return () => {
      current = false;
    };
  }, []);

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- asks again each time the app comes back while access is blocked: the user may have allowed it in Settings
  useEffect(() => {
    if (access !== "blocked") return;
    let current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void requestCameraAccess().then(
        (answer) => current && setAccess(answer),
        () => undefined,
      );
    });
    return () => {
      current = false;
      subscription.remove();
    };
  }, [access]);

  if (access === "asking") {
    return (
      <View className="items-center py-8">
        <AppActivityIndicator />
      </View>
    );
  }
  if (access !== "granted" || failed) {
    const message = failed
      ? gt`The camera stopped. Scan again, or pick the machine from the list.`
      : access === "blocked"
        ? gt`Camera access is off for Noli. Allow it in Settings to scan a pairing code, or pick the machine from the list.`
        : access === "denied"
          ? gt`Noli needs the camera to scan a pairing code. You can allow it next time, or pick the machine from the list.`
          : gt`This build of Noli can't scan. Pick the machine from the list.`;
    return (
      <View className="gap-3">
        <Notice tone="danger" message={message} />
        <View className="flex-row flex-wrap gap-3">
          {access === "blocked" ? (
            <Button
              tone="primary"
              label={gt`Open Settings`}
              onPress={() => void Linking.openSettings()}
            />
          ) : null}
          {failed ? (
            <Button tone="primary" label={gt`Scan again`} onPress={() => setFailed(false)} />
          ) : null}
          <Button tone="secondary" label={gt`Back to the list`} onPress={props.onClose} />
        </View>
      </View>
    );
  }
  return (
    <View className="gap-3">
      <View className="overflow-hidden rounded-xl bg-grouped-card">
        <QrScannerView
          active
          onCode={props.onCode}
          onCameraError={() => setFailed(true)}
          accessibilityLabel={gt`Camera viewfinder. Point it at the pairing code on the machine's screen; it is read automatically.`}
          style={{ width: "100%", aspectRatio: 1 }}
        />
      </View>
      <View className="flex-row flex-wrap gap-3">
        <Button tone="secondary" label={gt`Cancel`} onPress={props.onClose} />
      </View>
    </View>
  );
}
