import { describe, expect, it } from "vite-plus/test";

import {
  forgetSentImagesUnder,
  rememberDraftImage,
  rememberSentImage,
  sentImageHandoff,
} from "./sentImageHandoff";

describe("sent image handoffs", () => {
  it("drops entries a purge of the cache directory left pointing at nothing", () => {
    const preview = {
      uri: "file:///cache/noli-cache/noli-composer-previews/a.jpg",
      aspectRatio: 1,
    };
    const remote = { uri: "https://example.invalid/b.png", aspectRatio: 2 };
    rememberDraftImage("draft-a", preview);
    rememberSentImage("message-1", 0, preview);
    rememberSentImage("message-1", 1, remote);

    forgetSentImagesUnder("file:///cache/noli-cache/");

    expect(sentImageHandoff("message-1", 0, "draft-a")).toBeUndefined();
    expect(sentImageHandoff("message-1", 1)).toEqual(remote);
  });
});
