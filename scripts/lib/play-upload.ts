import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { APP_VERSION, storeBuildNumber, VARIANTS } from "../../app.config";
import type { Fetch } from "./contracts-provenance";
import type { Env } from "./process";

/**
 * Uploads a signed Android App Bundle to Google Play's internal testing
 * track through the Play Developer API's edits flow: open an edit, read the
 * track, upload the bundle, put its versionCode on the track as a completed
 * release, commit. Nothing is visible on Play until the commit; a failure
 * after the edit opens deletes the edit, so a re-run starts clean.
 *
 * Only the internal track: promotion to production stays a manual step in
 * Play Console (README: Store releases), and the service account has no
 * production release permission.
 *
 * When the track already has this versionCode (a re-run after a commit whose
 * response was lost) or a higher one (a newer tag released first), there is
 * nothing to upload and the edit is discarded unchanged.
 *
 * https://developers.google.com/android-publisher/edits
 */
const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const UPLOAD_API =
  "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications";
export const TRACK = "internal";

export interface PlayUploadOptions {
  readonly packageName: string;
  readonly bundle: Uint8Array<ArrayBuffer>;
  /** The versionCode the bundle must carry; Play reports the one it read. */
  readonly versionCode: number;
  /** An OAuth access token with the androidpublisher scope. */
  readonly accessToken: string;
  readonly fetch?: Fetch;
  readonly log?: (line: string) => void;
}

export type PlayUploadResult =
  | { readonly status: "released"; readonly editId: string; readonly versionCode: number }
  /** The track already had `onTrack`, this versionCode or a higher one. */
  | { readonly status: "already-on-track"; readonly onTrack: number };

function field(body: unknown, name: string): unknown {
  return typeof body === "object" && body !== null ? Reflect.get(body, name) : undefined;
}

export async function uploadToPlay(options: PlayUploadOptions): Promise<PlayUploadResult> {
  const fetcher = options.fetch ?? fetch;
  const log = options.log ?? (() => undefined);
  const app = `${API}/${encodeURIComponent(options.packageName)}`;
  const auth = { Authorization: `Bearer ${options.accessToken}` };

  /** One API call; a non-2xx status throws with Google's error body. */
  async function call(what: string, url: string, init: RequestInit): Promise<unknown> {
    const response = await fetcher(url, { ...init, headers: { ...auth, ...init.headers } });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${what} failed: HTTP ${response.status}\n${text}`);
    }
    return text === "" ? null : (JSON.parse(text) as unknown);
  }

  const edit = await call("Opening an edit", `${app}/edits`, { method: "POST" });
  const editId = field(edit, "id");
  if (typeof editId !== "string" || editId === "") {
    throw new Error(`Opening an edit returned no edit id: ${JSON.stringify(edit)}`);
  }
  log(`Opened edit ${editId} for ${options.packageName}.`);
  const editUrl = `${app}/edits/${encodeURIComponent(editId)}`;
  try {
    const track = await call(`Reading the ${TRACK} track`, `${editUrl}/tracks/${TRACK}`, {
      method: "GET",
    });
    const onTrack = Math.max(
      0,
      ...trackVersionCodes(track).filter((code) => code >= options.versionCode),
    );
    if (onTrack > 0) {
      log(
        `The ${TRACK} track already has versionCode ${onTrack}; nothing to upload for ${options.versionCode}.`,
      );
      await fetcher(editUrl, { method: "DELETE", headers: auth }).catch(() => undefined);
      return { status: "already-on-track", onTrack };
    }
    const uploaded = await call(
      "Uploading the bundle",
      `${UPLOAD_API}/${encodeURIComponent(options.packageName)}/edits/${encodeURIComponent(editId)}/bundles?uploadType=media`,
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: new Blob([options.bundle]),
      },
    );
    const versionCode = field(uploaded, "versionCode");
    const sha256 = field(uploaded, "sha256");
    const expectedSha256 = createHash("sha256").update(options.bundle).digest("hex");
    if (sha256 !== expectedSha256) {
      throw new Error(
        `Play received a bundle with SHA-256 ${String(sha256)}, not the local ${expectedSha256}.`,
      );
    }
    if (versionCode !== options.versionCode) {
      throw new Error(
        `The bundle's versionCode is ${String(versionCode)}, not ${options.versionCode}.`,
      );
    }
    log(`Uploaded versionCode ${versionCode} (SHA-256 ${sha256}).`);
    await call(`Releasing to the ${TRACK} track`, `${editUrl}/tracks/${TRACK}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        track: TRACK,
        releases: [{ versionCodes: [String(versionCode)], status: "completed" }],
      }),
    });
    await call("Committing the edit", `${editUrl}:commit`, { method: "POST" });
    log(`Committed: versionCode ${versionCode} is on the ${TRACK} track.`);
    return { status: "released", editId, versionCode };
  } catch (error) {
    // Best effort: an abandoned edit expires on its own, and the original
    // failure is the one to report.
    await fetcher(editUrl, { method: "DELETE", headers: auth }).catch(() => undefined);
    throw error;
  }
}

/** Every versionCode in any release on a track (Play sends them as strings). */
function trackVersionCodes(track: unknown): number[] {
  const releases = field(track, "releases");
  if (releases === undefined) return [];
  if (!Array.isArray(releases)) {
    throw new Error(`Play returned a track without a release list: ${JSON.stringify(track)}`);
  }
  return releases.flatMap((release: unknown) => {
    const codes = field(release, "versionCodes") ?? [];
    if (!Array.isArray(codes)) {
      throw new Error(`Play returned a release without versionCodes: ${JSON.stringify(release)}`);
    }
    return codes.map((code: unknown) => {
      const value = Number(code);
      if (!Number.isSafeInteger(value)) {
        throw new Error(
          `Play returned a versionCode that is not a number: ${JSON.stringify(code)}`,
        );
      }
      return value;
    });
  });
}

const USAGE = `Usage: PLAY_ACCESS_TOKEN=<token> bun scripts/play-upload.ts <bundle.aab>

Uploads the production bundle (${VARIANTS.production.applicationId}, versionCode
${storeBuildNumber(APP_VERSION)} from app.config.ts) to Google Play's ${TRACK} testing track as a
completed release.`;

export async function main(
  argv: readonly string[],
  env: Env = process.env,
  fetcher: Fetch = fetch,
): Promise<number> {
  const accessToken = env.PLAY_ACCESS_TOKEN ?? "";
  if (argv.length !== 1 || argv[0]!.startsWith("-") || accessToken === "") {
    console.error(USAGE);
    return 2;
  }
  try {
    await uploadToPlay({
      packageName: VARIANTS.production.applicationId,
      bundle: readFileSync(argv[0]!),
      versionCode: storeBuildNumber(APP_VERSION),
      accessToken,
      fetch: fetcher,
      log: (line) => console.log(line),
    });
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
