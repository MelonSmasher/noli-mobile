import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { APP_VERSION, storeBuildNumber } from "../app.config.ts";
import { main, uploadToPlay } from "./play-upload.mts";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const APP =
  "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/codes.noli.mobile";
const UPLOAD =
  "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/codes.noli.mobile";
const TOKEN = "ya29.test-token";
const BUNDLE = new TextEncoder().encode("not really an app bundle");
const BUNDLE_SHA256 = NodeCrypto.createHash("sha256").update(BUNDLE).digest("hex");
// What main uploads: the current version's store build number.
const CODE = storeBuildNumber(APP_VERSION);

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
          ? NodeCrypto.createHash("sha256")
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
    bundle: BUNDLE,
    versionCode: CODE,
    accessToken: TOKEN,
    fetch: fetcher,
  });

const OPEN: [number, unknown] = [200, { id: "edit-1", expiryTimeSeconds: "1700000000" }];
/** The internal track as Play reports it, with releases of these versionCodes. */
const track = (...codes: number[]): [number, unknown] => [
  200,
  {
    track: "internal",
    releases: codes.map((code) => ({ versionCodes: [String(code)], status: "completed" })),
  },
];
const HAPPY: [number, unknown][] = [
  OPEN,
  track(CODE - 1),
  [200, { versionCode: CODE, sha1: "x", sha256: BUNDLE_SHA256 }],
  [200, { track: "internal", releases: [{ versionCodes: [String(CODE)], status: "completed" }] }],
  [200, { id: "edit-1" }],
];

describe("uploadToPlay", () => {
  it("opens an edit, reads the track, uploads the bundle, releases it and commits", async () => {
    const play = fakePlay(HAPPY);
    await expect(upload(play.fetcher)).resolves.toEqual({
      status: "released",
      editId: "edit-1",
      versionCode: CODE,
    });
    expect(play.calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${APP}/edits`,
      `GET ${APP}/edits/edit-1/tracks/internal`,
      `POST ${UPLOAD}/edits/edit-1/bundles?uploadType=media`,
      `PUT ${APP}/edits/edit-1/tracks/internal`,
      `POST ${APP}/edits/edit-1:commit`,
    ]);
    for (const call of play.calls) {
      expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(play.calls[2]!.headers["content-type"]).toBe("application/octet-stream");
    expect(play.calls[2]!.body).toBe(BUNDLE_SHA256);
    expect(JSON.parse(play.calls[3]!.body!)).toEqual({
      track: "internal",
      releases: [{ versionCodes: [String(CODE)], status: "completed" }],
    });
  });

  it("uploads to a track with no releases yet", async () => {
    const play = fakePlay([OPEN, [200, { track: "internal" }], ...HAPPY.slice(2)]);
    await expect(upload(play.fetcher)).resolves.toMatchObject({ status: "released" });
  });

  it.each([
    ["this versionCode, from a run whose commit response was lost", CODE],
    ["a higher versionCode, from a newer tag that released first", CODE + 1],
  ])("uploads nothing and succeeds when the track already has %s", async (_, onTrack) => {
    const play = fakePlay([OPEN, track(CODE - 1, onTrack), [204, null]]);
    await expect(upload(play.fetcher)).resolves.toEqual({ status: "already-on-track", onTrack });
    expect(play.calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${APP}/edits`,
      `GET ${APP}/edits/edit-1/tracks/internal`,
      `DELETE ${APP}/edits/edit-1`,
    ]);
  });

  it("refuses a track it can't read before uploading", async () => {
    const play = fakePlay([OPEN, [200, { releases: [{ versionCodes: ["x"] }] }], [204, null]]);
    await expect(upload(play.fetcher)).rejects.toThrow(/versionCode that is not a number/);
    expect(play.calls.some((call) => call.url.includes("/bundles"))).toBe(false);
  });

  it("fails with Google's error body and deletes the edit when the upload is refused", async () => {
    const error = { error: { code: 403, message: "The caller does not have permission" } };
    const play = fakePlay([OPEN, track(), [403, error], [204, null]]);
    await expect(upload(play.fetcher)).rejects.toThrow(
      /Uploading the bundle failed: HTTP 403\n.*The caller does not have permission/,
    );
    expect(play.calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${APP}/edits`,
      `GET ${APP}/edits/edit-1/tracks/internal`,
      `POST ${UPLOAD}/edits/edit-1/bundles?uploadType=media`,
      `DELETE ${APP}/edits/edit-1`,
    ]);
  });

  it("refuses a bundle whose versionCode is not the expected one, before changing the track", async () => {
    const play = fakePlay([
      OPEN,
      track(),
      [200, { versionCode: 1, sha256: BUNDLE_SHA256 }],
      [204, null],
    ]);
    await expect(upload(play.fetcher)).rejects.toThrow(new RegExp(`versionCode is 1, not ${CODE}`));
    expect(play.calls.at(-1)!.method).toBe("DELETE");
    expect(play.calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("refuses when Play received different bytes", async () => {
    const play = fakePlay([
      OPEN,
      track(),
      [200, { versionCode: CODE, sha256: "0".repeat(64) }],
      [204, null],
    ]);
    await expect(upload(play.fetcher)).rejects.toThrow(/not the local/);
  });

  it("deletes the edit when the commit fails", async () => {
    const play = fakePlay([
      ...HAPPY.slice(0, 4),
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
    scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "play-upload-"));
  });
  afterEach(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

  it("uploads the production package's bundle with app.config.ts's versionCode", async () => {
    const aab = NodePath.join(scratch, "noli-production-release.aab");
    NodeFS.writeFileSync(aab, BUNDLE);
    const play = fakePlay(HAPPY);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(main([aab], { PLAY_ACCESS_TOKEN: TOKEN }, play.fetcher)).resolves.toBe(0);
    } finally {
      log.mockRestore();
    }
    expect(play.calls[0]!.url).toBe(`${APP}/edits`);
    expect(play.calls[1]!.url).toBe(`${APP}/edits/edit-1/tracks/internal`);
    expect(play.calls[3]!.url).toBe(`${APP}/edits/edit-1/tracks/internal`);
  });

  it("takes no track: production stays a manual promotion in Play Console", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const play = fakePlay([]);
      await expect(
        main(["--track", "production", "x.aab"], { PLAY_ACCESS_TOKEN: TOKEN }, play.fetcher),
      ).resolves.toBe(2);
      expect(play.calls).toHaveLength(0);
    } finally {
      error.mockRestore();
    }
  });

  it("says what it would upload on a dry run, with no token and no request", async () => {
    const aab = NodePath.join(scratch, "noli-production-release-throwaway-key.aab");
    NodeFS.writeFileSync(aab, BUNDLE);
    const play = fakePlay([]);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(main(["--dry-run", aab], {}, play.fetcher)).resolves.toBe(0);
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining(`as codes.noli.mobile versionCode ${CODE} to the internal track`),
      );
      expect(log).toHaveBeenCalledWith(expect.stringContaining(BUNDLE_SHA256));
    } finally {
      log.mockRestore();
    }
    expect(play.calls).toHaveLength(0);
  });

  it("refuses to run without a token", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(main(["x.aab"], {}, fakePlay([]).fetcher)).resolves.toBe(2);
    } finally {
      error.mockRestore();
    }
  });
});
