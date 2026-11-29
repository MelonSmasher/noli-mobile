import type { CacheStore, CommitReceipt } from "../storage/cache-store";
import { BatchCommitter } from "./committer";

describe("BatchCommitter", () => {
  it("idle() waits for a commit that is already executing", async () => {
    const running = Promise.withResolvers<CommitReceipt>();
    const commits: unknown[] = [];
    const cache = {
      commit: (changes: unknown) => {
        commits.push(changes);
        return running.promise;
      },
    } as unknown as CacheStore;
    const committer = new BatchCommitter(cache);
    const change = { kind: "shell" } as never;
    const done = committer.add(() => ({ change }));
    // Let the batch start executing (its transaction is now in flight).
    await Promise.resolve();
    await Promise.resolve();
    expect(commits).toHaveLength(1);
    let idle = false;
    const waiting = committer.idle().then(() => (idle = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(idle).toBe(false);
    running.resolve({ committed: [], dropped: 0 });
    await done;
    await waiting;
    expect(idle).toBe(true);
  });
});
