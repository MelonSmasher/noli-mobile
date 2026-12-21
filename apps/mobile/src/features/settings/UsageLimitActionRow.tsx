import { UsageLimitAction } from "@noli/contracts";
import { msg, useGT, useMessages } from "gt-react-native";

import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";

const USAGE_LIMIT_ACTIONS = {
  move: {
    label: msg("Continue on another account"),
    description: msg(
      "Continues the turn on another account that has usage, then on your fallback models. Waits for the reset only when none can serve.",
    ),
  },
  ask: {
    label: msg("Ask first"),
    description: msg(
      "Offers to continue on another account or model before moving the turn. Delegated and scheduled threads continue without asking.",
    ),
  },
  wait: {
    label: msg("Wait for the reset"),
    description: msg("Keeps the turn on its account until its usage limit resets."),
  },
} as const satisfies Record<UsageLimitAction, unknown>;

const isUsageLimitAction = (value: unknown): value is UsageLimitAction =>
  UsageLimitAction.literals.some((action) => action === value);

/** "When an account reaches its limit", as the desktop's Threads › Usage limits row. */
export function UsageLimitActionRow(props: {
  readonly value: UsageLimitAction | null;
  readonly disabled: boolean;
  readonly onChange: (value: UsageLimitAction) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const title = gt`When an account reaches its limit`;
  const label = props.value === null ? gt`Mixed` : m(USAGE_LIMIT_ACTIONS[props.value].label);
  return (
    <ListRowLayout
      label={title}
      {...(props.value === null
        ? {}
        : { description: m(USAGE_LIMIT_ACTIONS[props.value].description) })}
      disabled={props.disabled}
      accessory={
        props.disabled ? (
          // A disabled pill opens no menu.
          <ControlPill variant="pill" label={label} disabled />
        ) : (
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={title}
            title={title}
            actions={UsageLimitAction.literals.map((action) => ({
              id: action,
              title: m(USAGE_LIMIT_ACTIONS[action].label),
              subtitle: m(USAGE_LIMIT_ACTIONS[action].description),
              state: action === props.value ? "on" : "off",
            }))}
            onPressAction={({ nativeEvent }) => {
              if (isUsageLimitAction(nativeEvent.event)) props.onChange(nativeEvent.event);
            }}
          >
            <ControlPill variant="pill" label={label} />
          </Menu>
        )
      }
    />
  );
}
