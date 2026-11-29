import { parseContextReferences } from "@melonsmasher/noli-presentation/composer";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { StatusSnapshot } from "../../../modules/noli-runtime";
import { createFacadeClient } from "../../../modules/noli-runtime/src/client";
import { AppData } from "../../data";
import { FacadeDouble } from "../../data/testing/facade-double";
import { ManualScheduler, settle, TestStorage } from "../../storage/testing/harness";
import { planImageFit, type FitPlan } from "../composer/attachments/fit";
import { applyShare, targetKey, type ShareTarget } from "./apply";
import type { InboxShare } from "./inbox";
import type { ShareEntry } from "./manifest";
import { mergeShare, planImages, prepareShare, type FitImage } from "./prepare";
import { nodeFiles } from "./testing/node-files";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "share-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Pixel sizes the fake decoder reports, by file. */
const SIZES: Record<string, { width: number; height: number }> = {
  "0.heic": { width: 4032, height: 3024 },
  "1.png": { width: 3000, height: 1500 },
  "2.jpg": { width: 1200, height: 900 },
  "3.gif": { width: 200, height: 200 },
  "4.jpg": { width: 800, height: 600 },
  "5.jpg": { width: 800, height: 600 },
};

/**
 * The composer's image planner with a fake renderer: an encode plan yields
 * bytes of its target size and format, an unchanged image keeps its bytes.
 */
const plans: Record<string, FitPlan> = {};
const fit: FitImage = async (image) => {
  const file = path.basename(image.uri);
  const size = SIZES[file] ?? { width: 100, height: 100 };
  const plan = planImageFit({ mimeType: image.mimeType ?? "", ...size });
  plans[file] = plan;
  if (plan.kind === "unchanged") {
    return {
      name: image.name,
      mimeType: image.mimeType!,
      bytes: new Uint8Array(10),
      ...size,
      changed: false,
    };
  }
  const target = plan.size ?? {
    width: Math.round(size.width * (2000 / Math.max(size.width, size.height))),
    height: Math.round(size.height * (2000 / Math.max(size.width, size.height))),
  };
  return {
    name: image.mimeType === "image/heic" ? image.name.replace(/\.heic$/i, ".jpg") : image.name,
    mimeType: plan.format === "png" ? "image/png" : "image/jpeg",
    bytes: new Uint8Array(20),
    ...target,
    changed: true,
  };
};

function share(items: ShareEntry[], files: Record<string, string | Buffer> = {}): InboxShare {
  const directory = path.join(root, "s1");
  mkdirSync(directory, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(directory, name), body);
  return { manifest: { version: 1, id: "s1", createdMs: 1, items }, directory };
}

const photo = (file: string, name: string, mimeType: string): ShareEntry => ({
  kind: "file",
  file,
  name,
  mimeType,
  bytes: 10,
});

/** A full share: text, a link, six photos (one HEIC, one 3000 px PNG) and a 200 KiB file. */
function issueShare() {
  return share(
    [
      { kind: "text", text: "Why does this crash?" },
      { kind: "url", url: "https://example.com/crash" },
      photo("0.heic", "IMG_0001.HEIC", "image/heic"),
      photo("1.png", "big.png", "image/png"),
      photo("2.jpg", "a.jpg", "image/jpeg"),
      photo("3.gif", "b.gif", "image/gif"),
      photo("4.jpg", "c.jpg", "image/jpeg"),
      photo("5.jpg", "d.jpg", "image/jpeg"),
      {
        kind: "file",
        file: "6.txt",
        name: "server.log",
        mimeType: "text/plain",
        bytes: 200 * 1024,
      },
      { kind: "file", file: "7.txt", name: "notes.txt", mimeType: "text/plain", bytes: 5 },
      { kind: "unreadable", name: "movie.mov", reason: "too_large" },
    ],
    { "6.txt": "x".repeat(200 * 1024), "7.txt": "hello" },
  );
}

describe("preparing a share", () => {
  it("fits images by the composer's rules, keeps 4, and lists everything left out with why", async () => {
    const prepared = await prepareShare(issueShare(), nodeFiles(), fit);
    expect(prepared.text).toBe("Why does this crash?\n\nhttps://example.com/crash");
    expect(
      prepared.images.map((image) => [image.name, image.mimeType, image.width, image.height]),
    ).toEqual([
      ["IMG_0001.jpg", "image/jpeg", 2000, 1500],
      ["big.png", "image/png", 2000, 1000],
      ["a.jpg", "image/jpeg", 1200, 900],
      ["b.gif", "image/gif", 200, 200],
    ]);
    expect(plans["0.heic"]).toMatchObject({ kind: "encode", format: "jpeg", quality: 0.85 });
    expect(plans["1.png"]).toMatchObject({
      kind: "encode",
      format: "png",
      size: { width: 2000, height: 1000 },
    });
    expect(plans["2.jpg"]).toEqual({ kind: "unchanged" });
    expect(prepared.references.map((reference) => reference.label)).toEqual(["notes.txt"]);
    expect(prepared.rejected).toEqual([
      { name: "c.jpg", reason: "A message holds at most 4 images; this one was left out." },
      { name: "d.jpg", reason: "A message holds at most 4 images; this one was left out." },
      {
        name: "server.log",
        reason:
          "server.log: text files must be 120 KiB or smaller; binary files must be 90 KiB or smaller.",
      },
      { name: "movie.mov", reason: "Larger than 32 MiB, so it wasn't copied." },
    ]);
  });

  it("refuses image types Noli doesn't accept, by name", async () => {
    const prepared = await prepareShare(
      share([photo("0.tiff", "scan.tiff", "image/tiff")], { "0.tiff": "tiff" }),
      nodeFiles(),
      fit,
    );
    expect(prepared.images).toEqual([]);
    expect(prepared.rejected).toEqual([
      { name: "scan.tiff", reason: "scan.tiff: use PNG, JPEG, WebP or GIF images." },
    ]);
  });

  it("leaves only the room a draft has for images", async () => {
    const prepared = await prepareShare(issueShare(), nodeFiles(), fit);
    const plan = planImages(prepared, 3);
    expect(plan.images.map((image) => image.name)).toEqual(["IMG_0001.jpg"]);
    expect(plan.rejected.map((rejection) => rejection.reason)).toEqual([
      "The draft already has 3 of 4 images; this one was left out.",
      "The draft already has 3 of 4 images; this one was left out.",
      "The draft already has 3 of 4 images; this one was left out.",
    ]);
  });

  it("puts shared prose after the draft's prose and its files after the draft's chips", async () => {
    const prepared = await prepareShare(issueShare(), nodeFiles(), fit);
    const merged = mergeShare({ text: "Earlier note", attachments: [7] }, prepared, [8, 9], () => {
      throw new Error("nothing should be refused");
    });
    expect(merged.attachments).toEqual([7, 8, 9]);
    expect(
      merged.text.startsWith("Earlier note\n\nWhy does this crash?\n\nhttps://example.com/crash "),
    ).toBe(true);
    expect(parseContextReferences(merged.text).map((item) => item.reference.label)).toEqual([
      "notes.txt",
    ]);
  });
});

// ---- applying to a draft -----------------------------------------------------

class TestClock extends ManualScheduler {
  frame(callback: () => void): void {
    callback();
  }
}

const stores: TestStorage[] = [];
afterAll(() => stores.forEach((store) => store.dispose()));

async function startData() {
  const test = new TestStorage();
  stores.push(test);
  const double = new FacadeDouble();
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await test.open(), discarded: null }),
    clock: new TestClock(),
    randomBytes: (count) => new Uint8Array(count).fill(7),
  });
  await data.start();
  await settle();
  return { data, double };
}

const NEW: ShareTarget = { kind: "new_thread", machineId: "mac", projectId: "noli" };

describe("applying a share", () => {
  it("writes an editable draft with 4 images and the file chip, and sends nothing", async () => {
    const { data, double } = await startData();
    const prepared = await prepareShare(issueShare(), nodeFiles(), fit);
    const result = await applyShare(data, NEW, prepared);
    expect(result).toEqual({ applied: true, images: 4, files: 1, text: true, rejected: [] });
    const handle = data.draft("mac", targetKey(NEW));
    await settle();
    const draft = handle.state.peek();
    expect(draft?.attachments).toHaveLength(4);
    expect(draft?.text).toContain("Why does this crash?");
    expect(
      double.calls.filter((call) => call.kind === "admit" || call.kind === "dispatch"),
    ).toEqual([]);
    await data.stop();
  });

  it("never adds the same share twice (its inbox copy outlived a crash)", async () => {
    const { data } = await startData();
    const prepared = await prepareShare(issueShare(), nodeFiles(), fit);
    await applyShare(data, NEW, prepared);
    const again = await applyShare(data, NEW, prepared);
    expect(again.applied).toBe(false);
    expect(await data.shareApplied("s1")).toBe(true);
    const handle = data.draft("mac", targetKey(NEW));
    await settle();
    expect(handle.state.peek()?.attachments).toHaveLength(4);
    expect(handle.state.peek()?.text.match(/Why does this crash\?/g)).toHaveLength(1);
    await data.stop();
  });

  it("adds after typing already in the draft, filling only its free image slots", async () => {
    const { data } = await startData();
    const target: ShareTarget = {
      kind: "thread",
      machineId: "mac",
      threadId: "t1",
      bindingId: "b1",
    };
    const handle = data.draft("mac", targetKey(target));
    await settle();
    handle.setText("Typed before the share");
    for (const name of ["x.png", "y.png", "z.png"]) {
      await handle.addAttachment({ name, mimeType: "image/png", bytes: new Uint8Array(4) });
    }
    const prepared = await prepareShare(issueShare(), nodeFiles(), fit);
    const result = await applyShare(data, target, prepared);
    expect(result.images).toBe(1);
    expect(result.rejected).toHaveLength(3);
    await settle();
    expect(
      handle.state.peek()?.text.startsWith("Typed before the share\n\nWhy does this crash?"),
    ).toBe(true);
    expect(handle.state.peek()?.attachments).toHaveLength(4);
    await data.stop();
  });
});
