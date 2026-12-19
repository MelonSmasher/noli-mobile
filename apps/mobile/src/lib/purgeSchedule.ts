/**
 * Runs purges one after another and rewrites what they removed (composer previews) once the latest
 * purge has finished and the app is in the foreground, never in the background: a rewrite after
 * an older purge would be deleted by a newer one still queued.
 */
export function makePurgeSchedule<When>(dependencies: {
  readonly purge: (when: When) => Promise<void>;
  readonly isActive: () => boolean;
  readonly rewrite: () => void;
}) {
  let queue = Promise.resolve();
  let scheduled = 0;
  let finished = 0;
  let rewritten = 0;
  const rewriteIfDone = () => {
    if (finished !== scheduled || rewritten === finished || !dependencies.isActive()) return;
    rewritten = finished;
    dependencies.rewrite();
  };
  return {
    /** Queues a purge. Settles once it has run; a failed purge counts as run. */
    purge(when: When): Promise<void> {
      const number = ++scheduled;
      queue = queue
        .then(() => dependencies.purge(when))
        .catch(() => {})
        .then(() => {
          finished = number;
          rewriteIfDone();
        });
      return queue;
    },
    /** The app came to the foreground. */
    activated: rewriteIfDone,
  };
}
