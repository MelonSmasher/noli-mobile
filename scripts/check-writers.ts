// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A build-time check over tracked files.
/**
 * The static writer gate (section 9.3 of .noli-port/PORT-PLAN.md): every place app or native code
 * names a directory it could write plaintext to is listed below with why it is safe, and a listed
 * one that is gone fails too. Each pattern first proves it catches its planted forms.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const APP = "apps/mobile";

const failures: string[] = [];
function check(condition: boolean, message: string): void {
  console.log(`  ${condition ? "ok" : "FAILED"}: ${message}`);
  if (!condition) failures.push(message);
}

function tracked(...pathspecs: string[]): string[] {
  return NodeChildProcess.execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        NodeFS.statSync(NodePath.join(ROOT, file), { throwIfNoEntry: false })?.isFile() === true,
    );
}

/** A writer pattern and the forms it must catch. */
type Writer = readonly [name: string, pattern: RegExp, planted: ReadonlyArray<string>];

const SCRIPT_WRITERS: ReadonlyArray<Writer> = [
  [
    "Paths.document",
    /\bPaths\.document\b/,
    ["new File(Paths.document, 'x')", "Paths.document.uri"],
  ],
  ["Paths.cache", /\bPaths\.cache\b/, ["new Directory(Paths.cache, 'x')"]],
  [
    "App Group container",
    /\bPaths\.appleSharedContainers\b/,
    ["Paths.appleSharedContainers[group]"],
  ],
  [
    "legacy expo-file-system directory",
    /\b(?:documentDirectory|cacheDirectory)\b/,
    ["FileSystem.documentDirectory + 'x'", "cacheDirectory"],
  ],
  ["expo-image disk cache", /\bwriteToCacheAsync\b/, ["Image.writeToCacheAsync(ref, key)"]],
];

const NATIVE_WRITERS: ReadonlyArray<Writer> = [
  [
    "Android app directory",
    /\b(?:cacheDir|filesDir|noBackupFilesDir|codeCacheDir|dataDir|externalCacheDirs?|getExternal(?:Files|Cache)Dirs?)\b/,
    [
      "context.cacheDir",
      "context.filesDir",
      "context.noBackupFilesDir",
      "getExternalFilesDir(null)",
    ],
  ],
  ["Android temporary file", /\bcreateTempFile\b/, ['File.createTempFile("a", ".b")']],
  [
    "iOS temporary directory",
    /\b(?:temporaryDirectory|NSTemporaryDirectory)\b/,
    ["FileManager.default.temporaryDirectory", "NSTemporaryDirectory()"],
  ],
  [
    "iOS app directory",
    /\.(?:cachesDirectory|documentDirectory|applicationSupportDirectory|libraryDirectory)\b|\bNSSearchPathForDirectoriesInDomains\b/,
    [
      "url(for: .cachesDirectory, in: .userDomainMask)",
      "NSSearchPathForDirectoriesInDomains(.documentDirectory",
    ],
  ],
  [
    "App Group container",
    /\bcontainerURL\(\s*forSecurityApplicationGroupIdentifier/,
    ["containerURL(forSecurityApplicationGroupIdentifier: group)"],
  ],
];

/** Where a listed file names a writer, and why that is safe. */
const ALLOWED: ReadonlyArray<readonly [file: string, writer: string, reason: string]> = [
  // The storage gate and the purged cache directory themselves.
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "iOS app directory",
    "the 0.1.x wipe deletes these",
  ],
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "iOS temporary directory",
    "the 0.1.x wipe deletes it",
  ],
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "App Group container",
    "the 0.1.x wipe empties it",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliStorageModule.swift`,
    "iOS app directory",
    "the backup backstop and the backup-excluded storage directory",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliPurgedCache.swift`,
    "iOS app directory",
    "the purged cache directory",
  ],
  [
    `${APP}/modules/noli-storage/android/src/main/java/codes/noli/mobile/storage/LegacyWipe.kt`,
    "Android app directory",
    "the 0.1.x wipe deletes these",
  ],
  [
    `${APP}/modules/noli-storage/android/src/main/java/codes/noli/mobile/storage/NoliStorageModule.kt`,
    "Android app directory",
    "the no-backup storage directory and the purged cache directory",
  ],
  // The encrypted database, the sealed files and their wrapped key.
  [
    `${APP}/modules/noli-vault/android/src/main/java/codes/noli/mobile/vault/CacheVault.kt`,
    "Android app directory",
    "the vault's wrapped key, under no_backup",
  ],
  [
    `${APP}/modules/noli-vault/android/src/main/java/codes/noli/mobile/vault/VaultKeyStore.kt`,
    "Android app directory",
    "documents where the wrapped key lives",
  ],
  // The Mesh node's state, which Mesh Core keeps sealed under its own key, outside backups.
  [
    `${APP}/modules/noli-mesh/ios/MeshRuntime.swift`,
    "iOS app directory",
    "Mesh Core's sealed state, excluded from backup",
  ],
  [
    `${APP}/modules/noli-mesh/android/src/main/java/codes/noli/mobile/mesh/NoliMeshRuntime.kt`,
    "Android app directory",
    "Mesh Core's sealed state, under no_backup",
  ],
  // Copies of the purged cache directory in modules that cannot depend on noli-storage.
  [
    `${APP}/modules/noli-composer-editor/ios/NoliPurgedCache.swift`,
    "iOS app directory",
    "the purged cache directory",
  ],
  [
    `${APP}/modules/noli-native-controls/ios/NoliPurgedCache.swift`,
    "iOS app directory",
    "the purged cache directory",
  ],
  [
    `${APP}/modules/noli-voice-transcription/android/src/main/java/expo/modules/nolivoicetranscription/RecordedPcm.kt`,
    "Android app directory",
    "dictation's PCM goes into cache/noli-cache, the purged cache directory",
  ],
  [
    `${APP}/modules/noli-voice-transcription/android/src/main/java/expo/modules/nolivoicetranscription/RecordedPcm.kt`,
    "Android temporary file",
    "made in cache/noli-cache, the purged cache directory",
  ],
  // JavaScript.
  [
    `${APP}/src/lib/composerImages.ts`,
    "Paths.cache",
    "only recognises document picker copies, to delete them",
  ],
  [
    `${APP}/src/lib/projectFaviconDatabaseCache.ts`,
    "expo-image disk cache",
    "expo-image encodes only through its disk cache; the thumbnail is deleted at once, and each purge clears that cache",
  ],
  [
    `${APP}/src/features/diffs/nativeReviewDiffTrace.ts`,
    "Paths.document",
    "opt-in diagnostics turned on at bundle time; ids and hashes only, never source or payloads",
  ],
  // Composer attachment files, which the next M1b PR seals through the vault.
  [
    `${APP}/src/lib/composerImages.ts`,
    "Paths.document",
    "composer attachment files (sealed in the next M1b PR)",
  ],
  [
    `${APP}/src/components/ComposerAttachmentStrip.tsx`,
    "Paths.document",
    "composer attachment files (sealed in the next M1b PR)",
  ],
  [
    `${APP}/src/lib/attachmentUpload.ts`,
    "Paths.document",
    "composer attachment files (sealed in the next M1b PR)",
  ],
  [
    `${APP}/src/lib/localAttachmentPreview.ts`,
    "Paths.document",
    "composer attachment files (sealed in the next M1b PR)",
  ],
  // The share inbox, which the share inbox PR moves to Shares-v2 and the vault.
  [
    `${APP}/src/features/sharing/IncomingShareProvider.tsx`,
    "Paths.document",
    "the share inbox (the share inbox PR)",
  ],
  [
    `${APP}/src/features/sharing/IncomingShareProvider.tsx`,
    "Paths.cache",
    "the share inbox (the share inbox PR)",
  ],
  [
    `${APP}/src/features/sharing/IncomingShareProvider.tsx`,
    "App Group container",
    "the share inbox (the share inbox PR)",
  ],
];

const SCRIPT_FILES = [...tracked(`${APP}/src`), `${APP}/index.ts`].filter(
  (file) => /\.[cm]?[jt]sx?$/.test(file) && !/\.test(?:-support)?\.[cm]?[jt]sx?$/.test(file),
);
const NATIVE_FILES = tracked(`${APP}/modules`, `${APP}/plugins`).filter(
  (file) =>
    /\.(?:swift|kt|java|mm?|c|cc|cpp|h|hpp)$/.test(file) &&
    !/\/(?:Tests|TestHost|androidTest|test|vendor|build|\.cxx|nitrogen)\//.test(file),
);

for (const [kind, writers] of [
  ["script", SCRIPT_WRITERS],
  ["native", NATIVE_WRITERS],
] as const) {
  for (const [name, pattern, planted] of writers) {
    for (const text of planted) {
      check(pattern.test(text), `control: the ${kind} pattern for ${name} catches ${text}`);
    }
  }
}
check(
  SCRIPT_FILES.length > 100 && NATIVE_FILES.length > 20,
  `control: ${SCRIPT_FILES.length} script and ${NATIVE_FILES.length} native files are searched`,
);

const used = new Set<string>();
for (const [files, writers] of [
  [SCRIPT_FILES, SCRIPT_WRITERS],
  [NATIVE_FILES, NATIVE_WRITERS],
] as const) {
  for (const file of files) {
    const text = NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8");
    for (const [name, pattern] of writers) {
      if (!pattern.test(text)) continue;
      const allowed = ALLOWED.find(([path, writer]) => path === file && writer === name);
      if (allowed) used.add(`${file}\0${name}`);
      check(
        allowed !== undefined,
        allowed
          ? `${file} names ${name}: ${allowed[2]}`
          : `${file} names ${name}: seal it, move it into the encrypted database or the purged cache, or list it with its reason in scripts/check-writers.ts`,
      );
    }
  }
}
for (const [file, writer] of ALLOWED) {
  check(used.has(`${file}\0${writer}`), `the listed ${writer} in ${file} is still there`);
}

if (failures.length > 0) {
  console.error(`\nwriter check failed: ${failures.length} problem(s)`);
  process.exit(1);
}
console.log("writer check passed");
