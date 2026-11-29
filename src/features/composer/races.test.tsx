import type { MessageQueue, TimelineItem } from "@melonsmasher/noli-contracts";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { useEffect, useMemo, useState } from "react";

import type { ComposerPort, MutationOutcome, ReferenceServer } from "./port";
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

/*
 * Async completions against edits made while they were pending (noli-mobile
 * #21 review): nothing typed during a pending send, answer, save or capture
 * is lost or overwritten.
 */

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);
jest.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
// Hardware keys: a host view that carries the command handler (Jest has no keyboard).
jest.mock("../../../modules/noli-composer-keys", () => {
  const { createElement } = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    ComposerKeyCommands: ({
      children,
      onKeyCommand,
    }: {
      children: unknown;
      onKeyCommand: unknown;
    }) => createElement(View, { testID: "composer.keys", onKeyCommand }, children),
  };
});
const mockLibrary = { pending: null as Promise<unknown> | null };
jest.mock("expo-image-picker", () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: "current" },
  launchImageLibraryAsync: () => mockLibrary.pending,
}));

/** A port whose rendered draft and queue follow the fake's state, like the data layer's hooks. */
function Live({ base, queued }: { readonly base: FakePort; readonly queued?: MessageQueue }) {
  const [text, setText] = useState(base.peekDraft()?.text ?? "");
  const port = useMemo<ComposerPort>(
    () => ({
      ...base,
      queued: queued ?? base.queued,
      draft: { text, attachments: [], recoveries: [] },
      setText: (next) => {
        base.setText(next);
        setText(next);
      },
    }),
    [base, queued, text],
  );
  return <ComposerSurface port={port} />;
}

const input = () => screen.getByTestId("composer.input");
const type = (text: string) => fireEvent.changeText(input(), text);
const press = (testID: string) => fireEvent.press(screen.getByTestId(testID));
const succeeded: MutationOutcome = { state: "succeeded", result: null };

function deferredMutate(base: FakePort) {
  const pending = Promise.withResolvers<MutationOutcome>();
  base.mutate = async (command) => {
    base.mutations.push(command);
    return pending.promise;
  };
  return pending;
}

const running = {
  thread: threadFixture({ activity: "running" }),
  live: liveFixture({ session: { activity: "running" } } as never),
};
const queue = queueFixture({
  revision: 4,
  items: [{ id: "q1", text: "first", created_ms: 1, updated_ms: 1 }],
} as Partial<MessageQueue>);

describe("pending completions keep newer edits", () => {
  it("keeps text typed while an agent answer is pending", async () => {
    const prompt = {
      id: "i1",
      binding_id: "b1",
      created_ms: 1,
      on_path: true,
      body: {
        kind: "input",
        request_id: "race-1",
        title: "Name?",
        state: "live",
        prompt: { kind: "text" },
      },
    } as unknown as TimelineItem;
    const base = fakePort({ items: [prompt] });
    const answer = deferredMutate(base);
    await renderComposer(<Live base={base} />);
    await type("Ada");
    await press("composer.send");
    await type("Ada, and a correction");
    await act(async () => answer.resolve(succeeded));
    expect(input().props.value).toBe("Ada, and a correction");
  });

  it("keeps a queued edit open with text typed while its save was pending", async () => {
    const base = fakePort({ ...running, queued: queue });
    const save = deferredMutate(base);
    await renderComposer(<Live base={base} />);
    await press("composer.queue.edit.q1");
    await type("first, edited");
    await press("composer.send");
    await type("first, edited more");
    await act(async () => save.resolve(succeeded));
    expect(input().props.value).toBe("first, edited more");
    expect(screen.getByTestId("composer.send").props.accessibilityLabel).toBe(
      "Save queued message",
    );
    expect(base.mutations[0]).toMatchObject({
      command: "queued.edit",
      text: "first, edited",
      expected_revision: 4,
    });
  });

  it("rescues the latest edit once when the message started during the save", async () => {
    const base = fakePort({ ...running, queued: queue });
    const save = deferredMutate(base);
    const view = await renderComposer(<Live base={base} />);
    await press("composer.queue.edit.q1");
    await type("first, edited");
    await press("composer.send");
    await type("first, edited more");
    await act(async () =>
      save.resolve({
        state: "failed",
        error: { class: "conflict", code: "queued.gone", message: "gone" },
      }),
    );
    // The stream then drops the message: no second rescue.
    await view.rerender(<Live base={base} queued={queueFixture({ revision: 5 })} />);
    expect(base.texts).toEqual(["first, edited more"]);
    expect(screen.getAllByText(GONE_MESSAGE)).toHaveLength(1);
  });

  const otherServers: ReferenceServer[] = [
    {
      machineId: "m2",
      label: "laptop",
      online: true,
      serverId: "s2",
      synced: true,
      error: null,
      threads: [threadFixture({ id: "t2", title: "Other thread" })],
    },
  ];
  const historyResult = {
    command: "threads.binding_history",
    result: { items: [], before: null },
  } as never;

  /** A port whose `#` menu lists `otherServers` and whose history reads wait for `history`. */
  function captureRig() {
    const history = Promise.withResolvers<never>();
    const base = fakePort({
      ThreadSources: ({ onChange }) => {
        useEffect(() => onChange(otherServers), [onChange]);
        return null;
      },
    });
    base.call = async () => history.promise;
    return { base, history };
  }

  it("drops a #thread capture when the caret moved to another trigger in the same text", async () => {
    const { base, history } = captureRig();
    await renderComposer(<Live base={base} />);
    await fireEvent(input(), "focus");
    await type("#oth #oth");
    await fireEvent(input(), "selectionChange", {
      nativeEvent: { selection: { start: 4, end: 4 } },
    });
    await press("composer.menu.thread.m2/t2");
    // Same text, other trigger.
    await fireEvent(input(), "selectionChange", {
      nativeEvent: { selection: { start: 9, end: 9 } },
    });
    await act(async () => history.resolve(historyResult));
    expect(input().props.value).toBe("#oth #oth");
    expect(base.texts).toEqual(["#oth #oth"]);
  });

  it("drops a #thread capture when the text changed before it finished", async () => {
    const { base, history } = captureRig();
    await renderComposer(<Live base={base} />);
    await fireEvent(input(), "focus");
    await type("see #oth");
    await fireEvent(input(), "selectionChange", {
      nativeEvent: { selection: { start: 8, end: 8 } },
    });
    await press("composer.menu.thread.m2/t2");
    await type("see #other, never mind");
    await act(async () => history.resolve(historyResult));
    expect(input().props.value).toBe("see #other, never mind");
    expect(base.texts.at(-1)).toBe("see #other, never mind");
  });
});

describe("send eligibility", () => {
  it("shows why a local command failed", async () => {
    const base = fakePort({ draft: { text: "/settle", attachments: [], recoveries: [] } });
    base.mutateOutcomes.push({
      state: "failed",
      error: { class: "conflict", code: "thread.busy", message: "The thread is still running." },
    });
    await renderComposer(<Live base={base} />);
    await press("composer.send");
    expect(screen.getByText("The thread is still running. (conflict/thread.busy)")).toBeTruthy();
    expect(input().props.value).toBe("/settle");
  });

  it("does not send from a hardware key while an attachment is being read", async () => {
    const picking = Promise.withResolvers<unknown>();
    mockLibrary.pending = picking.promise;
    const base = fakePort({ draft: { text: "with a photo", attachments: [], recoveries: [] } });
    await renderComposer(<Live base={base} />);
    await fireEvent(screen.getByTestId("composer.attach"), "pressAction", {
      nativeEvent: { event: "library" },
    });
    await fireEvent(screen.getByTestId("composer.keys"), "keyCommand", "submit");
    expect(base.sends).toEqual([]);
    await act(async () => picking.resolve({ canceled: true, assets: [] }));
    await fireEvent(screen.getByTestId("composer.keys"), "keyCommand", "submit");
    expect(base.sends.map((sent) => sent.text)).toEqual(["with a photo"]);
  });

  it("does not answer from a hardware key while an attachment is being read", async () => {
    const picking = Promise.withResolvers<unknown>();
    mockLibrary.pending = picking.promise;
    const prompt = {
      id: "i2",
      binding_id: "b1",
      created_ms: 1,
      on_path: true,
      body: {
        kind: "input",
        request_id: "race-2",
        title: "Name?",
        state: "live",
        prompt: { kind: "text" },
      },
    } as unknown as TimelineItem;
    const base = fakePort({
      items: [prompt],
      draft: { text: "Ada", attachments: [], recoveries: [] },
    });
    await renderComposer(<Live base={base} />);
    await fireEvent(screen.getByTestId("composer.attach"), "pressAction", {
      nativeEvent: { event: "library" },
    });
    await fireEvent(screen.getByTestId("composer.keys"), "keyCommand", "submit");
    expect(base.mutations).toEqual([]);
    expect(input().props.value).toBe("Ada");
    await act(async () => picking.resolve({ canceled: true, assets: [] }));
  });
});
