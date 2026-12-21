import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { MeshError, type MeshErrorCode } from "../../../modules/noli-mesh/src/errors";
import type { StatusSnapshot } from "../../../modules/noli-mesh/src/status";
import { type PairingStatusSource, untilPairingSettles } from "./pairing-settled";

const snapshot = (state: string | null): StatusSnapshot =>
  ({
    seq: "1",
    status: {
      pairings:
        state === null
          ? []
          : [
              {
                request_id: "request-1",
                instance_id: "machine-a",
                state,
              } as StatusSnapshot["status"]["pairings"][number],
            ],
    },
  }) as unknown as StatusSnapshot;

/** A status stream the test drives; `subscribed` counts the live subscriptions. */
function source() {
  let listener: ((snapshot: StatusSnapshot) => void) | undefined;
  let onError: ((error: MeshError) => void) | undefined;
  let subscribed = 0;
  const status: PairingStatusSource = {
    subscribe: (next, failed) => {
      listener = next;
      onError = failed;
      subscribed += 1;
      return () => {
        subscribed -= 1;
      };
    },
  };
  return {
    status,
    emit: (state: string | null) => listener?.(snapshot(state)),
    fail: (code: MeshErrorCode) => onError?.(new MeshError({ code, message: code })),
    subscribed: () => subscribed,
  };
}

/** Whether it has settled by now: it settles from the listener itself, within a microtask. */
const settledYet = async (promise: Promise<unknown>) => {
  let settled = false;
  void promise.then(() => (settled = true));
  await Promise.resolve();
  await Promise.resolve();
  return settled;
};

describe("a confirmed pairing settling", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits while the pairing is approved, and settles once it is stored", async () => {
    const stream = source();
    const settled = untilPairingSettles("request-1", stream.status, undefined, 10_000);
    stream.emit("approved");
    expect(await settledYet(settled)).toBe(false);
    // A snapshot from before the confirm is no answer.
    stream.emit("pending");
    expect(await settledYet(settled)).toBe(false);
    stream.emit("complete");
    expect(await settledYet(settled)).toBe(true);
    // Stored: it says which machine.
    expect(await settled).toBe("machine-a");
    expect(stream.subscribed()).toBe(0);
  });

  it("settles when the stream answers during the subscription, and unsubscribes", async () => {
    let subscribed = 0;
    const status: PairingStatusSource = {
      // As the live client does: its latest snapshot is given before `subscribe` returns.
      subscribe: (next) => {
        subscribed += 1;
        next(snapshot("complete"));
        return () => {
          subscribed -= 1;
        };
      },
    };
    await untilPairingSettles("request-1", status, undefined, 10_000);
    expect(subscribed).toBe(0);
  });

  it("settles on a failed or gone pairing, on a closed node, and at its limit", async () => {
    for (const end of ["error", "expired", null] as const) {
      const stream = source();
      const settled = untilPairingSettles("request-1", stream.status, undefined, 10_000);
      stream.emit(end);
      expect(await settledYet(settled)).toBe(true);
      expect(await settled).toBeNull();
    }
    const closing = source();
    const closed = untilPairingSettles("request-1", closing.status, undefined, 10_000);
    // A failure the stream retries is no reason to stop waiting; a closed node is.
    closing.fail("internal");
    expect(await settledYet(closed)).toBe(false);
    closing.fail("handle");
    expect(await settledYet(closed)).toBe(true);
    vi.useFakeTimers();
    const waiting = source();
    const limited = untilPairingSettles("request-1", waiting.status, undefined, 10_000);
    waiting.emit("approved");
    vi.advanceTimersByTime(10_000);
    expect(await settledYet(limited)).toBe(true);
    expect(waiting.subscribed()).toBe(0);
  });

  it("stops waiting, as unsettled, once the wait is given up", async () => {
    const waiting = source();
    const giveUp = new AbortController();
    const settled = untilPairingSettles("request-1", waiting.status, giveUp.signal);
    waiting.emit("approved");
    expect(await settledYet(settled)).toBe(false);
    giveUp.abort();
    expect(await settled).toBeNull();
    expect(waiting.subscribed()).toBe(0);
    // Given up before it began: it never waits.
    expect(await untilPairingSettles("request-1", source().status, giveUp.signal)).toBeNull();
  });
});
