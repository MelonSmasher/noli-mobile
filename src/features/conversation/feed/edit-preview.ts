/** How long a finished edit keeps its diff open before its card closes (desktop ActivityDrawer.svelte:26). */
export const EDIT_PREVIEW_GRACE_MS = 3000;

/**
 * Which edit cards stay expanded. An edit observed running is open; when it
 * finishes it stays open for `EDIT_PREVIEW_GRACE_MS`, then closes in place.
 * Edits never seen running (history, a reopened thread) are never held open.
 */
export class EditPreviewHolds {
  readonly #timers = new Map<string, ReturnType<typeof setTimeout> | null>();
  readonly #changed: () => void;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  /** Whether `id` is shown open: running, or inside its grace period. */
  has(id: string): boolean {
    return this.#timers.has(id);
  }

  /** Records the current edits; ids no longer present are forgotten. */
  observe(edits: readonly { readonly id: string; readonly running: boolean }[]): void {
    const present = new Set<string>();
    for (const { id, running } of edits) {
      present.add(id);
      const held = this.#timers.has(id);
      if (running && !held) this.#timers.set(id, null);
      else if (!running && held && this.#timers.get(id) === null) {
        this.#timers.set(
          id,
          setTimeout(() => {
            this.#timers.delete(id);
            this.#changed();
          }, EDIT_PREVIEW_GRACE_MS),
        );
      }
    }
    for (const [id, timer] of this.#timers) {
      if (present.has(id)) continue;
      clearTimeout(timer ?? undefined);
      this.#timers.delete(id);
    }
  }

  dispose(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer ?? undefined);
    this.#timers.clear();
  }
}
