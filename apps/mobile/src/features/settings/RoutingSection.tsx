import {
  accountDriverKind,
  accountScheduleFor,
  AccountSchedule,
  ANY_ACCOUNT_DRIVERS,
  AuthSettingsWriteScope,
  isManagedDriverAllowed,
  isManagedSettingPath,
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type RoutingPolicy,
} from "@noli/contracts";
import { msg, useGT, useMessages } from "gt-react-native";

import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { useRoutingPolicyWriter } from "../../state/routing-policy-writes";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useHarnessAccounts } from "./ProviderAccounts";
import type { SettingsTarget } from "./settings-environment-filter";

const SCHEDULES = {
  your_order: {
    label: msg("Your order"),
    description: msg("Uses accounts in your order. Accounts in the same place share turns."),
  },
  one_at_a_time: {
    label: msg("One at a time"),
    description: msg("Uses the first account in your order until it runs out."),
  },
  balanced: {
    label: msg({ context: "account schedule" })`Balanced`,
    description: msg("Spreads turns by each account's weight and remaining usage."),
  },
  expiring_soonest: {
    label: msg("Expiring soonest"),
    description: msg("Uses the allowance that resets soonest first."),
  },
  save_for_later: {
    label: msg("Save for later"),
    description: msg("Pace plan usage until each allowance resets."),
  },
  lowest_cost: {
    label: msg("Lowest cost"),
    description: msg(
      "Uses plan allowances at a pace that lasts until reset, then one API key at a time, in your order.",
    ),
  },
} as const satisfies Record<AccountSchedule, unknown>;

const isSchedule = (value: unknown): value is AccountSchedule =>
  AccountSchedule.literals.some((schedule) => schedule === value);

/**
 * A machine's "Routing", as the desktop's `RoutingSettings`: how each harness with accounts picks
 * one for a turn, and whether an API key takes over when every subscription is out. Shown on a
 * server with accounts; the whole routing policy is written.
 */
export function RoutingSection(props: { readonly environment: SettingsTarget }) {
  const { environment } = props;
  const accounts = useHarnessAccounts(environment.environmentId);
  const writable = useEnvironmentScope(environment.environmentId, AuthSettingsWriteScope);
  const { saving, write } = useRoutingPolicyWriter(environment.environmentId);
  if (accounts === null || accounts === "loading" || accounts === "overdue") return null;
  // Each harness with accounts gets its schedule; the API-key fallback shows on any server with
  // accounts, as on the desktop.
  const managedPolicy = environment.serverConfig.managedPolicy;
  const drivers = ANY_ACCOUNT_DRIVERS.filter(
    (driver) =>
      isManagedDriverAllowed(managedPolicy, driver) &&
      accounts.some((account) => accountDriverKind(account.kind) === driver),
  );
  return (
    <RoutingRows
      drivers={drivers}
      policy={environment.serverConfig.settings.accountRouting}
      readOnly={!writable || saving || isManagedSettingPath(managedPolicy, "accountRouting")}
      write={write}
    />
  );
}

export function RoutingRows(props: {
  readonly drivers: ReadonlyArray<ProviderDriverKind>;
  readonly policy: RoutingPolicy;
  readonly readOnly: boolean;
  readonly write: (change: (current: RoutingPolicy) => RoutingPolicy) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { policy, readOnly, write } = props;
  return (
    <SettingsSection title={gt`Routing`}>
      {props.drivers.map((driver) => {
        const provider = PROVIDER_DISPLAY_NAMES[driver] ?? driver;
        const schedule = accountScheduleFor(policy, driver);
        const label = m(SCHEDULES[schedule].label);
        return (
          <ListRowLayout
            key={driver}
            label={gt`${{ provider }} accounts`}
            description={m(SCHEDULES[schedule].description)}
            disabled={readOnly}
            accessory={
              readOnly ? (
                // A disabled pill opens no menu.
                <ControlPill variant="pill" label={label} disabled />
              ) : (
                <Menu
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={gt`How ${{ provider }} picks an account`}
                  title={gt`How ${{ provider }} picks an account`}
                  actions={AccountSchedule.literals.map((option) => ({
                    id: option,
                    title: m(SCHEDULES[option].label),
                    subtitle: m(SCHEDULES[option].description),
                    state: option === schedule ? "on" : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    if (!isSchedule(nativeEvent.event)) return;
                    const schedule = nativeEvent.event;
                    write((current) => ({
                      ...current,
                      schedules: { ...current.schedules, [driver]: schedule },
                    }));
                  }}
                >
                  <ControlPill variant="pill" label={label} />
                </Menu>
              )
            }
          />
        );
      })}
      <SettingsSwitchRow
        label={gt`API-key fallback`}
        subtitle={gt`When every subscription that can serve a model is out, continue on an API key, which is billed by use.`}
        value={policy.apiKeyFallback}
        disabled={readOnly}
        onValueChange={(apiKeyFallback) => write((current) => ({ ...current, apiKeyFallback }))}
      />
    </SettingsSection>
  );
}
