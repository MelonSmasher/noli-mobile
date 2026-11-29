import { JUMP_MAX_MS, JUMP_SETTLE_MS, landOnKey, type JumpClock, type JumpList } from "./jump";

/**
 * A list as the iOS simulator showed LegendList behaving:
 * scrollToIndex lands the row's current position, even far away; what moves
 * is the data. `insertAbove` adds rows before the target, as diffs of the
 * files above it arriving mid-jump do.
 */
function list(count: number, header = 0) {
  let keys = Array.from({ length: count }, (_, at) => `r${at}`);
  let scroll = 0;
  const handle: JumpList = {
    // LegendList scrolls to the row's position plus the list header above the rows.
    async scrollToIndex({ index }) {
      scroll = index * 20 + header;
      onScroll?.();
    },
    startOffset: () => header,
    getState: () => ({
      scroll,
      isAtEnd: false,
      indexByKey: (key) => {
        const index = keys.indexOf(key);
        return index < 0 ? undefined : index;
      },
      positionAtIndex: (index) => index * 20,
    }),
  };
  let onScroll: (() => void) | null = null;
  return {
    handle,
    scroll: () => scroll,
    position: (key: string) => keys.indexOf(key) * 20 + header,
    insertAbove: (key: string, rows: number) => {
      const at = keys.indexOf(key);
      keys = [
        ...keys.slice(0, at),
        ...Array.from({ length: rows }, (_, n) => `new${at}-${n}`),
        ...keys.slice(at),
      ];
    },
    afterFirstScroll: (run: () => void) => {
      onScroll = () => {
        onScroll = null;
        run();
      };
    },
  };
}

/** Frames 16 ms apart; `onFrame` runs between them. */
function clock(
  onFrame: (now: number) => void = () => undefined,
): JumpClock & { readonly time: () => number } {
  let now = 0;
  return {
    now: () => now,
    time: () => now,
    frame: async () => {
      now += 16;
      onFrame(now);
    },
  };
}

describe("landOnKey", () => {
  it("follows the header when rows arrive above it during the jump", async () => {
    const l = list(50);
    // The diffs above land a few frames after the first scroll, one at a time.
    let pending = 0;
    l.afterFirstScroll(() => (pending = 2));
    const c = clock((now) => {
      if (pending > 0 && now % 64 === 0) {
        l.insertAbove("r40", 300);
        pending--;
      }
    });
    await expect(landOnKey(l.handle, "r40", c)).resolves.toBe("landed");
    expect(l.position("r40")).toBe((40 + 600) * 20);
    expect(l.scroll()).toBe(l.position("r40"));
  });

  it("holds until the header has stayed put for the settle time", async () => {
    const l = list(50);
    const c = clock();
    await landOnKey(l.handle, "r30", c);
    expect(l.scroll()).toBe(600);
    expect(c.time()).toBeGreaterThanOrEqual(JUMP_SETTLE_MS);
    expect(c.time()).toBeLessThan(JUMP_SETTLE_MS + 100);
  });

  it("lets go as soon as the user drags or a newer jump starts", async () => {
    const l = list(50);
    let current = true;
    l.afterFirstScroll(() => {
      current = false;
      l.insertAbove("r30", 100);
    });
    await expect(landOnKey(l.handle, "r30", clock(), () => current)).resolves.toBe("cancelled");
    expect(l.scroll()).toBe(600);
  });

  it("gives up after the cap while the header keeps moving", async () => {
    const l = list(50);
    const c = clock(() => l.insertAbove("r30", 1));
    await expect(landOnKey(l.handle, "r30", c)).resolves.toBe("timeout");
    expect(c.time()).toBeGreaterThanOrEqual(JUMP_MAX_MS);
    expect(c.time()).toBeLessThan(JUMP_MAX_MS + 50);
  });

  it("does nothing for a key the list no longer has", async () => {
    const l = list(5);
    await expect(landOnKey(l.handle, "gone", clock())).resolves.toBe("missing");
    expect(l.scroll()).toBe(0);
  });

  it("compares positions in the scroll's coordinates when a list header sits above the rows", async () => {
    // LegendList's positionAtIndex leaves the header out; scroll counts it.
    const l = list(50, 320);
    const c = clock();
    await expect(landOnKey(l.handle, "r30", c)).resolves.toBe("landed");
    expect(l.scroll()).toBe(30 * 20 + 320);
    // It settled once, not by running into the cap.
    expect(c.time()).toBeLessThan(JUMP_SETTLE_MS + 100);
  });

  it("doesn't settle while its own diff requests are still loading", async () => {
    const l = list(41);
    let loading = true;
    const c = clock((now) => {
      if (loading && now >= 900) {
        l.insertAbove("r40", 50);
        loading = false;
      }
    });
    const handle: JumpList = {
      ...l.handle,
      getState: () => ({ ...l.handle.getState(), isAtEnd: l.scroll() >= l.position("r40") - 1 }),
    };
    await expect(
      landOnKey(
        handle,
        "r40",
        c,
        () => true,
        () => loading,
      ),
    ).resolves.toBe("landed");
    expect(l.scroll()).toBe(l.position("r40"));
    expect(c.time()).toBeGreaterThan(900);
  });
});
