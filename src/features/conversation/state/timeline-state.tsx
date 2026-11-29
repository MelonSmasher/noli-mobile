import {
  disclosure,
  type IdSet,
  type TimelineSets,
} from "@melonsmasher/noli-presentation/timeline";
import { createContext, use, useCallback, useSyncExternalStore, type ReactNode } from "react";

/**
 * An id set whose members can be watched one at a time. Toggling one
 * disclosure wakes only the components reading that id, so opening a tool
 * card re-renders that card, not the feed.
 */
export class ObservableIdSet implements IdSet {
  readonly #ids = new Set<string>();
  readonly #listeners = new Map<string, Set<() => void>>();
  readonly #all = new Set<() => void>();

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  add(id: string): this {
    if (!this.#ids.has(id)) {
      this.#ids.add(id);
      this.#notify(id);
    }
    return this;
  }

  delete(id: string): boolean {
    const removed = this.#ids.delete(id);
    if (removed) this.#notify(id);
    return removed;
  }

  get size(): number {
    return this.#ids.size;
  }

  /** Calls `listener` whenever `id` joins or leaves the set. */
  subscribe(id: string, listener: () => void): () => void {
    let set = this.#listeners.get(id);
    if (!set) this.#listeners.set(id, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.#listeners.delete(id);
    };
  }

  /** Calls `listener` on every change. */
  subscribeAll(listener: () => void): () => void {
    this.#all.add(listener);
    return () => this.#all.delete(listener);
  }

  #notify(id: string) {
    for (const listener of this.#listeners.get(id) ?? []) listener();
    for (const listener of this.#all) listener();
  }
}

/**
 * One conversation's presentation state (presentation `TimelineSets`): open
 * disclosures by stable id, so a row windowed out and back in reopens as the
 * reader left it. `held` exists for the shared helpers; on the phone nothing
 * in progress lives in a row (downloads and previews are app-level and
 * survive the row unmounting), so no row needs holding. `onDisclosure` is
 * told which row is about to change height before a toggle, so the feed can
 * keep that row anchored. `replyText` reads the whole reply a turn's final
 * answer row ends, from the feed's current rows, when it is copied.
 */
export interface ConversationState extends TimelineSets<ObservableIdSet> {
  onDisclosure: (rowId: string | null) => void;
  replyText: (rowId: string) => string | null;
}

export function createConversationState(): ConversationState {
  return {
    open: new ObservableIdSet(),
    held: new ObservableIdSet(),
    onDisclosure: () => undefined,
    replyText: () => null,
  };
}

const StateContext = createContext<ConversationState | null>(null);
/** The feed row a component renders in, for disclosure anchoring and holds. */
const RowContext = createContext<string | null>(null);

export function ConversationStateProvider({
  state,
  children,
}: {
  readonly state: ConversationState;
  readonly children: ReactNode;
}) {
  return <StateContext value={state}>{children}</StateContext>;
}

export function RowProvider({
  rowId,
  children,
}: {
  readonly rowId: string;
  readonly children: ReactNode;
}) {
  return <RowContext value={rowId}>{children}</RowContext>;
}

export function useConversationState(): ConversationState {
  const state = use(StateContext);
  if (!state) throw new Error("useConversationState must be used inside ConversationStateProvider");
  return state;
}

/** The id of the feed row a component renders in, if any. */
export function useRowId(): string | null {
  return use(RowContext);
}

/**
 * Open state of the disclosure `id`, kept in the conversation (desktop
 * `timelineState().open`). Setting it first tells the feed which row will
 * resize, then toggles.
 */
export function useDisclosure(id: string): readonly [boolean, (open: boolean) => void] {
  const state = useConversationState();
  const rowId = use(RowContext);
  const open = useSyncExternalStore(
    useCallback((listener: () => void) => state.open.subscribe(id, listener), [state, id]),
    () => state.open.has(id),
  );
  const set = useCallback(
    (value: boolean) => {
      const [get, write] = disclosure(state, id);
      if (get() === value) return;
      state.onDisclosure(rowId);
      write(value);
    },
    [state, id, rowId],
  );
  return [open, set] as const;
}
