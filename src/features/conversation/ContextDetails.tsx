import type { ContextReference } from "@melonsmasher/noli-presentation/composer";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useEffect, useRef, useState } from "react";
import { Linking, Modal, StyleSheet, View } from "react-native";

import { useAppData, useServer } from "../../data";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { SPACE } from "../../ui/metrics";
import { SheetScreen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { linkTarget } from "./markdown/links";
import { copyText } from "./parts";

type Access = "checking" | "pending" | "active" | "revoked" | "expired" | "unavailable";

const ACCESS_TEXT: Record<Access, string> = {
  checking: "Checking live access…",
  pending: "Live access is pending a successfully submitted message.",
  active:
    "Live read access is available. The excerpt below is the captured snapshot, not current history.",
  revoked: "Live access revoked. The captured excerpt remains below.",
  expired: "Live access expired. The captured excerpt remains below.",
  unavailable: "Live access is unavailable. The captured excerpt remains below.",
};

/** Where "Open source" goes (desktop ContextDetails.svelte `navigate`), or null. */
export function contextDestination(
  reference: ContextReference,
  current: { readonly machineId: string; readonly threadId: string },
):
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "web"; readonly href: string }
  | { readonly kind: "thread"; readonly machineId: string; readonly threadId: string }
  | null {
  const { source } = reference;
  if (
    source.path &&
    source.machineId &&
    source.threadId &&
    reference.kind !== "git" &&
    reference.kind !== "workspace"
  )
    return { kind: "path", path: source.path };
  if (source.url) {
    // The provider policy: http(s) only, no credentials, nothing parsed two ways.
    const target = linkTarget(source.url, "provider");
    return target?.kind === "web" ? { kind: "web", href: target.href } : null;
  }
  if (
    source.machineId &&
    source.threadId &&
    (source.machineId !== current.machineId || source.threadId !== current.threadId)
  )
    return { kind: "thread", machineId: source.machineId, threadId: source.threadId };
  return null;
}

/**
 * A captured context reference (desktop ContextDetails.svelte): label, kind,
 * mode and capture time; for a live thread reference its access state with
 * Revoke; the source fields; the comment and the captured excerpt as plain
 * text; and Open source. The phone has no workspace file viewer, so a file
 * source offers its path to copy; a web source opens in the browser; another
 * thread opens in the app.
 */
export function ContextDetails({
  reference,
  machineId,
  threadId,
  onClose,
}: {
  readonly reference: ContextReference;
  /** The conversation the reference was tapped in. */
  readonly machineId: string;
  readonly threadId: string;
  readonly onClose: () => void;
}) {
  const { colors } = useTheme();
  const data = useAppData();
  const navigation = useNavigation();
  const { source } = reference;
  const device = useServer(source.machineId ?? "");
  const online = device?.online ?? false;
  const live =
    reference.kind === "thread" &&
    reference.mode === "live" &&
    !!source.machineId &&
    !!source.threadId &&
    !!source.referenceId;
  // The machine's answer for this reference while online; "checking" until it comes.
  const [answer, setAnswer] = useState<{ readonly key: string; readonly access: Access } | null>(
    null,
  );
  const key = `${source.machineId}/${source.threadId}/${source.referenceId}`;
  const access: Access = !online ? "unavailable" : answer?.key === key ? answer.access : "checking";
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped when a revoke starts (desktop `statusGeneration`): a status read
  // already in flight then answers for an older state and is dropped, so it
  // can't turn a revoked reference back to active.
  const generation = useRef(0);

  useEffect(() => {
    if (!live || !online) return;
    let cancelled = false;
    const asked = ++generation.current;
    const current = () => !cancelled && asked === generation.current;
    data
      .call(source.machineId!, {
        command: {
          command: "context.reference_status",
          thread_id: source.threadId!,
          reference_id: source.referenceId!,
        },
      })
      .then(
        (result) => {
          if (current())
            setAnswer({
              key,
              access:
                result.command === "context.reference_status" ? result.result.state : "unavailable",
            });
        },
        () => {
          if (current()) setAnswer({ key, access: "unavailable" });
        },
      );
    return () => {
      cancelled = true;
    };
  }, [data, live, online, key, source.machineId, source.threadId, source.referenceId]);

  const revoke = async () => {
    generation.current++;
    setRevoking(true);
    setError(null);
    try {
      const outcome = await data.mutate(source.machineId!, {
        command: "context.reference_revoke",
        thread_id: source.threadId!,
        reference_id: source.referenceId!,
      });
      if (outcome.state === "succeeded") setAnswer({ key, access: "revoked" });
      else if (outcome.state === "failed") setError(outcome.error.message);
      else setError("The machine didn't confirm the revocation. Check again before relying on it.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRevoking(false);
    }
  };

  const destination = contextDestination(reference, { machineId, threadId });
  const open = () => {
    if (!destination) return;
    setError(null);
    switch (destination.kind) {
      case "path":
        void copyText(destination.path);
        return;
      case "web":
        Linking.openURL(destination.href).then(onClose, (cause: unknown) =>
          setError(cause instanceof Error ? cause.message : String(cause)),
        );
        return;
      case "thread":
        onClose();
        navigation.dispatch(
          StackActions.push("Thread", {
            machine: destination.machineId,
            thread: destination.threadId,
          }),
        );
        return;
    }
  };

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
      supportedOrientations={["portrait"]}
    >
      <SheetScreen title={reference.label} onClose={onClose} testID="context.details">
        <View style={styles.stack}>
          <AppText variant="footnote" tone="muted">
            {[
              reference.kind,
              reference.mode,
              reference.capturedAt ? new Date(reference.capturedAt).toLocaleString() : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </AppText>
          {reference.kind === "thread" ? (
            <AppText variant="footnote" tone="muted">
              Source: {device?.label ?? source.machineId ?? "Unknown device"}
            </AppText>
          ) : null}
          {reference.kind === "thread" && reference.mode === "live" ? (
            <AppText variant="footnote" accessibilityRole="text" testID="context.access">
              {!source.referenceId
                ? "Live read access will be authorized when you send. This draft grants no access."
                : ACCESS_TEXT[access]}
            </AppText>
          ) : reference.kind === "thread" ? (
            <AppText variant="footnote" tone="muted">
              Captured excerpt only, not current thread history.
            </AppText>
          ) : null}
          {live && access !== "revoked" && access !== "expired" ? (
            <Button
              label={revoking ? "Revoking…" : "Revoke live access"}
              tone="neutral"
              disabled={revoking || !online}
              onPress={() => void revoke()}
              testID="context.revoke"
            />
          ) : null}
          {Object.entries(source).map(([key, value]) => (
            <View key={key} style={styles.origin}>
              <AppText variant="caption" tone="muted">
                {key}
              </AppText>
              <AppText variant="caption" mono selectable style={styles.value}>
                {String(value)}
              </AppText>
            </View>
          ))}
          {reference.comment ? (
            <AppText variant="body" selectable>
              {reference.comment}
            </AppText>
          ) : null}
          <View style={[styles.excerpt, { backgroundColor: colors.groupedSection }]}>
            <AppText variant="footnote" mono selectable testID="context.text">
              {reference.text || "Live reference: contents have not been captured."}
            </AppText>
          </View>
          {destination ? (
            <Button
              label={
                destination.kind === "path"
                  ? "Copy path"
                  : destination.kind === "web"
                    ? "Open in browser"
                    : "Open thread"
              }
              onPress={open}
              testID="context.open"
            />
          ) : null}
          {error ? (
            <AppText variant="footnote" tone="bad" accessibilityRole="alert">
              {error}
            </AppText>
          ) : null}
        </View>
      </SheetScreen>
    </Modal>
  );
}

const styles = StyleSheet.create({
  stack: { gap: SPACE.sm },
  origin: { flexDirection: "row", gap: SPACE.xs, flexWrap: "wrap" },
  value: { flexShrink: 1 },
  excerpt: { borderRadius: 8, padding: SPACE.sm },
});
