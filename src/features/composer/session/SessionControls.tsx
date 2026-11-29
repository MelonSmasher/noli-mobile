import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../../ui/AppText";
import type { ComposerPort } from "../port";
import { composerPreferences, useComposerPreferences } from "../preferences";
import {
  chatAutoModelAvailable,
  sessionCommand,
  sessionDisabled,
  thinkingLevel,
  type SessionChange,
  type SessionChangeKind,
} from "./settings";
import { SessionControlsView } from "./SessionControlsView";
import { useApprovalDefault } from "./useApprovalDefault";

/**
 * The open thread's session controls: each change is a journaled
 * `session.set_*` mutation; the pill stays busy until the server answers and
 * shows the server's refusal verbatim. Nothing is applied optimistically —
 * the thread's settings update from the stream.
 */
export function SessionControls({ port }: { readonly port: ComposerPort }) {
  const { modelSort } = useComposerPreferences();
  const [pending, setPending] = useState<ReadonlySet<SessionChangeKind>>(new Set());
  const [error, setError] = useState("");
  const thread = port.thread;
  const settings = thread?.settings ?? null;
  const profile = settings?.profile ?? "default";
  const catalog = port.serverInfo?.model_catalogs?.[profile] ?? null;
  const autoModelAvailable = chatAutoModelAvailable(thread);
  const approvalDefault = useApprovalDefault(
    port.machineId,
    profile,
    port.online &&
      port.childId === null &&
      !!thread &&
      (!settings?.approval || settings.approval === "agent_default"),
    port.call,
  );
  if (!thread || port.childId !== null) return null;
  const disabled = sessionDisabled({
    online: port.online,
    thread,
    live: port.live,
    catalog,
    autoModelAvailable,
  });

  const change = async (next: SessionChange) => {
    const command =
      next.kind === "thinking"
        ? sessionCommand(port.threadId, {
            kind: "thinking",
            level: thinkingLevel(settings, catalog, port.live, next.level),
          })
        : sessionCommand(port.threadId, next);
    setPending((current) => new Set([...current, next.kind]));
    setError("");
    try {
      const outcome = await port.mutate(command);
      if (outcome.state === "failed") setError(outcome.error.message);
      else if (outcome.state === "unresolved")
        setError("The machine did not confirm this setting. Check it before changing it again.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending((current) => {
        const copy = new Set(current);
        copy.delete(next.kind);
        return copy;
      });
    }
  };

  return (
    <View>
      <SessionControlsView
        settings={settings}
        catalog={catalog}
        policy={port.policy}
        approvalDefault={approvalDefault}
        live={port.live}
        thread={thread}
        disabled={disabled}
        autoModelAvailable={autoModelAvailable}
        pending={pending}
        sort={modelSort}
        onSort={(sort) => composerPreferences.set({ modelSort: sort })}
        onChange={(next) => void change(next)}
      />
      {error ? (
        <AppText
          variant="caption"
          tone="bad"
          accessibilityRole="alert"
          testID="composer.session.error"
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}
