import { describe, expect, it } from "vite-plus/test";

import { queuedShareFailures } from "./queued-share-failures";
import { planShareQueue, type QueueRead } from "./share-queue-manifest";

const PARK_AFTER = 3;

/** The queue as the provider reads it: counts and failures from `failures`, counter files unwritable. */
function setup() {
  let clock = 60_000;
  const failures = queuedShareFailures(2_000, () => clock);
  const queue: string[] = [];
  const plan = (read: QueueRead = { includeParked: false }) =>
    planShareQueue(
      queue.map((name, index) => ({
        name,
        modifiedMs: clock,
        manifest: JSON.stringify({
          version: 1,
          id: name,
          createdMs: index,
          items: [{ kind: "text", text: name }],
        }),
        parked: failures.count(name, 0) >= PARK_AFTER,
        settling: failures.settling(name),
      })),
      clock,
      (folder) => folder,
      read,
    );
  return {
    failures,
    tick: (ms: number) => {
      clock += ms;
    },
    share: (name: string) => {
      queue.push(name);
    },
    imported: (name: string) => {
      queue.splice(queue.indexOf(name), 1);
      failures.forget(name);
    },
    plan,
    /** An automatic refresh: takes the next share, and its import fails if `fails`. */
    refresh: (fails: boolean, read?: QueueRead) => {
      const next = plan(read).next;
      if (next === null) return null;
      failures.take(next.folder, 0);
      if (fails) failures.failed(next.folder);
      return next.folder;
    },
  };
}

describe("import attempts on queued shares in this run", () => {
  it("counts once for a return that brings a share link and a foreground, in either order", () => {
    const returns = setup();
    returns.share("a");
    // The first event's refresh fails; the other event's, queued behind it, leaves it alone.
    expect(returns.refresh(true)).toBe("a");
    returns.tick(300);
    expect(returns.refresh(true)).toBeNull();
    expect(returns.failures.count("a", 0)).toBe(1);
  });

  it("still imports a different share that arrives right after a failure", () => {
    const returns = setup();
    returns.share("a");
    returns.refresh(true);
    returns.tick(500);
    returns.share("b");
    expect(returns.refresh(false)).toBe("b");
  });

  it("tries a failed share again on the next return", () => {
    const returns = setup();
    returns.share("a");
    returns.refresh(true);
    returns.tick(2_000);
    expect(returns.refresh(true)).toBe("a");
    expect(returns.failures.count("a", 0)).toBe(2);
  });

  it("counts an attempt that never finished toward parking (the provider also reports it as interrupted)", () => {
    const returns = setup();
    returns.share("a");
    returns.share("b");
    for (let launch = 0; launch < PARK_AFTER; launch += 1) {
      // Taken, then the app ends: no failure is recorded.
      expect(returns.refresh(false)).toBe("a");
    }
    expect(returns.plan().next?.folder).toBe("b");
  });

  it("parks a share whose counter file cannot be written, and forgets it once imported", () => {
    const returns = setup();
    returns.share("a");
    for (let attempt = 0; attempt < PARK_AFTER; attempt += 1) {
      returns.tick(5_000);
      returns.refresh(true);
    }
    returns.tick(5_000);
    expect(returns.plan().next).toBeNull();
    // A counter file ahead of this run (an earlier run's) wins.
    expect(returns.failures.count("a", 5)).toBe(5);
    returns.imported("a");
    expect(returns.failures.count("a", 0)).toBe(0);
  });
});
