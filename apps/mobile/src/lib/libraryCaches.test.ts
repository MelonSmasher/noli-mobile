import { describe, expect, it } from "vite-plus/test";

import { LIBRARY_CACHE_FOLDERS, purgeLibraryCaches } from "./libraryCaches";

describe("the libraries' folders in the system cache directory", () => {
  it("deletes each one that exists, and goes on past one that can't be deleted", () => {
    const deleted: string[] = [];
    const warned: string[] = [];
    purgeLibraryCaches(
      (name) => ({
        exists: name !== "DocumentPicker",
        delete: () => {
          if (name === "Audio") throw new Error("busy");
          deleted.push(name);
        },
      }),
      (message) => warned.push(message),
    );
    expect(deleted).toEqual([
      "ImagePicker",
      "Camera",
      "ImageManipulator",
      "ExpoAudio",
      "AudioStream",
    ]);
    expect(warned).toEqual(["[storage] could not purge the Audio cache folder"]);
  });

  it("lists only plain folder names", () => {
    for (const { name } of LIBRARY_CACHE_FOLDERS) expect(name).toMatch(/^[A-Za-z]+$/);
  });
});
