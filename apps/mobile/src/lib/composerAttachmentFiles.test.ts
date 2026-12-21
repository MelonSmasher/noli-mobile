import { describe, expect, it } from "vite-plus/test";

import {
  isDocumentPickerCacheFile,
  isImagePickerCacheFile,
  composerAttachmentFileReferenceKey,
  resolveOwnedComposerAttachmentFileUri,
} from "./composerAttachmentFiles";

const OLD_CONTAINER = "11111111-1111-4111-8111-111111111111";
const CURRENT_CONTAINER = "22222222-2222-4222-8222-222222222222";
const FILE_NAME = "33333333-3333-4333-8333-333333333333-report%20%252F%20%23.pdf";

describe("owned attachment paths", () => {
  it.each(["file:///var/mobile/Containers/Data/Application/"])(
    "resolves saved files after an iOS container move under %s",
    (prefix) => {
      const oldUri = `${prefix}${OLD_CONTAINER}/Documents/noli-composer-attachments/${FILE_NAME}`;
      const documentUri = `${prefix}${CURRENT_CONTAINER}/Documents/`;
      const currentUri = `${documentUri}noli-composer-attachments/${FILE_NAME}`;

      expect(resolveOwnedComposerAttachmentFileUri(oldUri, documentUri)).toBe(currentUri);
      expect(composerAttachmentFileReferenceKey(oldUri)).toBe(
        composerAttachmentFileReferenceKey(currentUri),
      );
    },
  );

  it.each([
    `file:///private/var/mobile/Containers/Shared/FileProvider/other/Documents/noli-composer-attachments/${FILE_NAME}`,
    `content://shared/noli-composer-attachments/${FILE_NAME}`,
    `file:///var/mobile/Containers/Data/Application/${OLD_CONTAINER}/Documents/noli-composer-attachments/..%2F..%2Fsender.pdf`,
  ])("does not rebase an external or escaped path: %s", (uri) => {
    expect(
      resolveOwnedComposerAttachmentFileUri(
        uri,
        `file:///var/mobile/Containers/Data/Application/${CURRENT_CONTAINER}/Documents/`,
      ),
    ).toBeNull();
  });

  it("keys a sealed attachment's working copy the same after an iOS container move", () => {
    const working = (container: string) =>
      `file:///var/mobile/Containers/Data/Application/${container}/Library/Caches/noli-cache/noli-composer-attachments/${FILE_NAME}`;
    expect(composerAttachmentFileReferenceKey(working(OLD_CONTAINER))).toBe(
      composerAttachmentFileReferenceKey(working(CURRENT_CONTAINER)),
    );
  });
});

describe("picker cache copies", () => {
  const cache = "file:///var/mobile/Containers/Data/Application/app/Library/Caches/";
  const uuid = "0e9b5c3a-1f2d-4c5e-8a7b-9c0d1e2f3a4b";
  it("recognizes only the image picker's own copies, by folder and name", () => {
    expect(isImagePickerCacheFile(`${cache}ImagePicker/${uuid}.jpeg`, cache)).toBe(true);
    expect(isImagePickerCacheFile(`${cache}ImagePicker/${uuid}.`, cache)).toBe(true);
    expect(isImagePickerCacheFile(`${cache}ImagePicker/IMG_0001.jpeg`, cache)).toBe(false);
    expect(isImagePickerCacheFile(`${cache}DocumentPicker/${uuid}.pdf`, cache)).toBe(false);
    expect(isImagePickerCacheFile(`file:///var/mobile/Media/DCIM/${uuid}.jpeg`, cache)).toBe(false);
    expect(isDocumentPickerCacheFile(`${cache}DocumentPicker/${uuid}.pdf`, cache)).toBe(true);
    expect(isDocumentPickerCacheFile(`${cache}ImagePicker/${uuid}.jpeg`, cache)).toBe(false);
  });
});
