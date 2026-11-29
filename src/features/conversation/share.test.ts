import { removeShareCopies, shareBytes } from "./share";

// jest.mock calls are hoisted above the import.
/** Paths that exist on the mocked disk: the share directory and the files in it. */
const mockDisk = new Set<string>();
const mockShared: string[] = [];

jest.mock("expo-file-system", () => {
  class Directory {
    readonly uri: string;
    constructor(parent: string, name: string) {
      this.uri = `${parent}/${name}`;
    }
    get exists() {
      return mockDisk.has(this.uri);
    }
    create() {
      mockDisk.add(this.uri);
    }
    delete() {
      for (const path of [...mockDisk]) if (path.startsWith(this.uri)) mockDisk.delete(path);
    }
  }
  class File {
    readonly uri: string;
    constructor(directory: Directory, name: string) {
      this.uri = `${directory.uri}/${name}`;
    }
    write() {
      mockDisk.add(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: "cache:" } };
});

jest.mock("expo-sharing", () => ({
  shareAsync: async (uri: string) => {
    mockShared.push(uri);
  },
}));

beforeEach(() => {
  mockDisk.clear();
  mockShared.length = 0;
});

describe("share copies", () => {
  it("removes a copy a killed process left in the share directory", () => {
    mockDisk.add("cache:/noli-share");
    mockDisk.add("cache:/noli-share/report.pdf");
    removeShareCopies();
    expect([...mockDisk]).toEqual([]);
    // Nothing to remove is not an error.
    removeShareCopies();
  });

  it("keeps a copy only while the share sheet is open", async () => {
    mockDisk.add("cache:/noli-share/old.png");
    mockDisk.add("cache:/noli-share");
    await shareBytes(new Uint8Array([1]), "a/b.pdf", "application/pdf");
    expect(mockShared).toEqual(["cache:/noli-share/a_b.pdf"]);
    expect([...mockDisk]).toEqual([]);
  });
});
