import { useContext, useMemo } from "react";

import { AppDataContext } from "../../data";
import type { LocalData } from "./recovery";

/**
 * The phone's per-server data as forget and reset need it.
 * Both delete drafts too: a forgotten server can't receive them, and a reset
 * phone is a new controller. Read only when the user forgets or resets, so
 * the screen renders like every passive data hook while the data layer is
 * absent (render tests) and fails the action, never the render.
 */
export function useLocalData(): LocalData {
  const app = useContext(AppDataContext);
  return useMemo(() => {
    const require = () => {
      if (!app) throw new Error("The phone's data layer isn't running.");
      return app;
    };
    return {
      forgetServer: async (machineId: string) =>
        require().forgetServer(machineId, { drafts: "delete" }),
      clearCache: async () => require().clearCache({ drafts: "delete" }),
    };
  }, [app]);
}
