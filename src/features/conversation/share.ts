import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/** The OS cache directory that holds a share's plaintext copy while the sheet is open. */
const SHARE_DIRECTORY = "noli-share";

/**
 * Removes every plaintext share copy. The app calls it at startup (App.tsx):
 * a process killed while the share sheet was open leaves its copy behind,
 * and nothing else would remove it until the next share.
 */
export function removeShareCopies(): void {
  const directory = new Directory(Paths.cache, SHARE_DIRECTORY);
  if (directory.exists) directory.delete();
}

/**
 * Hands `bytes` to the OS share sheet (save to Files, AirDrop, another app)
 * as `name`. Attachment files are sealed at rest, so the
 * sheet gets a plaintext copy in the OS cache that exists only while it is
 * open: the directory is emptied before each share and after it, and at
 * startup (removeShareCopies).
 */
export async function shareBytes(bytes: Uint8Array, name: string, mimeType: string): Promise<void> {
  removeShareCopies();
  const directory = new Directory(Paths.cache, SHARE_DIRECTORY);
  directory.create({ intermediates: true });
  const copy = new File(directory, name.replace(/[/\\]/g, "_") || "attachment");
  try {
    copy.write(bytes);
    await Sharing.shareAsync(copy.uri, { mimeType, dialogTitle: name });
  } finally {
    removeShareCopies();
  }
}
