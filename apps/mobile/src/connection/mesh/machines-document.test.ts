import { describe, expect, it } from "@effect/vitest";

import { readMachinesDocument } from "./machines-document";

const machine = (instanceId: string, environmentId: string, enabled: boolean) => ({
  instanceId,
  environmentId,
  label: "Studio",
  enabled,
});

describe("the stored Mesh machines", () => {
  it("reads a whole record as it is", () => {
    const record = { machines: [machine("a", "environment-a", false)], retired: [] };
    expect(readMachinesDocument(JSON.stringify(record))).toEqual({ document: record, whole: true });
  });

  it("reads a record with keys this build does not know as not whole, keeping what reads", () => {
    const on = machine("a", "environment-a", true);
    const raw = JSON.stringify({
      machines: [{ ...on, colour: "teal" }],
      retired: [],
      pinned: ["a"],
    });
    expect(readMachinesDocument(raw)).toEqual({
      document: { machines: [on], retired: [] },
      whole: false,
    });
  });

  it("reads a record with a key it does not know inside one entry only as not whole", () => {
    const on = machine("a", "environment-a", true);
    const raw = JSON.stringify({ machines: [{ ...on, colour: "teal" }], retired: [] });
    expect(readMachinesDocument(raw)).toEqual({
      document: { machines: [on], retired: [] },
      whole: false,
    });
  });

  it("keeps every entry that still reads, with its switch, when one does not", () => {
    const off = machine("a", "environment-a", false);
    const retired = { instanceId: "b", environmentId: "environment-b", label: "Laptop" };
    const forgotten = { instanceId: "d", environmentId: "environment-d", label: "Old" };
    const raw = JSON.stringify({
      machines: [off, { instanceId: "c", enabled: "yes" }],
      retired: [retired, 7],
      forgetting: [forgotten, { environmentId: 4 }],
    });
    expect(readMachinesDocument(raw)).toEqual({
      document: { machines: [off], retired: [retired], forgetting: [forgotten] },
      whole: false,
    });
  });

  it("keeps a reset under way, and a machine being forgotten, through a record that partly reads", () => {
    const forgetting = { ...machine("a", "environment-a", true), forgetting: true };
    const resetting = {
      identity: "phone",
      bindings: [{ instanceId: "a", environmentId: "environment-a" }],
    };
    const raw = JSON.stringify({
      machines: [forgetting, { instanceId: 3 }],
      retired: [],
      resetting,
    });
    expect(readMachinesDocument(raw)).toEqual({
      document: { machines: [forgetting], retired: [], resetting },
      whole: false,
    });
  });

  it("keeps every environment of a record with a machine or an environment twice", () => {
    const first = machine("a", "environment-a", true);
    const again = machine("a", "environment-b", false);
    const claimed = machine("c", "environment-a", true);
    const retired = { instanceId: "d", environmentId: "environment-a", label: "Old" };
    const raw = JSON.stringify({
      machines: [first, again, claimed],
      retired: [retired],
      forgetting: [{ instanceId: "a", environmentId: "environment-b", label: "Studio" }],
    });
    expect(readMachinesDocument(raw)).toEqual({
      document: {
        machines: [first],
        retired: [
          { instanceId: "a", environmentId: "environment-b", label: "Studio", enabled: false },
        ],
      },
      whole: false,
    });
  });

  it("starts empty from a record that is not JSON, and says it was not whole", () => {
    expect(readMachinesDocument("{not json")).toEqual({
      document: { machines: [], retired: [] },
      whole: false,
    });
  });
});
