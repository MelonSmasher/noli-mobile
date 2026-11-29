import type { MessageQueue } from "@melonsmasher/noli-contracts";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { useMemo, useState, type ReactElement } from "react";
import { Alert, TextInput, type AlertButton } from "react-native";

import { DraftComposerSurface } from "../composer/DraftComposer";
import type { ComposerDraft, ComposerPort } from "../composer/port";
import {
  fakePort,
  liveFixture,
  queueFixture,
  threadFixture,
  type FakePort,
} from "../composer/testing/fake-port";
import { renderComposer } from "../composer/testing/render";
import { ComposerSurface } from "../composer/ThreadComposer";
import { isDictationRecording, setDictationRecording } from "../radio/recording-signal";
import { FakeNative, testDictation } from "./__fixtures__/native";
import type { DictationController } from "./dictation";
import type { VoiceSettings } from "./settings";
import { DictationContext } from "./useComposerDictation";

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);
jest.mock("expo-crypto", () => ({ randomUUID: () => "turn-uuid" }));

const draft = (text: string): ComposerDraft => ({ text, attachments: [], recoveries: [] });

/** A port whose draft follows its own setText, like the data layer's useDraft. */
function Stateful({ base }: { readonly base: FakePort }) {
  const [text, setText] = useState(base.peekDraft()?.text ?? "");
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

async function mount(
  element: ReactElement,
  options: { settings?: Partial<VoiceSettings>; native?: FakeNative } = {},
) {
  const voice = testDictation(options);
  const view = await renderComposer(
    <DictationContext.Provider value={voice.controller}>{element}</DictationContext.Provider>,
  );
  await act(async () => {
    await voice.controller.loadSupport();
  });
  return { ...voice, view };
}

const mic = () => screen.queryByTestId("composer.mic");

async function tapMic(controller: DictationController) {
  await act(async () => {
    fireEvent.press(screen.getByTestId("composer.mic"));
    await Promise.resolve();
  });
  await waitFor(() => expect(controller.getSnapshot().phase).not.toBe("idle"));
}

afterEach(() => {
  setDictationRecording(false);
  jest.restoreAllMocks();
});

describe("the composer's microphone", () => {
  it("shows beside Attach only while voice input is on and a recognizer takes the language", async () => {
    const { controller } = await mount(<ComposerSurface port={fakePort()} />);
    expect(mic()).toBeTruthy();
    await act(async () => void controller.settings.update({ enabled: false }));
    expect(mic()).toBeNull();
  });

  it("keeps the keyboard drag's wiring: the editor's nativeID and the height the strip changes", async () => {
    const heights: number[] = [];
    const { controller } = await mount(
      <ComposerSurface
        port={fakePort()}
        inputNativeID="thread.keyboard-drag"
        onHeightChange={(height) => heights.push(height)}
      />,
    );
    expect(screen.getByTestId("composer.input").props.nativeID).toBe("thread.keyboard-drag");
    await tapMic(controller);
    expect(screen.getByTestId("dictation.strip")).toBeTruthy();
    await act(async () =>
      fireEvent(screen.getByTestId("composer"), "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 180 } },
      }),
    );
    expect(heights).toEqual([180]);
  });

  it("is not shown on a phone without a speech recognizer", async () => {
    const native = new FakeNative({ available: false, systemLanguage: "en-US", languages: [] });
    await mount(<ComposerSurface port={fakePort()} />, { native });
    expect(mic()).toBeNull();
  });

  it("dictates into the draft, then Cancel takes it back out", async () => {
    const base = fakePort({ draft: draft("Review") });
    const { native, controller } = await mount(<Stateful base={base} />);
    await tapMic(controller);
    expect(isDictationRecording()).toBe(true);
    expect(screen.getByTestId("dictation.strip")).toBeTruthy();
    await act(async () => native.transcript("the parser"));
    expect(screen.getByTestId("composer.input").props.value).toBe("Review the parser");
    await act(async () => fireEvent.press(screen.getByTestId("dictation.cancel")));
    expect(screen.getByTestId("composer.input").props.value).toBe("Review");
    expect(isDictationRecording()).toBe(false);
    expect(screen.queryByTestId("dictation.strip")).toBeNull();
  });

  it("labels the button for screen readers by what a tap does", async () => {
    const { native, controller } = await mount(<Stateful base={fakePort()} />);
    expect(screen.getByLabelText("Start dictation")).toBeTruthy();
    await tapMic(controller);
    expect(screen.getByLabelText("Stop dictation")).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId("composer.mic")));
    expect(native.stops).toEqual([1]);
  });

  it("auto-sends the final transcript with the composer's own delivery", async () => {
    const base = fakePort();
    const { native, controller } = await mount(<Stateful base={base} />, {
      settings: { autoSend: true },
    });
    await tapMic(controller);
    await act(async () => native.transcript("ship"));
    await act(async () => fireEvent.press(screen.getByTestId("composer.mic")));
    await act(async () => {
      native.transcript("Ship it.", true);
      native.end("stopped");
    });
    await waitFor(() => expect(base.sends).toHaveLength(1));
    expect(base.sends[0]).toMatchObject({ text: "Ship it." });
  });

  it("keeps a working composer with a settings hint when the microphone is refused", async () => {
    const native = new FakeNative();
    native.permissionsResult = { microphone: "denied", speech: "granted", canAskAgain: false };
    const base = fakePort();
    const { controller } = await mount(<Stateful base={base} />, { native });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.mic"));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText(/Turn (it|them) on in Settings/)).toBeTruthy());
    expect(controller.getSnapshot().phase).toBe("idle");
    expect(native.starts).toEqual([]);
    expect(screen.getByTestId("composer.input").props.editable).toBe(true);
    await act(async () => fireEvent.changeText(screen.getByTestId("composer.input"), "typed"));
    expect(base.texts.at(-1)).toBe("typed");
  });
});

describe("the caret", () => {
  it("stays where the user put it during dictation, so the next dictation goes there", async () => {
    // Jest's TextInput has no native selection; record what the composer sets.
    const selections: number[] = [];
    const prototype = TextInput.prototype as { setSelection?: (start: number) => void };
    const original = prototype.setSelection;
    prototype.setSelection = (start) => void selections.push(start);
    try {
      await dictateAroundAMovedCaret(selections);
    } finally {
      prototype.setSelection = original;
    }
  });
});

async function dictateAroundAMovedCaret(selections: number[]) {
  const base = fakePort({ draft: draft("Alpha Beta") });
  const { native, controller } = await mount(<Stateful base={base} />);
  const input = () => screen.getByTestId("composer.input");
  const select = (at: number) =>
    act(async () =>
      fireEvent(input(), "selectionChange", {
        nativeEvent: { selection: { start: at, end: at } },
      }),
    );
  await act(async () => fireEvent(input(), "focus"));
  await select(5);
  await tapMic(controller);
  await act(async () => native.transcript("one"));
  expect(input().props.value).toBe("Alpha one Beta");
  await select(0);
  await act(async () => native.transcript("one two"));
  await act(async () => fireEvent.press(screen.getByTestId("composer.mic")));
  await act(async () => {
    native.transcript("one two", true);
    native.end("stopped");
  });
  await tapMic(controller);
  await act(async () => native.transcript("zero"));
  expect(input().props.value).toBe("zero Alpha one two Beta");
  // Followed the first partial, never pulled the caret back after the user moved it.
  expect(selections).toEqual([9, 5]);
}

describe("the caret's deferred placement", () => {
  async function racing(
    userAct: (input: ReturnType<typeof screen.getByTestId>) => Promise<unknown>,
  ) {
    const selections: number[] = [];
    const prototype = TextInput.prototype as { setSelection?: (start: number) => void };
    const original = prototype.setSelection;
    prototype.setSelection = (start) => void selections.push(start);
    try {
      const base = fakePort({ draft: draft("Alpha Beta") });
      const { native, controller } = await mount(<Stateful base={base} />);
      const input = () => screen.getByTestId("composer.input");
      await act(async () => fireEvent(input(), "focus"));
      await act(async () =>
        fireEvent(input(), "selectionChange", { nativeEvent: { selection: { start: 5, end: 5 } } }),
      );
      await tapMic(controller);
      // The transcript schedules the caret for the next frame; the user acts before it runs.
      await act(async () => {
        native.transcript("one");
        await userAct(input());
      });
      // The mocked requestAnimationFrame runs on a real timer, so the frame
      // can't be advanced with fake timers here; this waits a few frames.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      return selections;
    } finally {
      prototype.setSelection = original;
    }
  }

  it("does not move the caret back after the user moved it before the frame", async () => {
    const selections = await racing((input) =>
      fireEvent(input, "selectionChange", { nativeEvent: { selection: { start: 0, end: 0 } } }),
    );
    expect(selections).toEqual([]);
  });

  it("does not move the caret after the user typed before the frame", async () => {
    const selections = await racing((input) => fireEvent.changeText(input, "Alpha one Beta!"));
    expect(selections).toEqual([]);
  });
});

describe("a queued edit closed and opened again", () => {
  it("a recording from the earlier opening never writes into the new one", async () => {
    const port = fakePort({
      thread: threadFixture({ activity: "running" }),
      live: liveFixture({ session: { activity: "running" } } as never),
      queued: queueFixture({
        revision: 4,
        items: [{ id: "q1", text: "first", created_ms: 1, updated_ms: 1 }],
      } as Partial<MessageQueue>),
      draft: draft("my draft"),
    });
    const { native, controller } = await mount(<ComposerSurface port={port} />);
    await act(async () => fireEvent.press(screen.getByTestId("composer.queue.edit.q1")));
    await tapMic(controller);
    await act(async () => fireEvent.press(screen.getByLabelText("Cancel editing queued message")));
    await act(async () => fireEvent.press(screen.getByTestId("composer.queue.edit.q1")));
    expect(screen.getByTestId("composer.input").props.value).toBe("first");
    await act(async () => {
      native.transcript("stale words", true);
      native.end("stopped");
    });
    expect(screen.getByTestId("composer.input").props.value).toBe("first");
  });
});

describe("a start waiting on the permission prompt", () => {
  it("opens nothing once the composer has gone", async () => {
    const native = new FakeNative();
    const { promise, resolve } = Promise.withResolvers<void>();
    native.permissionsHold = promise;
    const { view, controller } = await mount(<ComposerSurface port={fakePort()} />, { native });
    await act(async () => fireEvent.press(screen.getByTestId("composer.mic")));
    await act(async () => view.unmount());
    await act(async () => resolve());
    expect(native.starts).toEqual([]);
    expect(controller.getSnapshot().phase).toBe("idle");
    expect(isDictationRecording()).toBe(false);
  });

  it("opens nothing once the composer shows another conversation", async () => {
    const native = new FakeNative();
    const { promise, resolve } = Promise.withResolvers<void>();
    native.permissionsHold = promise;
    const voice = testDictation({ native });
    const view = await renderComposer(
      <DictationContext.Provider value={voice.controller}>
        <ComposerSurface port={fakePort()} />
      </DictationContext.Provider>,
    );
    await act(async () => {
      await voice.controller.loadSupport();
    });
    await act(async () => fireEvent.press(screen.getByTestId("composer.mic")));
    await act(async () =>
      view.rerender(
        <DictationContext.Provider value={voice.controller}>
          <ComposerSurface port={fakePort({ threadId: "t2" })} />
        </DictationContext.Provider>,
      ),
    );
    await act(async () => resolve());
    expect(native.starts).toEqual([]);
  });
});

describe("a queued message open for editing", () => {
  const editable = () =>
    fakePort({
      thread: threadFixture({ activity: "running" }),
      live: liveFixture({ session: { activity: "running" } } as never),
      queued: queueFixture({
        revision: 4,
        items: [{ id: "q1", text: "first", created_ms: 1, updated_ms: 1 }],
      } as Partial<MessageQueue>),
      draft: draft("my draft"),
    });

  it("dictates into the edit (as desktop), never into the draft, and never auto-sends it", async () => {
    const port = editable();
    const { native, controller } = await mount(<ComposerSurface port={port} />, {
      settings: { autoSend: true },
    });
    await act(async () => fireEvent.press(screen.getByTestId("composer.queue.edit.q1")));
    expect(screen.getByTestId("composer.input").props.value).toBe("first");
    await tapMic(controller);
    await act(async () => native.transcript("and second"));
    expect(screen.getByTestId("composer.input").props.value).toBe("first and second");
    // Results can arrive faster than the composer renders: each must see the last write.
    await act(async () => {
      native.transcript("and the");
      native.transcript("and the second");
    });
    expect(screen.getByTestId("composer.input").props.value).toBe("first and the second");
    await act(async () => fireEvent.press(screen.getByTestId("composer.mic")));
    await act(async () => {
      native.transcript("and the second.", true);
      native.end("stopped");
    });
    expect(screen.getByTestId("composer.input").props.value).toBe("first and the second.");
    expect(port.texts).toEqual([]);
    expect(port.mutations).toEqual([]);
  });

  it("closing the edit stops the recording and writes nothing into what replaces it", async () => {
    const port = editable();
    const { native, controller } = await mount(<ComposerSurface port={port} />);
    await act(async () => fireEvent.press(screen.getByTestId("composer.queue.edit.q1")));
    await tapMic(controller);
    await act(async () => native.transcript("late"));
    await act(async () => fireEvent.press(screen.getByLabelText("Cancel editing queued message")));
    expect(native.stops).toEqual([1]);
    await act(async () => {
      native.transcript("late words", true);
      native.end("stopped");
    });
    expect(screen.getByTestId("composer.input").props.value).toBe("my draft");
    expect(port.texts).toEqual([]);
  });
});

describe("a language only the network recognizes", () => {
  it("shows the notice before any recording; declining turns voice off for it", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const { native } = await mount(<ComposerSurface port={fakePort()} />, {
      settings: { language: "fr-FR" },
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.mic"));
      await Promise.resolve();
    });
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    const [, message, buttons] = alert.mock.calls[0]!;
    expect(message).toMatch(
      /Speech for French \(France\) is sent to (Apple|Google) for recognition/,
    );
    expect(native.starts).toEqual([]);
    expect(native.requested).toBe(0);
    await act(async () => (buttons as AlertButton[])[0]!.onPress!());
    expect(mic()).toBeNull();
    expect(native.starts).toEqual([]);
  });

  it("marks the microphone as network once the user allows it", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const { native } = await mount(<ComposerSurface port={fakePort()} />, {
      settings: { language: "fr-FR" },
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.mic"));
      await Promise.resolve();
    });
    await waitFor(() => expect(alert).toHaveBeenCalled());
    await act(async () => (alert.mock.calls[0]![2] as AlertButton[])[1]!.onPress!());
    expect(screen.getByTestId("composer.mic.network")).toBeTruthy();
    expect(native.starts).toEqual([]);
  });
});

describe("the new-thread composer", () => {
  it("has the microphone too", async () => {
    await mount(
      <DraftComposerSurface
        port={fakePort({ threadId: "", thread: null })}
        onSubmit={async () => true}
      />,
    );
    expect(screen.getByTestId("draftComposer.mic")).toBeTruthy();
  });
});
