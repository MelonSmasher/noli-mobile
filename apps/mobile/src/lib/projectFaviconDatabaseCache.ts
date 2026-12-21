import {
  createProjectFaviconCache as createSharedProjectFaviconCache,
  createProjectFaviconImageLoader,
  PROJECT_FAVICON_MAX_DATA_URL_LENGTH,
  PROJECT_FAVICON_THUMBNAIL_SIZE,
  type ProjectFaviconEntry,
} from "@noli/client-runtime/project-favicon-cache";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";

import * as MobileDatabase from "../persistence/mobile-database";

const CACHE_KIND = "project-favicon";
const CACHE_SCHEMA_VERSION = 1;

let database: MobileDatabase.MobileDatabase["Service"] | undefined;

export function attachProjectFaviconDatabase(service: MobileDatabase.MobileDatabase["Service"]) {
  database = service;
}

const runDatabase = <A, E>(
  use: (database: MobileDatabase.MobileDatabase["Service"]) => Effect.Effect<A, E>,
) =>
  database
    ? Effect.runPromise(use(database))
    : Promise.reject(new Error("Project icon storage is not attached."));

type PngThumbnail = (base64: string, maxPixelSize: number) => Promise<string>;

const nativePngThumbnail: PngThumbnail = (base64, maxPixelSize) =>
  (require("../../modules/noli-storage") as typeof import("../../modules/noli-storage"))
    .noliStorage()
    .pngThumbnailAsync(base64, maxPixelSize);

/**
 * Scales the fetched bytes in memory, never through a disk cache (section 9.3 of
 * .noli-port/PORT-PLAN.md), halving the size once if the first PNG is still too large.
 */
export function makeDownscaleProjectFavicon(pngThumbnail: PngThumbnail) {
  return async (
    image: { readonly bytes: Uint8Array<ArrayBuffer> },
    signal: AbortSignal,
  ): Promise<string> => {
    const source = Base64.encode(image.bytes);
    for (const size of [PROJECT_FAVICON_THUMBNAIL_SIZE, PROJECT_FAVICON_THUMBNAIL_SIZE / 2]) {
      signal.throwIfAborted();
      const dataUrl = `data:image/png;base64,${await pngThumbnail(source, size)}`;
      if (dataUrl.length <= PROJECT_FAVICON_MAX_DATA_URL_LENGTH) return dataUrl;
    }
    throw new Error("Project icon thumbnail exceeds the cache limit.");
  };
}

export const downscaleProjectFavicon = makeDownscaleProjectFavicon(nativePngThumbnail);

export const projectFaviconDatabaseCache = createSharedProjectFaviconCache({
  storage: {
    list: () =>
      runDatabase((database) =>
        database.listCache(CACHE_KIND).pipe(
          Effect.map((payloads) =>
            payloads.flatMap((payload): Array<unknown> => {
              try {
                return [JSON.parse(payload)];
              } catch {
                return [];
              }
            }),
          ),
        ),
      ),
    put: (key, entry: ProjectFaviconEntry) =>
      runDatabase((database) =>
        database.saveCache(
          entry.environmentId,
          CACHE_KIND,
          key,
          CACHE_SCHEMA_VERSION,
          JSON.stringify(entry),
        ),
      ),
    remove: (key, entry) =>
      runDatabase((database) => database.removeCache(entry.environmentId, CACHE_KIND, key)),
  },
  load: createProjectFaviconImageLoader({ downscale: downscaleProjectFavicon }),
});
