import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  AutoPrewalkMode,
  DEFAULT_RUNTIME_MODE,
  PREWALK_PLANNER_DRIVERS,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type RoutingPolicy,
} from "@noli/contracts";
import { pickModelSelection } from "@noli/shared/model";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useMemo } from "react";
import { View } from "react-native";

import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import {
  buildAccountChoice,
  buildModelOptions,
  groupByProvider,
  selectionOnAccount,
} from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useRoutingPolicyWriter } from "../../state/routing-policy-writes";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { SettingsSection } from "./components/SettingsSection";
import { type PrewalkSide, withPrewalkSide } from "./prewalk-policy";
import type { SettingsTarget } from "./settings-environment-filter";

const AUTO_PREWALK_MODES = {
  off: msg({ context: "automatic prewalk mode" })`Off`,
  suggest: msg({ context: "automatic prewalk mode" })`Suggest`,
  on: msg({ context: "automatic prewalk mode" })`On`,
} as const satisfies Record<AutoPrewalkMode, unknown>;

const isAutoPrewalkMode = (value: unknown): value is AutoPrewalkMode =>
  AutoPrewalkMode.literals.some((mode) => mode === value);

/**
 * A machine's "Prewalk", as the desktop's `RoutingSettings`: the model that plans a Plan first
 * turn, the one that implements it, and automatic prewalk. The whole routing policy is written.
 */
export function PrewalkSection(props: { readonly environment: SettingsTarget }) {
  const gt = useGT();
  const m = useMessages();
  const { environment } = props;
  const writable = useEnvironmentScope(environment.environmentId, AuthSettingsWriteScope);
  const { saving, write } = useRoutingPolicyWriter(environment.environmentId);
  const policy: RoutingPolicy = environment.serverConfig.settings.accountRouting;
  // A policy that locks the routing settings holds every part of them.
  const readOnly =
    !writable ||
    saving ||
    isManagedSettingPath(environment.serverConfig.managedPolicy, "accountRouting");
  const setSide = (side: PrewalkSide, selection: ModelSelection | null) =>
    write((current) => ({
      ...current,
      prewalk: withPrewalkSide(current.prewalk, side, selection),
    }));
  const autoLabel = m(AUTO_PREWALK_MODES[policy.prewalk.auto]);
  return (
    <SettingsSection
      title={gt`Prewalk`}
      footer={gt`Plan first plans a turn on one model, then implements the plan on another.`}
    >
      <PrewalkModelRow
        environment={environment}
        side="from"
        readOnly={readOnly}
        selection={policy.prewalk.from}
        onClear={() => setSide("from", null)}
      />
      <PrewalkModelRow
        environment={environment}
        side="into"
        readOnly={readOnly}
        selection={policy.prewalk.into}
        onClear={() => setSide("into", null)}
      />
      <ListRowLayout
        label={gt({ context: "automatic prewalk" })`Automatic`}
        description={gt`Lets the effort judge decide when a new task should plan first. Suggest offers Plan first in the composer. On plans first when the judge is fairly sure, restarting on the planning model if it differs. Never for your own model or effort choice, Auto model, or Antigravity.`}
        disabled={readOnly}
        accessory={
          readOnly ? (
            // A disabled pill opens no menu.
            <ControlPill variant="pill" label={autoLabel} disabled />
          ) : (
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`Automatic prewalk`}
              title={gt`Automatic prewalk`}
              actions={AutoPrewalkMode.literals.map((mode) => ({
                id: mode,
                title: m(AUTO_PREWALK_MODES[mode]),
                state: mode === policy.prewalk.auto ? "on" : "off",
              }))}
              onPressAction={({ nativeEvent }) => {
                const auto = nativeEvent.event;
                if (!isAutoPrewalkMode(auto)) return;
                write((current) => ({ ...current, prewalk: { ...current.prewalk, auto } }));
              }}
            >
              <ControlPill variant="pill" label={autoLabel} />
            </Menu>
          )
        }
      />
    </SettingsSection>
  );
}

function PrewalkModelRow(props: {
  readonly environment: SettingsTarget;
  readonly side: PrewalkSide;
  readonly readOnly: boolean;
  readonly selection: ModelSelection | undefined;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const config = useEnvironmentServerConfig(props.environment.environmentId);
  const title = props.side === "from" ? gt`Plan on` : gt`Implement on`;
  const selection = props.selection;
  const modelLabel =
    selection === undefined
      ? gt({ context: "prewalk side follows the thread" })`Thread's model`
      : (buildModelOptions(config, selection, undefined, null).find(
          (option) =>
            option.selection.instanceId === selection.instanceId &&
            option.selection.model === selection.model,
        )?.label ?? selection.model);
  return (
    <ListRowLayout
      label={title}
      description={
        props.side === "from"
          ? gt`The model that writes the plan. Not set means the thread's model.`
          : gt`The model that implements the plan. Not set means the thread's model.`
      }
      disabled={props.readOnly}
      accessory={
        <View className="flex-row items-center gap-2">
          {selection !== undefined && !props.readOnly ? (
            <ControlPill
              icon="xmark"
              accessibilityLabel={gt`Clear the ${{ role: title }} model`}
              onPress={props.onClear}
            />
          ) : null}
          <ControlPill
            variant="pill"
            label={modelLabel}
            accessibilityLabel={`${gt`${{ role: title }} model`}, ${modelLabel}`}
            disabled={props.readOnly}
            onPress={() =>
              navigation.navigate("SettingsPrewalkModel", {
                environmentId: props.environment.environmentId,
                side: props.side,
              })
            }
          />
        </View>
      }
    />
  );
}

/** Picks one side's model; "Plan on" offers only the harnesses that plan in plan mode. */
export function SettingsPrewalkModelRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly side: PrewalkSide }>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, side } = route.params;
  const config = useEnvironmentServerConfig(environmentId);
  const { write } = useRoutingPolicyWriter(environmentId);
  const selection = config?.settings.accountRouting.prewalk[side] ?? null;
  // A pick made before the machine's settings load has nothing to change yet: the user is told.
  const setSelection = (pick: (current: ModelSelection | null) => ModelSelection | null) => {
    const saved = write((current) => {
      const next = pick(current.prewalk[side] ?? null);
      return next === null
        ? current
        : { ...current, prewalk: withPrewalkSide(current.prewalk, side, next) };
    });
    if (!saved) {
      Dialog.alert(
        gt`Could not save settings`,
        gt`This machine's settings have not loaded yet. Try again in a moment.`,
      );
    }
  };
  const providerGroups = useMemo(
    () =>
      groupByProvider(
        buildModelOptions(config, selection, undefined, null).filter(
          (option) => side === "into" || PREWALK_PLANNER_DRIVERS.includes(option.providerDriver),
        ),
      ),
    [config, selection, side],
  );
  // A side on a routed harness picks Automatic or one account, as a thread's sheet does.
  const accountChoice = buildAccountChoice(config, selection, undefined, null);
  return (
    <ThreadSettingsPickerScreen
      environmentId={environmentId}
      projectId={null}
      cwd={null}
      providerGroups={providerGroups}
      selectedModel={selection}
      prompt=""
      onPromptChange={() => undefined}
      onSelectModel={(option) =>
        setSelection((current) =>
          pickModelSelection(current, option.selection.instanceId, option.selection.model),
        )
      }
      optionDescriptors={[]}
      onUpdateOptionSelections={() => undefined}
      runtimeMode={DEFAULT_RUNTIME_MODE}
      onUpdateRuntimeMode={() => undefined}
      modelOnly
      {...(accountChoice
        ? {
            accountChoice: {
              choice: accountChoice,
              // One pick per opening, as a model pick: the row that opens the picker stays disabled
              // until the machine shows it, so no later pick is made from a picker gone stale.
              onPick: (instanceId: ProviderInstanceId) => {
                setSelection((current) =>
                  current === null || current.instanceId === instanceId
                    ? null
                    : selectionOnAccount(
                        appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)),
                        current,
                        instanceId,
                      ),
                );
                navigation.goBack();
              },
            },
          }
        : {})}
      title={side === "from" ? gt`Plan on` : gt`Implement on`}
      onClose={() => navigation.goBack()}
    />
  );
}
