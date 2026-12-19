import { useAtomValue } from "@effect/atom-react";
import {
  type LinkableMachine,
  linkDestination,
  linkRequestAnswerInput,
  linkRequestDefaultAccess,
  linkRequestDisplay,
  linkRequestFailureMessage,
  linkRequestInitialMachine,
  type LinkRequestItem,
  offersMeshLinks,
  rankMachinesByHint,
} from "@noli/client-runtime/link-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
import type {
  AuthMcpClientAccess,
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
} from "@noli/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View, type ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import type { MessageResolver } from "../../i18n/messages";
import { peerLinkEnvironment, useLinkableMachines } from "../../state/peerLinks";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { RUNTIME_MODE_CHOICES } from "./thread-settings-options";

/** The same five levels as web's access picker: read-only, then the runtime modes. */
export const LINK_ACCESS_CHOICES: ReadonlyArray<{
  readonly access: AuthMcpClientAccess;
  readonly label: string;
  readonly description: string;
}> = [
  {
    access: "read-only",
    label: msg("Read only"),
    description: msg("Read projects and threads. Cannot start, message or change anything."),
  },
  ...RUNTIME_MODE_CHOICES.map((choice) => ({ ...choice, access: choice.mode })),
];
const accessLabel = (access: AuthMcpClientAccess, resolve: MessageResolver) => {
  const label = LINK_ACCESS_CHOICES.find((choice) => choice.access === access)?.label;
  return label === undefined ? access : resolve(label);
};

const LINK_SYMBOL: AppSymbolName = { ios: "link", android: "desktop_windows" };

/** Whether the agent left the machine for the user to pick. */
const picksMachine = (item: LinkRequestItem) =>
  item.environmentId === undefined && item.url === undefined;

/**
 * Feed card for a link an agent asked the user to make: the user picks one of their paired servers
 * and what agents here may do there, or declines. Linking goes over Noli Mesh, so nothing else is
 * asked.
 */
export function LinkRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly iconColor: ColorValue;
}) {
  const m = useMessages();
  const { item, visibility } = props.projectedItem;
  if (item.type !== "link_request") return null;
  const display = linkRequestDisplay(item, visibility, (access) => accessLabel(access, m), m);
  if (display.kind === "pending") {
    return <PendingLinkRequest environmentId={props.environmentId} item={item} />;
  }
  const icon: AppSymbolName =
    display.kind === "pending-elsewhere"
      ? LINK_SYMBOL
      : display.outcome === "linked"
        ? "checkmark"
        : display.outcome === "failed"
          ? "xmark"
          : "minus";
  return (
    <View className="mb-3 min-h-9 flex-row items-center gap-2 px-1">
      <SymbolView name={icon} size={13} tintColor={props.iconColor} type="monochrome" />
      <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
        {display.label}
      </Text>
    </View>
  );
}

function PendingLinkRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LinkRequestItem;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const [open, setOpen] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = useAtomCommand(peerLinkEnvironment.answerRequest, {
    label: "decline link request",
    reportFailure: false,
    reportDefect: false,
  });
  const canAnswer = useAtomValue(
    peerLinkEnvironment.answerRequest.permissionAtom(props.environmentId),
  );
  const { presentation } = useEnvironmentPresentation(props.environmentId);
  const meshLinks = offersMeshLinks(presentation?.serverConfig);
  const machineName = presentation?.entry.target.label ?? gt`that machine`;
  const decline = async () => {
    const input = linkRequestAnswerInput(item, { type: "decline" });
    if (input === null) return;
    setDeclining(true);
    setError(null);
    const result = await answer({ environmentId: props.environmentId, input }).finally(() =>
      setDeclining(false),
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(linkRequestFailureMessage(squashAtomCommandFailure(result), m));
    }
  };

  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="gap-1">
        <Text className="font-noli-bold text-base text-foreground">
          {item.url === undefined
            ? gt`Link a machine to this environment`
            : gt`Link ${{ target: linkDestination(item.url) }} to this environment`}
        </Text>
        {item.reason.trim() ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">{item.reason}</Text>
        ) : null}
      </View>
      {error !== null ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </Text>
      ) : null}
      {canAnswer && !meshLinks ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>
            Update <Var>{machineName}</Var> to link a machine over Noli Mesh.
          </T>
        </Text>
      ) : null}
      {canAnswer ? (
        <>
          {meshLinks ? (
            <Button
              label={picksMachine(item) ? gt`Choose machine…` : gt`Review link…`}
              disabled={declining}
              onPress={() => setOpen(true)}
              tone="primary"
              fullWidth
            />
          ) : null}
          <View className="flex-row justify-end">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: declining }}
              disabled={declining}
              hitSlop={8}
              className="px-1 py-1 active:opacity-60 disabled:opacity-50"
              onPress={() => void decline()}
            >
              <Text className="font-sans text-xs text-foreground-muted">
                {gt({ context: "verb, refuses the link request" })`Decline`}
              </Text>
            </Pressable>
          </View>
        </>
      ) : (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>
            Answer this on <Var>{machineName}</Var>: only a session on that machine can link it.
          </T>
        </Text>
      )}
      {open && meshLinks ? (
        <LinkRequestSheet
          environmentId={props.environmentId}
          item={item}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </View>
  );
}

function LinkRequestSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LinkRequestItem;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const insets = useSafeAreaInsets();
  const listed = useLinkableMachines(props.environmentId, true);
  const machines = useMemo(() => rankMachinesByHint(listed, item.hint), [listed, item.hint]);
  const [choice, setChoice] = useState<string | null>(null);
  const [access, setAccess] = useState<AuthMcpClientAccess>(() => linkRequestDefaultAccess(item));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Submit then a tap can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  const answer = useAtomCommand(peerLinkEnvironment.answerRequest, {
    label: "answer link request",
    reportFailure: false,
    reportDefect: false,
  });
  const selected = choice ?? linkRequestInitialMachine(item, machines);
  // Paired servers are linked over Noli Mesh at their mesh:// address, so no code is asked.
  const target = machines.find((machine) => machine.environmentId === selected);
  const useExisting = target?.linked === true;

  const submit = async () => {
    if (inFlight.current || target === undefined) return;
    const input = linkRequestAnswerInput(
      item,
      useExisting
        ? { type: "use-existing", environmentId: target.environmentId }
        : { type: "link", target, access },
    );
    if (input === null) {
      setError(gt`Could not answer the request. Try again.`);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const result = await answer({ environmentId: props.environmentId, input });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      props.onClose();
    } else if (!isAtomCommandInterrupted(result)) {
      setError(linkRequestFailureMessage(squashAtomCommandFailure(result), m));
    }
  };

  return (
    <Sheet
      title={target === undefined ? gt`Link a machine` : gt`Link ${{ targetName: target.label }}`}
      onClose={props.onClose}
      // An answer that lands after a close would still link, and would close a reopened sheet.
      dismissDisabled={busy}
    >
      <ScrollView
        nestedScrollEnabled
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
        keyboardShouldPersistTaps="handled"
      >
        <Text className="font-sans text-sm leading-5 text-foreground-muted">
          <T>
            Agents here can then launch, message and wait on threads there. It appears under
            Authorized clients in that machine's Sharing & access, where it can be revoked.
          </T>
        </Text>
        <SettingsSection title={gt`Machine`}>
          {machines.length === 0 ? (
            <Text className="p-4 font-sans text-sm leading-5 text-foreground-muted">
              <T>No other machine is paired with this phone. Pair one over Noli Mesh first.</T>
            </Text>
          ) : null}
          {machines.map((machine, index) => (
            <MachineRow
              key={machine.environmentId}
              machine={machine}
              selected={selected === machine.environmentId}
              separated={index > 0}
              disabled={busy}
              onPress={() => {
                setChoice(machine.environmentId);
                setError(null);
              }}
            />
          ))}
        </SettingsSection>
        {useExisting ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            <T>
              This environment is already linked to <Var>{target.label}</Var>. The agent can use
              that link as it is; change its access in Settings → Environments.
            </T>
          </Text>
        ) : target === undefined ? null : (
          <>
            <SettingsSection title={gt`What agents here may do there`}>
              {LINK_ACCESS_CHOICES.map((choice, index) => (
                <SettingsChoiceRow
                  key={choice.access}
                  label={m(choice.label)}
                  description={m(choice.description)}
                  selected={choice.access === access}
                  separated={index > 0}
                  disabled={busy}
                  onPress={() => setAccess(choice.access)}
                />
              ))}
            </SettingsSection>
            <Text className="font-sans text-xs text-foreground-muted">
              <T>
                An agent here never gets more there than its own mode here either. Threads it starts
                there cannot change that environment's own threads, projects or settings.
              </T>
            </Text>
          </>
        )}
        {error !== null ? (
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="font-sans text-sm text-danger-foreground"
          >
            {error}
          </Text>
        ) : null}
        <Button
          label={
            busy
              ? gt`Linking…`
              : useExisting
                ? gt`Use this link`
                : gt({ context: "verb, confirms linking the machine" })`Link`
          }
          disabled={busy || target === undefined}
          onPress={() => void submit()}
          tone="primary"
          fullWidth
        />
        <Button
          label={gt`Cancel`}
          tone="secondary"
          disabled={busy}
          onPress={props.onClose}
          fullWidth
        />
      </ScrollView>
    </Sheet>
  );
}

/** One machine in the sheet's list: its glyph, name, and whether it is linked or reachable. */
function MachineRow(props: {
  readonly machine: LinkableMachine;
  readonly selected: boolean;
  readonly separated: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { machine } = props;
  const status = machine.linked ? gt`Linked` : machine.connected ? null : gt`Not connected`;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: props.selected, disabled: props.disabled }}
      className={
        props.separated
          ? "flex-row items-center gap-3 border-t border-border-subtle p-4 active:opacity-70"
          : "flex-row items-center gap-3 p-4 active:opacity-70"
      }
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <EnvironmentMachineSymbol
        kind={machine.machine}
        size={18}
        tintColorClassName="accent-foreground-muted"
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-lg text-foreground android:text-base" numberOfLines={1}>
          {machine.label}
        </Text>
        {status === null ? null : <Text className="text-sm text-foreground-muted">{status}</Text>}
      </View>
      {props.selected ? (
        <SymbolView
          name="checkmark"
          size={18}
          tintColorClassName="accent-icon"
          type="monochrome"
          weight="semibold"
        />
      ) : null}
    </Pressable>
  );
}
