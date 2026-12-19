let protection: Promise<void> = Promise.resolve();

/** Settles once the backstop has kept the app's directories out of backups. Storage waits on it. */
export function whenStorageProtected(): Promise<void> {
  return protection;
}

/** Called by the backstop, the entry's first storage import, before any storage consumer starts. */
export function holdStorageUntil(protectedStorage: Promise<void>): void {
  protection = protectedStorage;
}
