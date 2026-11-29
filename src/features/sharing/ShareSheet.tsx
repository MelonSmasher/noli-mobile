import type { ThreadSummary } from "@melonsmasher/noli-contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useAppData, useDataStatus, useInbox, useServers } from "../../data";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { SheetScreen } from "../../ui/Screen";
import { applyShare, type ApplyResult, type ShareTarget } from "./apply";
import { useShareQueue, useShares } from "./context";
import type { InboxShare } from "./inbox";
import type { PreparedShare, Rejection } from "./prepare";

/*
 * Share to draft: what another app shared, as it will
 * enter a draft, and where it goes. The user picks a new thread (machine,
 * then project) or an existing thread (machine, then thread); nothing is
 * preselected. Choosing writes the draft and opens its composer; nothing is
 * ever sent from here.
 */

type Step =
  | { readonly kind: "review" }
  | { readonly kind: "machine"; readonly destination: "new_thread" | "thread" }
  | { readonly kind: "project"; readonly machineId: string }
  | { readonly kind: "thread"; readonly machineId: string }
  | { readonly kind: "done"; readonly target: ShareTarget; readonly result: ApplyResult };

function bytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function Rejections({
  rejected,
  testID,
}: {
  readonly rejected: readonly Rejection[];
  readonly testID: string;
}) {
  if (rejected.length === 0) return null;
  return (
    <ListSection title="Left out" testID={testID}>
      {rejected.map((rejection, index) => (
        <ListRow
          key={`${rejection.name}-${index}`}
          label={rejection.name}
          description={rejection.reason}
          accessibilityLabel={`Left out: ${rejection.name}. ${rejection.reason}`}
          testID={`${testID}.${index}`}
        />
      ))}
    </ListSection>
  );
}

function Review({ share }: { readonly share: PreparedShare }) {
  return (
    <>
      {share.text ? (
        <ListSection title="Text">
          <View style={styles.text} testID="share.text">
            <AppText variant="body" numberOfLines={8} selectable>
              {share.text}
            </AppText>
          </View>
        </ListSection>
      ) : null}
      {share.images.length ? (
        <ListSection
          title="Images"
          footer="Large PNG and JPEG photos are scaled to 2000 px; HEIC photos become JPEG."
        >
          {share.images.map((image, index) => (
            <ListRow
              key={`${image.name}-${index}`}
              label={image.name}
              accessibilityLabel={`Image: ${image.name}, ${[
                image.width && image.height ? `${image.width} by ${image.height} pixels` : null,
                bytesLabel(image.bytes.byteLength),
                image.changed ? "resized or converted" : "unchanged",
              ]
                .filter(Boolean)
                .join(", ")}`}
              description={[
                image.width && image.height ? `${image.width} × ${image.height}` : null,
                bytesLabel(image.bytes.byteLength),
                image.changed ? "resized or converted" : "unchanged",
              ]
                .filter(Boolean)
                .join(" · ")}
              testID={`share.image.${index}`}
            />
          ))}
        </ListSection>
      ) : null}
      {share.references.length ? (
        <ListSection title="Files" footer="Each file is attached whole, as a chip in the draft.">
          {share.references.map((reference, index) => (
            <ListRow
              key={`${reference.label}-${index}`}
              label={reference.label}
              accessibilityLabel={`File: ${reference.label}, attached whole`}
              testID={`share.file.${index}`}
            />
          ))}
        </ListSection>
      ) : null}
      <Rejections rejected={share.rejected} testID="share.rejected" />
    </>
  );
}

function Machines({ onPick }: { readonly onPick: (machineId: string) => void }) {
  const servers = useServers();
  // Machines are listed once the store is open (the sheet says it's waiting).
  if (useDataStatus().state !== "ready") return null;
  if (servers.length === 0) {
    return (
      <EmptyState
        title="No machines paired"
        detail="A share goes into a draft on one of your machines. Pair a machine first; the share waits here."
        testID="share.machines.empty"
      />
    );
  }
  return (
    <ListSection title="Machine" footer="The draft is kept on this phone until you send it.">
      {servers.map((server) => (
        <ListRow
          key={server.machineId}
          label={server.label}
          description={
            server.online ? undefined : "Offline: the draft is kept until it reconnects."
          }
          onPress={() => onPick(server.machineId)}
          testID={`share.machine.${server.machineId}`}
        />
      ))}
    </ListSection>
  );
}

function Projects({
  machineId,
  onPick,
}: {
  readonly machineId: string;
  readonly onPick: (projectId: string | null) => void;
}) {
  const inbox = useInbox(machineId);
  return (
    <ListSection title="Project">
      {inbox.projects.map((project) => (
        <ListRow
          key={project.id}
          label={project.name}
          onPress={() => onPick(project.id)}
          testID={`share.project.${project.id}`}
        />
      ))}
      <ListRow label="Projectless chat" onPress={() => onPick(null)} testID="share.project.none" />
    </ListSection>
  );
}

function Threads({
  machineId,
  onPick,
}: {
  readonly machineId: string;
  readonly onPick: (thread: ThreadSummary) => void;
}) {
  const inbox = useInbox(machineId);
  if (inbox.threads.length === 0) {
    return (
      <EmptyState
        title="No threads"
        detail={
          inbox.source === "none"
            ? "Loading this machine's threads…"
            : "This machine has no open threads. Start a new thread instead."
        }
        testID="share.threads.empty"
      />
    );
  }
  return (
    <ListSection title="Thread">
      {inbox.threads.map((thread) => (
        <ListRow
          key={thread.id}
          label={thread.title ?? "Untitled thread"}
          onPress={() => onPick(thread)}
          testID={`share.thread.${thread.id}`}
        />
      ))}
    </ListSection>
  );
}

export function ShareSheetScreen() {
  const navigation = useNavigation();
  const data = useAppData();
  const queue = useShareQueue();
  const state = useShares();
  const share: InboxShare | null = state.shares[0] ?? null;
  const [prepared, setPrepared] = useState<{ id: string; value: PreparedShare } | null>(null);
  const [readError, setReadError] = useState<{ id: string; message: string } | null>(null);
  // Whether the share in front was added to a draft before; unknown until the store answers.
  const [lookup, setLookup] = useState<{ id: string; applied: boolean } | null>(null);
  // The store opens after the sheet can mount (DataProvider renders meanwhile);
  // the lookup runs once it is ready, and again after a reopen or recovery.
  const storageState = useDataStatus().state;
  const [step, setStep] = useState<Step>({ kind: "review" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void queue?.refresh();
  }, [queue]);

  const shareId = share?.manifest.id ?? null;
  useEffect(() => {
    if (!queue || !share) return;
    let live = true;
    void queue.prepare(share).then(
      (value) => live && setPrepared({ id: share.manifest.id, value }),
      (failure: unknown) =>
        live &&
        setReadError({
          id: share.manifest.id,
          message: failure instanceof Error ? failure.message : String(failure),
        }),
    );
    return () => {
      live = false;
    };
    // A new share in front starts its own review.
  }, [queue, share, shareId]);

  useEffect(() => {
    if (!share || storageState !== "ready") return;
    let live = true;
    const id = share.manifest.id;
    data.shareApplied(id).then(
      (applied) => live && setLookup({ id, applied }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [data, share, storageState]);
  const known = lookup !== null && lookup.id === shareId && storageState === "ready";
  const alreadyApplied = known && lookup.applied;

  const close = () => navigation.goBack();
  const ready = prepared && prepared.id === shareId ? prepared.value : null;

  const finish = async (target: ShareTarget) => {
    if (!ready || !queue || busy) return;
    if (!known) {
      setError("Noli's protected storage isn't open yet; the share waits here until it is.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // "Add again" for a share already in a draft: a new id, so it is applied once more.
      const id = alreadyApplied ? `${ready.id}-again-${Date.now().toString(36)}` : ready.id;
      const result = await applyShare(data, target, ready, id);
      queue.remove(ready.id);
      setStep({ kind: "done", target, result });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  // The sheet gives way to the draft's composer (in place, so Back returns to where the share came in).
  const openDraft = (target: ShareTarget) =>
    navigation.dispatch(
      target.kind === "thread"
        ? StackActions.replace("Thread", { machine: target.machineId, thread: target.threadId })
        : StackActions.replace("NewThread", {
            screen: "NewThreadDraft",
            params: {
              machine: target.machineId,
              ...(target.projectId !== null ? { project: target.projectId } : {}),
            },
          }),
    );

  const discard = () => {
    if (!share || !queue) return;
    queue.remove(share.manifest.id);
    setStep({ kind: "review" });
  };

  let body;
  if (step.kind === "done") {
    const { result } = step;
    body = (
      <>
        <Notice
          tone={result.applied ? "info" : "warn"}
          title={result.applied ? "Added to the draft" : "Already in a draft"}
          detail={
            result.applied
              ? [
                  result.text ? "the text" : null,
                  result.images ? `${result.images} image${result.images === 1 ? "" : "s"}` : null,
                  result.files ? `${result.files} file${result.files === 1 ? "" : "s"}` : null,
                ]
                  .filter(Boolean)
                  .join(", ")
                  .replace(/^./, (c) => c.toUpperCase()) +
                ". Nothing was sent: review and send it from the composer."
              : "This share was added to a draft before, so nothing was added again."
          }
          testID="share.done"
        />
        <Rejections rejected={result.rejected} testID="share.done.rejected" />
        <View style={styles.actions}>
          <Button
            label="Open draft"
            onPress={() => openDraft(step.target)}
            testID="share.openDraft"
          />
          {state.shares.length > 0 ? (
            <Button
              label="Next share"
              tone="neutral"
              onPress={() => setStep({ kind: "review" })}
              testID="share.next"
            />
          ) : null}
        </View>
      </>
    );
  } else if (!share && state.kind === "failed") {
    body = (
      <Notice
        tone="bad"
        title="Couldn't collect the share"
        detail={`${state.message} Share it to Noli again.`}
        testID="share.collectError"
      />
    );
  } else if (!share) {
    body = (
      <EmptyState
        title="No shares waiting"
        detail="Share text, links, photos or files to Noli from another app; they appear here as a draft to finish."
        testID="share.empty"
      />
    );
  } else if (!ready) {
    body =
      readError && readError.id === shareId ? (
        <Notice
          tone="bad"
          title="Couldn't read the share"
          detail={readError.message}
          testID="share.error"
        />
      ) : (
        <AppText
          variant="body"
          tone="muted"
          accessibilityLiveRegion="polite"
          testID="share.loading"
        >
          Preparing the share…
        </AppText>
      );
  } else if (step.kind === "review") {
    body = (
      <>
        {alreadyApplied ? (
          <Notice
            tone="warn"
            title="You already added this share to a draft"
            detail="Choose a destination to add it again, or discard it."
            testID="share.duplicate"
          />
        ) : null}
        <Review share={ready} />
        <ListSection
          title="Put it in"
          footer="Nothing is sent: you finish the draft in its composer."
        >
          <ListRow
            label="A new thread"
            onPress={() => setStep({ kind: "machine", destination: "new_thread" })}
            testID="share.to.new"
          />
          <ListRow
            label="An existing thread"
            onPress={() => setStep({ kind: "machine", destination: "thread" })}
            testID="share.to.thread"
          />
        </ListSection>
        <View style={styles.actions}>
          <Button label="Discard share" tone="neutral" onPress={discard} testID="share.discard" />
        </View>
      </>
    );
  } else if (step.kind === "machine") {
    body = (
      <Machines
        onPick={(machineId) =>
          setStep(
            step.destination === "new_thread"
              ? { kind: "project", machineId }
              : { kind: "thread", machineId },
          )
        }
      />
    );
  } else if (step.kind === "project") {
    body = (
      <Projects
        machineId={step.machineId}
        onPick={(projectId) =>
          void finish({ kind: "new_thread", machineId: step.machineId, projectId })
        }
      />
    );
  } else {
    body = (
      <Threads
        machineId={step.machineId}
        onPick={(thread) =>
          void finish({
            kind: "thread",
            machineId: step.machineId,
            threadId: thread.id,
            bindingId: thread.binding_id ?? null,
          })
        }
      />
    );
  }

  return (
    <SheetScreen title="Share to Noli" onClose={close} testID="share.sheet">
      {step.kind !== "review" && step.kind !== "done" ? (
        <View style={styles.actions}>
          <Button
            label="Back"
            tone="neutral"
            onPress={() =>
              setStep(
                step.kind === "machine"
                  ? { kind: "review" }
                  : {
                      kind: "machine",
                      destination: step.kind === "project" ? "new_thread" : "thread",
                    },
              )
            }
            testID="share.back"
          />
        </View>
      ) : null}
      {storageState === "opening" ? (
        <Notice
          tone="info"
          title="Waiting for protected storage"
          detail="Drafts are kept in Noli's encrypted store, which isn't open yet. The share waits here."
          testID="share.storageWaiting"
        />
      ) : storageState !== "ready" ? (
        <Notice
          tone="warn"
          title="Protected storage isn't available"
          detail="Drafts are kept in Noli's encrypted store, which couldn't be opened (see Settings → Privacy). The share waits here until it can."
          testID="share.storageUnavailable"
        />
      ) : null}
      {error && ready ? (
        <Notice
          tone="bad"
          title="Couldn't add the share"
          detail={error}
          testID="share.applyError"
        />
      ) : null}
      {busy ? (
        <AppText variant="footnote" tone="muted" accessibilityLiveRegion="polite">
          Adding to the draft…
        </AppText>
      ) : null}
      {body}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm },
  actions: {
    flexDirection: "row",
    gap: SPACE.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
});
