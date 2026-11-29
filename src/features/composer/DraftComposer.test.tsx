import {
  CONTEXT_APPENDIX_MARKER,
  contextReferenceSource,
} from "@melonsmasher/noli-presentation/composer";
import { fireEvent, screen } from "@testing-library/react-native";

import { DraftComposerSurface, type DraftSubmit } from "./DraftComposer";
import { fakePort } from "./testing/fake-port";
import { renderComposer } from "./testing/render";

jest.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));

const chip = contextReferenceSource({
  version: 1,
  kind: "quote",
  label: "Spec",
  mode: "captured",
  text: "The spec",
  source: {},
});

describe("DraftComposerSurface", () => {
  it("submits the wire text, its source and the draft's attachments", async () => {
    const submitted: DraftSubmit[] = [];
    const port = fakePort({
      threadId: "",
      thread: null,
      draft: { text: `Build it ${chip}`, attachments: [5], recoveries: [] },
    });
    await renderComposer(
      <DraftComposerSurface
        port={port}
        onSubmit={async (draft) => {
          submitted.push(draft);
          return true;
        }}
      />,
    );
    await fireEvent.press(screen.getByTestId("draftComposer.send"));
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.contextSource).toBe(`Build it ${chip}`);
    expect(submitted[0]!.text.startsWith(`Build it ${chip}${CONTEXT_APPENDIX_MARKER}`)).toBe(true);
    expect(submitted[0]!.attachments).toEqual([5]);
  });

  it("cannot start a thread offline or with nothing typed", async () => {
    const submitted: DraftSubmit[] = [];
    const onSubmit = async (draft: DraftSubmit) => {
      submitted.push(draft);
      return true;
    };
    const view = await renderComposer(
      <DraftComposerSurface
        port={fakePort({ online: false, draft: { text: "hi", attachments: [], recoveries: [] } })}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByTestId("draftComposer.send").props.accessibilityState.disabled).toBe(true);
    await view.rerender(<DraftComposerSurface port={fakePort()} onSubmit={onSubmit} />);
    await fireEvent.press(screen.getByTestId("draftComposer.send"));
    expect(submitted).toEqual([]);
  });
});
