import type { MessageQueue, TimelineItem } from "@melonsmasher/noli-contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { I18nManager, StyleSheet } from "react-native";
import { useMemo, useState } from "react";

import type { ComposerDraft, ComposerPort } from "./port";
import {
  fakePort,
  liveFixture,
  queueFixture,
  threadFixture,
  type FakePort,
} from "./testing/fake-port";
import { renderComposer } from "./testing/render";
import { ComposerSurface } from "./ThreadComposer";
import { GONE_MESSAGE } from "./useComposer";

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);
jest.mock("expo-crypto", () => ({ randomUUID: () => "turn-uuid" }));

const draft = (text: string, extra: Partial<ComposerDraft> = {}): ComposerDraft => ({
  text,
  attachments: [],
  recoveries: [],
  ...extra,
});

/** A port whose draft follows its own setText, like the data layer's useDraft. */
function Stateful({ base, initial = "" }: { readonly base: FakePort; readonly initial?: string }) {
  const [text, setText] = useState(initial);
  const port = useMemo<ComposerPort>(
    () => ({
      ...base,
      draft: draft(text),
      setText: (next) => {
        base.setText(next);
        setText(next);
      },
    }),
    [base, text],
  );
  return <ComposerSurface port={port} />;
}

const running = () => ({
  thread: threadFixture({ activity: "running" }),
  live: liveFixture({ session: { activity: "running" } } as never),
});

async function type(text: string) {
  await fireEvent.changeText(screen.getByTestId("composer.input"), text);
}

async function press(testID: string) {
  await fireEvent.press(screen.getByTestId(testID));
}

describe("drafts", () => {
  it("saves typing to the conversation's draft and shows it again after a relaunch", async () => {
    const base = fakePort();
    const view = await renderComposer(<Stateful base={base} />);
    await type("half a thought");
    expect(base.texts.at(-1)).toBe("half a thought");
    await view.unmount();
    // A relaunch reads the saved draft back through the data layer.
    await renderComposer(<ComposerSurface port={fakePort({ draft: draft("half a thought") })} />);
    expect(screen.getByTestId("composer.input").props.value).toBe("half a thought");
  });

  it("keeps root and child drafts apart when switching", async () => {
    const root = fakePort({ draft: draft("root text") });
    const child = fakePort({ childId: "c1", draft: draft("child text") });
    const view = await renderComposer(<ComposerSurface port={root} />);
    expect(screen.getByTestId("composer.input").props.value).toBe("root text");
    await view.rerender(<ComposerSurface port={child} />);
    expect(screen.getByTestId("composer.input").props.value).toBe("child text");
    await view.rerender(<ComposerSurface port={root} />);
    expect(screen.getByTestId("composer.input").props.value).toBe("root text");
    expect(root.texts).toEqual([]);
    expect(child.texts).toEqual([]);
  });

  it("never sends on a touch keyboard's Return: it is a newline", async () => {
    const base = fakePort();
    await renderComposer(<Stateful base={base} />);
    await type("line one\n");
    await fireEvent(screen.getByTestId("composer.input"), "submitEditing");
    expect(screen.getByTestId("composer.input").props.submitBehavior).toBe("newline");
    expect(base.sends).toEqual([]);
  });
});

describe("send", () => {
  it("disables Send offline and sends nothing when the machine reconnects", async () => {
    const offline = fakePort({ online: false, draft: draft("hello") });
    const view = await renderComposer(<ComposerSurface port={offline} />);
    expect(screen.getByTestId("composer.send").props.accessibilityState.disabled).toBe(true);
    await press("composer.send");
    expect(screen.getByTestId("composer.offline")).toBeTruthy();
    const online = fakePort({ draft: draft("hello") });
    await view.rerender(<ComposerSurface port={online} />);
    expect(online.sends).toEqual([]);
    expect(offline.sends).toEqual([]);
  });

  it("prompts when idle and steers a running turn by default; the adjacent control queues", async () => {
    const idle = fakePort({ draft: draft("go") });
    const view = await renderComposer(<ComposerSurface port={idle} />);
    await press("composer.send");
    expect(idle.sends[0]!.delivery).toBe("prompt");

    const busy = fakePort({ ...running(), draft: draft("also this") });
    await view.rerender(<ComposerSurface port={busy} />);
    expect(screen.getByTestId("composer.send").props.accessibilityLabel).toBe(
      "Steer the running turn",
    );
    await press("composer.send");
    await press("composer.alternate");
    expect(busy.sends.map((sent) => sent.delivery)).toEqual(["steer", "queue"]);
  });

  it("shows Stop while a turn runs with nothing typed, and it interrupts", async () => {
    const port = fakePort({ ...running() });
    await renderComposer(<ComposerSurface port={port} />);
    await press("composer.stop");
    expect(port.mutations).toEqual([{ command: "turns.interrupt", thread_id: "t1" }]);
    expect(port.sends).toEqual([]);
  });

  it("explains a refused send and offers its recovery for an explicit restore", async () => {
    const port = fakePort({
      draft: draft("retry me", {
        recoveries: [
          {
            id: 7,
            text: "lost message",
            attachments: [],
            recovery: {
              kind: "rejected",
              message: "Thread changed.",
              code: "conflict/revision.stale",
              atMs: 1,
            },
            createdMs: 1,
            commandId: null,
          },
        ],
      }),
    });
    port.sendOutcomes.push({
      state: "failed",
      error: { class: "conflict", code: "revision.stale", message: "Thread changed." },
    });
    await renderComposer(<ComposerSurface port={port} />);
    await press("composer.send");
    // The reason shows once, on the recovery; no second copy in the error dock.
    expect(screen.getAllByText("Not sent: Thread changed.")).toHaveLength(1);
    // Nothing is resent; restoring is the user's choice.
    expect(port.sends).toHaveLength(1);
    await press("composer.recovery.restore.7");
    expect(port.restored).toEqual([7]);
  });
});

describe("queue", () => {
  const queued = (overrides: Partial<MessageQueue> = {}) =>
    queueFixture({
      revision: 4,
      items: [
        { id: "q1", text: "first", created_ms: 1, updated_ms: 1 },
        { id: "q2", text: "second", created_ms: 2, updated_ms: 2 },
      ],
      ...overrides,
    } as Partial<MessageQueue>);

  it("edits a queued message against the revision it was opened at, without touching the draft", async () => {
    const port = fakePort({ ...running(), queued: queued(), draft: draft("my draft") });
    const view = await renderComposer(<ComposerSurface port={port} />);
    await press("composer.queue.edit.q1");
    expect(screen.getByTestId("composer.input").props.value).toBe("first");
    await type("first, edited");
    // The queue moved on elsewhere; the save still carries the revision the edit started from.
    await view.rerender(<ComposerSurface port={{ ...port, queued: queued({ revision: 9 }) }} />);
    await press("composer.send");
    expect(port.mutations.at(-1)).toMatchObject({
      command: "queued.edit",
      id: "q1",
      text: "first, edited",
      expected_revision: 4,
    });
    expect(port.texts).toEqual([]);
  });

  it("keeps the edited text when the message started meanwhile (queued.gone)", async () => {
    const port = fakePort({ ...running(), queued: queued(), draft: draft("") });
    port.mutateOutcomes.push({
      state: "failed",
      error: { class: "conflict", code: "queued.gone", message: "gone" },
    });
    await renderComposer(<ComposerSurface port={port} />);
    await press("composer.queue.edit.q2");
    await type("second, edited");
    await press("composer.send");
    expect(port.texts.at(-1)).toBe("second, edited");
    expect(screen.getByText(GONE_MESSAGE)).toBeTruthy();
  });

  it("removes, steers now and resumes with the revision shown", async () => {
    const port = fakePort({ ...running(), queued: queued() });
    const view = await renderComposer(<ComposerSurface port={port} />);
    await press("composer.queue.remove.q2");
    await press("composer.queue.steer.q1");
    expect(port.mutations).toEqual([
      { command: "queued.remove", thread_id: "t1", id: "q2", expected_revision: 4 },
      {
        command: "queued.steer",
        thread_id: "t1",
        id: "q1",
        expected_revision: 4,
        turn_id: "turn-uuid",
      },
    ]);
    const held = fakePort({ queued: queued({ held: "stopped" }) });
    await view.rerender(<ComposerSurface port={held} />);
    expect(screen.getByText("Queue held after the agent was stopped.")).toBeTruthy();
    await press("composer.queue.resume");
    expect(held.mutations).toEqual([{ command: "queued.resume", thread_id: "t1" }]);
  });

  it("disables steer-now when no turn runs", async () => {
    await renderComposer(<ComposerSurface port={fakePort({ queued: queued() })} />);
    expect(screen.getByTestId("composer.queue.steer.q1").props.accessibilityState.disabled).toBe(
      true,
    );
  });
});

describe("input dock", () => {
  // Answered request ids are remembered app-wide, so each test uses its own.
  const approval = (requestId: string): TimelineItem =>
    ({
      id: "i1",
      binding_id: "b1",
      created_ms: 5,
      on_path: true,
      body: {
        kind: "input",
        request_id: requestId,
        title: "Run tests?",
        state: "live",
        prompt: { kind: "approval", detail: "bun test", tool: "bash" },
      },
    }) as unknown as TimelineItem;

  it("answers an approval with inputs.answer", async () => {
    const port = fakePort({ items: [approval("r1")] });
    await renderComposer(<ComposerSurface port={port} />);
    await press("composer.dock.approve");
    expect(port.mutations).toEqual([
      { command: "inputs.answer", thread_id: "t1", request_id: "r1", answer: { kind: "approve" } },
    ]);
  });

  it("refuses to answer a request answered elsewhere and says so", async () => {
    const port = fakePort({ items: [approval("r-elsewhere")] });
    port.mutateOutcomes.push({
      state: "failed",
      error: { class: "conflict", code: "input.not_live", message: "not live" },
    });
    await renderComposer(<ComposerSurface port={port} />);
    await press("composer.dock.deny");
    await waitFor(() => expect(screen.getByText(/answered elsewhere/)).toBeTruthy());
    expect(screen.queryByTestId("composer.dock.input")).toBeNull();
  });

  it("answers a text prompt with the composer's text, then clears it", async () => {
    const text = {
      ...approval("r2"),
      body: {
        kind: "input",
        request_id: "r2",
        title: "Name?",
        state: "live",
        prompt: { kind: "text", placeholder: null },
      },
    } as unknown as TimelineItem;
    const base = fakePort({ items: [text] });
    await renderComposer(<Stateful base={base} />);
    await type("Ada");
    expect(screen.getByTestId("composer.send").props.accessibilityLabel).toBe("Submit");
    await press("composer.send");
    expect(base.mutations).toEqual([
      {
        command: "inputs.answer",
        thread_id: "t1",
        request_id: "r2",
        answer: { kind: "value", value: "Ada" },
      },
    ]);
    expect(base.texts.at(-1)).toBe("");
    expect(base.sends).toEqual([]);
  });
});

describe("the session pill row", () => {
  type Node = NonNullable<ReturnType<typeof screen.getByTestId>["parent"]>;
  /** Host descendants of `node` matching `test`, depth first. */
  function find(node: Node, test: (node: Node) => boolean): Node[] {
    const found: Node[] = [];
    for (const child of node.children) {
      if (typeof child === "string") continue;
      if (test(child as Node)) found.push(child as Node);
      found.push(...find(child as Node, test));
    }
    return found;
  }

  /** The bar's row holding the session pills, and its trailing fade's gradient. */
  function pillRow() {
    const pills = screen.getByTestId("composer.session");
    let row = pills.parent;
    while (row && !(row.props.style && StyleSheet.flatten(row.props.style)?.overflow === "hidden"))
      row = row.parent;
    return row;
  }

  it("clips the pills before the buttons and fades them at the trailing edge", async () => {
    await renderComposer(<ComposerSurface port={fakePort()} />);
    const row = pillRow();
    expect(row).not.toBeNull();
    expect(StyleSheet.flatten(row!.props.style)).toMatchObject({ flex: 1, overflow: "hidden" });
    // The row is a sibling before Attach, so Attach is outside the clip.
    expect(within(row!).queryByLabelText(/^Attach/)).toBeNull();
    const fade = find(
      row!,
      (node) => StyleSheet.flatten(node.props.style)?.position === "absolute",
    )[0]!;
    expect(StyleSheet.flatten(fade.props.style)).toMatchObject({ end: 0, top: 0, bottom: 0 });
    expect(fade.props.pointerEvents).toBe("none");
  });

  it("fades toward the left in RTL", async () => {
    const rtl = jest.replaceProperty(I18nManager, "isRTL", true);
    try {
      await renderComposer(<ComposerSurface port={fakePort()} />);
      const gradient = find(pillRow()!, (node) => node.props.x1 !== undefined)[0]!;
      expect([gradient.props.x1, gradient.props.x2]).toEqual([1, 0]);
    } finally {
      rtl.restore();
    }
    await renderComposer(<ComposerSurface port={fakePort()} />);
    const gradient = find(pillRow()!, (node) => node.props.x1 !== undefined)[0]!;
    expect([gradient.props.x1, gradient.props.x2]).toEqual([0, 1]);
  });
});
