import type {
  ForgeBoardDefinition,
  ForgeBoardId,
  ForgeBoardItem,
  ForgeBoardList,
  ForgeBoardsResponse,
  ForgeProjectField,
  ForgeWriteProposal,
} from "@melonsmasher/noli-contracts";
import { approvalText } from "@melonsmasher/noli-presentation/forge";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { ListRow } from "../../../ui/ListRow";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { useCachedRead, useProjectSession, useTasksClient, type ReadySession } from "../hooks";
import { boardFieldProposal, boardMoveProposal, projectFieldValue } from "../model/proposals";
import { handleNumber, type ProjectParams } from "../routes";
import {
  ErrorNotice,
  Freshness,
  SessionGate,
  TasksList,
  TextArea,
  type TasksPart,
  type TasksRow,
} from "../ui";
import { usePrepare } from "../usePrepare";
import { sameValue } from "../model/equal";

/** The most board items read at once (boards are read-only, ≤50 items). */
const BOARD_ITEMS = 50;

/**
 * The project's GitHub Projects v2 boards or GitLab issue boards: one board
 * at a time, its items, and the board writes desktop offers (move between
 * GitLab lists, set a GitHub project field), each prepared for approval.
 */
export function BoardScreen({ route }: StaticScreenProps<ProjectParams>) {
  const { machine, project } = route.params;
  const session = useProjectSession(machine, project);
  return (
    <SessionGate
      machine={machine}
      session={session}
      subject={`${project}'s board`}
      testID="taskBoard.screen"
    >
      {(ready) => <Boards session={ready} />}
    </SessionGate>
  );
}

function Boards({ session }: { readonly session: ReadySession }) {
  const client = useTasksClient();
  const machineId = session.server.machineId;
  const ownerKey = JSON.stringify(session.owner);
  const [board, setBoard] = useState<ForgeBoardId | null>(null);
  const boards = useCachedRead<ForgeBoardsResponse>(
    machineId,
    `tasks/boards/${ownerKey}`,
    () =>
      client.read(machineId, {
        command: "forge.boards",
        owner: session.owner,
        request: { offline: false, read: { action: "discover", after: null } },
      }),
    { online: session.online },
  );
  const list =
    boards.value?.snapshot.data.type === "boards" ? boards.value.snapshot.data.value.items : [];
  const chosen = board ?? list[0]?.id ?? null;
  const shown = useBoard(session, chosen);
  return (
    <TasksList
      refreshing={boards.loading || shown.loading}
      onRefresh={
        session.online
          ? () => {
              // Pull to refresh reads discovery, the board's definition and its items again.
              boards.refresh();
              shown.refresh();
            }
          : undefined
      }
      header={
        boards.savedMs !== null || boards.error ? (
          <>
            <Freshness
              live={boards.live}
              savedMs={boards.savedMs}
              forge={boards.value?.snapshot.freshness}
            />
            <ErrorNotice error={boards.error} testID="taskBoard.error" />
          </>
        ) : undefined
      }
      parts={[
        list.length > 1 && {
          key: "boards",
          title: "Boards",
          rows: list.map((entry) => ({
            key: JSON.stringify(entry.id),
            render: () => (
              <ListRow
                label={approvalText(entry.name)}
                description={sameValue(entry.id, chosen) ? "Showing" : undefined}
                onPress={() => setBoard(entry.id)}
              />
            ),
          })),
        },
        boards.value !== null &&
          !list.length && {
            key: "empty",
            render: () => (
              <Notice
                tone="info"
                title="No boards"
                detail="This repository has no GitHub project or GitLab issue board."
                testID="taskBoard.empty"
              />
            ),
          },
        ...shown.parts,
      ]}
      testID="taskBoard.screen"
    />
  );
}

/** An item's open editor; it lives in the screen so scrolling the row away keeps it. */
interface ItemEdit {
  readonly id: string;
  readonly field: ForgeProjectField | null;
  readonly text: string;
  readonly problem: string | null;
}

/** The chosen board: its lists, the selected list's items and their editors. */
function useBoard(
  session: ReadySession,
  board: ForgeBoardId | null,
): { readonly parts: readonly (TasksPart | null)[]; readonly loading: boolean; refresh(): void } {
  const client = useTasksClient();
  const navigation = useNavigation();
  const machineId = session.server.machineId;
  const key = board ? `${JSON.stringify(session.owner)}/${JSON.stringify(board)}` : null;
  const definition = useCachedRead<ForgeBoardsResponse>(
    machineId,
    key ? `tasks/board/${key}` : null,
    () =>
      client.read(machineId, {
        command: "forge.boards",
        owner: session.owner,
        request: { offline: false, read: { action: "definition", board: board! } },
      }),
    { online: session.online },
  );
  const value =
    definition.value?.snapshot.data.type === "definition"
      ? definition.value.snapshot.data.value
      : null;
  const [listId, setListId] = useState<string | null>(null);
  const lists = value?.provider === "gitlab" ? value.lists : [];
  const currentList = lists.find((entry) => entry.id === listId) ?? lists[0] ?? null;
  const items = useCachedRead<ForgeBoardsResponse>(
    machineId,
    value ? `tasks/board/${key}/items/${currentList?.id ?? ""}` : null,
    () =>
      client.read(machineId, {
        command: "forge.boards",
        owner: session.owner,
        request: {
          offline: false,
          read: { action: "items", board: board!, after: null, list_id: currentList?.id ?? null },
        },
      }),
    { online: session.online },
  );
  const page = items.value?.snapshot.data.type === "items" ? items.value.snapshot.data.value : null;
  const [edit, setEdit] = useState<ItemEdit | null>(null);
  const { prepare, busy, error, unresolved } = usePrepare(machineId, session.subject);
  const refresh = () => {
    definition.refresh();
    items.refresh();
  };
  const loading = definition.loading || items.loading;
  if (!value) {
    const failure = definition.error;
    return {
      parts: failure
        ? [{ key: "definition.error", render: () => <ErrorNotice error={failure} /> }]
        : [],
      loading,
      refresh,
    };
  }
  const rows: TasksRow[] = (page?.items.slice(0, BOARD_ITEMS) ?? []).map((item) => {
    const id = JSON.stringify(item.handle.resource);
    return {
      key: id,
      render: () => (
        <View>
          <ListRow
            label={approvalText(item.title)}
            description={`#${handleNumber(item.issue)}`}
            onPress={() =>
              navigation.navigate("TaskIssue", {
                machine: machineId,
                project: session.project.id,
                number: handleNumber(item.issue),
                handle: JSON.stringify(item.issue),
              })
            }
            testID={`taskBoard.item.${handleNumber(item.issue)}`}
          />
          {value.can_update && edit?.id !== id ? (
            <View style={{ paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm }}>
              <Button
                label={value.provider === "gitlab" ? "Move" : "Set a field"}
                tone="neutral"
                disabled={!session.online}
                onPress={() => setEdit({ id, field: null, text: "", problem: null })}
                testID={`taskBoard.edit.${handleNumber(item.issue)}`}
              />
            </View>
          ) : null}
          {edit?.id === id ? (
            <ItemEditor
              definition={value}
              item={item}
              source={currentList}
              busy={busy}
              online={session.online}
              edit={edit}
              onEdit={setEdit}
              onPrepare={(proposal) => void prepare(proposal).then((done) => done && setEdit(null))}
            />
          ) : null}
        </View>
      ),
    };
  });
  if (page && page.items.length > BOARD_ITEMS) {
    rows.push({
      key: "capped",
      render: () => <ListRow label={`Showing the first ${BOARD_ITEMS} items`} />,
    });
  }
  if (page?.truncated || page?.next) {
    rows.push({ key: "more", render: () => <ListRow label="More items are on the forge" /> });
  }
  if (page && !page.items.length) {
    rows.push({ key: "none", render: () => <ListRow label="No items" /> });
  }
  const failure = items.error ?? error;
  return {
    parts: [
      {
        key: "board",
        render: () => (
          <View style={{ gap: SPACE.xxs }}>
            <AppText variant="headline" weight="heavy" accessibilityRole="header">
              {approvalText(value.name)}
            </AppText>
            {!value.can_update ? (
              <AppText variant="footnote" tone="muted">
                This account can read the board but not change it.
              </AppText>
            ) : null}
          </View>
        ),
      },
      lists.length
        ? {
            key: "lists",
            title: "Lists",
            testID: "taskBoard.lists",
            rows: lists.map((entry) => ({
              key: entry.id,
              render: () => (
                <ListRow
                  label={approvalText(entry.name)}
                  description={entry.id === currentList?.id ? "Showing" : undefined}
                  onPress={() => setListId(entry.id)}
                  testID={`taskBoard.list.${entry.id}`}
                />
              ),
            })),
          }
        : null,
      {
        key: "items",
        title: currentList ? approvalText(currentList.name) : "Items",
        testID: "taskBoard.items",
        rows,
      },
      failure
        ? {
            key: "items.error",
            render: () => (
              <ErrorNotice error={failure} title={error ? "Not prepared" : "Couldn't load"} />
            ),
          }
        : null,
      unresolved
        ? {
            key: "unresolved",
            render: () => (
              <Notice
                tone="warn"
                title="The answer was lost"
                detail="Check the approval queue before preparing it again."
              />
            ),
          }
        : null,
    ],
    loading,
    refresh,
  };
}

function ItemEditor({
  definition,
  item,
  source,
  busy,
  online,
  edit,
  onEdit,
  onPrepare,
}: {
  readonly definition: ForgeBoardDefinition;
  readonly item: ForgeBoardItem;
  readonly source: ForgeBoardList | null;
  readonly busy: boolean;
  readonly online: boolean;
  readonly edit: ItemEdit;
  /** null closes the editor. */
  readonly onEdit: (edit: ItemEdit | null) => void;
  readonly onPrepare: (proposal: ForgeWriteProposal) => void;
}) {
  const { field, text, problem } = edit;
  const attempt = (build: () => ForgeWriteProposal) => {
    onEdit({ ...edit, problem: null });
    try {
      onPrepare(build());
    } catch (cause) {
      onEdit({ ...edit, problem: cause instanceof Error ? cause.message : String(cause) });
    }
  };
  return (
    <View style={{ paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm, gap: SPACE.xs }}>
      {definition.provider === "gitlab"
        ? definition.lists
            .filter((target) => target.id !== source?.id)
            .map((target) => (
              <ListRow
                key={target.id}
                label={`Move to ${approvalText(target.name)}`}
                disabled={!online || busy || !source}
                onPress={() =>
                  source &&
                  attempt(() => boardMoveProposal(item, definition.board_id, source, target))
                }
              />
            ))
        : null}
      {definition.provider === "github" && !field
        ? definition.fields.map((entry) => (
            <ListRow
              key={entry.id}
              label={approvalText(entry.name)}
              onPress={() => onEdit({ ...edit, field: entry, text: "" })}
            />
          ))
        : null}
      {definition.provider === "github" && field ? (
        <>
          <AppText variant="footnote" weight="semibold">
            {approvalText(field.name)}
          </AppText>
          {field.kind.type === "single_select" || field.kind.type === "iteration" ? (
            (field.kind.type === "single_select" ? field.kind.options : field.kind.iterations).map(
              (option) => (
                <ListRow
                  key={option.id}
                  label={approvalText(option.name)}
                  disabled={!online || busy}
                  onPress={() =>
                    attempt(() =>
                      boardFieldProposal(
                        item,
                        definition.project_id,
                        field,
                        projectFieldValue(field, option.id),
                      ),
                    )
                  }
                />
              ),
            )
          ) : (
            <>
              <TextArea
                value={text}
                onChangeText={(value) => onEdit({ ...edit, text: value })}
                placeholder={field.kind.type === "date" ? "YYYY-MM-DD" : field.name}
                accessibilityLabel={field.name}
                multiline={false}
              />
              <Button
                label="Request approval"
                disabled={!online || busy}
                onPress={() =>
                  attempt(() =>
                    boardFieldProposal(
                      item,
                      definition.project_id,
                      field,
                      projectFieldValue(field, text),
                    ),
                  )
                }
              />
            </>
          )}
          <Button
            label={`Clear ${field.name}`}
            tone="neutral"
            disabled={!online || busy}
            onPress={() =>
              attempt(() => boardFieldProposal(item, definition.project_id, field, null))
            }
          />
        </>
      ) : null}
      <Button label="Cancel" tone="neutral" onPress={() => onEdit(null)} />
      {problem ? <Notice tone="bad" title="Check the value" detail={problem} /> : null}
    </View>
  );
}
