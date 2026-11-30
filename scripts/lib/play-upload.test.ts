/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Fetch } from "./contracts-provenance";
import { main, uploadToPlay } from "./play-upload";

const APP =
  "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/codes.noli.mobile";
const UPLOAD =
  "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/codes.noli.mobile";
const TOKEN = "ya29.test-token";
const BUNDLE = new TextEncoder().encode("not really an app bundle");
const BUNDLE_SHA256 = createHash("sha256").update(BUNDLE).digest("hex");

interface Call {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string | null;
}

/**
 * A fake Play Developer API: answers each request with the next scripted
 * response and records the requests.
 */
function fakePlay(responses: readonly [number, unknown][]) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetcher: Fetch = async (url, init) => {
    const body = init.body;
    calls.push({
      method: init.method ?? "GET",
      url,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body:
        body instanceof Blob
          ? createHash("sha256")
              .update(new Uint8Array(await body.arrayBuffer()))
              .digest("hex")
          : typeof body === "string"
            ? body
            : null,
    });
    const [status, json] = queue.shift() ?? [500, { error: "unexpected request" }];
    return new Response(json === null ? "" : JSON.stringify(json), { status });
  };
  return { calls, fetcher };
}

const upload = (fetcher: Fetch) =>
  uploadToPlay({
    packageName: "codes.noli.mobile",
    track: "internal",
    bundle: BUNDLE,
    versionCode: 100,
    accessToken: TOKEN,
    fetch: fetcher,
  });

const HAPPY: [number, unknown][] = [
  [200, { id: "edit-1", expiryTimeSeconds: "1700000000" }],
  [200, { versionCode: 100, sha1: "x", sha256: BUNDLE_SHA256 }],
  [200, { track: "internal", releases: [{ versionCodes: ["100"], status: "completed" }] }],
  [200, { id: "edit-1" }],
];

describe("uploadToPlay", () => {
  it("opens an edit, uploads the bundle, releases it to the track and commits", async () => {
    const play = fakePlay(HAPPY);
    await expect(upload(play.fetcher)).resolves.toEqual({ editId: "edit-1", versionCode: 100 });
    expect(play.calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${APP}/edits`,
      `POST ${UPLOAD}/edits/edit-1/bundles?uploadType=media`,
      `PUT ${APP}/edits/edit-1/tracks/internal`,
      `POST ${APP}/edits/edit-1:commit`,
    ]);
    for (const call of play.calls) {
      expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(play.calls[1]!.headers["content-type"]).toBe("application/octet-stream");
    expect(play.calls[1]!.body).toBe(BUNDLE_SHA256);
    expect(JSON.parse(play.calls[2]!.body!)).toEqual({
      track: "internal",
      releases: [{ versionCodes: ["100"], status: "completed" }],
    });
  });

  it("fails with Google's error body and deletes the edit when the upload is refused", async () => {
    const error = { error: { code: 403, message: "The caller does not have permission" } };
    const play = fakePlay([HAPPY[0]!, [403, error], [204, null]]);
    await expect(upload(play.fetcher)).rejects.toThrow(
      /Uploading the bundle failed: HTTP 403\n.*The caller does not have permission/,
    );
    expect(play.calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${APP}/edits`,
      `POST ${UPLOAD}/edits/edit-1/bundles?uploadType=media`,
      `DELETE ${APP}/edits/edit-1`,
    ]);
  });

  it("refuses a bundle whose versionCode is not the expected one, before touching the track", async () => {
    const play = fakePlay([
      HAPPY[0]!,
      [200, { versionCode: 1, sha256: BUNDLE_SHA256 }],
      [204, null],
    ]);
    await expect(upload(play.fetcher)).rejects.toThrow(/versionCode is 1, not 100/);
    expect(play.calls.at(-1)!.method).toBe("DELETE");
    expect(play.calls.some((call) => call.url.includes("/tracks/"))).toBe(false);
  });

  it("refuses when Play received different bytes", async () => {
    const play = fakePlay([
      HAPPY[0]!,
      [200, { versionCode: 100, sha256: "0".repeat(64) }],
      [204, null],
    ]);
    await expect(upload(play.fetcher)).rejects.toThrow(/not the local/);
  });

  it("deletes the edit when the commit fails", async () => {
    const play = fakePlay([
      ...HAPPY.slice(0, 3),
      [400, { error: { message: "bad" } }],
      [204, null],
    ]);
    await expect(upload(play.fetcher)).rejects.toThrow(/Committing the edit failed: HTTP 400/);
    expect(play.calls.at(-1)).toMatchObject({ method: "DELETE", url: `${APP}/edits/edit-1` });
  });

  it("fails when opening the edit fails, with nothing to delete", async () => {
    const play = fakePlay([[401, { error: { message: "Request had invalid authentication" } }]]);
    await expect(upload(play.fetcher)).rejects.toThrow(/Opening an edit failed: HTTP 401/);
    expect(play.calls).toHaveLength(1);
  });
});

describe("main", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "play-upload-"));
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  it("uploads the production package's bundle with app.config.ts's versionCode", async () => {
    const aab = path.join(scratch, "noli-production-release.aab");
    writeFileSync(aab, BUNDLE);
    const play = fakePlay(HAPPY);
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(main([aab], { PLAY_ACCESS_TOKEN: TOKEN }, play.fetcher)).resolves.toBe(0);
    } finally {
      log.mockRestore();
    }
    expect(play.calls[0]!.url).toBe(`${APP}/edits`);
    expect(play.calls[2]!.url).toBe(`${APP}/edits/edit-1/tracks/internal`);
  });

  it("refuses to run without a token", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(main(["x.aab"], {}, fakePlay([]).fetcher)).resolves.toBe(2);
    } finally {
      error.mockRestore();
    }
  });
});
