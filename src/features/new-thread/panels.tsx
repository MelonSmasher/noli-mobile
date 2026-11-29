import type {
  CloneProtocol,
  FolderListing,
  ProjectSource,
  RepositoryInfo,
} from "@melonsmasher/noli-contracts";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useAppData } from "../../data";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { useRead } from "./hooks";
import {
  availableProtocols,
  defaultProtocol,
  FORGE_PLACEHOLDER,
  forgeRepository,
} from "./model/create";
import { describeFailure, resultOf } from "./model/outcome";
import { cloneDestination, folderNameProblem, folderTarget, tildePath } from "./model/paths";
import type { ForgeAccountChoice } from "./model/projects";
import { FormField, ToggleRow } from "./parts";

interface PanelProps {
  readonly machineId: string;
  readonly machineLabel: string;
  readonly busy: boolean;
  /** The last add's problem, shown in the panel. */
  readonly problem: string | null;
  readonly onAdd: (source: ProjectSource, action: string) => void;
}

/**
 * New remote folder: browse the machine's folders (`fs.list_folders`, from
 * `~`), optionally create a new one (`create` makes it and runs `git init`),
 * and add it as a project. Never a phone folder picker.
 */
export function FolderPanel({
  machineId,
  machineLabel,
  busy,
  problem,
  onAdd,
  home,
}: PanelProps & { readonly home: string | null }) {
  const [path, setPath] = useState("~");
  const [create, setCreate] = useState(false);
  const [name, setName] = useState("");
  const listing = useRead<FolderListing>(
    machineId,
    { command: "fs.list_folders", path },
    (result) => resultOf(result, "fs.list_folders")?.result ?? null,
  );
  const listed = listing.state === "ready" ? listing.value : null;
  const target = listed ? folderTarget(listed.path, create, name) : null;
  const nameProblem = create && name !== "" ? folderNameProblem(name) : null;
  return (
    <>
      <ListSection
        title={`Folders on ${machineLabel}`}
        header={
          <AppText variant="caption" tone="muted" mono numberOfLines={1} ellipsizeMode="head">
            {listed ? tildePath(listed.path, home) : path}
          </AppText>
        }
        testID="newThread.folder"
      >
        {listing.state === "loading" ? <ListRow label="Loading…" disabled /> : null}
        {listing.state === "failed" ? (
          <ListRow
            label="Couldn't list this folder"
            description={describeFailure("List folders", machineLabel, listing.error)}
            disabled
          />
        ) : null}
        {listed?.parent ? (
          <ListRow
            label=".."
            description="Up one folder"
            onPress={() => setPath(listed.parent!)}
            testID="newThread.folder.up"
          />
        ) : null}
        {listed?.entries.map((entry) => (
          <ListRow
            key={entry.path}
            label={entry.name}
            detail={entry.is_git ? "Git" : undefined}
            onPress={() => setPath(entry.path)}
            testID={`newThread.folder.entry.${entry.name}`}
          />
        ))}
        {listed && listed.entries.length === 0 ? (
          <ListRow label="No folders here" disabled />
        ) : null}
      </ListSection>
      <ListSection>
        <ToggleRow
          label="Create new folder"
          description="Makes the folder here and runs git init."
          value={create}
          onChange={setCreate}
          testID="newThread.folder.create"
        />
      </ListSection>
      {create ? (
        <FormField
          label="Folder name"
          value={name}
          onChangeText={setName}
          mono
          testID="newThread.folder.name"
        />
      ) : null}
      {nameProblem ? (
        <AppText variant="footnote" tone="warn">
          {nameProblem}
        </AppText>
      ) : null}
      {problem ? <Notice tone="bad" title={problem} testID="newThread.folder.problem" /> : null}
      <View style={styles.actions}>
        <Button
          label={create ? "Create and add" : "Add this folder"}
          busy={busy}
          disabled={busy || target === null}
          onPress={() =>
            target &&
            onAdd(
              { kind: "local_folder", path: target, create },
              create ? "Create folder" : "Add folder",
            )
          }
          testID="newThread.folder.add"
        />
      </View>
    </>
  );
}

/** Clone from a Git URL into a folder on the machine (`projects.add{git_url}`). */
export function GitUrlPanel({
  busy,
  problem,
  onAdd,
  baseDir,
}: PanelProps & { readonly baseDir: string | null }) {
  const [url, setUrl] = useState("");
  const [destination, setDestination] = useState<string | null>(null);
  const shown = destination ?? cloneDestination(url, baseDir);
  const ready = url.trim() !== "" && shown.trim() !== "";
  return (
    <>
      <FormField
        label="Repository URL"
        value={url}
        onChangeText={setUrl}
        placeholder="git@host:owner/repo.git"
        mono
        autoFocus
        testID="newThread.clone.url"
      />
      <FormField
        label="Destination on the machine"
        value={shown}
        onChangeText={setDestination}
        mono
        testID="newThread.clone.destination"
      />
      {problem ? <Notice tone="bad" title={problem} testID="newThread.clone.problem" /> : null}
      <View style={styles.actions}>
        <Button
          label="Clone"
          busy={busy}
          disabled={busy || !ready}
          onPress={() =>
            onAdd({ kind: "git_url", url: url.trim(), destination: shown.trim() }, "Clone")
          }
          testID="newThread.clone.submit"
        />
      </View>
    </>
  );
}

/**
 * Clone through a native forge account: look the repository up
 * (`sources.lookup`), choose the protocol, then `projects.add{forge}`.
 */
export function ForgePanel({
  machineId,
  machineLabel,
  busy,
  problem,
  onAdd,
  choice,
  baseDir,
}: PanelProps & { readonly choice: ForgeAccountChoice; readonly baseDir: string | null }) {
  const data = useAppData();
  const [query, setQuery] = useState("");
  const [info, setInfo] = useState<RepositoryInfo | null>(null);
  const [lookupProblem, setLookupProblem] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [protocol, setProtocol] = useState<CloneProtocol>("ssh");
  const [destination, setDestination] = useState<string | null>(null);
  const lookup = async () => {
    const parsed = forgeRepository(query, choice.provider);
    if ("problem" in parsed) {
      setLookupProblem(parsed.problem);
      return;
    }
    setLooking(true);
    setLookupProblem(null);
    try {
      const result = await data.call(machineId, {
        command: {
          command: "sources.lookup",
          origin: choice.origin,
          account: choice.account,
          repository: parsed.repository,
        },
      });
      const found = resultOf(result, "sources.lookup")?.result ?? null;
      setInfo(found);
      if (found) setProtocol(defaultProtocol(found));
      setDestination(null);
    } catch (error) {
      setInfo(null);
      setLookupProblem(describeFailure("Look up repository", machineLabel, error));
    } finally {
      setLooking(false);
    }
  };
  const protocols = info ? availableProtocols(info) : [];
  const shown = destination ?? (info ? cloneDestination(info.name_with_owner, baseDir) : "");
  return (
    <>
      <AppText variant="footnote" tone="muted">
        {choice.label} · {choice.webBase}
      </AppText>
      {choice.problem ? <Notice tone="warn" title={choice.problem} /> : null}
      <FormField
        label="Repository"
        value={query}
        onChangeText={(text) => {
          setQuery(text);
          setInfo(null);
        }}
        placeholder={FORGE_PLACEHOLDER[choice.provider]}
        mono
        autoFocus
        onSubmitEditing={() => void lookup()}
        testID="newThread.forge.repository"
      />
      <View style={styles.actions}>
        <Button
          label="Look up"
          tone="neutral"
          busy={looking}
          disabled={looking || query.trim() === "" || choice.problem !== null}
          onPress={() => void lookup()}
          testID="newThread.forge.lookup"
        />
      </View>
      {lookupProblem ? <Notice tone="bad" title={lookupProblem} /> : null}
      {info ? (
        <>
          <ListSection>
            <ListRow label={info.name_with_owner} description={info.web_url} />
          </ListSection>
          {protocols.length > 1 ? (
            <SegmentedControl
              accessibilityLabel="Clone protocol"
              segments={protocols.map((value) => ({ value, label: value.toUpperCase() }))}
              value={protocol}
              onChange={setProtocol}
            />
          ) : null}
          <FormField
            label="Destination on the machine"
            value={shown}
            onChangeText={setDestination}
            mono
            testID="newThread.forge.destination"
          />
          {problem ? <Notice tone="bad" title={problem} /> : null}
          <View style={styles.actions}>
            <Button
              label="Clone"
              busy={busy}
              disabled={busy || shown.trim() === "" || protocols.length === 0}
              onPress={() =>
                onAdd(
                  {
                    kind: "forge",
                    repository: info.repository,
                    account: choice.account,
                    protocol: protocols.includes(protocol) ? protocol : protocols[0]!,
                    destination: shown.trim(),
                  },
                  "Clone",
                )
              }
              testID="newThread.forge.clone"
            />
          </View>
        </>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.sm },
});
