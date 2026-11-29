import { useMemo } from "react";

import { useServerInfos, useServers } from "../../data";
import { pendingApprovals, type PendingApproval } from "./model/approvals";
import { tasksAvailable } from "./model/project";

/**
 * Every live forge approval on the paired machines that offer Tasks, oldest
 * first. Read from each server's published `ServerInfo` (the shared `server`
 * stream), so this never adds a request; `enabled` opens those streams.
 */
export function usePendingApprovals(options: {
  readonly enabled: boolean;
}): readonly PendingApproval[] {
  const servers = useServers();
  const ids = useMemo(
    () =>
      servers.filter((server) => tasksAvailable(server.features)).map((server) => server.machineId),
    [servers],
  );
  const infos = useServerInfos(ids, { enabled: options.enabled });
  return useMemo(
    () =>
      ids
        .flatMap((id) => pendingApprovals(id, infos.get(id)?.info ?? null))
        .sort((left, right) => left.createdMs - right.createdMs),
    [ids, infos],
  );
}
