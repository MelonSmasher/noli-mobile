/**
 * Runs `protect` now. When it fails, it runs again once protected data is readable, since a locked
 * launch may refuse new attributes, and then each time the app comes to the foreground until it
 * succeeds. The promise settles only on success, so storage that waits on it stays closed while
 * the app's data could still reach a backup.
 */
export function protectUntilDone(options: {
  readonly protect: () => boolean;
  readonly whenAvailable: () => Promise<void>;
  readonly onForeground: (listener: () => void) => { remove(): void };
  readonly onRefused: () => void;
}): Promise<void> {
  const { protect, whenAvailable, onForeground, onRefused } = options;
  if (protect()) return Promise.resolve();
  return whenAvailable().then(
    () =>
      new Promise<void>((resolve) => {
        if (protect()) return resolve();
        onRefused();
        const subscription = onForeground(() => {
          if (!protect()) return;
          subscription.remove();
          resolve();
        });
      }),
  );
}
