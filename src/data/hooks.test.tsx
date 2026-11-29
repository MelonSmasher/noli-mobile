import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";

import type { StatusSnapshot } from "../../modules/noli-runtime";
import { createFacadeClient } from "../../modules/noli-runtime/src/client";
import { ManualScheduler, settle, TestStorage } from "../storage/testing/harness";
import { AppData } from "./app-data";
import { AppDataContext, useGateway, useThread } from "./hooks";
import type { Clock } from "./observable";
import { FacadeDouble } from "./testing/facade-double";

function gatewayOpens(double: FacadeDouble) {
  return double.opens.filter((open) => (open.request as { stream: string }).stream === "gateway");
}

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

describe("shared stream hooks", () => {
  // A hook makes its slot while rendering; no other view may be updated
  // mid-render (frames run at once here, so only the deferred slot
  // revision keeps them apart).
  let errors: jest.SpyInstance;
  beforeEach(() => {
    errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    const logged = errors.mock.calls.map((call) => String(call[0]));
    errors.mockRestore();
    expect(logged).toEqual([]);
  });

  it("subscribes a fresh stream when re-enabled after its idle state expired", async () => {
    const test = new TestStorage();
    const double = new FacadeDouble();
    const clock = new TestClock();
    const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
    const data = new AppData({
      client: createFacadeClient(double.native),
      status: { latest: () => status, subscribe: () => () => undefined },
      openStorage: async () => ({ storage: await test.open(), discarded: null }),
      clock,
      randomBytes: (count) => new Uint8Array(count),
    });
    await data.start();
    await settle();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AppDataContext.Provider value={data}>{children}</AppDataContext.Provider>
    );
    const { rerender, unmount } = await renderHook(
      ({ enabled }: { enabled: boolean }) => useThread("mac", "t1", { enabled }),
      { wrapper, initialProps: { enabled: true } },
    );
    await act(settle);
    expect(double.opens).toHaveLength(1);
    await rerender({ enabled: false });
    await act(() => clock.advance(5 * 60 * 1000 + 1));
    // The released stream left the idle cache.
    expect(data.existingSlot("mac", "thread/t1")).toBeNull();
    await rerender({ enabled: true });
    await act(settle);
    // Re-enabling subscribed the slot the session knows, and opened it.
    expect(data.existingSlot("mac", "thread/t1")?.refs).toBe(1);
    expect(double.opens).toHaveLength(2);
    await unmount();
    await data.stop();
    test.dispose();
  });

  it("shows a slot another screen opens later to a passive view, never opening it", async () => {
    const test = new TestStorage();
    const double = new FacadeDouble();
    const clock = new TestClock();
    const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
    const data = new AppData({
      client: createFacadeClient(double.native),
      status: { latest: () => status, subscribe: () => () => undefined },
      openStorage: async () => ({ storage: await test.open(), discarded: null }),
      clock,
      randomBytes: (count) => new Uint8Array(count),
    });
    await data.start();
    await settle();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AppDataContext.Provider value={data}>{children}</AppDataContext.Provider>
    );
    // A timeline row mounts before any gateway stream exists.
    const passive = await renderHook(() => useGateway("mac", { enabled: false }), { wrapper });
    await act(settle);
    expect(passive.result.current.liveness).toBe("idle");
    expect(data.existingSlot("mac", "gateway")).toBeNull();
    // The Session sheet opens it later: the row follows that slot.
    const active = await renderHook(() => useGateway("mac"), { wrapper });
    await act(settle);
    const slot = data.existingSlot("mac", "gateway");
    expect(slot?.refs).toBe(1);
    expect(passive.result.current).toBe(active.result.current);
    expect(passive.result.current.liveness).not.toBe("idle");
    expect(gatewayOpens(double)).toHaveLength(1);
    // The sheet closes and the stream leaves the idle cache: the row lets go too.
    await active.unmount();
    await act(() => clock.advance(5 * 60 * 1000 + 1));
    expect(data.existingSlot("mac", "gateway")).toBeNull();
    expect(passive.result.current.liveness).toBe("idle");
    expect(gatewayOpens(double)).toHaveLength(1);
    // Opened again later: a new slot replaces the expired one, and the row
    // attaches to it.
    const again = await renderHook(() => useGateway("mac"), { wrapper });
    await act(settle);
    const replacement = data.existingSlot("mac", "gateway");
    expect(replacement).not.toBeNull();
    expect(replacement).not.toBe(slot);
    expect(replacement?.refs).toBe(1);
    expect(passive.result.current).toBe(again.result.current);
    expect(passive.result.current.liveness).not.toBe("idle");
    expect(gatewayOpens(double)).toHaveLength(2);
    await again.unmount();
    await passive.unmount();
    await data.stop();
    test.dispose();
  });
});
