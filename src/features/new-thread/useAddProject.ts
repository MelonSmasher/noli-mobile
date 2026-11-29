import type { Project, ProjectSource, Settings, ThreadSummary } from "@melonsmasher/noli-contracts";
import { useCallback, useRef, useState } from "react";

import { useAppData, useServer } from "../../data";
import { defaultThreadSettings, projectsAddCommand } from "./model/create";
import { describeFailure, resultOf, unresolvedSentence } from "./model/outcome";

export type AddProjectResult =
  | { readonly kind: "added"; readonly project: Project; readonly thread: ThreadSummary | null }
  | { readonly kind: "problem"; readonly message: string };

/**
 * `projects.add` through the journal. One add at a time; the returned
 * problem names the machine. Paths are always on that machine.
 */
export function useAddProject(machineId: string, settings: Settings | null) {
  const data = useAppData();
  const label = useServer(machineId)?.label ?? machineId;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const add = useCallback(
    async (source: ProjectSource, action: string): Promise<AddProjectResult | null> => {
      if (running.current) return null;
      running.current = true;
      setBusy(true);
      try {
        const outcome = await data.mutate(
          machineId,
          projectsAddCommand(source, defaultThreadSettings(settings)),
        );
        if (outcome.state === "unresolved") {
          return { kind: "problem", message: unresolvedSentence(action, label) };
        }
        if (outcome.state === "failed") {
          return { kind: "problem", message: describeFailure(action, label, outcome.error) };
        }
        if (outcome.result === null) {
          // It ran; the project appears in the machine's project list.
          return {
            kind: "problem",
            message: `${action} ran on ${label}, but its result is no longer available. Pick the project from the list.`,
          };
        }
        const added = resultOf(outcome.result, "projects.add")?.result;
        if (!added)
          return { kind: "problem", message: `${action} on ${label}: unexpected answer.` };
        return { kind: "added", project: added.project, thread: added.thread ?? null };
      } catch (error) {
        return { kind: "problem", message: describeFailure(action, label, error) };
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [data, machineId, label, settings],
  );
  return { busy, add, label };
}
