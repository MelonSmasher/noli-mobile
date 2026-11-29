import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Text } from "react-native";

import type { StatusSnapshot } from "../../../modules/noli-runtime";
import { createFacadeClient } from "../../../modules/noli-runtime/src/client";
import { AppData } from "../../data";
import { AppDataContext } from "../../data/hooks";
import { FacadeDouble } from "../../data/testing/facade-double";
import { Providers } from "../conversation/__fixtures__/render";
import { ManualScheduler, settle, TestStorage } from "../../storage/testing/harness";
import { targetKey } from "./apply";
import { ShareQueueContext } from "./context";
import { ShareInbox, type ShareSources } from "./inbox";
import type { FitImage } from "./prepare";
import { ShareQueue } from "./share-queue";
import { ShareSheetScreen } from "./ShareSheet";
import { nodeFiles } from "./testing/node-files";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "share-sheet-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const fit: FitImage = async (image) => ({
  name: image.name,
  mimeType: image.mimeType!,
  bytes: new Uint8Array(8),
  width: 100,
  height: 100,
  changed: false,
});

function extensionShare(container: string) {
  const dir = path.join(container, "Shares", "s1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "0.png"), "png");
  writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      version: 1,
      id: "s1",
      createdMs: 1,
      items: [
        { kind: "text", text: "Shared from Safari" },
        { kind: "file", file: "0.png", name: "shot.png", mimeType: "image/png", bytes: 3 },
        { kind: "unreadable", name: "huge.mov", reason: "too_large" },
      ],
    }),
  );
}

class TestClock extends ManualScheduler {
  frame(callback: () => void): void {
    callback();
  }
}

const stores: TestStorage[] = [];
afterAll(() => stores.forEach((store) => store.dispose()));

async function setup(
  options: {
    storageOpens?: Promise<void>;
    sources?: Pick<ShareSources, "container" | "intent">;
  } = {},
) {
  const test = new TestStorage();
  stores.push(test);
  const double = new FacadeDouble();
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => {
      await options.storageOpens;
      return { storage: await test.open(), discarded: null };
    },
    clock: new TestClock(),
    randomBytes: (count) => new Uint8Array(count).fill(7),
  });
  // DataProvider renders while the store opens: so does the sheet.
  const started = data.start();
  if (!options.storageOpens) await started;
  await settle();
  const container = path.join(root, "group");
  if (!options.sources) extensionShare(container);
  const files = nodeFiles();
  const inbox = new ShareInbox(path.join(root, "inbox"), files, {
    container,
    intent: null,
    ...options.sources,
    sha256: async (text) => createHash("sha256").update(text).digest("hex"),
    now: () => 1,
  });
  const queue = new ShareQueue(() => inbox, files, fit);
  const Stack = createNativeStackNavigator();
  await render(
    <AppDataContext.Provider value={data}>
      <ShareQueueContext value={queue}>
        <Providers surface={false}>
          <NavigationContainer>
            <Stack.Navigator>
              <Stack.Screen name="Share" component={ShareSheetScreen} />
              <Stack.Screen name="NewThread">{() => <Text>new thread draft</Text>}</Stack.Screen>
            </Stack.Navigator>
          </NavigationContainer>
        </Providers>
      </ShareQueueContext>
    </AppDataContext.Provider>,
  );
  await act(settle);
  return { data, double, queue, started };
}

describe("the share sheet", () => {
  it("shows the share and the left-out items, with no machine or thread chosen", async () => {
    const { data } = await setup();
    expect(await screen.findByTestId("share.text")).toBeTruthy();
    expect(screen.getByText("Shared from Safari")).toBeTruthy();
    expect(screen.getByTestId("share.image.0")).toBeTruthy();
    expect(screen.getByText("huge.mov")).toBeTruthy();
    expect(screen.getByText("Larger than 32 MiB, so it wasn't copied.")).toBeTruthy();
    // File names aren't speakable labels on their own (Xcode's audit flags them).
    expect(screen.getByTestId("share.image.0").props.accessibilityLabel).toBe(
      "Image: shot.png, 100 by 100 pixels, 8 B, unchanged",
    );
    expect(screen.getByTestId("share.rejected.0").props.accessibilityLabel).toBe(
      "Left out: huge.mov. Larger than 32 MiB, so it wasn't copied.",
    );
    // The user chooses: nothing is picked on their behalf.
    expect(screen.getByTestId("share.to.new")).toBeTruthy();
    expect(screen.getByTestId("share.to.thread")).toBeTruthy();
    expect(screen.queryByTestId("share.machine.mac")).toBeNull();
    await data.stop();
  });

  it("puts the share in a new thread's draft the user picked, removes it from the inbox and sends nothing", async () => {
    const { data, double, queue } = await setup();
    await fireEvent.press(await screen.findByTestId("share.to.new"));
    await fireEvent.press(screen.getByTestId("share.machine.mac"));
    await fireEvent.press(screen.getByTestId("share.project.none"));
    await act(settle);
    expect(await screen.findByTestId("share.done")).toBeTruthy();
    expect(screen.getByText(/Nothing was sent/)).toBeTruthy();
    expect(queue.get().shares).toEqual([]);
    const handle = data.draft(
      "mac",
      targetKey({ kind: "new_thread", machineId: "mac", projectId: null }),
    );
    await act(settle);
    expect(handle.state.peek()?.text).toBe("Shared from Safari");
    expect(handle.state.peek()?.attachments).toHaveLength(1);
    expect(
      double.calls.filter((call) => call.kind === "admit" || call.kind === "dispatch"),
    ).toEqual([]);
    await fireEvent.press(screen.getByTestId("share.openDraft"));
    expect(await screen.findByText("new thread draft")).toBeTruthy();
    await data.stop();
  });

  it("discards a share without writing any draft", async () => {
    const { data, queue } = await setup();
    await fireEvent.press(await screen.findByTestId("share.discard"));
    await act(settle);
    expect(queue.get().shares).toEqual([]);
    expect(await screen.findByTestId("share.empty")).toBeTruthy();
    expect(await data.shareApplied("s1")).toBe(false);
    await data.stop();
  });

  it("waits for protected storage before checking or applying the share", async () => {
    let open!: () => void;
    const storageOpens = new Promise<void>((resolve) => (open = resolve));
    const { data, started } = await setup({ storageOpens });
    // The review shows while the store opens; nothing can be applied yet.
    expect(await screen.findByTestId("share.text")).toBeTruthy();
    expect(screen.getByTestId("share.storageWaiting")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("share.to.new"));
    expect(screen.getByTestId("share.storageWaiting")).toBeTruthy();
    expect(screen.queryByTestId("share.machine.mac")).toBeNull();
    expect(screen.queryByTestId("share.machines.empty")).toBeNull();
    // Once it opens, the lookup runs and the share applies.
    await act(async () => {
      open();
      await started;
    });
    expect(screen.queryByTestId("share.storageWaiting")).toBeNull();
    await fireEvent.press(await screen.findByTestId("share.machine.mac"));
    await fireEvent.press(screen.getByTestId("share.project.none"));
    await act(settle);
    expect(await screen.findByTestId("share.done")).toBeTruthy();
    expect(await data.shareApplied("s1")).toBe(true);
    await data.stop();
  });

  it("says a share couldn't be collected instead of showing an empty inbox", async () => {
    const { data } = await setup({
      sources: {
        container: null,
        intent: {
          payloads: () => {
            throw new Error("The sharing app refused access.");
          },
          clear: () => undefined,
        },
      },
    });
    expect(await screen.findByTestId("share.collectError")).toBeTruthy();
    expect(screen.getByText(/The sharing app refused access\./)).toBeTruthy();
    expect(screen.queryByTestId("share.empty")).toBeNull();
    await data.stop();
  });
});
