import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { decodeMobile, DIALECT_SCHEMA_SHA256 } from "./dialect";
import { compileDialect } from "./dialect-compile";
import table from "./dialect-table.json";

const schemaText = readFileSync(
  require.resolve("@melonsmasher/noli-contracts/schemas/noli-mobile-client.schema.json"),
  "utf8",
);

describe("dialect table", () => {
  it("is compiled from the installed contracts' mobile schema (bun scripts/mobile-dialect.ts)", () => {
    const sha256 = createHash("sha256").update(schemaText).digest("hex");
    expect(DIALECT_SCHEMA_SHA256).toBe(sha256);
    expect(compileDialect(JSON.parse(schemaText), sha256)).toEqual(table);
  });
});

describe("decodeMobile", () => {
  it("turns the facade's 64-bit strings into numbers where the contracts type numbers", () => {
    const event = decodeMobile("StreamEvent", {
      kind: "items",
      items: [
        {
          stream: "thread",
          item: {
            type: "summary",
            position: "12",
            thread: {
              id: "t",
              revision: "12",
              created_ms: "1700000000000",
              snoozed_until_ms: null,
            },
          },
        },
        { stream: "thread", item: { type: "live", event: { event: "work", progress_ms: "77" } } },
      ],
    });
    expect(event).toEqual({
      kind: "items",
      items: [
        {
          stream: "thread",
          item: {
            type: "summary",
            position: 12,
            thread: { id: "t", revision: 12, created_ms: 1700000000000, snoozed_until_ms: null },
          },
        },
        { stream: "thread", item: { type: "live", event: { event: "work", progress_ms: 77 } } },
      ],
    });
  });

  it("keeps a value beyond 2^53 as its exact string", () => {
    expect(
      decodeMobile("StreamEvent", {
        kind: "ended",
        end: { reason: "overflow", position: "9007199254740993" },
      }),
    ).toEqual({ kind: "ended", end: { reason: "overflow", position: "9007199254740993" } });
  });

  it("leaves opaque payloads and plain strings alone", () => {
    const decoded = decodeMobile<{ items: { item: { item: { body: unknown; id: string } } }[] }>(
      "StreamEvent",
      {
        kind: "items",
        items: [
          {
            stream: "thread",
            item: {
              type: "live",
              event: {
                event: "tool_started",
                tool: { call_id: "42", name: "bash", arguments: { count: "123" }, output: "" },
              },
            },
          },
        ],
      },
    );
    expect(JSON.stringify(decoded)).toContain('"call_id":"42"');
    expect(JSON.stringify(decoded)).toContain('"count":"123"');
  });

  it("picks the union branch by its tag", () => {
    expect(
      decodeMobile("OperationStatus", {
        state: "succeeded",
        result: { command: "queued.add", result: { revision: "5" } },
      }),
    ).toEqual({ state: "succeeded", result: { command: "queued.add", result: { revision: 5 } } });
  });
});
