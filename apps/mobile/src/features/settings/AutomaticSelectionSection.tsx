import {
  ANY_ACCOUNT_DRIVERS,
  AuthSettingsWriteScope,
  isManagedSettingPath,
  AutoEffortCap,
  PROVIDER_DISPLAY_NAMES,
  type RoutingPolicy,
  type ServerProvider,
} from "@noli/contracts";
import { msg, useGT, useMessages } from "gt-react-native";

import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { useRoutingPolicyWriter } from "../../state/routing-policy-writes";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { SettingsTarget } from "./settings-environment-filter";

const AUTO_EFFORT_CAPS = {
  low: msg({ context: "reasoning level" })`Low`,
  medium: msg({ context: "reasoning level" })`Medium`,
  high: msg({ context: "reasoning level" })`High`,
  xhigh: msg({ context: "reasoning level" })`Extra High`,
  max: msg({ context: "reasoning level" })`Max`,
} as const satisfies Record<AutoEffortCap, unknown>;

const isAutoEffortCap = (value: unknown): value is AutoEffortCap =>
  AutoEffortCap.literals.some((cap) => cap === value);

/**
 * A machine's "Automatic selection", as the desktop's `RoutingSettings`: auto effort per harness it
 * runs, the highest level auto effort may choose, and "Auto for new threads" where it offers Auto.
 * The whole routing policy is written back, as the patch replaces it.
 */
export function AutomaticSelectionSection(props: {
  readonly environment: SettingsTarget;
  /** The machine's providers: auto effort is offered per harness among them. */
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environment } = props;
  const config = environment.serverConfig;
  const writable = useEnvironmentScope(environment.environmentId, AuthSettingsWriteScope);
  const { saving, write } = useRoutingPolicyWriter(environment.environmentId);
  const policy: RoutingPolicy = config.settings.accountRouting;
  const updatePolicy = (change: (current: RoutingPolicy) => Partial<RoutingPolicy>) =>
    write((current) => ({ ...current, ...change(current) }));
  const drivers = ANY_ACCOUNT_DRIVERS.filter((driver) =>
    props.providers.some((provider) => provider.driver === driver),
  );
  const autoEffortOn = drivers.some((driver) => policy.autoEffort.enabled[driver] === true);
  // A policy that locks the routing settings holds every part of them.
  const readOnly =
    !writable ||
    saving ||
    isManagedSettingPath(environment.serverConfig.managedPolicy, "accountRouting");
  if (drivers.length === 0 && config.autoModel !== true) return null;
  return (
    <SettingsSection title={gt`Automatic selection`}>
      {drivers.map((driver) => {
        const provider = PROVIDER_DISPLAY_NAMES[driver] ?? driver;
        return (
          <SettingsSwitchRow
            key={driver}
            label={gt`${{ provider }} auto effort`}
            subtitle={gt`Picks a reasoning level for each new task you write. Off, Auto uses the model's default level.`}
            value={policy.autoEffort.enabled[driver] === true}
            disabled={readOnly}
            onValueChange={(enabled) =>
              updatePolicy((current) => ({
                autoEffort: {
                  ...current.autoEffort,
                  enabled: { ...current.autoEffort.enabled, [driver]: enabled },
                },
              }))
            }
          />
        );
      })}
      {drivers.length > 0 ? (
        <ListRowLayout
          label={gt`Highest automatic effort`}
          description={gt`Auto effort never chooses a level above this.`}
          disabled={readOnly || !autoEffortOn}
          accessory={
            readOnly || !autoEffortOn ? (
              // A disabled pill opens no menu.
              <ControlPill
                variant="pill"
                label={m(AUTO_EFFORT_CAPS[policy.autoEffort.maxEffort])}
                disabled
              />
            ) : (
              <Menu
                accessible
                accessibilityRole="button"
                accessibilityLabel={gt`Highest automatic effort`}
                title={gt`Highest automatic effort`}
                actions={AutoEffortCap.literals.map((cap) => ({
                  id: cap,
                  title: m(AUTO_EFFORT_CAPS[cap]),
                  state: cap === policy.autoEffort.maxEffort ? "on" : "off",
                }))}
                onPressAction={({ nativeEvent }) => {
                  const maxEffort = nativeEvent.event;
                  if (!isAutoEffortCap(maxEffort)) return;
                  updatePolicy((current) => ({ autoEffort: { ...current.autoEffort, maxEffort } }));
                }}
              >
                <ControlPill
                  variant="pill"
                  label={m(AUTO_EFFORT_CAPS[policy.autoEffort.maxEffort])}
                />
              </Menu>
            )
          }
        />
      ) : null}
      {config.autoModel === true ? (
        <SettingsSwitchRow
          label={gt`Auto for new threads`}
          subtitle={gt`New threads start on Auto, which chooses a model and effort for the first task.`}
          value={policy.autoModel.forNewThreads}
          disabled={readOnly}
          onValueChange={(forNewThreads) =>
            updatePolicy((current) => ({ autoModel: { ...current.autoModel, forNewThreads } }))
          }
        />
      ) : null}
    </SettingsSection>
  );
}
