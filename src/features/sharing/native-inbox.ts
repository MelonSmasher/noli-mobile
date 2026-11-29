import Constants from "expo-constants";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";

import { noliStorage } from "../../../modules/noli-storage";
import { fitImage } from "../composer/attachments/fit";
import { ShareInbox, type IntentPayload, type ShareFiles } from "./inbox";
import { ShareQueue } from "./share-queue";

/*
 * The share inbox on the phone: expo-file-system for files, expo-sharing's
 * raw Android intent payload (never its resolving variant, which fetches
 * web links) and the App Group container the iOS extension writes to.
 */

/** Beside noli-storage: Application Support on iOS, `files/` on Android; never backed up. */
const INBOX_DIRECTORY = "noli-share-inbox";

const files: ShareFiles = {
  list: (directory) => {
    const entry = new Directory(directory);
    return entry.exists ? entry.list().map((child) => child.name) : [];
  },
  exists: (path) => new File(path).exists || new Directory(path).exists,
  readText: (path) => new File(path).textSync(),
  writeText: (path, text) => new File(path).writeSync(text),
  readBytes: (path) => new File(path).bytes(),
  // Android's share intent is the only caller. A sequential InputStream in
  // noli-storage: Expo's FileHandle seeks and sizes its channel per read,
  // which a provider's pipe doesn't allow.
  copyBounded: (from, to, maxBytes) => {
    if (Platform.OS !== "android") throw new Error("Shared files are copied on Android only.");
    return noliStorage().copyContentBounded(from, to, maxBytes);
  },
  makeDirectory: (path) => new Directory(path).create({ intermediates: true, idempotent: true }),
  copyDirectory: (from, to) => new Directory(from).copySync(new Directory(to)),
  move: (from, to) => new Directory(from).moveSync(new Directory(to)),
  remove: (path) => {
    const directory = new Directory(path);
    if (directory.exists) directory.delete();
    const file = new File(path);
    if (file.exists) file.delete();
  },
};

function inboxDirectory(): string {
  if (Platform.OS === "ios") return noliStorage().prepareStorageDirectory(INBOX_DIRECTORY);
  const directory = new Directory(Paths.document, INBOX_DIRECTORY);
  directory.create({ intermediates: true, idempotent: true });
  return directory.uri;
}

function container(): string | null {
  if (Platform.OS !== "ios") return null;
  const group = (Constants.expoConfig?.extra as { shareAppGroup?: string | null } | undefined)
    ?.shareAppGroup;
  return group ? (Paths.appleSharedContainers[group]?.uri ?? null) : null;
}

let inbox: ShareInbox | null = null;

function nativeInbox(): ShareInbox {
  inbox ??= new ShareInbox(inboxDirectory(), files, {
    container: container(),
    intent:
      Platform.OS === "android"
        ? {
            payloads: () => Sharing.getSharedPayloads() as readonly IntentPayload[],
            clear: () => Sharing.clearSharedPayloads(),
          }
        : null,
    sha256: (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text),
    now: Date.now,
  });
  return inbox;
}

/** The app's shares: collected at launch, on return to the foreground and when a share link opens. */
export const shareQueue = new ShareQueue(nativeInbox, files, fitImage);
