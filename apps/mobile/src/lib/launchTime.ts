/**
 * When this process's JavaScript started (index.ts imports this first). A launch purge deletes
 * only entries older than this, so it never takes something this process already wrote.
 */
export const LAUNCHED_AT = Date.now();
