import { renderHook, act } from "@testing-library/react-native";

import { fakePort } from "../testing/fake-port";
import type { ComposerController } from "../useComposer";
import { readImageDimensions } from "./dimensions";
import { fitImage, planImageFit } from "./fit";
import { checkImages, TOO_MANY_IMAGES } from "./limits";
import { pickDocuments, pickImages } from "./pick";
import { useAttachments } from "./useAttachments";

/* --- Native boundaries: an in-memory file system and a recording image renderer. --- */

const mockFiles = new Map<string, Uint8Array>();
const mockRenders: {
  source: string;
  resize: { width: number; height: number } | null;
  format: string;
  compress: number;
}[] = [];
const mockDecoded = new Map<string, { width: number; height: number }>();

jest.mock("expo-file-system", () => ({
  File: class {
    uri: string;
    constructor(path: string) {
      this.uri = path;
    }
    get size() {
      return mockFiles.get(this.uri)?.byteLength ?? 0;
    }
    async bytes() {
      const bytes = mockFiles.get(this.uri);
      if (!bytes) throw new Error(`no file ${this.uri}`);
      return bytes;
    }
    // Like expo-file-system 58's FileHandle: readBytes is async and fails once
    // the handle is closed.
    open() {
      const bytes = mockFiles.get(this.uri)!;
      let closed = false;
      return {
        async readBytes(count: number) {
          await Promise.resolve();
          if (closed) throw new Error("readBytes: the file handle is closed");
          return bytes.subarray(0, count);
        },
        close: () => {
          closed = true;
        },
      };
    }
    delete() {
      mockFiles.delete(this.uri);
    }
  },
  Paths: { document: "doc" },
}));

jest.mock("expo-image-manipulator", () => {
  let next = 0;
  const ref = (
    source: string,
    width: number,
    height: number,
    resize: { width: number; height: number } | null,
  ) => ({
    width,
    height,
    release: () => undefined,
    async saveAsync(options: { format: string; compress: number }) {
      const uri = `rendered-${next++}`;
      mockRenders.push({ source, resize, format: options.format, compress: options.compress });
      // Re-encoded output: a small, recognisable payload of the target format.
      mockFiles.set(uri, new TextEncoder().encode(`${options.format}:${width}x${height}`));
      return { uri, width, height };
    },
  });
  const manipulate = (source: string | { width: number; height: number; source?: string }) => {
    const origin = typeof source === "string" ? source : (source.source ?? "ref");
    const size = typeof source === "string" ? mockDecoded.get(source)! : source;
    let resize: { width: number; height: number } | null = null;
    const context = {
      resize(size: { width: number; height: number }) {
        resize = size;
        return context;
      },
      async renderAsync() {
        const result = ref(
          origin,
          resize?.width ?? size.width,
          resize?.height ?? size.height,
          resize,
        );
        return Object.assign(result, { source: origin });
      },
    };
    return context;
  };
  return { ImageManipulator: { manipulate }, SaveFormat: { JPEG: "jpeg", PNG: "png" } };
});

const mockPicker: {
  assets: object[];
  canceled: boolean;
  cameraGranted: boolean;
  lastLimit?: number;
} = {
  assets: [],
  canceled: false,
  cameraGranted: true,
};
jest.mock("expo-image-picker", () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: "current" },
  requestCameraPermissionsAsync: async () => ({ granted: mockPicker.cameraGranted }),
  launchCameraAsync: async () => ({ canceled: mockPicker.canceled, assets: mockPicker.assets }),
  launchImageLibraryAsync: async (options: { selectionLimit: number }) => {
    mockPicker.lastLimit = options.selectionLimit;
    return { canceled: mockPicker.canceled, assets: mockPicker.assets };
  },
}));
const mockDocuments = { assets: [] as object[] };
jest.mock("expo-document-picker", () => ({
  getDocumentAsync: async () => ({ canceled: false, assets: mockDocuments.assets }),
}));
jest.mock("expo-clipboard", () => ({ hasImageAsync: async () => false }));

/* --- Real image headers. --- */

function png(width: number, height: number, padding = 0): Uint8Array {
  const bytes = new Uint8Array(33 + padding);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpeg(width: number, height: number, padding = 0): Uint8Array {
  const bytes = new Uint8Array(20 + padding);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]);
  const view = new DataView(bytes.buffer);
  view.setUint16(7, height);
  view.setUint16(9, width);
  return bytes;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
}

function webp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
  const w = width - 1;
  const h = height - 1;
  bytes.set(
    [w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff],
    24,
  );
  return bytes;
}

function addFile(uri: string, bytes: Uint8Array, size?: { width: number; height: number }) {
  mockFiles.set(uri, bytes);
  mockDecoded.set(uri, size ?? readImageDimensions(bytes)!);
}

beforeEach(() => {
  mockFiles.clear();
  mockDecoded.clear();
  mockRenders.length = 0;
  mockPicker.assets = [];
  mockPicker.canceled = false;
  mockPicker.cameraGranted = true;
  mockDocuments.assets = [];
});

describe("image dimensions", () => {
  it("reads PNG, JPEG, GIF and WebP sizes from their headers", () => {
    expect(readImageDimensions(png(3000, 1000))).toEqual({ width: 3000, height: 1000 });
    expect(readImageDimensions(jpeg(4000, 3000))).toEqual({ width: 4000, height: 3000 });
    expect(readImageDimensions(gif(320, 200))).toEqual({ width: 320, height: 200 });
    expect(readImageDimensions(webp(5000, 10))).toEqual({ width: 5000, height: 10 });
    expect(readImageDimensions(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("image fitting", () => {
  it("plans only oversized PNG/JPEG and every HEIC for re-encoding", () => {
    expect(planImageFit({ mimeType: "image/jpeg", width: 4000, height: 3000 })).toEqual({
      kind: "encode",
      format: "jpeg",
      size: { width: 2000, height: 1500 },
      quality: 0.85,
    });
    expect(planImageFit({ mimeType: "image/jpeg", width: 2000, height: 1000 })).toEqual({
      kind: "unchanged",
    });
    expect(planImageFit({ mimeType: "image/gif", width: 9000, height: 9000 })).toEqual({
      kind: "unchanged",
    });
    expect(planImageFit({ mimeType: "image/heic", width: null, height: null })).toMatchObject({
      kind: "encode",
      format: "jpeg",
    });
  });

  it("a 4000 px JPEG arrives as a 2000 px JPEG at quality 0.85", async () => {
    addFile("photo.jpg", jpeg(4000, 3000, 100));
    const fitted = await fitImage({ uri: "photo.jpg", name: "photo.jpg", mimeType: "image/jpeg" });
    expect(mockRenders).toEqual([
      {
        source: "photo.jpg",
        resize: { width: 2000, height: 1500 },
        format: "jpeg",
        compress: 0.85,
      },
    ]);
    expect(fitted).toMatchObject({
      name: "photo.jpg",
      mimeType: "image/jpeg",
      width: 2000,
      height: 1500,
      changed: true,
    });
    expect(new TextDecoder().decode(fitted.bytes)).toBe("jpeg:2000x1500");
  });

  it("a 3000 px PNG arrives as a 2000 px PNG", async () => {
    addFile("shot.png", png(3000, 1200));
    const fitted = await fitImage({ uri: "shot.png", name: "shot.png", mimeType: "image/png" });
    expect(mockRenders[0]).toMatchObject({ resize: { width: 2000, height: 800 }, format: "png" });
    expect(fitted).toMatchObject({ mimeType: "image/png", width: 2000, height: 800 });
  });

  it("a HEIC photo arrives as JPEG, renamed", async () => {
    addFile("IMG_1.HEIC", new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]), {
      width: 1200,
      height: 900,
    });
    const fitted = await fitImage({
      uri: "IMG_1.HEIC",
      name: "IMG_1.HEIC",
      mimeType: "image/heic",
    });
    expect(mockRenders[0]).toMatchObject({ format: "jpeg", compress: 0.85, resize: null });
    expect(fitted).toMatchObject({ name: "IMG_1.jpg", mimeType: "image/jpeg" });
  });

  it.each([
    ["a 1500 px JPEG", "small.jpg", "image/jpeg", jpeg(1500, 1000, 64)],
    ["a GIF", "anim.gif", "image/gif", gif(4000, 4000)],
    ["a WebP", "pic.webp", "image/webp", webp(4000, 3000)],
  ])("%s arrives byte-identical", async (_label, uri, mimeType, bytes) => {
    addFile(uri, bytes);
    const fitted = await fitImage({ uri, name: uri, mimeType });
    expect(mockRenders).toEqual([]);
    expect(fitted.bytes).toBe(bytes);
    expect(fitted.changed).toBe(false);
  });
});

describe("limits", () => {
  const image = (bytes: number, name = "a.png") => ({ name, mimeType: "image/png", bytes });

  it("refuses a 5th image, an image over 5 MiB and an unsupported type, visibly", () => {
    expect(checkImages([image(1), image(1), image(1), image(1)], [image(1, "fifth.png")])).toBe(
      TOO_MANY_IMAGES,
    );
    expect(checkImages([], [image(5 * 1024 * 1024 + 1, "huge.png")])).toBe(
      "huge.png: images must be 5 MiB or smaller.",
    );
    expect(checkImages([], [{ name: "x.bmp", mimeType: "image/bmp", bytes: 10 }])).toMatch(
      /PNG, JPEG, WebP or GIF/,
    );
    expect(checkImages([image(4 * 1024 * 1024)], [image(4 * 1024 * 1024)])).toBeNull();
  });
});

describe("picking", () => {
  it("refuses before opening the library when no image slot is left (selectionLimit 0 is unlimited)", async () => {
    const result = await pickImages("library", 0);
    expect(result.errors).toEqual([TOO_MANY_IMAGES]);
    expect(mockPicker.lastLimit).toBeUndefined();
  });

  it("refuses a library batch larger than the free slots without decoding or keeping any of it", async () => {
    addFile("a.jpg", jpeg(4000, 3000));
    addFile("b.jpg", jpeg(4000, 3000));
    mockPicker.assets = [
      { uri: "a.jpg", fileName: "a.jpg", mimeType: "image/jpeg", width: 4000, height: 3000 },
      { uri: "b.jpg", fileName: "b.jpg", mimeType: "image/jpeg", width: 4000, height: 3000 },
    ];
    const result = await pickImages("library", 1);
    expect(result).toEqual({ images: [], references: [], errors: [TOO_MANY_IMAGES] });
    // Nothing was re-encoded for a batch that is refused anyway.
    expect(mockRenders).toEqual([]);
  });

  it("says why the camera is unavailable when permission is denied", async () => {
    mockPicker.cameraGranted = false;
    expect((await pickImages("camera", 4)).errors[0]).toMatch(/Camera access is off/);
  });

  it("encodes a text document as a whole-file context reference and refuses an oversize one", async () => {
    mockFiles.set("notes.md", new TextEncoder().encode("# Notes"));
    mockFiles.set("big.log", new TextEncoder().encode("x".repeat(121 * 1024)));
    mockDocuments.assets = [
      { uri: "notes.md", name: "notes.md", mimeType: "text/markdown", size: 7 },
      { uri: "big.log", name: "big.log", mimeType: "text/plain", size: 121 * 1024 },
    ];
    const result = await pickDocuments(4);
    expect(result.references.map((reference) => reference.label)).toEqual(["notes.md"]);
    expect(result.references[0]!.text).toContain("# Notes");
    expect(result.errors).toEqual([
      "big.log: text files must be 120 KiB or smaller; binary files must be 90 KiB or smaller.",
    ]);
  });
});

describe("useAttachments", () => {
  function controller(overrides: Partial<ComposerController> = {}) {
    const said: string[] = [];
    const value = {
      text: "",
      edit: null,
      say: (message: string) => said.push(message),
      setText(next: string) {
        value.text = next;
      },
      setEditImages: () => undefined,
      ...overrides,
    };
    return { value: value as unknown as ComposerController, said };
  }

  it("adds the fitted bytes to the draft", async () => {
    addFile("photo.jpg", jpeg(4000, 3000, 100));
    mockPicker.assets = [
      {
        uri: "photo.jpg",
        fileName: "photo.jpg",
        mimeType: "image/jpeg",
        width: 4000,
        height: 3000,
      },
    ];
    const port = fakePort();
    const { value } = controller();
    const { result } = await renderHook(() => useAttachments(port, value));
    await act(async () => result.current.pick("library"));
    expect(
      port.added.map((file) => [file.name, file.mimeType, new TextDecoder().decode(file.bytes)]),
    ).toEqual([["photo.jpg", "image/jpeg", "jpeg:2000x1500"]]);
  });

  it("refuses the whole batch when it would make a 5th image, attaching nothing", async () => {
    addFile("a.png", png(10, 10));
    addFile("b.png", png(10, 10));
    mockPicker.assets = [
      { uri: "a.png", fileName: "a.png", mimeType: "image/png" },
      { uri: "b.png", fileName: "b.png", mimeType: "image/png" },
    ];
    const records = new Map(
      [1, 2, 3].map((id) => [id, { id, name: `${id}.png`, mimeType: "image/png", bytes: 10 }]),
    );
    const port = fakePort({
      attachments: records,
      draft: { text: "", attachments: [1, 2, 3], recoveries: [] },
    });
    const { value, said } = controller();
    const { result } = await renderHook(() => useAttachments(port, value));
    await act(async () => result.current.pick("library"));
    expect(port.added).toEqual([]);
    expect(said).toContain(TOO_MANY_IMAGES);
  });

  it("refuses a Files batch with too many images before decoding any of them", async () => {
    addFile("a.jpg", jpeg(4000, 3000));
    addFile("b.jpg", jpeg(4000, 3000));
    mockDocuments.assets = [
      { uri: "a.jpg", name: "a.jpg", mimeType: "image/jpeg", size: 20 },
      { uri: "b.jpg", name: "b.jpg", mimeType: "image/jpeg", size: 20 },
    ];
    const records = new Map(
      [1, 2, 3].map((id) => [id, { id, name: `${id}.png`, mimeType: "image/png", bytes: 10 }]),
    );
    const port = fakePort({
      attachments: records,
      draft: { text: "", attachments: [1, 2, 3], recoveries: [] },
    });
    const { value, said } = controller();
    const { result } = await renderHook(() => useAttachments(port, value));
    await act(async () => result.current.pick("documents"));
    expect(said).toEqual([TOO_MANY_IMAGES]);
    expect(mockRenders).toEqual([]);
    expect(port.added).toEqual([]);
  });

  it("refuses an image still over 5 MiB after fitting", async () => {
    // Copied in, not spread: spreading 5 MiB element by element took seconds
    // and timed the test out on a loaded machine.
    const header = gif(100, 100);
    const big = new Uint8Array(header.length + 5 * 1024 * 1024);
    big.set(header);
    addFile("big.gif", big);
    mockPicker.assets = [{ uri: "big.gif", fileName: "big.gif", mimeType: "image/gif" }];
    const port = fakePort();
    const { value, said } = controller();
    const { result } = await renderHook(() => useAttachments(port, value));
    await act(async () => result.current.pick("library"));
    expect(port.added).toEqual([]);
    expect(said).toEqual(["big.gif: images must be 5 MiB or smaller."]);
  });
});
