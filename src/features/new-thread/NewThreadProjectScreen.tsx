import type { Project, ProjectSource } from "@melonsmasher/noli-contracts";
import {
  StackActions,
  usePreventRemove,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useAppData, useInbox, useServer, useServerInfo } from "../../data";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ContextMenu, type ContextMenuItem } from "../../ui/ContextMenu";
import { EmptyState } from "../../ui/EmptyState";
import { Icon } from "../../ui/Icon";
import { IconButton } from "../../ui/IconButton";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { Screen } from "../../ui/Screen";
import { SearchField } from "../../ui/SearchField";
import { useTheme } from "../../ui/theme";
import { ProjectIcon } from "../projects/ProjectIcon";
import { useMachineSettings } from "./hooks";
import { useNow } from "../inbox/useNow";
import { machineAvailability } from "./model/machines";
import { describeFailure, unresolvedSentence } from "./model/outcome";
import {
  cloneStatus,
  forgeAccountChoices,
  matchesProjectSearch,
  type ForgeAccountChoice,
} from "./model/projects";
import { FolderPanel, ForgePanel, GitUrlPanel } from "./panels";
import { useAddProject } from "./useAddProject";

export interface NewThreadProjectParams extends Record<string, unknown> {
  readonly machine: string;
}

type Panel =
  | { readonly kind: "list" }
  | { readonly kind: "folder" }
  | { readonly kind: "git" }
  | { readonly kind: "forge"; readonly choice: ForgeAccountChoice };

/** The header's add-project menu: a remote folder, a Git URL, or a forge account. */
type AddChoice = "folder" | "git" | `forge:${string}`;

/**
 * New thread, step 2 (T3 `NewTaskRouteScreen`): "No project" first, then
 * the machine's projects with a search field, and a "+" in the header to add
 * a project (a new remote folder, a clone from a Git URL or a forge
 * account). Clones in progress stay listed with their progress and
 * Retry / Cancel.
 */
export function NewThreadProjectScreen({ route }: StaticScreenProps<NewThreadProjectParams>) {
  const machineId = route.params.machine;
  const navigation = useNavigation();
  const data = useAppData();
  const visible = useRouteVisible();
  const server = useServer(machineId);
  const inbox = useInbox(machineId, { enabled: visible });
  const info = useServerInfo(machineId, { enabled: visible }).info;
  const settings = useMachineSettings(machineId);
  const { busy, add, label } = useAddProject(machineId, settings);
  const [panel, setPanel] = useState<Panel>({ kind: "list" });
  const [problem, setProblem] = useState<string | null>(null);
  const [cloneProblem, setCloneProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const projects = useMemo(
    () => [...inbox.projects].sort((a, b) => a.name.localeCompare(b.name)),
    [inbox.projects],
  );
  const accounts = useMemo(() => forgeAccountChoices(info?.forges), [info?.forges]);
  const [search, setSearch] = useState("");
  const { colors } = useTheme();
  const baseDir = settings?.project_base_dir ?? null;

  // A thread `projects.add` opened: the guard below steps aside, then we go.
  const [leavingTo, setLeavingTo] = useState<string | null>(null);
  // Back from a panel returns to the list instead of leaving the step; a
  // completed add that opened a thread is not Back and passes.
  usePreventRemove(panel.kind !== "list" && leavingTo === null, () => {
    setPanel({ kind: "list" });
    setProblem(null);
  });
  useEffect(() => {
    if (leavingTo === null) return;
    navigation
      .getParent()
      ?.dispatch(StackActions.replace("Thread", { machine: machineId, thread: leavingTo }));
  }, [leavingTo, machineId, navigation]);

  const now = useNow();
  const availability = server ? machineAvailability(server, info?.agents, now) : null;
  const canAdd = panel.kind === "list" && availability?.selectable === true;
  const addItems = useMemo<ContextMenuItem<AddChoice>[]>(
    () => [
      {
        id: "folder",
        title: "New remote folder",
        subtitle: "Browse or create a folder on the machine",
      },
      { id: "git", title: "Clone from a Git URL" },
      ...accounts.map((choice): ContextMenuItem<AddChoice> => ({
        id: `forge:${choice.key}`,
        title: `Clone from ${choice.label}`,
        subtitle: choice.problem ?? choice.webBase,
        disabled: choice.problem !== null,
      })),
    ],
    [accounts],
  );
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: canAdd
        ? () => (
            <ContextMenu
              trigger="press"
              title="Add project"
              items={addItems}
              onSelect={(id: AddChoice) => {
                setProblem(null);
                if (id === "folder" || id === "git") return setPanel({ kind: id });
                const choice = accounts.find((account) => `forge:${account.key}` === id);
                if (choice) setPanel({ kind: "forge", choice });
              }}
              testID="newThread.addMenu"
            >
              {(open) => (
                <IconButton
                  icon="add"
                  accessibilityLabel="Add project"
                  onPress={open}
                  testID="newThread.add"
                />
              )}
            </ContextMenu>
          )
        : undefined,
    });
  }, [navigation, canAdd, addItems, accounts]);
  if (!server || !availability?.selectable) {
    return (
      <Screen testID="newThread.project">
        <Notice
          tone="warn"
          title={
            server
              ? `${server.label}: ${availability && !availability.selectable ? availability.reason : "unavailable"}`
              : "This machine isn't paired with this phone."
          }
          detail="Pick another machine, or wait for this one to connect."
          testID="newThread.project.unavailable"
        />
      </Screen>
    );
  }

  const openDraft = (project: string | undefined) =>
    navigation.navigate("NewThread", {
      screen: "NewThreadDraft",
      params: project === undefined ? { machine: machineId } : { machine: machineId, project },
    });

  const onAdd = async (source: ProjectSource, action: string) => {
    setProblem(null);
    const result = await add(source, action);
    if (!result) return;
    if (result.kind === "problem") {
      setProblem(result.message);
      return;
    }
    if (result.thread) {
      setLeavingTo(result.thread.id);
      return;
    }
    if (source.kind === "local_folder") {
      setPanel({ kind: "list" });
      openDraft(result.project.id);
      return;
    }
    // A clone runs on the machine; its row shows progress until it is ready.
    setPanel({ kind: "list" });
    setNotice(`Cloning ${result.project.name} on ${label}. Pick it once it's ready.`);
  };

  const cloneCommand = async (project: Project, retry: boolean) => {
    setCloneProblem(null);
    const action = retry ? "Retry clone" : "Cancel clone";
    try {
      const outcome = await data.mutate(
        machineId,
        retry
          ? { command: "projects.retry_clone", project_id: project.id }
          : { command: "projects.cancel_clone", project_id: project.id },
      );
      if (outcome.state === "failed")
        setCloneProblem(describeFailure(action, label, outcome.error));
      if (outcome.state === "unresolved") setCloneProblem(unresolvedSentence(action, label));
    } catch (error) {
      setCloneProblem(describeFailure(action, label, error));
    }
  };

  const panelProps = {
    machineId,
    machineLabel: label,
    busy,
    problem,
    onAdd: (s: ProjectSource, a: string) => void onAdd(s, a),
  };
  if (panel.kind === "folder") {
    return (
      <Screen testID="newThread.project">
        <FolderPanel {...panelProps} home={info?.home ?? null} />
      </Screen>
    );
  }
  if (panel.kind === "git") {
    return (
      <Screen testID="newThread.project">
        <GitUrlPanel {...panelProps} baseDir={baseDir} />
      </Screen>
    );
  }
  if (panel.kind === "forge") {
    return (
      <Screen testID="newThread.project">
        <ForgePanel {...panelProps} choice={panel.choice} baseDir={baseDir} />
      </Screen>
    );
  }

  const shown = projects.filter((project) => matchesProjectSearch(project, search));
  return (
    <Screen testID="newThread.project">
      {notice ? <Notice tone="info" title={notice} onPress={() => setNotice(null)} /> : null}
      {cloneProblem ? <Notice tone="bad" title={cloneProblem} /> : null}
      <ListSection>
        <ListRow
          leading={<Icon name="chat" color={colors.text2} />}
          label="No project"
          description="Start a thread without a project"
          onPress={() => openDraft(undefined)}
          testID="newThread.projectless"
        />
      </ListSection>
      {projects.length > 0 ? (
        <SearchField
          value={search}
          onChangeText={setSearch}
          placeholder="Search projects"
          accessibilityLabel="Search projects"
          testID="newThread.search"
        />
      ) : null}
      {projects.length === 0 ? (
        <EmptyState
          title={inbox.source === "none" ? "Loading projects" : "No projects yet"}
          detail={`Add a folder or a clone on ${label}, or start without a project.`}
          action={{
            label: "Add new project",
            onPress: () => setPanel({ kind: "folder" }),
            testID: "newThread.emptyAdd",
          }}
          testID="newThread.noProjects"
        />
      ) : shown.length === 0 ? (
        <EmptyState
          title="No matching projects"
          detail="Try a different project name or folder path."
          testID="newThread.noMatches"
        />
      ) : (
        <ListSection
          title={`Projects on ${label}`}
          footer="Folders and clones are created on the machine, never on this phone."
        >
          {shown.map((project) => {
            const clone = cloneStatus(project);
            return (
              <ListRow
                key={project.id}
                leading={
                  <ProjectIcon
                    machineId={machineId}
                    project={project}
                    size="option"
                    testID={`newThread.project.${project.id}.icon`}
                  />
                }
                label={project.name}
                description={
                  clone.kind === "ready"
                    ? project.path
                    : clone.kind === "cloning"
                      ? clone.text
                      : clone.error
                }
                labelTone={clone.kind === "failed" ? "bad" : undefined}
                onPress={clone.kind === "ready" ? () => openDraft(project.id) : undefined}
                accessory={
                  clone.kind === "ready" ? undefined : (
                    <View style={styles.cloneActions}>
                      {clone.kind === "failed" ? (
                        <Button
                          label="Retry"
                          tone="neutral"
                          onPress={() => void cloneCommand(project, true)}
                          testID={`newThread.project.retry.${project.id}`}
                        />
                      ) : null}
                      <Button
                        label="Cancel"
                        tone="neutral"
                        onPress={() => void cloneCommand(project, false)}
                        testID={`newThread.project.cancel.${project.id}`}
                      />
                    </View>
                  )
                }
                testID={`newThread.project.${project.id}`}
              />
            );
          })}
        </ListSection>
      )}
      {inbox.source === "cache" ? (
        <AppText variant="caption" tone="muted">
          Projects as last saved; refreshing from {label}.
        </AppText>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  cloneActions: { flexDirection: "row", gap: SPACE.xs },
});
