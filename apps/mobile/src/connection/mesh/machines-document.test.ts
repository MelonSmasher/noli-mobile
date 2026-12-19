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

  it("keeps every entry that still reads, with its switch, when one does not", () => {
    const off = machine("a", "environment-a", false);
    const retired = { instanceId: "b", environmentId: "environment-b", label: "Laptop" };
    const raw = JSON.stringify({
      machines: [off, { instanceId: "c", enabled: "yes" }],
      retired: [retired, 7],
    });
    expect(readMachinesDocument(raw)).toEqual({
      document: { machines: [off], retired: [retired] },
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
