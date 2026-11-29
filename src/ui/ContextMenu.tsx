import { MenuView, type MenuAction, type MenuComponentRef } from "@react-native-menu/menu";
import { useCallback, useState, type ReactNode } from "react";
import { Platform } from "react-native";

import { playHaptic } from "./haptics";
import { useTheme } from "./theme";

export interface ContextMenuItem<T extends string> {
  readonly id: T;
  readonly title: string;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  /** A checkmark, for filter and selection menus. */
  readonly checked?: boolean;
  /**
   * A native image: an SF Symbol or asset-catalog name on iOS, a drawable on
   * Android (MENU_IMAGES for the Noli marks plugins/withMenuIcons.cjs adds).
   */
  readonly image?: string;
  /**
   * A submenu (T3 `home-list-filter-menu`): choosing one of these reports its
   * id; the parent's own id is never reported. Ids are unique across the
   * whole menu.
   */
  readonly items?: readonly ContextMenuItem<T>[];
  /**
   * Shows a submenu's items in a section of the parent rather than behind a
   * row (T3's inline "Text size" group). iOS only; Android's PopupMenu keeps
   * a submenu.
   */
  readonly inline?: boolean;
}

export interface ContextMenuProps<T extends string> {
  readonly items: readonly ContextMenuItem<T>[];
  readonly onSelect: (id: T) => void;
  readonly title?: string;
  /** Long press opens the menu (rows); otherwise a tap does (header buttons). */
  readonly trigger: "longPress" | "press";
  /**
   * The content the menu wraps. A press menu passes `open` to its button's
   * onPress: Android's TalkBack activates the focused child through its
   * onPress rather than a touch, which the native menu never sees.
   */
  readonly children: ReactNode | ((open: () => void) => ReactNode);
  readonly testID?: string;
}

/**
 * A native menu: UIMenu on iOS, PopupMenu on Android, themed to the active
 * appearance. Long-press menus play the medium impact (T3 `ControlPillMenu`).
 */
export function ContextMenu<T extends string>({
  items,
  onSelect,
  title,
  trigger,
  children,
  testID,
}: ContextMenuProps<T>) {
  const { appearance, colors } = useTheme();
  // A callback ref held in state, so `open` reads no ref during render.
  const [menu, setMenu] = useState<MenuComponentRef | null>(null);
  const open = useCallback(() => openMenu(menu), [menu]);
  const toAction = (item: ContextMenuItem<T>): MenuAction => ({
    id: nativeId(item.id),
    // Android's PopupMenu shows titles only; the subtitle (a count, a
    // status) joins the title there instead of being dropped.
    title:
      Platform.OS === "android" && item.subtitle ? `${item.title} · ${item.subtitle}` : item.title,
    subtitle: item.subtitle,
    image: item.image,
    // iOS Fabric sends an omitted imageColor as 0, transparent, and draws the
    // image in it as is: every image gets the theme's opaque text colour.
    ...(item.image ? { imageColor: colors.text } : {}),
    state: item.checked === undefined ? undefined : item.checked ? "on" : "off",
    attributes: { destructive: item.destructive, disabled: item.disabled },
    ...(item.items
      ? { subactions: item.items.map(toAction), ...(item.inline ? { displayInline: true } : {}) }
      : {}),
  });
  const actions = items.map(toAction);
  return (
    <MenuView
      ref={setMenu}
      actions={actions}
      title={title}
      shouldOpenOnLongPress={trigger === "longPress"}
      themeVariant={appearance}
      onOpenMenu={trigger === "longPress" ? () => playHaptic("longPressMenu") : undefined}
      onPressAction={({ nativeEvent }) => {
        const id = idFromNative(nativeEvent.event);
        const item = id === null ? undefined : findLeaf(items, id);
        if (item && !item.disabled) onSelect(item.id);
      }}
      testID={testID}
    >
      {typeof children === "function" ? children(open) : children}
    </MenuView>
  );
}

/**
 * Opens a menu for an accessibility activation. On Android it shows the
 * PopupMenu; on iOS VoiceOver activates by a tap at the element, which the
 * native menu button above the content receives, so there is nothing to do.
 */
function openMenu(menu: MenuComponentRef | null): void {
  if (Platform.OS === "android") menu?.show();
}

/**
 * An action id as it crosses the native menus. iOS Fabric reads it with
 * `stringWithUTF8String` (MenuView.mm), which ends it at the first NUL, so a
 * key such as a forge account's `origin\0account` came back empty and the
 * choice was dropped. Every id crosses percent-encoded: ASCII only, no NUL.
 */
export function nativeId(id: string): string {
  return encodeURIComponent(id);
}

/** The id a native menu reported, or null when it can't be one of ours. */
export function idFromNative(event: string): string | null {
  try {
    return event ? decodeURIComponent(event) : null;
  } catch {
    return null;
  }
}

/** The chosen entry: a top-level item or one inside a submenu, never a submenu itself. */
function findLeaf<T extends string>(
  items: readonly ContextMenuItem<T>[],
  id: string,
): ContextMenuItem<T> | undefined {
  for (const item of items) {
    if (item.items) {
      const leaf = findLeaf(item.items, id);
      if (leaf) return leaf;
    } else if (item.id === id) {
      return item;
    }
  }
  return undefined;
}
