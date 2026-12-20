import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@noli/contracts";
import { useIsFocused, useNavigation, useNavigationState } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Keyboard } from "react-native";

import { useAppForeground } from "../../lib/appState";
import { ThreadStatusLine } from "./thread-context-divider";
import { backgroundWorkSheetCovers, threadHasDocker, watchesThreadDocker } from "./thread-docker";
import { useThreadDockerLane, useThreadDockerSignals } from "./useThreadDocker";

/**
 * The thread's Docker line, for a thread whose only background things are its containers: it
 * opens the Background work sheet. Its own component, so focus, app state and Docker updates
 * re-render this line and not the thread. Mounted only for a machine that serves Docker.
 */
export function ThreadDockerStatusLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly detailRef: ScopedThreadRef | null;
  readonly latestRunId: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const coveredBySheet = useNavigationState((state) =>
    backgroundWorkSheetCovers(state, props.environmentId, props.threadId),
  );
  const active = useAppForeground();
  const lane = useThreadDockerLane({
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: props.projectId,
    watch: watchesThreadDocker({
      servesDocker: true,
      focused: focused || coveredBySheet,
      active,
    }),
  });
  const signals = useThreadDockerSignals(props.detailRef);
  const containers = lane?.counts.containers ?? 0;
  if (!threadHasDocker({ containers, signals, latestRunId: props.latestRunId })) return null;
  const running = lane?.counts.running ?? 0;
  const label = [
    gt({ context: "thread details section" })`Docker`,
    running > 0 ? gt`${{ count: running }} running` : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <ThreadStatusLine
      line={{
        key: "docker",
        icon: "cube",
        label,
        onOpen: () => {
          Keyboard.dismiss();
          navigation.navigate("ThreadBackgroundWork", {
            environmentId: props.environmentId,
            threadId: props.threadId,
          });
        },
      }}
    />
  );
}
