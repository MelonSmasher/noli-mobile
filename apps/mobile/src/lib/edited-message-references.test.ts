import {
  ComposerContextId,
  EnvironmentId,
  ThreadContextRecord,
  ThreadId,
  type OrchestrationMessageContext,
} from "@noli/contracts";
import { formatComposerContextHref } from "@noli/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { grantEditedMessageReferences } from "./thread-references";

const here = EnvironmentId.make("env-here");
const elsewhere = EnvironmentId.make("env-elsewhere");
const destination = { environmentId: here, threadId: ThreadId.make("thread-here") };
const record = Schema.decodeSync(ThreadContextRecord)({
  version: 1,
  kind: "thread",
  contextId: "thread_c",
  label: "Thread c",
  environmentId: elsewhere,
  threadId: "c",
  title: "Thread c",
});
const text = `See [@thread_c](${formatComposerContextHref("thread", ComposerContextId.make("thread_c"))})`;
const context = { version: 1, records: [record] } as unknown as OrchestrationMessageContext;

describe("a queued message's edit and its thread references", () => {
  it("grants a thread chip on a machine this one can't read before the edit is saved", async () => {
    const asked: Array<Parameters<Parameters<typeof grantEditedMessageReferences>[0]["grant"]>[0]> =
      [];
    const granted = { ...context, granted: true } as unknown as OrchestrationMessageContext;
    const outcome = await grantEditedMessageReferences({
      destination,
      text,
      context,
      linkedEnvironments: new Map(),
      serves: () => true,
      isCurrent: () => true,
      grant: async (input) => {
        asked.push(input);
        return { ok: true, context: granted };
      },
    });
    expect(outcome).toEqual({ ok: true, context: granted });
    expect(asked.map((input) => input.sources)).toEqual([
      [{ environmentId: elsewhere, threadId: ThreadId.make("c"), title: "Thread c" }],
    ]);
  });

  it("asks nothing for an edit without such a chip, and keeps its context", async () => {
    const outcome = await grantEditedMessageReferences({
      destination,
      text: "plain",
      context,
      linkedEnvironments: new Map(),
      serves: () => true,
      isCurrent: () => true,
      grant: async () => {
        throw new Error("no grant expected");
      },
    });
    expect(outcome).toEqual({ ok: true, context });
  });

  it("names a machine that doesn't serve references, and passes a cancelled grant on", async () => {
    const refused = await grantEditedMessageReferences({
      destination,
      text,
      context,
      linkedEnvironments: new Map(),
      serves: (environmentId) => environmentId === here,
      isCurrent: () => true,
      grant: async () => {
        throw new Error("no grant expected");
      },
    });
    expect(refused).toEqual({ ok: false, blocked: elsewhere });

    const cancelled = await grantEditedMessageReferences({
      destination,
      text,
      context,
      linkedEnvironments: new Map(),
      serves: () => true,
      isCurrent: () => false,
      grant: async () => ({ ok: false, reason: "cancelled", message: "" }),
    });
    expect(cancelled).toEqual({ ok: false, reason: "cancelled", message: "" });
  });
});
