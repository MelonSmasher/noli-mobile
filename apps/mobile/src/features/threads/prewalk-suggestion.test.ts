import type { ThreadStructure } from "@noli/client-runtime/state/models";
import { MessageId, RunId, ThreadId } from "@noli/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  prewalkRestartInputs,
  prewalkRestartProblem,
  prewalkSuggestionFor,
} from "./prewalk-suggestion";

type Projection = Pick<ThreadStructure, "runs" | "turnItems" | "messages" | "checkpoints">;

const threadId = ThreadId.make("thread");
const runId = RunId.make("run");
const promptId = MessageId.make("prompt");

const projection = (input: {
  readonly runs?: ReadonlyArray<Record<string, unknown>>;
  readonly turnItems?: ReadonlyArray<Record<string, unknown>>;
  readonly checkpoints?: ReadonlyArray<Record<string, unknown>>;
  readonly messages?: ReadonlyArray<Record<string, unknown>>;
}): Projection =>
  ({
    runs: input.runs ?? [
      {
        id: runId,
        threadId,
        ordinal: 1,
        status: "running",
        userMessageId: promptId,
        prewalkSuggested: { probability: 0.8 },
      },
    ],
    turnItems: input.turnItems ?? [],
    checkpoints: input.checkpoints ?? [],
    messages: input.messages ?? [
      { id: promptId, text: "Refactor the parser", attachments: [], context: undefined },
    ],
  }) as unknown as Projection;

describe("prewalkSuggestionFor", () => {
  it("offers the running turn the judge suggested, with its prompt", () => {
    expect(prewalkSuggestionFor(projection({}))).toEqual({
      runId,
      threadId,
      text: "Refactor the parser",
      attachments: [],
      context: undefined,
    });
  });

  it("offers nothing once the turn changed a file, was steered, or a later turn exists", () => {
    const running = {
      id: runId,
      threadId,
      ordinal: 1,
      status: "running",
      userMessageId: promptId,
      prewalkSuggested: { probability: 0.8 },
    };
    expect(
      prewalkSuggestionFor(projection({ turnItems: [{ runId, type: "file_change" }] })),
    ).toBeNull();
    expect(
      prewalkSuggestionFor(
        projection({ turnItems: [{ runId, type: "user_message", inputIntent: "steer" }] }),
      ),
    ).toBeNull();
    expect(
      prewalkSuggestionFor(projection({ checkpoints: [{ runId, files: [{ path: "a.ts" }] }] })),
    ).toBeNull();
    expect(
      prewalkSuggestionFor(
        projection({
          runs: [running, { id: RunId.make("next"), threadId, ordinal: 2, status: "queued" }],
        }),
      ),
    ).toBeNull();
  });

  it("still offers it past a conversation-only checkpoint or a rolled-back later turn", () => {
    expect(
      prewalkSuggestionFor(
        projection({
          checkpoints: [{ runId, conversationOnly: true, files: [{ path: "a.ts" }] }],
          runs: [
            {
              id: runId,
              threadId,
              ordinal: 1,
              status: "starting",
              userMessageId: promptId,
              prewalkSuggested: { probability: 0.6 },
            },
            { id: RunId.make("undone"), threadId, ordinal: 2, status: "rolled_back" },
          ],
        }),
      )?.runId,
    ).toBe(runId);
  });

  it("offers nothing the server will restart itself, nor an unsuggested or finished turn", () => {
    const base = { id: runId, threadId, ordinal: 1, userMessageId: promptId };
    for (const run of [
      { ...base, status: "running", prewalkSuggested: { probability: 0.9, restart: true } },
      { ...base, status: "running" },
      { ...base, status: "completed", prewalkSuggested: { probability: 0.8 } },
    ]) {
      expect(prewalkSuggestionFor(projection({ runs: [run] }))).toBeNull();
    }
    expect(prewalkSuggestionFor(projection({ messages: [] }))).toBeNull();
  });
});

describe("prewalkRestartInputs", () => {
  it("queues the same prompt as Plan first, then stops the running turn", () => {
    const suggestion = prewalkSuggestionFor(projection({}));
    if (suggestion === null) throw new Error("expected a suggestion");
    const messageId = MessageId.make("restart");
    expect(prewalkRestartInputs(suggestion, messageId)).toEqual({
      start: {
        threadId,
        message: { messageId, role: "user", text: "Refactor the parser", attachments: [] },
        planFirst: true,
        dispatchMode: "queue",
      },
      interrupt: { threadId, runId },
    });
  });
});

describe("what a Plan first restart leaves to tell", () => {
  const done = AsyncResult.success(undefined);
  const refusal = new Error("This thread is archived.");
  const refused = AsyncResult.failure(Cause.fail(refusal));
  // The socket closing interrupts the request, so its reply is lost.
  const lost = AsyncResult.failure(Cause.interrupt());

  it("says nothing when the plan queued and the turn stopped, or only the stop's reply was lost", () => {
    expect(prewalkRestartProblem(done, done)).toBeNull();
    expect(prewalkRestartProblem(done, lost)).toBeNull();
  });

  it("reports a refused plan with its reason, and a lost reply as unconfirmed", () => {
    expect(prewalkRestartProblem(refused, undefined)).toEqual({ kind: "refused", error: refusal });
    expect(prewalkRestartProblem(lost, undefined)).toEqual({ kind: "unconfirmed" });
  });

  it("reports a refused stop, as the queued plan then runs after the turn", () => {
    expect(prewalkRestartProblem(done, refused)).toEqual({ kind: "not-stopped" });
  });
});
