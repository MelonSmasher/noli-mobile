import { useNavigation } from "@react-navigation/native";
import { useLayoutEffect } from "react";
import { StyleSheet, View } from "react-native";

import { SheetCloseButton } from "../../navigation/SheetCloseButton";
import { ContextMenu, type ContextMenuItem } from "../../ui/ContextMenu";
import { IconButton } from "../../ui/IconButton";

/** Menu ids: "all", or a machine's key after "machine:" so no key can equal "all". */
const ALL = "all";
const MACHINE = "machine:";

export interface MachineFilterOption {
  readonly key: string;
  readonly label: string;
  /** The machine's amount or state, under its name in the menu. */
  readonly subtitle?: string;
}

export interface MachineFilter {
  readonly options: readonly MachineFilterOption[];
  /** The machine shown; null is every machine (only with `allLabel`). */
  readonly picked: string | null;
  readonly onPick: (key: string | null) => void;
  /** "All machines" first, for a tab that can show the fleet; null when it shows one machine. */
  readonly allLabel: string | null;
  readonly testID: string;
}

/** The filter menu's rows: the fleet first when the tab has one, then each machine, the shown one checked. */
export function machineFilterItems(filter: MachineFilter): ContextMenuItem<string>[] {
  return [
    ...(filter.allLabel === null
      ? []
      : [{ id: ALL, title: filter.allLabel, checked: filter.picked === null }]),
    ...filter.options.map((option) => ({
      id: `${MACHINE}${option.key}`,
      title: option.label,
      subtitle: option.subtitle,
      checked: option.key === filter.picked,
    })),
  ];
}

/**
 * Metrics' machine filter in the header (T3 `UsageRouteScreen`'s environment
 * menu) in place of a row of chips in each tab. The tab on screen owns it;
 * `null` (one machine, or nothing to filter) leaves only the sheet's close
 * button. Each machine is picked alone: a tab shows the fleet or one machine.
 */
export function useMachineFilterHeader(filter: MachineFilter | null) {
  const navigation = useNavigation();
  useLayoutEffect(() => {
    // Metrics opened from Home is the sheet's only screen and closes it there.
    const closes = navigation.getState()?.index === 0;
    const close = closes ? <SheetCloseButton /> : null;
    navigation.setOptions({
      headerRight: filter
        ? () => (
            <View style={styles.actions}>
              <MachineFilterButton filter={filter} />
              {close}
            </View>
          )
        : closes
          ? () => <SheetCloseButton />
          : undefined,
    });
  }, [navigation, filter]);
}

function MachineFilterButton({ filter }: { readonly filter: MachineFilter }) {
  const shown = filter.options.find((option) => option.key === filter.picked);
  return (
    <ContextMenu
      trigger="press"
      title="Machines"
      items={machineFilterItems(filter)}
      onSelect={(id) => filter.onPick(id === ALL ? null : id.slice(MACHINE.length))}
      testID={`${filter.testID}Menu`}
    >
      {(open) => (
        <IconButton
          icon={filter.allLabel !== null && shown ? "filterActive" : "filter"}
          accessibilityLabel={shown ? `Machine: ${shown.label}` : "Machine: all"}
          onPress={open}
          testID={filter.testID}
        />
      )}
    </ContextMenu>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", alignItems: "center" },
});
