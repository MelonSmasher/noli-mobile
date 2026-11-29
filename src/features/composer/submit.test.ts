import type { UiCommandResult } from "@melonsmasher/noli-contracts";
import {
  composerTrigger,
  CONTEXT_APPENDIX_MARKER,
  contextReferenceSource,
  parseContextReferences,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";

import { prepareThreadReferences, slashMatches, threadCandidates } from "./references";
import { submitDraft, UNRESOLVED_MESSAGE } from "./submit";
import { fakePort, threadFixture } from "./testing/fake-port";

const always = () => true;

function liveThread(label = "Other"): ContextReference {
  return {
    version: 1,
    kind: "thread",
    label,
    mode: "live",
    text: "Thread: Other\n\nUser: hi",
    source: { machineId: "m2", serverId: "s2", threadId: "t2" },
  };
}

class FacadeError extends Error {
  constructor(readonly error: { class: string; code: string; message: string }) {
    super(error.message);
  }
}

describe("submitDraft", () => {
  it("refuses offline before anything is journaled", async () => {
    const port = fakePort({ online: false });
    const result = await submitDraft(port, {
      source: "hi",
      attachments: [],
      delivery: "prompt",
      current: always,
      unchanged: always,
    });
    expect(result).toMatchObject({ kind: "refused", message: expect.stringMatching(/offline/) });
    expect(port.sends).toEqual([]);
    expect(port.mutations).toEqual([]);
  });

  it("sends nothing for an empty draft", async () => {
    const port = fakePort();
    expect(
      await submitDraft(port, {
        source: "  ",
        attachments: [],
        delivery: "prompt",
        current: always,
        unchanged: always,
      }),
    ).toEqual({ kind: "none" });
    expect(port.sends).toEqual([]);
  });

  it("sends the wire text with its source as context_source, attachments and the delivery", async () => {
    const port = fakePort();
    const chip = contextReferenceSource({
      version: 1,
      kind: "quote",
      label: "Quote",
      mode: "captured",
      text: "quoted",
      source: { threadId: "t1" },
    });
    const result = await submitDraft(port, {
      source: `explain ${chip}`,
      attachments: [101],
      delivery: "steer",
      current: always,
      unchanged: always,
    });
    expect(result).toEqual({ kind: "sent", notice: null });
    const [sent] = port.sends;
    expect(sent!.delivery).toBe("steer");
    expect(sent!.attachments).toEqual([101]);
    expect(sent!.contextSource).toBe(`explain ${chip}`);
    expect(sent!.text.startsWith(`explain ${chip}${CONTEXT_APPENDIX_MARKER}`)).toBe(true);
  });

  it("queues on the server queue when the delivery is queue", async () => {
    const port = fakePort();
    await submitDraft(port, {
      source: "later",
      attachments: [],
      delivery: "queue",
      current: always,
      unchanged: always,
    });
    expect(port.sends[0]).toMatchObject({ delivery: "queue", text: "later", contextSource: null });
  });

  it("reports a refused send as failed (the data layer keeps it as a recovery)", async () => {
    const port = fakePort();
    port.sendOutcomes.push({
      state: "failed",
      error: { class: "conflict", code: "revision.stale", message: "Thread changed." },
    });
    expect(
      await submitDraft(port, {
        source: "hi",
        attachments: [],
        delivery: "prompt",
        current: always,
        unchanged: always,
      }),
    ).toEqual({
      kind: "failed",
      message: "Thread changed.",
      code: "conflict/revision.stale",
      local: false,
    });
  });

  it("reports a lost result as unresolved, never as sent", async () => {
    const port = fakePort();
    port.sendOutcomes.push({ state: "unresolved", commandId: "c1" });
    expect(
      await submitDraft(port, {
        source: "hi",
        attachments: [],
        delivery: "prompt",
        current: always,
        unchanged: always,
      }),
    ).toEqual({
      kind: "unresolved",
      message: UNRESOLVED_MESSAGE,
    });
  });

  it("maps an admission rejection (offline facade, missing file) to refused", async () => {
    const port = fakePort({
      send: () =>
        Promise.reject(
          new FacadeError({
            class: "unavailable",
            code: "machine.offline",
            message: "workstation is offline.",
          }),
        ),
    });
    expect(
      await submitDraft(port, {
        source: "hi",
        attachments: [],
        delivery: "prompt",
        current: always,
        unchanged: always,
      }),
    ).toEqual({
      kind: "refused",
      message: "workstation is offline.",
    });
  });

  it("runs /settle as the Noli command and clears the draft only on success", async () => {
    const port = fakePort();
    await submitDraft(port, {
      source: "/settle",
      attachments: [],
      delivery: "prompt",
      current: always,
      unchanged: always,
    });
    expect(port.mutations).toEqual([{ command: "threads.settle", thread_id: "t1" }]);
    expect(port.sends).toEqual([]);
    expect(port.texts).toEqual([""]);
    const failing = fakePort();
    failing.mutateOutcomes.push({
      state: "failed",
      error: { class: "conflict", code: "x", message: "no" },
    });
    await submitDraft(failing, {
      source: "/archive",
      attachments: [],
      delivery: "prompt",
      current: always,
      unchanged: always,
    });
    expect(failing.texts).toEqual([]);
  });

  it("refuses a Noli command with arguments or images, keeping the draft", async () => {
    const port = fakePort();
    const result = await submitDraft(port, {
      source: "/settle now",
      attachments: [],
      delivery: "prompt",
      current: always,
      unchanged: always,
    });
    expect(result).toEqual({
      kind: "refused",
      message: "/settle takes no arguments or images. Your draft has been kept.",
    });
    expect(port.mutations).toEqual([]);
  });

  it("refuses while OMP is not installed on the machine", async () => {
    const port = fakePort({
      serverInfo: { agents: [{ id: "omp", state: "not_installed" }] } as never,
    });
    expect(
      (
        await submitDraft(port, {
          source: "hi",
          attachments: [],
          delivery: "prompt",
          current: always,
          unchanged: always,
        })
      ).kind,
    ).toBe("refused");
    expect(port.sends).toEqual([]);
  });

  it("sends nothing when the conversation changed while references were prepared", async () => {
    const port = fakePort();
    port.callResults["context.reference_prepare"] = new FacadeError({
      class: "capability",
      code: "x",
      message: "no",
    });
    let current = true;
    const pending = submitDraft(port, {
      source: `see ${contextReferenceSource(liveThread())}`,
      attachments: [],
      delivery: "prompt",
      current: () => current,
      unchanged: always,
    });
    current = false;
    expect((await pending).kind).not.toBe("sent");
    expect(port.sends).toEqual([]);
  });
});

describe("prepareThreadReferences", () => {
  const destination = { server_id: "s1", machine_id: "m1", thread_id: "t1", binding_id: "b1" };
  const result = (command: string, value: unknown) =>
    ({ command, result: value }) as unknown as UiCommandResult;

  it("delegates on the source, activates on the destination and records the reference id", async () => {
    const port = fakePort();
    port.callResults["context.reference_prepare"] = result(
      "context.reference_prepare",
      destination,
    );
    port.callResults["context.reference_delegate"] = result("context.reference_delegate", {
      reference_id: "r9",
      source: { server_id: "s2", thread_id: "t2", machine_id: "m2" },
      destination,
    });
    port.callResults["context.reference_activate"] = result("context.reference_activate", {});
    const source = `look ${contextReferenceSource(liveThread())}`;
    const prepared = await prepareThreadReferences(source, "m1", "t1", port.call, always);
    expect(port.calls.map((call) => [call.machineId, call.command.command])).toEqual([
      ["m1", "context.reference_prepare"],
      ["m2", "context.reference_delegate"],
      ["m1", "context.reference_activate"],
    ]);
    expect(parseContextReferences(prepared.text)[0]!.reference.source.referenceId).toBe("r9");
    expect(prepared.capturedOnly).toEqual([]);
  });

  it("falls back to the captured excerpt when live access is unavailable", async () => {
    const port = fakePort();
    port.callResults["context.reference_prepare"] = new FacadeError({
      class: "capability",
      code: "x",
      message: "old server",
    });
    const prepared = await prepareThreadReferences(
      `look ${contextReferenceSource(liveThread("Plan"))}`,
      "m1",
      "t1",
      port.call,
      always,
    );
    expect(parseContextReferences(prepared.text)[0]!.reference.mode).toBe("captured");
    expect(prepared.capturedOnly).toEqual(["Plan"]);
  });

  it("revokes an issued grant when the identities do not match", async () => {
    const port = fakePort();
    port.callResults["context.reference_prepare"] = result(
      "context.reference_prepare",
      destination,
    );
    port.callResults["context.reference_delegate"] = result("context.reference_delegate", {
      reference_id: "r9",
      source: { server_id: "other", thread_id: "t2", machine_id: "m2" },
      destination,
    });
    port.callResults["context.reference_revoke"] = result("context.reference_revoke", {});
    await expect(
      prepareThreadReferences(
        `x ${contextReferenceSource(liveThread())}`,
        "m1",
        "t1",
        port.call,
        always,
      ),
    ).rejects.toThrow(/identity changed/);
    expect(port.calls.map((call) => call.command.command)).toContain("context.reference_revoke");
  });
});

describe("menus", () => {
  it("ranks Noli's commands and filters skills for /skill:", () => {
    const native = [
      { name: "compact", source: "omp", description: "Compact" },
      { name: "skill:review", source: "skill", description: "Review code" },
    ];
    expect(
      slashMatches(native, { kind: "slash", query: "set", start: 0, end: 4 }).map(
        (command) => command.name,
      ),
    ).toContain("settle");
    expect(
      slashMatches(native, { kind: "slash", query: "skill:", start: 0, end: 7 }).map(
        (command) => command.name,
      ),
    ).toEqual(["skill:review"]);
  });

  it("lists only skills for an inline `/` or `$` skill trigger", () => {
    const native = [
      { name: "review-notes", source: "omp", description: "Review notes" },
      { name: "skill:review", source: "skill", description: "Review code" },
    ];
    const text = "please $rev";
    const trigger = composerTrigger(text, text.length);
    expect(trigger).toEqual({ kind: "skill", query: "rev", start: 7, end: 11 });
    expect(slashMatches(native, trigger!).map((command) => command.name)).toEqual(["skill:review"]);
    // Negative control: the same query at the start of a line is a slash command search.
    expect(
      slashMatches(native, { kind: "slash", query: "rev", start: 0, end: 4 }).map(
        (command) => command.name,
      ),
    ).toEqual(expect.arrayContaining(["review-notes", "skill:review"]));
  });

  it("offers only synced, connected, unsettled threads with a binding, never the current one", () => {
    const server = {
      machineId: "m1",
      label: "workstation",
      online: true,
      serverId: "s1",
      synced: true,
      error: null,
      threads: [
        threadFixture({ id: "t1", title: "Current" }),
        threadFixture({ id: "t2", title: "Other thread" }),
        threadFixture({ id: "t3", title: "Other settled", settlement: { settled: true } as never }),
        threadFixture({ id: "t4", title: "Other unbound", binding_id: null }),
      ],
    };
    const current = { machineId: "m1", threadId: "t1", serverId: "s1" };
    expect(
      threadCandidates([server], current, "other").map((candidate) => candidate.thread.id),
    ).toEqual(["t2"]);
    expect(threadCandidates([{ ...server, synced: false }], current, "other")).toEqual([]);
    expect(threadCandidates([{ ...server, online: false }], current, "other")).toEqual([]);
  });
});
