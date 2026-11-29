/** The thread header's menu, with its Tasks entry, for projects on each forge. Test-only. */
import type { Project } from "@melonsmasher/noli-contracts";
import type { StaticScreenProps } from "@react-navigation/native";
import { View } from "react-native";

import { ThreadHeaderActions } from "../../../screens/ThreadScreen";
import { NOLI_MOBILE } from "./session";

export const GITLAB_PROJECT = NOLI_MOBILE;
export const GITHUB_PROJECT: Project = {
  ...NOLI_MOBILE,
  id: "p-noli-github",
  name: "noli-github",
  repository: {
    ...NOLI_MOBILE.repository!,
    forge: "github",
    host: "github.com",
    key: "github.com/melonsmasher/noli",
    origin: "https://github.com",
    path: "MelonSmasher/noli",
    remote: "git@github.com:MelonSmasher/noli.git",
    stable: { provider: "github", repository_id: "1", node_id: "R_1" },
    web_url: "https://github.com/MelonSmasher/noli",
  },
};
/** A Git project on a host Noli doesn't recognise as GitHub or GitLab. */
export const UNKNOWN_FORGE_PROJECT: Project = {
  ...NOLI_MOBILE,
  id: "p-gitea",
  name: "gitea-project",
  repository: {
    ...NOLI_MOBILE.repository!,
    forge: null,
    host: "git.example.org",
    key: "git.example.org/team/project",
    origin: null,
    path: "team/project",
    remote: "git@git.example.org:team/project.git",
    stable: null,
    web_url: null,
  },
};

/** A route showing only the thread header's actions for a thread in `project`. */
export function ThreadMenuProbe({
  route,
}: StaticScreenProps<{ machine: string; project: string }>) {
  return (
    <View style={{ padding: 16, alignItems: "flex-start" }} testID="probe.menu">
      <ThreadHeaderActions
        params={{ machine: route.params.machine, thread: "t1" }}
        project={route.params.project}
        onFind={() => undefined}
      />
    </View>
  );
}
