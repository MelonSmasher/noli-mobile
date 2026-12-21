import { useAtomValue } from "@effect/atom-react";
import {
  accountDriverKind,
  AuthSettingsWriteScope,
  isAccountApiKeyKind,
  isManagedSettingPath,
  isManagedDriverAllowed,
  PROVIDER_DISPLAY_NAMES,
  signInKindForDriver,
  type AccountRecord,
  type AccountState,
  type EnvironmentId,
} from "@noli/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useRef } from "react";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { accounts } from "../../state/accounts";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ACCOUNT_DRIVERS,
  parseAccountOrder,
  parseAccountWeight,
  textGenerationAfterAccountOff,
} from "./provider-accounts";
import type { SettingsTarget } from "./settings-environment-filter";

const LABEL_MAX = 120;

/** Done once a machine's account list has had a while to answer, from when a screen asks it. */
const accountsListOverdue = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make(Effect.sleep("10 seconds").pipe(Effect.as(true))),
);

/**
 * A machine's harness accounts; null on a server without accounts, which keeps its providers'
 * own instances. `overdue`: the list has not answered for a while (an older or unusual server,
 * or a slow one), which is said rather than shown as loading on.
 */
export function useHarnessAccounts(
  environmentId: EnvironmentId,
): ReadonlyArray<AccountRecord> | null | "loading" | "overdue" {
  const result = useAtomValue(accounts.list({ environmentId, input: {} }));
  const overdue = AsyncResult.isSuccess(useAtomValue(accountsListOverdue(environmentId)));
  if (AsyncResult.isInitial(result)) return overdue ? "overdue" : "loading";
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
  // Turning an account off leaves its state; the row says it is off, as a provider row does.
  return (account) =>
    !account.enabled
      ? labels.disabled
      : account.state === "ready" && isAccountApiKeyKind(account.kind)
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
): { readonly actions: MenuAction[]; readonly onAction: (id: string) => boolean } {
  const gt = useGT();
  const update = useAtomCommand(accounts.update, "account update");
  const remove = useAtomCommand(accounts.remove, "account removal");
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "text generation after an account is turned off",
    reportFailure: true,
  });
  const canManage = useAtomValue(accounts.update.permissionAtom(environmentId));
  if (!canManage) return { actions: [], onAction: () => false };
  const save = (patch: Omit<Parameters<typeof update>[0]["input"], "id">) =>
    void update({ environmentId, input: { id: account.id, ...patch } });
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
    },
    {
      id: "account:weight",
      title: gt`Weight`,
      subtitle: gt`Share of new turns when accounts are balanced, from 1 to 100.`,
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
          if (label.length === 0 || label.length > LABEL_MAX) {
            Dialog.alert(
              gt`Display name not saved`,
              label.length === 0
                ? gt`A display name can't be empty.`
                : gt`A display name can be at most ${{ max: LABEL_MAX }} characters.`,
            );
          } else if (label !== account.label) save({ label });
        },
      });
    } else if (id === "account:enabled") {
      const enabled = !account.enabled;
      void update({ environmentId, input: { id: account.id, enabled } }).then((result) => {
        if (result._tag === "Failure") return;
        // As the desktop does, and only for a session that may write settings, not one a policy locks.
        const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
        if (
          !readEnvironmentScope(environmentId, AuthSettingsWriteScope) ||
          isManagedSettingPath(config?.managedPolicy, "textGenerationModelSelection")
        ) {
          return;
        }
        const textGenerationModelSelection = textGenerationAfterAccountOff({
          account,
          enabled,
          selection: config?.settings.textGenerationModelSelection,
        });
        if (textGenerationModelSelection !== undefined) {
          void updateSettings({
            environmentId,
            input: { patch: { textGenerationModelSelection } },
          });
        }
      });
    } else if (id === "account:scope") {
      save({ scope: account.scope === "this_machine" ? "fleet" : "this_machine" });
    } else if (id === "account:order") {
      // A number, as the desktop's field: accounts in the same place share turns.
      Dialog.prompt({
        title: gt`Account order`,
        message: gt`Lower numbers are used first.`,
        initialValue: String(account.order),
        confirmText: gt`Save`,
        onConfirm: (value) => {
          const order = parseAccountOrder(value);
          if (order !== null && order !== account.order) save({ order });
        },
      });
    } else if (id === "account:weight") {
      Dialog.prompt({
        title: gt`Account weight`,
        message: gt`Share of new turns when accounts are balanced, from 1 to 100.`,
        initialValue: String(account.weight),
        confirmText: gt`Save`,
        onConfirm: (value) => {
          const weight = parseAccountWeight(value);
          if (weight !== null && weight !== account.weight) save({ weight });
        },
      });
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
  readonly divider: boolean;
}) {
  const stateLabel = useAccountStateLabel();
  const driver = accountDriverKind(props.account.kind);
  const { actions, onAction } = useAccountActions(props.environment.environmentId, props.account);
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
  // Two quick picks before the first add lands must not add two accounts.
  const adding = useRef(false);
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
        if (kind === undefined || adding.current) return;
        adding.current = true;
        void add({ environmentId, input: { kind } }).finally(() => {
          adding.current = false;
        });
      }}
    >
      <ListActionRow icon="plus" label={gt`Add account`} onPress={() => undefined} />
    </Menu>
  );
}
