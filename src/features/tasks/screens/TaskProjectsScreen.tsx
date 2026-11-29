import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { useMemo } from "react";

import { useInboxes, useServers } from "../../../data";
import { EmptyState } from "../../../ui/EmptyState";
import { ProjectIcon } from "../../projects/ProjectIcon";
import { ListRow } from "../../../ui/ListRow";
import { projectRepository, tasksAvailable, tasksUnavailableReason } from "../model/project";
import { TasksList, TasksScroll } from "../ui";

/**
 * Settings → Tasks: every project on the paired machines, by machine. A
 * project with a connected forge repository opens its Tasks; the rest say
 * what's missing. Servers without Tasks say how to get it.
 */
export function TaskProjectsScreen() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const servers = useServers();
  const ids = useMemo(
    () =>
      servers.filter((server) => tasksAvailable(server.features)).map((server) => server.machineId),
    [servers],
  );
  const inboxes = useInboxes(ids, { enabled: focused });
  if (!servers.length) {
    return (
      <TasksScroll centred testID="taskProjects.screen">
        <EmptyState
          title="No projects"
          detail="Projects on your paired machines appear here; open one to browse its tasks."
          testID="taskProjects.empty"
        />
      </TasksScroll>
    );
  }
  return (
    <TasksList
      parts={servers.map((server) => {
        if (!tasksAvailable(server.features)) {
          return {
            key: server.machineId,
            title: server.label,
            rows: [
              {
                key: "unsupported",
                render: () => (
                  <ListRow
                    label="Tasks isn't available"
                    description={
                      server.online
                        ? tasksUnavailableReason(server.features)
                        : `Connect ${server.label} to check whether it offers Tasks.`
                    }
                    testID={`taskProjects.unsupported.${server.machineId}`}
                  />
                ),
              },
            ],
          };
        }
        const projects = inboxes.get(server.machineId)?.projects ?? [];
        return {
          key: server.machineId,
          title: server.label,
          testID: `taskProjects.${server.machineId}`,
          rows: projects.length
            ? projects.map((project) => ({
                key: project.id,
                render: () => {
                  const repository = projectRepository(project);
                  return (
                    <ListRow
                      leading={
                        <ProjectIcon
                          machineId={server.machineId}
                          project={project}
                          testID={`taskProjects.project.${project.id}.icon`}
                        />
                      }
                      label={project.name}
                      description={
                        repository.state === "ready"
                          ? `${repository.identity.host}/${repository.identity.path}`
                          : repository.reason
                      }
                      disabled={repository.state !== "ready"}
                      onPress={() => {
                        navigation.dispatch(StackActions.popTo("Home"));
                        navigation.navigate("Tasks", {
                          machine: server.machineId,
                          project: project.id,
                        });
                      }}
                      testID={`taskProjects.project.${project.id}`}
                    />
                  );
                },
              }))
            : [{ key: "none", render: () => <ListRow label="No projects on this machine" /> }],
        };
      })}
      testID="taskProjects.screen"
    />
  );
}
