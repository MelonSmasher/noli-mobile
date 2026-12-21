import { describe, expect, it, vi } from "vite-plus/test";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@noli/contracts";
import type { ResolvedSharePayload, SharePayload } from "expo-sharing";

import {
  buildIncomingShareDraft,
  hasIncomingShareContent,
  isOwnedShareFileUri,
  isShareFileUriUnderOwnedRoots,
  selectIncomingShareAttachments,
  selectIncomingShareAttachmentsForServer,
} from "./incoming-share-model";

const nativeImage = vi.hoisted(() => ({
  resize: vi.fn(),
  source: vi.fn(),
  save: vi.fn(),
  renderError: null as Error | null,
  saveError: null as Error | null,
}));

vi.mock("expo-image-manipulator", () => ({
  SaveFormat: { PNG: "png", JPEG: "jpeg" },
  ImageManipulator: {
    manipulate: (source: string | { width: number; height: number }) => {
      if (typeof source === "string") nativeImage.source(source);
      let size = typeof source === "string" ? { width: 3000, height: 1500 } : source;
      const context = {
        resize: (next: { width: number; height: number }) => {
          nativeImage.resize(next);
          size = next;
          return context;
        },
        renderAsync: async () => {
          if (nativeImage.renderError !== null) throw nativeImage.renderError;
          return {
            ...size,
            release: () => {},
            saveAsync: async (options: unknown) => {
              nativeImage.save(options);
              if (nativeImage.saveError !== null) throw nativeImage.saveError;
              return { uri: "file:///cache/resized.png", base64: "YWJj" };
            },
          };
        },
      };
      return context;
    },
  },
}));

describe("incoming native shares", () => {
  it("converts shared text, URLs, and images into a durable composer draft", async () => {
    const image: SharePayload = {
      shareType: "image",
      value: "file:///shared/Screenshot.png",
      mimeType: "image/png",
    };
    const payloads: SharePayload[] = [
      { shareType: "text", value: "Please explain this error" },
      { shareType: "url", value: "https://example.com/issue/1" },
      { shareType: "text", value: "Please explain this error" },
      image,
    ];
    const resolvedImage: ResolvedSharePayload = {
      ...image,
      contentUri: image.value,
      contentType: "image",
      contentMimeType: "image/png",
      contentSize: 3,
      originalName: "Screenshot.png",
    };
    const removeOwnedFile = vi.fn(() => Promise.resolve());
    const readBase64 = vi.fn(async () => "YWJj");
    const persistedUri = "file:///documents/noli-composer-attachments/Screenshot.png";
    const persistFile = vi.fn(async () => persistedUri);

    const result = await buildIncomingShareDraft({
      id: "share-1",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads,
      resolvedPayloads: [resolvedImage],
      fileReader: {
        readBase64,
        persistFile,
        readSize: async (uri) => (uri === persistedUri ? 3 : null),
        removeOwnedFile,
      },
    });

    expect(result).toEqual({
      schemaVersion: 1,
      id: "share-1",
      createdAt: "2026-07-15T10:00:00.000Z",
      text: "Please explain this error\n\nhttps://example.com/issue/1",
      attachments: [
        {
          id: "share-1-image-3",
          type: "image",
          name: "Screenshot.png",
          mimeType: "image/png",
          sizeBytes: 3,
          fileUri: persistedUri,
          previewUri: persistedUri,
        },
      ],
      warnings: [],
    });
    expect(removeOwnedFile).toHaveBeenCalledWith(image.value);
    expect(removeOwnedFile).not.toHaveBeenCalledWith(persistedUri);
    expect(hasIncomingShareContent(result)).toBe(true);
  });

  it("persists the resized PNG for a shared image over 2000px", async () => {
    const header = Buffer.alloc(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    header.set([0x49, 0x48, 0x44, 0x52], 12);
    header.writeUInt32BE(3000, 16);
    header.writeUInt32BE(1500, 20);
    const persistedUri = "file:///documents/noli-composer-attachments/screenshot.png";
    const persistFile = vi.fn(async () => persistedUri);
    const removeOwnedFile = vi.fn(async (_uri: string) => undefined);

    const draft = await buildIncomingShareDraft({
      id: "share-resize",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads: [
        { shareType: "image", value: "content://shared/screenshot", mimeType: "image/png" },
      ],
      resolvedPayloads: [],
      fileReader: {
        readBase64: async () => header.toString("base64"),
        persistFile,
        readSize: async () => 3,
        removeOwnedFile,
      },
    });

    expect(nativeImage.resize).toHaveBeenCalledWith({ width: 2000, height: 1000 });
    expect(persistFile).toHaveBeenCalledWith("file:///cache/resized.png", "screenshot");
    expect(draft.attachments).toEqual([
      {
        id: "share-resize-image-0",
        type: "image",
        name: "screenshot",
        mimeType: "image/png",
        sizeBytes: 3,
        fileUri: persistedUri,
        previewUri: persistedUri,
      },
    ]);
    expect(draft.warnings).toEqual([]);
    expect(removeOwnedFile).not.toHaveBeenCalledWith(persistedUri);
  });

  it("renders a shared HEIC photo as a JPEG, as the photo picker does", async () => {
    const photo: SharePayload = {
      shareType: "image",
      value: "file:///group/Shares-v2/1b2c/0.heic",
      mimeType: "image/heic",
      originalName: "IMG_0001.HEIC",
    } as SharePayload;
    const persistedUri = "file:///documents/noli-composer-attachments/IMG_0001.jpg";
    const persistFile = vi.fn(async () => persistedUri);
    const removeTemporaryFile = vi.fn(async (_uri: string) => undefined);
    nativeImage.source.mockClear();
    nativeImage.save.mockClear();

    const draft = await buildIncomingShareDraft({
      id: "share-heic",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads: [photo],
      // Its original is over the image limit; the rendered JPEG is what has to fit.
      resolvedPayloads: [
        {
          ...photo,
          contentUri: photo.value,
          contentType: "image",
          contentMimeType: "image/heic",
          contentSize: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1,
          originalName: "IMG_0001.HEIC",
        },
      ],
      fileReader: {
        readBase64: async () => "AAAA",
        persistFile,
        readSize: async () => 3,
        removeOwnedFile: async () => undefined,
        removeTemporaryFile,
      },
    });

    expect(nativeImage.source).toHaveBeenCalledWith("data:image/heic;base64,AAAA");
    expect(nativeImage.save).toHaveBeenCalledWith(expect.objectContaining({ format: "jpeg" }));
    expect(persistFile).toHaveBeenCalledWith("file:///cache/resized.png", "IMG_0001.jpg");
    expect(draft.attachments).toEqual([
      {
        id: "share-heic-image-0",
        type: "image",
        name: "IMG_0001.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 3,
        fileUri: persistedUri,
        previewUri: persistedUri,
      },
    ]);
    expect(draft.warnings).toEqual([]);
    expect(removeTemporaryFile).toHaveBeenCalledWith("file:///cache/resized.png");
  });

  it("refuses to convert a shared image past 32 MB before reading it, and names a bare JPEG", async () => {
    const raw: SharePayload = {
      shareType: "image",
      value: "content://camera/raw-1",
      mimeType: "image/x-adobe-dng",
    };
    const photo: SharePayload = {
      shareType: "image",
      value: "content://camera/photo-2",
      mimeType: "image/heif",
    };
    const readBase64 = vi.fn(async () => "AAAA");
    const draft = await buildIncomingShareDraft({
      id: "share-raw",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads: [raw, photo],
      resolvedPayloads: [
        {
          ...raw,
          contentUri: raw.value,
          contentType: "image",
          contentMimeType: "image/x-adobe-dng",
          contentSize: 80 * 1024 * 1024,
          originalName: "RAW_0001.dng",
        },
        {
          ...photo,
          contentUri: photo.value,
          contentType: "image",
          contentMimeType: "image/heif",
          contentSize: 3 * 1024 * 1024,
          originalName: "IMG_0002",
        },
      ],
      fileReader: {
        readBase64,
        persistFile: async (uri) => uri,
        readSize: async () => 3,
        removeOwnedFile: () => {},
      },
    });
    expect(readBase64).toHaveBeenCalledTimes(1);
    expect(draft.warnings).toEqual(["'RAW_0001.dng' exceeds the 32 MB attachment limit."]);
    expect(draft.attachments.map((attachment) => attachment.name)).toEqual(["IMG_0002.jpg"]);
  });

  it("measures a shared image to convert when the share reports no size", async () => {
    const readBase64 = vi.fn(async () => "AAAA");
    const draft = await buildIncomingShareDraft({
      id: "share-raw-unsized",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads: [
        {
          shareType: "image",
          value: "content://camera/raw-3",
          mimeType: "image/x-adobe-dng",
          originalName: "RAW_0003.dng",
        } as SharePayload,
      ],
      resolvedPayloads: [],
      fileReader: {
        readBase64,
        readSize: async () => 80 * 1024 * 1024,
        persistFile: async (uri) => uri,
        removeOwnedFile: () => {},
      },
    });
    expect(readBase64).not.toHaveBeenCalled();
    expect(draft.warnings).toEqual(["'RAW_0003.dng' exceeds the 32 MB attachment limit."]);
  });

  it("says a decodable image that failed to render could not be converted", async () => {
    nativeImage.renderError = new Error("Could not decode the image");
    const persistFile = vi.fn(async () => "file:///documents/unused");
    try {
      const draft = await buildIncomingShareDraft({
        id: "share-heic",
        createdAt: "2026-07-15T10:00:00.000Z",
        payloads: [
          {
            shareType: "image",
            value: "file:///shared/IMG_0001.HEIC",
            mimeType: "image/HEIC; charset=binary",
            originalName: "IMG_0001.HEIC",
          } as SharePayload,
        ],
        resolvedPayloads: [],
        fileReader: { readBase64: async () => "AAAA", persistFile, removeOwnedFile: () => {} },
      });
      expect(draft.attachments).toEqual([]);
      expect(draft.warnings).toEqual(["'IMG_0001.HEIC' could not be converted to JPEG."]);
      expect(persistFile).not.toHaveBeenCalled();
    } finally {
      nativeImage.renderError = null;
    }
  });

  it("names a shared image that cannot be rendered as a JPEG as unsupported", async () => {
    nativeImage.renderError = new Error("Could not decode the image");
    const persistFile = vi.fn(async () => "file:///documents/unused");
    try {
      const draft = await buildIncomingShareDraft({
        id: "share-svg",
        createdAt: "2026-07-15T10:00:00.000Z",
        payloads: [
          {
            shareType: "image",
            value: "file:///shared/drawing.svg",
            mimeType: "image/svg+xml",
            originalName: "drawing.svg",
          } as SharePayload,
        ],
        resolvedPayloads: [],
        fileReader: { readBase64: async () => "AAAA", persistFile, removeOwnedFile: () => {} },
      });
      expect(draft.attachments).toEqual([]);
      expect(draft.warnings).toEqual(["'drawing.svg' is not a supported image type."]);
      expect(persistFile).not.toHaveBeenCalled();
    } finally {
      nativeImage.renderError = null;
    }
  });

  it("keeps a shared HEIC photo whose JPEG cannot be saved as a failed read, not unsupported", async () => {
    nativeImage.saveError = new Error("ENOSPC: no space left on device");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const persistFile = vi.fn(async () => "file:///documents/unused");
    try {
      const draft = await buildIncomingShareDraft({
        id: "share-full-disk",
        createdAt: "2026-07-15T10:00:00.000Z",
        payloads: [
          {
            shareType: "image",
            value: "file:///group/Shares-v2/1b2c/0.heic",
            mimeType: "image/heic",
            originalName: "IMG_0002.HEIC",
          } as SharePayload,
        ],
        resolvedPayloads: [],
        fileReader: { readBase64: async () => "AAAA", persistFile, removeOwnedFile: () => {} },
      });
      expect(draft.attachments).toEqual([]);
      expect(draft.warnings).toEqual(["Could not read 'IMG_0002.HEIC'."]);
      expect(persistFile).not.toHaveBeenCalled();
    } finally {
      nativeImage.saveError = null;
      warn.mockRestore();
    }
  });

  it("logs a failed render without the image's bytes", async () => {
    nativeImage.renderError = new Error("Could not load data:image/png;base64,SECRETBYTES");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const header = Buffer.alloc(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    header.set([0x49, 0x48, 0x44, 0x52], 12);
    header.writeUInt32BE(3000, 16);
    header.writeUInt32BE(1500, 20);
    try {
      await buildIncomingShareDraft({
        id: "share-log",
        createdAt: "2026-07-15T10:00:00.000Z",
        payloads: [{ shareType: "image", value: "file:///shared/big.png", mimeType: "image/png" }],
        resolvedPayloads: [],
        fileReader: {
          readBase64: async () => header.toString("base64"),
          persistFile: async () => "file:///documents/big.png",
          readSize: async () => 3,
          removeOwnedFile: () => {},
        },
      });
      expect(warn.mock.calls).toEqual([
        ["[composer-images] could not scale an oversized image", "UndecodableImage"],
      ]);
    } finally {
      nativeImage.renderError = null;
      warn.mockRestore();
    }
  });

  it("skips oversized images and releases the temporary native file", async () => {
    const image: SharePayload = {
      shareType: "image",
      value: "file:///shared/huge.png",
      mimeType: "image/png",
    };
    const readBase64 = vi.fn(async () => "unused");
    const removeOwnedFile = vi.fn(() => Promise.resolve());

    const result = await buildIncomingShareDraft({
      id: "share-2",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads: [image],
      resolvedPayloads: [
        {
          ...image,
          contentUri: image.value,
          contentType: "image",
          contentMimeType: "image/png",
          contentSize: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1,
          originalName: "huge.png",
        },
      ],
      fileReader: { readBase64, removeOwnedFile },
    });

    expect(result.attachments).toEqual([]);
    expect(result.warnings).toEqual(["'huge.png' exceeds the 10 MB attachment limit."]);
    expect(readBase64).not.toHaveBeenCalled();
    expect(removeOwnedFile).toHaveBeenCalledWith(image.value);
    expect(hasIncomingShareContent(result)).toBe(false);
  });

  it("keeps a shared PDF on disk without converting its contents to base64", async () => {
    const file: SharePayload = {
      shareType: "file",
      value: "file:///shared/report.pdf",
      mimeType: "application/pdf",
    };
    const readBase64 = vi.fn(async () => "unused");
    const persistFile = vi.fn(async () => "file:///documents/report.pdf");
    const removeOwnedFile = vi.fn(async (_uri: string) => undefined);

    const result = await buildIncomingShareDraft({
      id: "share-report",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads: [file],
      resolvedPayloads: [
        {
          ...file,
          contentUri: file.value,
          contentType: "file",
          contentMimeType: "application/pdf",
          contentSize: 42,
          originalName: "report.pdf",
        },
      ],
      fileReader: { readBase64, persistFile, removeOwnedFile },
    });

    expect(result.attachments).toEqual([
      {
        id: "share-report-file-0",
        type: "file",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 42,
        fileUri: "file:///documents/report.pdf",
      },
    ]);
    expect(readBase64).not.toHaveBeenCalled();
    expect(persistFile).toHaveBeenCalledWith(file.value, "report.pdf");
    expect(removeOwnedFile).toHaveBeenCalledWith(file.value);
  });

  it.each([
    { value: "file:///shared/clip.MOV", mimeType: "video/quicktime", originalName: "clip.MOV" },
  ])("imports a shared video from $value without reading it as an image", async (video) => {
    const sizeBytes = 20 * 1024 * 1024;
    const fileUri = `file:///documents/${video.originalName}`;
    const readBase64 = vi.fn(async () => "unused");
    const persistFile = vi.fn(async () => fileUri);
    const removeOwnedFile = vi.fn(async () => undefined);

    const result = await buildIncomingShareDraft({
      id: "share-video",
      createdAt: "2026-08-30T10:00:00.000Z",
      payloads: [{ ...video, shareType: "video" }],
      resolvedPayloads: [],
      fileReader: { readBase64, persistFile, readSize: async () => sizeBytes, removeOwnedFile },
    });

    expect(result.warnings).toEqual([]);
    expect(result.attachments).toEqual([
      {
        id: "share-video-file-0",
        type: "file",
        name: video.originalName,
        mimeType: video.mimeType,
        sizeBytes,
        fileUri,
      },
    ]);
    expect(readBase64).not.toHaveBeenCalled();
    expect(removeOwnedFile).toHaveBeenCalledWith(video.value);
    expect(
      selectIncomingShareAttachments({
        attachments: result.attachments,
        maxFileAttachmentBytes: 50 * 1024 * 1024,
      }),
    ).toEqual({ attachments: result.attachments, warnings: [] });
    expect(
      selectIncomingShareAttachments({
        attachments: result.attachments,
        maxFileAttachmentBytes: 10 * 1024 * 1024,
      }),
    ).toEqual({
      attachments: [],
      warnings: [`'${video.originalName}' exceeds the 10 MB attachment limit.`],
    });
  });

  it("reads an Android content URI's size after copying it into app-owned storage", async () => {
    const file: SharePayload = {
      shareType: "file",
      value: "content://shared/report",
      mimeType: "application/pdf",
    };
    const persistFile = vi.fn(async () => "file:///documents/report.pdf");
    const readSize = vi.fn(async (uri: string) => (uri.startsWith("content:") ? null : 42));

    const result = await buildIncomingShareDraft({
      id: "share-android-report",
      createdAt: "2026-07-15T10:00:00.000Z",
      payloads: [file],
      resolvedPayloads: [],
      fileReader: {
        readBase64: async () => "unused",
        persistFile,
        readSize,
        removeOwnedFile: async () => undefined,
      },
    });

    expect(result.attachments).toEqual([
      {
        id: "share-android-report-file-0",
        type: "file",
        name: "report",
        mimeType: "application/pdf",
        sizeBytes: 42,
        fileUri: "file:///documents/report.pdf",
      },
    ]);
    expect(readSize.mock.calls).toEqual([
      ["content://shared/report"],
      ["file:///documents/report.pdf"],
    ]);
  });

  it("uses current server support and limits when selecting a reserved share", () => {
    const file = {
      id: "file-1",
      type: "file" as const,
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 6 * 1024 * 1024,
      fileUri: "file:///documents/report.pdf",
    };

    expect(
      selectIncomingShareAttachmentsForServer({ attachments: [file], serverConfig: null }),
    ).toEqual({ status: "pending" });
    expect(
      selectIncomingShareAttachmentsForServer({
        attachments: [file],
        serverConfig: { environment: { capabilities: {} } },
      }),
    ).toMatchObject({ status: "ready", attachments: [] });
    expect(
      selectIncomingShareAttachmentsForServer({
        attachments: [file],
        serverConfig: {
          environment: {
            capabilities: {
              fileAttachments: { maxUploadBytes: 5 * 1024 * 1024 },
            },
          },
        },
      }),
    ).toMatchObject({ status: "ready", attachments: [] });
    expect(
      selectIncomingShareAttachmentsForServer({
        attachments: [file],
        serverConfig: {
          environment: {
            capabilities: {
              fileAttachments: { maxUploadBytes: 10 * 1024 * 1024 },
            },
          },
        },
      }),
    ).toMatchObject({ status: "ready", attachments: [file] });
  });
});

describe("share cleanup ownership", () => {
  const ownedRoots = [
    "file:///var/mobile/Containers/Data/Application/APP/Documents/",
    "file:///var/mobile/Containers/Shared/AppGroup/GROUP",
  ];

  it("refuses to delete a sender-owned open-in-place document", () => {
    expect(
      isShareFileUriUnderOwnedRoots(
        "file:///private/var/mobile/Containers/Shared/FileProvider/OTHER/File%20Provider%20Storage/taxes.pdf",
        ownedRoots,
      ),
    ).toBe(false);
  });

  it("refuses traversal segments that escape an owned root", () => {
    expect(
      isShareFileUriUnderOwnedRoots(
        "file:///var/mobile/Containers/Shared/AppGroup/GROUP/..%2F..%2FsenderDoc.pdf",
        ownedRoots,
      ),
    ).toBe(false);
    expect(
      isShareFileUriUnderOwnedRoots(
        "file:///var/mobile/Containers/Shared/AppGroup/GROUP/../senderDoc.pdf",
        ownedRoots,
      ),
    ).toBe(false);
    expect(
      isShareFileUriUnderOwnedRoots(
        "file:///var/mobile/Containers/Shared/AppGroup/GROUP/%2e%2e/senderDoc.pdf",
        ownedRoots,
      ),
    ).toBe(false);
  });

  it("deletes only the resolver's share copies on Android", () => {
    const data = "file:///data/user/0/codes.noli.app";
    const owned = (uri: string, platform = "android") =>
      isOwnedShareFileUri(uri, {
        platform,
        cacheUri: `${data}/cache/`,
        otherRootUris: [`${data}/files/`],
      });
    const copy = `${data}/cache/expo-sharing/0b0e3f0c-6c1d-4b53-9d0a-2f6f1c3a9e11`;
    expect(owned(`file:${copy.slice("file://".length)}/report.pdf`)).toBe(true);
    expect(
      owned(
        "file:///data/data/codes.noli.app/cache/expo-sharing/0b0e3f0c-6c1d-4b53-9d0a-2f6f1c3a9e11/a.png",
      ),
    ).toBe(true);
    for (const uri of [
      `${data}/files/noli-composer-attachments/id-report.pdf`,
      `${data}/files/SQLite/state.db`,
      `${data}/cache/http-cache/journal`,
      `${data}/cache/expo-sharing/notes/notes.txt`,
      `${copy}/..%2F..%2Ffiles%2FSQLite%2Fstate.db`,
      copy,
    ]) {
      expect(owned(uri)).toBe(false);
    }
    expect(owned(`${data}/files/SQLite/state.db`, "ios")).toBe(true);
  });
});
