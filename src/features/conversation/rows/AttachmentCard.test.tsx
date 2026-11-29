import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { ENVIRONMENT, Providers } from "../__fixtures__/render";
import { downloads, type AttachmentActions } from "../attachments";
import type { AttachmentBody } from "../conversation-context";
import { AttachmentCard, MISSING_DOWNLOAD } from "./AttachmentCard";

const IMAGE: AttachmentBody = {
  kind: "attachment",
  attachment_id: "att-evicted",
  name: "chart.png",
  size: 1_024,
  caption: null,
};

/** Attachment actions over a store that holds `stored` (null: evicted). */
function actions(stored: { bytes: Uint8Array | null }) {
  let record = 0;
  const fetch = jest.fn(async () => ({ recordId: ++record, mimeType: "image/png" }));
  const share = jest.fn(async () => stored.bytes !== null);
  const value: AttachmentActions = { fetch, read: async () => stored.bytes, share };
  return { value, fetch, share };
}

async function renderCard(value: AttachmentActions) {
  await render(
    <Providers environment={{ ...ENVIRONMENT, attachments: value }}>
      <AttachmentCard body={IMAGE} />
    </Providers>,
  );
}

const id = IMAGE.attachment_id;

describe("AttachmentCard", () => {
  afterEach(() => act(() => downloads.cancelAll()));

  it("offers Download again when the store evicted the previewed file", async () => {
    const stored = { bytes: new Uint8Array([1, 2, 3]) as Uint8Array | null };
    const { value, fetch } = actions(stored);
    await renderCard(value);
    await fireEvent.press(screen.getByTestId(`attachment.${id}.download`));
    expect(screen.getByText("Preview")).toBeOnTheScreen();
    stored.bytes = null;
    await fireEvent.press(screen.getByText("Preview"));
    expect(screen.getByText(MISSING_DOWNLOAD)).toBeOnTheScreen();
    expect(screen.queryByText("Preview")).toBeNull();
    stored.bytes = new Uint8Array([4]);
    await fireEvent.press(screen.getByTestId(`attachment.${id}.download`));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Preview")).toBeOnTheScreen();
  });

  it("offers Download again when the file to share was evicted", async () => {
    const stored = { bytes: null as Uint8Array | null };
    const { value, share } = actions(stored);
    await renderCard(value);
    await fireEvent.press(screen.getByTestId(`attachment.${id}.download`));
    await fireEvent.press(screen.getByTestId(`attachment.${id}.share`));
    expect(share).toHaveBeenCalledTimes(1);
    expect(screen.getByText(MISSING_DOWNLOAD)).toBeOnTheScreen();
    expect(screen.getByTestId(`attachment.${id}.download`)).toBeOnTheScreen();
  });
});
