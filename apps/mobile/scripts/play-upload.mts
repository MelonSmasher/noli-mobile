/**
 * Uploads the production App Bundle to Play's internal track as a completed release, through the
 * edits flow; production stays a manual promotion. `--dry-run` reads the bundle and makes no request.
 *   PLAY_ACCESS_TOKEN=<token> node apps/mobile/scripts/play-upload.mts [--dry-run] <bundle.aab>
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { APP_VERSION, storeBuildNumber, VARIANT_CONFIG } from "../app.config.ts";

const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const UPLOAD_API =
  "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications";
export const TRACK = "internal";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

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
  const fetcher: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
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
    // A re-run after a commit whose response was lost, or a newer tag released first.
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
    const expectedSha256 = NodeCrypto.createHash("sha256").update(options.bundle).digest("hex");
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
    // Best effort: an abandoned edit expires on its own, and the original failure is the one to
    // report.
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

const PACKAGE_NAME = VARIANT_CONFIG.production.androidPackage;

const USAGE = `Usage: PLAY_ACCESS_TOKEN=<token> node apps/mobile/scripts/play-upload.mts <bundle.aab>
       node apps/mobile/scripts/play-upload.mts --dry-run <bundle.aab>

Uploads the production bundle (${PACKAGE_NAME}, versionCode ${storeBuildNumber(APP_VERSION)} from
app.config.ts) to Google Play's ${TRACK} testing track as a completed release. --dry-run reads the
bundle and says what it would upload, with no token and no request.`;

export async function main(
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetcher?: Fetch,
): Promise<number> {
  const dryRun = argv[0] === "--dry-run";
  const args = dryRun ? argv.slice(1) : argv;
  const accessToken = env.PLAY_ACCESS_TOKEN ?? "";
  if (args.length !== 1 || args[0]!.startsWith("-") || (!dryRun && accessToken === "")) {
    console.error(USAGE);
    return 2;
  }
  try {
    const bundle = NodeFS.readFileSync(args[0]!);
    const versionCode = storeBuildNumber(APP_VERSION);
    if (dryRun) {
      const sha256 = NodeCrypto.createHash("sha256").update(bundle).digest("hex");
      console.log(
        `Dry run: would upload ${args[0]} (${bundle.length} bytes, SHA-256 ${sha256}) as ${PACKAGE_NAME} versionCode ${versionCode} to the ${TRACK} track.`,
      );
      return 0;
    }
    await uploadToPlay({
      packageName: PACKAGE_NAME,
      bundle,
      versionCode,
      accessToken,
      ...(fetcher === undefined ? {} : { fetch: fetcher }),
      log: (line) => console.log(line),
    });
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

// Run as a script (paths compared through symlinks, such as macOS's /tmp).
if (
  process.argv[1] !== undefined &&
  NodeFS.realpathSync(process.argv[1]) ===
    NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
) {
  process.exitCode = await main(process.argv.slice(2));
}
