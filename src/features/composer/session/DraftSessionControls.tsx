import type { ModelCatalog, ThreadSettings, UiCommand } from "@melonsmasher/noli-contracts";
import { useCallback, useState } from "react";

import { useAppData, useGateway, useServer, useServerInfo } from "../../../data";
import { composerPreferences, useComposerPreferences } from "../preferences";
import {
  changeDraftSettings,
  initialDraftSettings,
  profileCatalog,
  refreshDraftSettings,
} from "./draft-settings";
import { AUTO_MODEL, type SessionChange, type SessionDisabled } from "./settings";
import { SessionControlsView } from "./SessionControlsView";
import { useApprovalDefault } from "./useApprovalDefault";

export interface DraftSession {
  /** What `threads.create` carries. */
  readonly settings: ThreadSettings;
  readonly catalog: ModelCatalog | null;
  readonly change: (change: SessionChange) => void;
}

/**
 * A new thread's session settings on `machineId`, defaulting from the
 * machine: its OMP `profile` (from `settings.get`; null until read) and that
 * profile's model catalog. Picks stay local until the thread is created.
 */
export function useDraftSession(
  machineId: string,
  profile: string | null,
  options: { readonly enabled?: boolean } = {},
): DraftSession {
  const info = useServerInfo(machineId, { enabled: options.enabled ?? true }).info;
  const catalog = profileCatalog(info?.model_catalogs, profile);
  const [state, setState] = useState(() => ({
    draft: initialDraftSettings(profile, catalog),
    profile,
    catalog,
  }));
  let current = state;
  if (state.profile !== profile || state.catalog !== catalog) {
    // The machine's defaults moved: adjust during render (no effect pass).
    current = { draft: refreshDraftSettings(state.draft, profile, catalog), profile, catalog };
    setState(current);
  }
  const change = useCallback(
    (next: SessionChange) =>
      setState((latest) => ({
        ...latest,
        draft: changeDraftSettings(latest.draft, next, latest.catalog),
      })),
    [],
  );
  return { settings: current.draft.settings, catalog, change };
}

/**
 * The session controls of a thread not created yet (desktop SessionControls
 * over `pendingChat`): the same pills and sheets as a thread's, applied to
 * the draft's settings. `locked` once the create is under way or done.
 */
export function DraftSessionControls({
  machineId,
  session,
  locked,
  enabled = true,
}: {
  readonly machineId: string;
  readonly session: DraftSession;
  readonly locked: boolean;
  readonly enabled?: boolean;
}) {
  const { modelSort } = useComposerPreferences();
  const data = useAppData();
  const call = useCallback(
    (target: string, command: UiCommand) => data.call(target, { command }),
    [data],
  );
  const online = useServer(machineId)?.online ?? false;
  const policy = useGateway(machineId, { enabled }).policy?.policy ?? null;
  const { settings, catalog, change } = session;
  const approvalDefault = useApprovalDefault(
    machineId,
    settings.profile ?? null,
    enabled && online && settings.approval === "agent_default",
    call,
  );
  const blocked = locked || !online;
  const selectingAuto = settings.model === AUTO_MODEL;
  const disabled: SessionDisabled = {
    model: blocked,
    effort: blocked || selectingAuto,
    approval: blocked,
    context: blocked,
    prewalk: blocked || selectingAuto,
  };
  return (
    <SessionControlsView
      settings={settings}
      catalog={catalog}
      policy={policy}
      approvalDefault={approvalDefault}
      live={null}
      thread={null}
      disabled={disabled}
      autoModelAvailable={!locked}
      sort={modelSort}
      onSort={(sort) => composerPreferences.set({ modelSort: sort })}
      onChange={change}
    />
  );
}
