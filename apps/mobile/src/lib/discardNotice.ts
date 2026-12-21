/**
 * The "Noli started over" notice: shown, and acknowledged to the vault (which removes its note of
 * the discard) only once the user has dismissed it. Until then each launch reports the discard
 * again, so a kill or a failed open before the notice can't lose it.
 */
export function presentDiscardNotice(input: {
  /** Shows the notice and calls `dismissed` when the user closes it, perhaps more than once. */
  readonly show: (dismissed: () => void) => void;
  /** Resolves false when the vault's note is still there. */
  readonly acknowledge: () => Promise<boolean>;
  readonly warn: (message: string, cause?: unknown) => void;
}): void {
  let acknowledged = false;
  input.show(() => {
    if (acknowledged) return;
    acknowledged = true;
    input.acknowledge().then(
      (gone) => {
        if (!gone)
          input.warn("[storage] the discard note stayed; the notice shows again next launch");
      },
      (cause: unknown) => input.warn("[storage] could not acknowledge the discard notice", cause),
    );
  });
}
