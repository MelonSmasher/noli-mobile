import {
  ANY_ACCOUNT_DRIVERS,
  AuthSettingsWriteScope,
  AutoEffortCap,
  PROVIDER_DISPLAY_NAMES,
  type RoutingPolicy,
  type ServerProvider,
} from "@noli/contracts";
import { msg, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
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
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "automatic selection update",
    reportFailure: true,
  });
  // One write at a time: each replaces the whole policy, so a second one built before the first
  // lands would undo it.
  const [saving, setSaving] = useState(false);
  // A ref as well: two taps handled before the next render must not both write.
  const writing = useRef(false);
  const policy: RoutingPolicy = config.settings.accountRouting;
  const updatePolicy = (next: Partial<RoutingPolicy>) => {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    void updateSettings({
      environmentId: environment.environmentId,
      input: { patch: { accountRouting: { ...policy, ...next } } },
    }).finally(() => {
      writing.current = false;
      setSaving(false);
    });
  };
  const drivers = ANY_ACCOUNT_DRIVERS.filter((driver) =>
    props.providers.some((provider) => provider.driver === driver),
  );
  const autoEffortOn = drivers.some((driver) => policy.autoEffort.enabled[driver] === true);
  const readOnly = !writable || saving;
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
              updatePolicy({
                autoEffort: {
                  ...policy.autoEffort,
                  enabled: { ...policy.autoEffort.enabled, [driver]: enabled },
                },
              })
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
                  if (!isAutoEffortCap(nativeEvent.event)) return;
                  updatePolicy({
                    autoEffort: { ...policy.autoEffort, maxEffort: nativeEvent.event },
                  });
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
            updatePolicy({ autoModel: { ...policy.autoModel, forNewThreads } })
          }
        />
      ) : null}
    </SettingsSection>
  );
}
