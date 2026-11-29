import { NavigationContext } from "@react-navigation/native";
import {
  type ComponentRef,
  type RefObject,
  use,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { Keyboard, TextInput } from "react-native";

import { NO_FILTERS, type InboxFilters, type InboxView } from "./model/inbox";

/** What the header filter menu offers: the machines and projects the inbox has threads in. */
export type FilterOptions = Pick<InboxView, "machines" | "projects" | "hasProjectless">;

const NO_OPTIONS: FilterOptions = { machines: [], projects: [], hasProjectless: false };

/** Settled rows shown at first and added per "Show more" (T3 `threadListV2.ts` 138-139). */
export const SETTLED_FIRST_PAGE = 10;
export const SETTLED_PAGE = 25;

/** A ⌘F / Ctrl+F request for Home's search field. */
export interface SearchFocusRequest {
  /**
   * The shortcut closed a sheet on its way to Home. iOS hands first
   * responder back to what held it before the sheet once the dismissal
   * ends, so the field focuses once more after that.
   */
  readonly closesSheet: boolean;
}

export interface HomeControls {
  /** The search field's text and the filter menu's choices. */
  readonly filters: InboxFilters;
  readonly snoozedCollapsed: boolean;
  readonly settledCollapsed: boolean;
  /** How many settled rows the expanded shelf shows; the rest wait behind "Show more". */
  readonly settledLimit: number;
}

const INITIAL: HomeControls = {
  filters: NO_FILTERS,
  snoozedCollapsed: true,
  settledCollapsed: true,
  settledLimit: SETTLED_FIRST_PAGE,
};

/**
 * Home's list controls, shared by the search field and filter menu (iOS:
 * the bottom bar; Android: the list's toolbar) and the list. Session state:
 * like desktop, search and filters reset on relaunch.
 */
class HomeControlsStore {
  private state = INITIAL;
  private readonly listeners = new Set<() => void>();
  private options = NO_OPTIONS;
  private optionsKey = "";
  private readonly optionListeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): HomeControls => this.state;

  update(change: (state: HomeControls) => HomeControls): void {
    const next = change(this.state);
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  /**
   * A new search or filter starts the settled shelf at its first page again
   * (T3 HomeScreen `settledResetKey`).
   */
  setFilters(change: Partial<InboxFilters>): void {
    this.update((state) => ({
      ...state,
      filters: { ...state.filters, ...change },
      settledLimit: SETTLED_FIRST_PAGE,
    }));
  }

  private readonly focusListeners = new Set<() => void>();
  private readonly interactionListeners = new Set<() => void>();

  /** The user did something on Home (a touch, a shortcut key, Return in search). */
  userInteracted = (): void => {
    for (const listener of [...this.interactionListeners]) listener();
  };

  /** Notified on each `userInteracted`. */
  onUserInteraction = (listener: () => void): (() => void) => {
    this.interactionListeners.add(listener);
    return () => this.interactionListeners.delete(listener);
  };
  private focusPending: SearchFocusRequest | null = null;

  /** Home's search field listens while mounted, to take focus on ⌘F / Ctrl+F. */
  onSearchFocusRequest = (listener: () => void): (() => void) => {
    this.focusListeners.add(listener);
    return () => this.focusListeners.delete(listener);
  };

  /**
   * Puts the cursor in Home's search field (the ⌘F / Ctrl+F shortcut). The
   * request waits until Home is the focused screen (the shortcut may come
   * from a pushed screen Home is returning from) and is taken once.
   */
  requestSearchFocus(request: SearchFocusRequest = { closesSheet: false }): void {
    this.focusPending = request;
    for (const listener of [...this.focusListeners]) listener();
  }

  /** Takes a pending focus request, if any. */
  takeSearchFocus(): SearchFocusRequest | null {
    const pending = this.focusPending;
    this.focusPending = null;
    return pending;
  }

  showMoreSettled(): void {
    this.update((state) => ({ ...state, settledLimit: state.settledLimit + SETTLED_PAGE }));
  }

  /**
   * "No matching threads" → clear: the query and every filter go, so the
   * search field (which shows the query) empties, and its keyboard goes
   * down.
   */
  clearMatching(): void {
    Keyboard.dismiss();
    this.setFilters(NO_FILTERS);
  }

  /**
   * The list publishes its filter options for the header menu. The view is
   * rebuilt every clock tick; the menu re-renders only when what it lists
   * changes.
   */
  publishOptions(options: FilterOptions): void {
    const key = JSON.stringify([
      options.machines.map((machine) => [machine.machineId, machine.label]),
      options.projects.map((project) => [
        project.key,
        project.name,
        project.machines,
        [...project.shelves].sort(),
      ]),
      options.hasProjectless,
    ]);
    if (key === this.optionsKey) return;
    this.optionsKey = key;
    this.options = options;
    for (const listener of this.optionListeners) listener();
  }

  subscribeOptions = (listener: () => void): (() => void) => {
    this.optionListeners.add(listener);
    return () => this.optionListeners.delete(listener);
  };

  getOptions = (): FilterOptions => this.options;

  reset(): void {
    this.update(() => INITIAL);
    this.publishOptions(NO_OPTIONS);
  }
}

export const homeControls = new HomeControlsStore();

export function useHomeControls(): HomeControls {
  return useSyncExternalStore(homeControls.subscribe, homeControls.get);
}

export function useFilterOptions(): FilterOptions {
  return useSyncExternalStore(homeControls.subscribeOptions, homeControls.getOptions);
}

/**
 * About a sheet's dismissal animation on a current device: by then the field
 * is refocused if it holds no cursor. A timer, not an event: the popped sheet
 * leaves the navigation state at once, so its scene unmounts and
 * native-stack's closing transitionEnd never reaches JS.
 */
const SHEET_DISMISS_MS = 600;
/**
 * How long a slower device's dismissal may take: until then the blur iOS
 * causes when the dismissal ends (it hands first responder back to what held
 * it before the sheet) still refocuses the field.
 */
const SHEET_DISMISS_LIMIT_MS = 5000;

/** Home's search input as ⌘F / Ctrl+F focuses it: its ref and its blur handler. */
export interface SearchFocusTarget {
  readonly ref: RefObject<ComponentRef<typeof TextInput> | null>;
  readonly onBlur: () => void;
}

/** A ref for Home's search input that takes focus when ⌘F / Ctrl+F asks. */
export function useSearchFocusTarget(): SearchFocusTarget {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const blurred = useRef<() => void>(() => undefined);
  const target = useMemo<SearchFocusTarget>(
    () => ({ ref: input, onBlur: () => blurred.current() }),
    [],
  );
  // Outside a navigator (render tests of the field alone) the field counts as focused.
  const navigation = use(NavigationContext);
  useEffect(() => {
    // After ⌘F closed a sheet: the field takes the cursor back once more.
    let armed = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const stopRetrying: (() => void)[] = [];
    const cancel = () => {
      armed = false;
      for (const timer of timers.splice(0)) clearTimeout(timer);
      for (const stop of stopRetrying.splice(0)) stop();
    };
    const homeFocused = () => !navigation || navigation.isFocused();
    // The one refocus, then nothing more: only while Home is in front and no
    // input holds the cursor (Home's Rename or Snooze dialog keeps it).
    const refocus = () => {
      const focus = armed && homeFocused() && TextInput.State.currentlyFocusedInput() == null;
      cancel();
      if (focus) input.current?.focus();
    };
    blurred.current = () => {
      // The dismissal ended and iOS moved first responder off the field.
      // Deferred past the responder change; a cancel in between wins.
      if (armed) setTimeout(refocus, 0);
    };
    const take = () => {
      if (!homeFocused()) return;
      const request = homeControls.takeSearchFocus();
      if (!request) return;
      cancel();
      input.current?.focus();
      if (!request.closesSheet) return;
      // Only after a sheet closed, once its dismissal is over, and only if
      // nothing happened since: a change to the search or filters (typing
      // included), a touch on Home, a shortcut key, Return in the field, or
      // Home losing focus cancels it.
      armed = true;
      stopRetrying.push(homeControls.subscribe(cancel), homeControls.onUserInteraction(cancel));
      if (navigation) stopRetrying.push(navigation.addListener("blur", cancel));
      timers.push(
        setTimeout(() => {
          // Still focused: the dismissal is not over yet, so wait for its blur.
          if (TextInput.State.currentlyFocusedInput() == null) refocus();
        }, SHEET_DISMISS_MS),
        setTimeout(cancel, SHEET_DISMISS_LIMIT_MS),
      );
    };
    take();
    const stopRequests = homeControls.onSearchFocusRequest(take);
    const stopFocus = navigation?.addListener("focus", take);
    return () => {
      cancel();
      blurred.current = () => undefined;
      stopRequests();
      stopFocus?.();
    };
  }, [navigation]);
  return target;
}
