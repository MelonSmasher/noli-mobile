import { useAtomValue } from "@effect/atom-react";
import {
  accountDriverKind,
  isAccountApiKeyKind,
  isManagedDriverAllowed,
  PROVIDER_DISPLAY_NAMES,
  signInKindForDriver,
  type AccountRecord,
  type AccountState,
  type EnvironmentId,
} from "@noli/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { accounts } from "../../state/accounts";
import { useAtomCommand } from "../../state/use-atom-command";
import { ACCOUNT_DRIVERS, accountOrderChoices, accountWeightChoices } from "./provider-accounts";
import type { SettingsTarget } from "./settings-environment-filter";

const LABEL_MAX = 120;

/**
 * A machine's harness accounts; null on a server without accounts, which keeps its providers'
 * own instances.
 */
export function useHarnessAccounts(
  environmentId: EnvironmentId,
): ReadonlyArray<AccountRecord> | null | "loading" {
  const result = useAtomValue(accounts.list({ environmentId, input: {} }));
  if (AsyncResult.isInitial(result)) return "loading";
  const view = AsyncResult.getOrElse(result, () => null);
  if (view === null) return null;
  return view.accounts.filter((account) => accountDriverKind(account.kind) !== undefined);
}

function useAccountStateLabel(): (account: AccountRecord) => string {
  const gt = useGT();
  const labels: Record<AccountState, string> = {
    ready: gt({ context: "account state" })`Ready`,
    needs_sign_in: gt({ context: "account state" })`Needs sign-in`,
    disabled: gt({ context: "account state" })`Disabled`,
    withdrawn: gt({ context: "account state" })`Withdrawn`,
  };
  return (account) =>
    account.state === "ready" && isAccountApiKeyKind(account.kind)
      ? gt`Uses an API key.`
      : labels[account.state];
}

/**
 * An account's own settings, as the desktop's account section: its name, whether it runs, its
 * place in the order and its weight, whether its sign-in stays on this machine, and removal.
 */
export function useAccountActions(
  environmentId: EnvironmentId,
  account: AccountRecord,
  siblings: number,
): { readonly actions: MenuAction[]; readonly onAction: (id: string) => boolean } {
  const gt = useGT();
  const update = useAtomCommand(accounts.update, "account update");
  const remove = useAtomCommand(accounts.remove, "account removal");
  const canManage = useAtomValue(accounts.update.permissionAtom(environmentId));
  if (!canManage) return { actions: [], onAction: () => false };
  const save = (patch: Omit<Parameters<typeof update>[0]["input"], "id">) =>
    void update({ environmentId, input: { id: account.id, ...patch } });
  const orders = accountOrderChoices(siblings, account.order);
  const weights = accountWeightChoices(account.weight);
  const actions: MenuAction[] = [
    { id: "account:rename", title: gt`Display name`, image: "pencil" },
    {
      id: "account:enabled",
      title: gt`Enable ${{ provider: account.label }}`,
      state: account.enabled ? "on" : "off",
    },
    {
      id: "account:order",
      title: gt({ context: "position in a list" })`Order`,
      subtitle: gt`Lower numbers are used first.`,
      subactions: orders.map((order) => ({
        id: `account:order:${order}`,
        title: String(order),
        state: order === account.order ? "on" : "off",
      })),
    },
    {
      id: "account:weight",
      title: gt`Weight`,
      subtitle: gt`Share of new turns when accounts are balanced, from 1 to 100.`,
      subactions: weights.map((weight) => ({
        id: `account:weight:${weight}`,
        title: String(weight),
        state: weight === account.weight ? "on" : "off",
      })),
    },
    {
      id: "account:scope",
      title: gt`This machine only`,
      subtitle: gt`Keep this account's sign-in on this machine instead of sharing it with your other machines.`,
      state: account.scope === "this_machine" ? "on" : "off",
    },
    {
      id: "account:remove",
      title: gt`Remove`,
      image: "trash",
      attributes: { destructive: true },
    },
  ];
  const onAction = (id: string): boolean => {
    if (!id.startsWith("account:")) return false;
    if (id === "account:rename") {
      Dialog.prompt({
        title: gt`Display name`,
        initialValue: account.label,
        confirmText: gt`Save`,
        onConfirm: (value) => {
          const label = value.trim();
          if (label.length > 0 && label.length <= LABEL_MAX && label !== account.label) {
            save({ label });
          }
        },
      });
    } else if (id === "account:enabled") save({ enabled: !account.enabled });
    else if (id === "account:scope") {
      save({ scope: account.scope === "this_machine" ? "fleet" : "this_machine" });
    } else if (id.startsWith("account:order:")) {
      const order = Number(id.slice("account:order:".length));
      if (Number.isInteger(order) && order >= 0 && order !== account.order) save({ order });
    } else if (id.startsWith("account:weight:")) {
      const weight = Number(id.slice("account:weight:".length));
      if (Number.isInteger(weight) && weight >= 1 && weight <= 100 && weight !== account.weight) {
        save({ weight });
      }
    } else if (id === "account:remove") {
      Dialog.alert(
        gt`Remove the ${{ account: account.label }} account?`,
        gt`Threads that used it keep their history.`,
        [
          { text: gt`Cancel`, style: "cancel" },
          {
            text: gt`Remove`,
            style: "destructive",
            onPress: () => {
              void remove({ environmentId, input: { id: account.id } });
            },
          },
        ],
      );
    }
    return true;
  };
  return { actions, onAction };
}

/** An account with no sign-in row here: an API key, or one this machine has no instance for. */
export function AccountRow(props: {
  readonly environment: SettingsTarget;
  readonly account: AccountRecord;
  readonly siblings: number;
  readonly divider: boolean;
}) {
  const stateLabel = useAccountStateLabel();
  const driver = accountDriverKind(props.account.kind);
  const { actions, onAction } = useAccountActions(
    props.environment.environmentId,
    props.account,
    props.siblings,
  );
  const providerName = driver === undefined ? "" : (PROVIDER_DISPLAY_NAMES[driver] ?? driver);
  const status = [providerName, stateLabel(props.account), props.account.identity.plan]
    .filter(Boolean)
    .join(" · ");
  return (
    <View className={props.divider ? "border-t border-border-subtle" : undefined}>
      <View className="min-h-16 flex-row items-center gap-3 px-4 py-3">
        <ProviderIcon provider={driver} size={22} />
        <View
          accessible
          accessibilityLabel={[props.account.label, status].join(", ")}
          className="min-w-0 shrink grow gap-0.5"
        >
          <Text textRole="body" className="text-foreground" numberOfLines={1}>
            {props.account.label}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {status}
          </Text>
        </View>
        {actions.length > 0 ? (
          <AccountMenu label={props.account.label} actions={actions} onAction={onAction} />
        ) : null}
      </View>
      {props.account.state === "needs_sign_in" && props.account.stateDetail ? (
        <Text className="px-4 pb-3 text-sm text-foreground-muted">{props.account.stateDetail}</Text>
      ) : null}
    </View>
  );
}

export function AccountMenu(props: {
  readonly label: string;
  readonly actions: MenuAction[];
  readonly onAction: (id: string) => void;
}) {
  const gt = useGT();
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`${{ provider: props.label }} account options`}
      title={props.label}
      actions={props.actions}
      onPressAction={({ nativeEvent }) => props.onAction(nativeEvent.event)}
    >
      <ControlPill
        icon="ellipsis"
        accessibilityLabel={gt`${{ provider: props.label }} account options`}
      />
    </Menu>
  );
}

/** Adds a harness account that signs in here; its row then offers the sign-in. */
export function AddAccountRow(props: { readonly environment: SettingsTarget }) {
  const gt = useGT();
  const environmentId = props.environment.environmentId;
  const add = useAtomCommand(accounts.add, "account add");
  const canAdd = useAtomValue(accounts.add.permissionAtom(environmentId));
  const drivers = [...ACCOUNT_DRIVERS].filter(
    (driver) =>
      signInKindForDriver(driver) !== undefined &&
      isManagedDriverAllowed(props.environment.serverConfig.managedPolicy, driver),
  );
  if (!canAdd || drivers.length === 0) return null;
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`Add account`}
      title={gt`Add account`}
      actions={drivers.map((driver) => ({
        id: driver,
        title: gt`Sign in to ${{ provider: PROVIDER_DISPLAY_NAMES[driver] ?? driver }}`,
      }))}
      onPressAction={({ nativeEvent }) => {
        const driver = drivers.find((candidate) => candidate === nativeEvent.event);
        const kind = driver === undefined ? undefined : signInKindForDriver(driver);
        if (kind !== undefined) void add({ environmentId, input: { kind } });
      }}
    >
      <ListActionRow icon="plus" label={gt`Add account`} onPress={() => undefined} />
    </Menu>
  );
}
