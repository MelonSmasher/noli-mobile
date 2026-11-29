import type { NativeSetting } from "@melonsmasher/noli-contracts";
import { useEffect, useState } from "react";

import type { ComposerPort } from "../port";

export interface ApprovalDefault {
  readonly setting: NativeSetting | null;
  readonly loading: boolean;
  readonly error: string;
}

/** Read only the selected machine/profile; late answers never cross a selection change. */
export function useApprovalDefault(
  machineId: string,
  profile: string | null,
  enabled: boolean,
  call: ComposerPort["call"],
): ApprovalDefault {
  const key = enabled ? JSON.stringify([machineId, profile]) : null;
  const [settled, setSettled] = useState<{
    readonly key: string | null;
    readonly value: ApprovalDefault | null;
  }>({ key, value: null });
  if (settled.key !== key) setSettled({ key, value: null });
  useEffect(() => {
    if (key === null) return;
    let current = true;
    const load = async () => {
      let selectedProfile = profile;
      if (selectedProfile === null) {
        const settings = await call(machineId, { command: "settings.get" });
        if (!current) return;
        if (settings.command !== "settings.get") {
          throw new Error("The machine returned an unexpected settings result.");
        }
        selectedProfile = settings.result.omp?.default_profile ?? "default";
      }
      const result = await call(machineId, {
        command: "omp.control",
        profile: selectedProfile,
        request: { action: "settings" },
      });
      if (!current) return;
      if (
        result.command !== "omp.control" ||
        result.result.kind !== "settings" ||
        result.result.data.profile !== selectedProfile
      ) {
        throw new Error("The machine returned an unexpected approval settings result.");
      }
      const setting = result.result.data.settings.find(
        (entry) => entry.key === "tools.approvalMode",
      );
      setSettled({
        key,
        value: {
          setting: setting ?? null,
          loading: false,
          error: "The machine did not report a recognized approval mode.",
        },
      });
    };
    void load().catch((cause: unknown) => {
      if (current) {
        setSettled({
          key,
          value: {
            setting: null,
            loading: false,
            error: cause instanceof Error ? cause.message : String(cause),
          },
        });
      }
    });
    return () => {
      current = false;
    };
    // The machine/profile key identifies the read, not the caller's render-bound function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (key === null) {
    return { setting: null, loading: false, error: "Connect to read the machine's approval mode." };
  }
  return settled.key === key && settled.value
    ? settled.value
    : { setting: null, loading: true, error: "" };
}
