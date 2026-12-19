import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  retain: vi.fn(),
  share: vi.fn(),
  exists: vi.fn(),
}));

vi.mock("./composerAttachmentPreviewRetention", () => ({
  retainComposerAttachmentFileForPreview: mocks.retain,
}));
vi.mock("./attachmentDownload", () => ({ shareLocalAttachment: mocks.share }));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(readonly uri: string) {}
    get exists(): boolean {
      return mocks.exists(this.uri);
    }
  },
  Paths: {
    document: {
      uri: "file:///var/mobile/Containers/Data/Application/22222222-2222-4222-8222-222222222222/Documents/",
    },
  },
}));

import { loadLocalAttachmentPreview } from "./localAttachmentPreview";
import { installFolderComposerAttachmentStoreForTests } from "./composerAttachmentStore.test-support";
import { setComposerAttachmentStoreForTests } from "./composerAttachmentStore";

const folderStore = installFolderComposerAttachmentStoreForTests(
  () =>
    "file:///var/mobile/Containers/Data/Application/22222222-2222-4222-8222-222222222222/Documents/",
);

const attachment = {
  type: "file" as const,
  id: "draft-video",
  name: "clip.mov",
  mimeType: "video/quicktime",
  sizeBytes: 12,
  fileUri:
    "file:///var/mobile/Containers/Data/Application/11111111-1111-4111-8111-111111111111/Documents/noli-composer-attachments/33333333-3333-4333-8333-333333333333-clip.mov",
};

beforeEach(() => {
  mocks.retain.mockReset();
  mocks.share.mockReset();
  mocks.exists.mockReset();
  mocks.retain.mockImplementation(() => vi.fn());
  mocks.exists.mockReturnValue(true);
  mocks.share.mockResolvedValue(undefined);
});

describe("loadLocalAttachmentPreview", () => {
  it("resolves the current iOS container and releases its playback lease once", async () => {
    const preview = await loadLocalAttachmentPreview(attachment, new AbortController().signal);
    expect(preview?.uri).toContain("/22222222-2222-4222-8222-222222222222/Documents/");
    expect(mocks.retain).toHaveBeenCalledWith(attachment);
    const release = mocks.retain.mock.results[0]!.value;
    expect(release).not.toHaveBeenCalled();
    preview?.dispose();
    preview?.dispose();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("shows the attachment's working copy, held through purges until the preview closes", async () => {
    const release = vi.fn();
    const working = "file:///cache/noli-cache/noli-composer-attachments/clip.mov";
    setComposerAttachmentStoreForTests({
      ...folderStore,
      acquire: async () => ({ uri: working, release }),
    });
    try {
      const preview = await loadLocalAttachmentPreview(attachment, new AbortController().signal);
      expect(preview?.uri).toBe(working);
      expect(release).not.toHaveBeenCalled();
      preview?.dispose();
      preview?.dispose();
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      setComposerAttachmentStoreForTests(folderStore);
    }
  });
});
