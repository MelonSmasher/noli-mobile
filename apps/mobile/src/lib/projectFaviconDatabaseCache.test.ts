import { describe, expect, it, vi } from "vite-plus/test";
import { PROJECT_FAVICON_MAX_DATA_URL_LENGTH } from "@noli/client-runtime/project-favicon-cache";

import { makeDownscaleProjectFavicon } from "./projectFaviconDatabaseCache";

const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

describe("mobile project icon thumbnails", () => {
  it("scales the fetched bytes in memory and returns a PNG data URL", async () => {
    const thumbnail = vi.fn(async () => "iVBORw0KGgoAAAAA");
    const downscale = makeDownscaleProjectFavicon(thumbnail);
    await expect(downscale({ bytes }, new AbortController().signal)).resolves.toBe(
      "data:image/png;base64,iVBORw0KGgoAAAAA",
    );
    expect(thumbnail).toHaveBeenCalledExactlyOnceWith("iVBORw==", 96);
  });

  it("halves the size once when the first thumbnail is too large", async () => {
    const thumbnail = vi
      .fn<(base64: string, size: number) => Promise<string>>()
      .mockResolvedValueOnce("a".repeat(PROJECT_FAVICON_MAX_DATA_URL_LENGTH))
      .mockResolvedValueOnce("small");
    const downscale = makeDownscaleProjectFavicon(thumbnail);
    await expect(downscale({ bytes }, new AbortController().signal)).resolves.toBe(
      "data:image/png;base64,small",
    );
    expect(thumbnail.mock.calls.map(([, size]) => size)).toEqual([96, 48]);
  });

  it("gives up when even the smaller thumbnail is too large", async () => {
    const downscale = makeDownscaleProjectFavicon(async () =>
      "a".repeat(PROJECT_FAVICON_MAX_DATA_URL_LENGTH),
    );
    await expect(downscale({ bytes }, new AbortController().signal)).rejects.toThrow(
      "exceeds the cache limit",
    );
  });
});
