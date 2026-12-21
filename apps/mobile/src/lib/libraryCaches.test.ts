import { describe, expect, it } from "vite-plus/test";

import {
  ANDROID_PASTE_FILE,
  LIBRARY_CACHE_FOLDERS,
  purgeEarlierEntries,
  purgeLibraryCaches,
} from "./libraryCaches";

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
      "http-cache",
      "enrm_image_cache",
    ]);
    expect(warned).toEqual(["[storage] could not purge the Audio cache folder"]);
  });

  it("lists only plain folder names", () => {
    for (const { name } of LIBRARY_CACHE_FOLDERS) expect(name).toMatch(/^[A-Za-z_-]+$/);
  });
});

describe("entries an earlier process left", () => {
  const LAUNCHED_AT = 1_000_000;

  it("deletes only matching entries older than the launch, and goes on past a failure", () => {
    const deleted: string[] = [];
    const warned: string[] = [];
    const entry = (name: string, modified: number | undefined) => ({
      name,
      modified: () => {
        if (name === "gone.png") throw new Error("no such file");
        return modified;
      },
      delete: () => {
        if (name === "busy.png") throw new Error("busy");
        deleted.push(name);
      },
    });
    purgeEarlierEntries(
      [
        entry("gone.png", LAUNCHED_AT - 1),
        entry("old.png", LAUNCHED_AT - 1),
        entry("busy.png", LAUNCHED_AT - 1),
        entry("new.png", LAUNCHED_AT),
        entry("unknown.png", undefined),
        entry("other.txt", LAUNCHED_AT - 1),
      ],
      (name) => name.endsWith(".png"),
      LAUNCHED_AT,
      (message) => warned.push(message),
    );
    expect(deleted).toEqual(["old.png"]);
    expect(warned).toEqual([
      "[storage] could not purge gone.png",
      "[storage] could not purge busy.png",
    ]);
  });

  it("knows expo-paste-input's Android names, and nothing else in the cache root", () => {
    for (const name of ["1734700000000_0.png", "1734700000000_3.jpg", "1734700000000_98765.gif"]) {
      expect(name).toMatch(ANDROID_PASTE_FILE);
    }
    for (const name of [
      "noli-cache",
      "http-cache",
      "1734700000000.png",
      "a_1.png",
      "1_2.png.part",
    ]) {
      expect(name).not.toMatch(ANDROID_PASTE_FILE);
    }
  });
});
