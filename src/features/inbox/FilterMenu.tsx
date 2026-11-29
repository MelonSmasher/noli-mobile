import { StyleSheet, View } from "react-native";

import { ContextMenu, type ContextMenuItem } from "../../ui/ContextMenu";
import { IconButton } from "../../ui/IconButton";
import { SPACE } from "../../ui/metrics";
import { SearchField } from "../../ui/SearchField";
import {
  homeControls,
  useFilterOptions,
  useHomeControls,
  useSearchFocusTarget,
  type FilterOptions,
} from "./home-controls";
import { NO_PROJECT, type InboxFilters, type Shelf } from "./model/inbox";
import { STATUS_FILTER_LABEL, type StatusFilter } from "./model/status";

const SHELF_LABEL: Readonly<Record<Shelf, string>> = {
  active: "Active",
  snoozed: "Snoozed",
  settled: "Settled",
};
const SHELF_ORDER: readonly Shelf[] = ["active", "snoozed", "settled"];
const STATUSES: readonly StatusFilter[] = ["working", "needsYou", "unread"];

/**
 * A filter menu entry's id: which filter and its value ("*" for every
 * value). The kinds keep ids unique across the submenus (a machine id may
 * equal a project key); "menu:" names a submenu, which is never chosen.
 */
type FilterChoice = `${"machine" | "project" | "status" | "menu"}:${string}`;

const ALL = "*";

/**
 * The header filter menu (T3 `home-list-filter-menu.ts`: "Thread list
 * options" with one submenu per filter): Machine, Project (with the shelves
 * each has threads on; same-named projects in different repositories name
 * their machines) and Status. Each submenu checks its current choice.
 */
export function filterMenuItems(
  options: FilterOptions,
  filters: InboxFilters,
): ContextMenuItem<FilterChoice>[] {
  const names = new Map<string, number>();
  for (const option of options.projects) names.set(option.name, (names.get(option.name) ?? 0) + 1);
  const projects: ContextMenuItem<FilterChoice>[] = [
    { id: `project:${ALL}`, title: "All projects", checked: filters.project === null },
    ...options.projects.map((option) => ({
      id: `project:${option.key}` as const,
      title:
        (names.get(option.name) ?? 0) > 1
          ? `${option.name} (${option.machines.join(", ")})`
          : option.name,
      subtitle: SHELF_ORDER.filter((shelf) => option.shelves.has(shelf))
        .map((shelf) => SHELF_LABEL[shelf])
        .join(" · "),
      checked: filters.project === option.key,
    })),
    ...(options.hasProjectless
      ? [
          {
            id: `project:${NO_PROJECT}` as const,
            title: "No project",
            checked: filters.project === NO_PROJECT,
          },
        ]
      : []),
  ];
  const chosen = chosenFilters(options, filters);
  // A submenu's title names its choice: iOS menus drop a submenu's subtitle
  // (@react-native-menu/menu 2.0.0 RCTMenuItem), so it can't say it there.
  const titled = (name: string, value: string | undefined) =>
    value === undefined ? name : `${name}: ${value}`;
  return [
    {
      id: "menu:machine",
      title: titled("Machine", chosen.machine),
      items: [
        { id: `machine:${ALL}`, title: "All machines", checked: filters.machineId === null },
        ...options.machines.map((machine) => ({
          id: `machine:${machine.machineId}` as const,
          title: machine.label,
          checked: filters.machineId === machine.machineId,
        })),
      ],
    },
    { id: "menu:project", title: titled("Project", chosen.project), items: projects },
    {
      id: "menu:status",
      title: titled("Status", chosen.status),
      items: [
        { id: `status:${ALL}`, title: "Any status", checked: filters.status === null },
        ...STATUSES.map((status) => ({
          id: `status:${status}` as const,
          title: STATUS_FILTER_LABEL[status],
          checked: filters.status === status,
        })),
      ],
    },
  ];
}

/**
 * Shown for a chosen machine or project the inbox no longer lists (its last
 * thread was archived): the filter is still on and must say so.
 */
export const UNLISTED_CHOICE = "(no threads)";

/** The menu's current choices by name; undefined for "all". */
function chosenFilters(options: FilterOptions, filters: InboxFilters) {
  return {
    machine:
      filters.machineId === null
        ? undefined
        : (options.machines.find((machine) => machine.machineId === filters.machineId)?.label ??
          UNLISTED_CHOICE),
    project:
      filters.project === null
        ? undefined
        : filters.project === NO_PROJECT
          ? "No project"
          : (options.projects.find((option) => option.key === filters.project)?.name ??
            UNLISTED_CHOICE),
    status: filters.status ? STATUS_FILTER_LABEL[filters.status] : undefined,
  };
}

/** Applies a filter menu choice; choosing a machine resets the project, whose options follow it. */
export function chooseFilter(choice: FilterChoice): void {
  const at = choice.indexOf(":");
  const kind = choice.slice(0, at);
  const value = choice.slice(at + 1);
  const chosen = value === ALL ? null : value;
  if (kind === "machine") homeControls.setFilters({ machineId: chosen, project: null });
  else if (kind === "project") homeControls.setFilters({ project: chosen });
  else if (kind === "status") {
    homeControls.setFilters({ status: STATUSES.find((status) => status === chosen) ?? null });
  }
}

/**
 * The filter button's spoken label: the filters that are on, by name
 * ("Filter: Machine Studio, Status Needs you"), or just "Filter".
 */
export function filterButtonLabel(options: FilterOptions, filters: InboxFilters): string {
  const chosen = chosenFilters(options, filters);
  const on = [
    chosen.machine === undefined ? null : `Machine ${chosen.machine}`,
    chosen.project === undefined ? null : `Project ${chosen.project}`,
    chosen.status === undefined ? null : `Status ${chosen.status}`,
  ].filter((part) => part !== null);
  return on.length ? `Filter: ${on.join(", ")}` : "Filter";
}

/** Home's filter button: a native menu, its glyph filled while any filter is on. */
export function HomeFilterButton() {
  const { filters } = useHomeControls();
  const options = useFilterOptions();
  const active = filters.machineId !== null || filters.project !== null || filters.status !== null;
  return (
    <ContextMenu
      trigger="press"
      title="Thread list options"
      items={filterMenuItems(options, filters)}
      onSelect={chooseFilter}
      testID="home.filterMenu"
    >
      {(open) => (
        <IconButton
          icon={active ? "filterActive" : "filter"}
          accessibilityLabel={filterButtonLabel(options, filters)}
          onPress={open}
          testID="home.filter"
        />
      )}
    </ContextMenu>
  );
}

/**
 * Android Home's list toolbar (T3 `ThreadListToolbar.tsx` 104-181, used by
 * `HomeHeader.android.tsx` 105-121): the search field with the filter menu
 * beside it, both always reachable, so filters change mid-search.
 */
export function HomeSearchToolbar() {
  const { filters } = useHomeControls();
  const searchInput = useSearchFocusTarget();
  return (
    <View style={styles.toolbar} testID="home.searchToolbar">
      <View style={styles.search}>
        <SearchField
          value={filters.search}
          onChangeText={(search) => homeControls.setFilters({ search })}
          placeholder="Search"
          accessibilityLabel="Search threads"
          inputRef={searchInput.ref}
          onBlur={searchInput.onBlur}
          onSubmitEditing={homeControls.userInteracted}
          testID="home.search"
        />
      </View>
      <HomeFilterButton />
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xxs,
    paddingLeft: SPACE.md,
    paddingRight: SPACE.xxs,
    paddingTop: SPACE.xs,
  },
  search: { flex: 1 },
});
