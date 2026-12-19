import { describe, expect, it } from "vite-plus/test";

import { makePurgeSchedule } from "./purgeSchedule";

function deferred() {
  let resolve!: () => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<void>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function schedule() {
  const purges: Array<{ when: string; done: ReturnType<typeof deferred> }> = [];
  const state = { active: true, rewrites: 0 };
  const purger = makePurgeSchedule<string>({
    purge: (when) => {
      const done = deferred();
      purges.push({ when, done });
      return done.promise;
    },
    isActive: () => state.active,
    rewrite: () => {
      state.rewrites += 1;
    },
  });
  return { purger, purges, state };
}

// Lets the queue's promise callbacks run; nothing here waits on a clock.
async function flush() {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
}

describe("purge schedule", () => {
  it("rewrites once the launch purge finishes in the foreground", async () => {
    const { purger, purges, state } = schedule();
    const launch = purger.purge("launch");
    await flush();
    expect(state.rewrites).toBe(0);
    purges[0]!.done.resolve();
    await launch;
    expect(state.rewrites).toBe(1);
  });

  it("waits for the latest purge when the app goes away and back before an older one ends", async () => {
    const { purger, purges, state } = schedule();
    purger.purge("launch");
    state.active = false;
    const background = purger.purge("background");
    state.active = true;
    purger.activated();
    await flush();
    // The launch purge ends while the background purge is still queued: nothing is rewritten yet.
    purges[0]!.done.resolve();
    await flush();
    expect(purges.map(({ when }) => when)).toEqual(["launch", "background"]);
    expect(state.rewrites).toBe(0);
    purges[1]!.done.resolve();
    await background;
    expect(state.rewrites).toBe(1);
  });

  it("never rewrites in the background, and rewrites on the next foreground", async () => {
    const { purger, purges, state } = schedule();
    state.active = false;
    const background = purger.purge("background");
    await flush();
    purges[0]!.done.resolve();
    await background;
    expect(state.rewrites).toBe(0);
    state.active = true;
    purger.activated();
    purger.activated();
    expect(state.rewrites).toBe(1);
  });

  it("runs the next purge after one that failed", async () => {
    const { purger, purges, state } = schedule();
    purger.purge("launch");
    const background = purger.purge("background");
    await flush();
    purges[0]!.done.reject(new Error("could not list"));
    await flush();
    expect(purges).toHaveLength(2);
    purges[1]!.done.resolve();
    await background;
    expect(state.rewrites).toBe(1);
  });
});
