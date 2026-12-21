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

/** A writer pattern (global, so each occurrence counts) and the forms it must catch. */
type Writer = readonly [name: string, pattern: RegExp, planted: ReadonlyArray<string>];

const SCRIPT_WRITERS: ReadonlyArray<Writer> = [
  [
    "Paths.document",
    /\bPaths\.document\b/g,
    ["new File(Paths.document, 'x')", "Paths.document.uri"],
  ],
  ["Paths.cache", /\bPaths\.cache\b/g, ["new Directory(Paths.cache, 'x')"]],
  [
    "a destructured Paths directory",
    /\{[^{}]*\}\s*=\s*Paths\b/g,
    ["const { cache } = Paths", "const { document: docs, appleSharedContainers } = Paths;"],
  ],
  [
    "App Group container",
    /\bPaths\.appleSharedContainers\b/g,
    ["Paths.appleSharedContainers[group]"],
  ],
  [
    "legacy expo-file-system directory",
    /\b(?:documentDirectory|cacheDirectory)\b/g,
    ["FileSystem.documentDirectory + 'x'", "cacheDirectory"],
  ],
  [
    "expo-image disk cache",
    /\bwriteToCacheAsync\b|Image\.(?:loadAsync|prefetch)\b|\buseImage\(/g,
    [
      "Image.writeToCacheAsync(ref, key)",
      "ExpoImage.loadAsync(source)",
      "Image.prefetch(urls)",
      "useImage(source)",
    ],
  ],
  [
    "database or key-value store",
    /\b(?:open|deserialize)Database(?:Sync|Async)\b|expo-sqlite\/kv-store|@react-native-async-storage|\bMMKV\b|\bcreateMMKV\b/g,
    [
      "SQLite.openDatabaseAsync('x.db')",
      "openDatabaseSync('x.db')",
      'import Storage from "expo-sqlite/kv-store"',
      'import AsyncStorage from "@react-native-async-storage/async-storage"',
      "new MMKV()",
    ],
  ],
];

const NATIVE_WRITERS: ReadonlyArray<Writer> = [
  [
    "Android app directory",
    /\b(?:get)?(?:[Cc]acheDir|[Ff]ilesDir|[Nn]oBackupFilesDir|[Cc]odeCacheDir|[Dd]ataDir|[Ee]xternal(?:Files|Cache|Media)Dirs?)\b|\bget(?:Dir|DatabasePath)\(|\bopenFileOutput\b/g,
    [
      "context.cacheDir",
      "context.getCacheDir()",
      "context.filesDir",
      "getFilesDir()",
      "context.noBackupFilesDir",
      "getExternalFilesDir(null)",
      'context.getDir("x", 0)',
      'openFileOutput("x", 0)',
      'context.getDatabasePath("x")',
    ],
  ],
  [
    "Android temporary file",
    /\bcreateTemp(?:File|Directory)\b/g,
    ['File.createTempFile("a", ".b")', 'Files.createTempDirectory("a")'],
  ],
  [
    "Android file write",
    /\bFileOutputStream\b|\bRandomAccessFile\b|\b(?:File|Print)Writer\(|\.(?:writer|sink|appendingSink)\(|\bopen(?:OutputStream|FileDescriptor|AssetFileDescriptor)\(|\bgetExternalStorage(?:Directory|PublicDirectory)\b|\.(?:write|append)(?:Bytes|Text)\(|\.(?:outputStream|bufferedWriter|printWriter|renameTo|copyTo|copyRecursively|createNewFile)\(|\bFiles\.(?:write|writeString|copy|move|newOutputStream|newBufferedWriter|createFile)\b/g,
    [
      "FileOutputStream(file).use { }",
      "file.writeBytes(bytes)",
      'file.writeText("x")',
      "file.outputStream()",
      "part.renameTo(file)",
      "marker.createNewFile()",
      "source.copyTo(target)",
      "Files.write(path, bytes)",
      'RandomAccessFile(file, "rw")',
      "resolver.openOutputStream(target)",
      "FileWriter(file).use { }",
      "PrintWriter(file)",
      "file.writer()",
      "file.sink().buffer()",
      'resolver.openFileDescriptor(uri, "w")',
      "Environment.getExternalStorageDirectory()",
    ],
  ],
  [
    "iOS temporary directory",
    /\b(?:temporaryDirectory|NSTemporaryDirectory)\b/g,
    ["FileManager.default.temporaryDirectory", "NSTemporaryDirectory()"],
  ],
  [
    "iOS app directory",
    /\.(?:cachesDirectory|documentDirectory|documentsDirectory|applicationSupportDirectory|libraryDirectory|homeDirectory(?:ForCurrentUser)?)\b|\bNS(?:Caches|Document|ApplicationSupport|Library)Directory\b|\bNSHomeDirectory\b/g,
    [
      "url(for: .cachesDirectory, in: .userDomainMask)",
      "URL.documentsDirectory",
      "FileManager.default.homeDirectoryForCurrentUser",
      "NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES)",
      "NSHomeDirectory()",
    ],
  ],
  [
    "App Group container",
    /\bcontainerURL(?:\(\s*f|F)orSecurityApplicationGroupIdentifier/g,
    [
      "containerURL(forSecurityApplicationGroupIdentifier: group)",
      "[manager containerURLForSecurityApplicationGroupIdentifier:group]",
    ],
  ],
  [
    "iOS file write",
    /\.(?:createFile|copyItem|moveItem|replaceItem(?:At)?|linkItem|createDirectory|createSymbolicLink)\(|\.write\(\s*to(?:File)?:|\bFileHandle\(\s*forWriting|\bOutputStream\(\s*(?:url|toFileAtPath)|\bwriteTo(?:File|URL):|\b(?:fopen|rename)\(/g,
    [
      "FileManager.default.createFile(atPath: path, contents: data)",
      "try FileManager.default.copyItem(at: a, to: b)",
      "try manager.moveItem(at: a, to: b)",
      "try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)",
      "try data.write(to: url, options: .atomic)",
      "FileHandle(forWritingTo: url)",
      "[data writeToFile:path atomically:YES]",
      'fopen(path, "w")',
      "rename(part.path, url.path)",
    ],
  ],
  [
    "native database or key-value store",
    /\b(?:NS)?UserDefaults\b|@AppStorage\b|\bNSUbiquitousKeyValueStore\b|\bgetSharedPreferences\b|\bPreferenceManager\b|\w*DataStore(?:Factory|File)?\b|\bdataStoreFile\b|\bsqlite3_open(?:_v2)?\b|\bopenOrCreateDatabase\b|\bSQLiteOpenHelper\b|\bRoom\.databaseBuilder\b|\bNSPersistent(?:CloudKit)?Container\b/g,
    [
      'UserDefaults.standard.set(true, forKey: "x")',
      '[[NSUserDefaults standardUserDefaults] setBool:YES forKey:@"x"]',
      'context.getSharedPreferences("x", 0)',
      "PreferenceManager.getDefaultSharedPreferences(context)",
      "sqlite3_open(path, &db)",
      'context.openOrCreateDatabase("x", 0, null)',
      'Room.databaseBuilder(context, Db::class.java, "x")',
      '@AppStorage("x") var x = false',
      'NSUbiquitousKeyValueStore.default.set(1, forKey: "x")',
      'val Context.settings by preferencesDataStore("x")',
      "DataStoreFactory.create(serializer) { file }",
      "PreferenceDataStoreFactory.create { file }",
      'context.preferencesDataStoreFile("x")',
      "MultiProcessDataStoreFactory.create(serializer) { file }",
      'context.dataStoreFile("x")',
      "class Helper : SQLiteOpenHelper(context, name, null, 1)",
      'NSPersistentContainer(name: "x")',
      'NSPersistentCloudKitContainer(name: "x")',
    ],
  ],
];

/**
 * Blanks comments, keeping strings and line breaks, so prose never counts as a writer and a
 * writer's line number is still right.
 */
function stripComments(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    let stop: number;
    if (char === "/" && (next === "/" || next === "*")) {
      const end = next === "/" ? text.indexOf("\n", index) : text.indexOf("*/", index + 2);
      stop = end === -1 ? text.length : next === "/" ? end : end + 2;
      out += text.slice(index, stop).replace(/[^\n]/g, " ");
    } else if (char === '"' || char === "'" || char === "`") {
      // Only a template literal spans lines; an unclosed quote ends with its line.
      let end = index + 1;
      while (end < text.length && text[end] !== char && (char === "`" || text[end] !== "\n")) {
        end += text[end] === "\\" ? 2 : 1;
      }
      stop = Math.min(end + 1, text.length);
      out += text.slice(index, stop);
    } else {
      stop = index + 1;
      out += char;
    }
    index = stop;
  }
  return out;
}

/** The lines `pattern` matches on, once per occurrence. */
function occurrences(text: string, pattern: RegExp): number[] {
  return Array.from(text.matchAll(pattern), (match) => {
    let line = 1;
    for (
      let at = text.indexOf("\n");
      at !== -1 && at < match.index;
      at = text.indexOf("\n", at + 1)
    ) {
      line += 1;
    }
    return line;
  });
}

/** Where a listed file names a writer, how many times, and why that is safe. */
const ALLOWED: ReadonlyArray<
  readonly [file: string, writer: string, count: number, reason: string]
> = [
  // The storage gate and the purged cache directory themselves.
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "iOS app directory",
    5,
    "the 0.1.x wipe deletes these, and empties Library's HTTPStorages and Cookies",
  ],
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "iOS temporary directory",
    1,
    "the 0.1.x wipe deletes it",
  ],
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "App Group container",
    1,
    "the 0.1.x wipe empties it",
  ],
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "iOS file write",
    2,
    "the wipe's marker, which holds no user data",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliStorageModule.swift`,
    "iOS app directory",
    3,
    "the backup backstop and the backup-excluded storage directory",
  ],
  [
    `${APP}/modules/noli-storage/ios/LegacyWipe.swift`,
    "native database or key-value store",
    2,
    "the 0.1.x wipe removes the app's own preferences and the App Group's",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliStorageModule.swift`,
    "native database or key-value store",
    1,
    "reads the debug-only launch argument that stops the wipe partway",
  ],
  [
    `${APP}/modules/noli-storage/android/src/main/java/codes/noli/mobile/storage/WebViewData.kt`,
    "Android app directory",
    3,
    "only deletes what WebViews left at launch, in any layout (cache/WebView, app_webview, cache/org.chromium.android_webview)",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliHTTPCacheSubscriber.swift`,
    "native database or key-value store",
    2,
    "only removes what earlier builds left in WebKit's default data store; WebViews use non-persistent stores",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliStorageModule.swift`,
    "iOS file write",
    1,
    "creates the backup-excluded storage directory",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliPurgedCache.swift`,
    "iOS app directory",
    1,
    "the purged cache directory",
  ],
  [
    `${APP}/modules/noli-storage/ios/NoliPurgedCache.swift`,
    "iOS file write",
    4,
    "the purged cache directory and held folders, built with their empty marker and renamed into place",
  ],
  [
    `${APP}/modules/noli-storage/android/src/main/java/codes/noli/mobile/storage/LegacyWipe.kt`,
    "Android app directory",
    6,
    "the 0.1.x wipe deletes these",
  ],
  [
    `${APP}/modules/noli-storage/android/src/main/java/codes/noli/mobile/storage/LegacyWipe.kt`,
    "Android file write",
    2,
    "the wipe's marker, which holds no user data",
  ],
  [
    `${APP}/modules/noli-storage/android/src/main/java/codes/noli/mobile/storage/NoliStorageModule.kt`,
    "Android app directory",
    2,
    "the no-backup storage directory and the purged cache directory",
  ],
  [
    `${APP}/modules/noli-storage/android/src/main/java/codes/noli/mobile/storage/BoundedCopy.kt`,
    "Android file write",
    1,
    "copies to a file JavaScript names, which the script patterns cover",
  ],
  // The encrypted database, the sealed files and their wrapped key.
  [
    `${APP}/src/lib/bootStorage.ts`,
    "database or key-value store",
    1,
    "the SQLCipher database, opened by the storage gate in the no-backup storage directory",
  ],
  [
    `${APP}/modules/noli-vault/android/src/main/java/codes/noli/mobile/vault/CacheVault.kt`,
    "Android app directory",
    1,
    "the vault's wrapped key, under no_backup",
  ],
  [
    `${APP}/modules/noli-vault/android/src/main/java/codes/noli/mobile/vault/CacheVault.kt`,
    "Android file write",
    2,
    "notes a pending discard's reason (key_missing or undecryptable) beside the database, under no_backup, written whole then renamed into place",
  ],
  [
    `${APP}/modules/noli-vault/android/src/main/java/codes/noli/mobile/vault/SealedFile.kt`,
    "Android file write",
    10,
    "sealed files (sealed whole from a file and published by rename), and their plaintext restored into the purged cache directory",
  ],
  [
    `${APP}/modules/noli-vault/android/src/main/java/codes/noli/mobile/vault/VaultKeyStore.kt`,
    "Android file write",
    2,
    "the vault's wrapped key",
  ],
  [
    `${APP}/modules/noli-vault/ios/CacheVault.swift`,
    "iOS file write",
    2,
    "creates the vault's storage directory, and notes a pending discard's reason (key_missing or undecryptable) beside the database",
  ],
  [
    `${APP}/modules/noli-vault/ios/SealedFile.swift`,
    "iOS file write",
    6,
    "sealed files (sealed whole from a file and published by rename), and their plaintext restored into the purged cache directory",
  ],
  // Composer attachment files earlier 0.2 builds left in Documents, sealed and then deleted.
  [
    `${APP}/src/lib/composerAttachmentVaultNative.ts`,
    "Paths.document",
    1,
    "seals the attachment files earlier 0.2 builds left in Documents, then deletes them",
  ],
  // WebViews keep nothing: their website data stores are non-persistent.
  [
    `${APP}/modules/noli-preview-tunnel/ios/NoliTunnelWebView.swift`,
    "native database or key-value store",
    4,
    "the preview WebView's website data store, made with WKWebsiteDataStore.nonPersistent()",
  ],
  // The Mesh node's state, which Mesh Core keeps sealed under its own key, outside backups.
  [
    `${APP}/modules/noli-mesh/ios/MeshRuntime.swift`,
    "iOS app directory",
    1,
    "Mesh Core's sealed state, excluded from backup",
  ],
  [
    `${APP}/modules/noli-mesh/ios/MeshRuntime+Node.swift`,
    "iOS file write",
    1,
    "creates the directory for Mesh Core's sealed state",
  ],
  [
    `${APP}/modules/noli-mesh/android/src/main/java/codes/noli/mobile/mesh/NoliMeshRuntime.kt`,
    "Android app directory",
    1,
    "Mesh Core's sealed state, under no_backup",
  ],
  // The purged cache directory, and copies of it in modules that cannot depend on noli-storage.
  [
    `${APP}/modules/noli-composer-editor/ios/NoliPurgedCache.swift`,
    "iOS app directory",
    1,
    "the purged cache directory",
  ],
  [
    `${APP}/modules/noli-composer-editor/ios/NoliPurgedCache.swift`,
    "iOS file write",
    1,
    "the purged cache directory",
  ],
  [
    `${APP}/modules/noli-composer-editor/ios/NoliComposerEditorView.swift`,
    "iOS file write",
    2,
    "pasted images, in the purged cache directory",
  ],
  [
    `${APP}/modules/noli-native-controls/ios/NoliPurgedCache.swift`,
    "iOS app directory",
    1,
    "the purged cache directory",
  ],
  [
    `${APP}/modules/noli-native-controls/ios/NoliPurgedCache.swift`,
    "iOS file write",
    4,
    "the purged cache directory and held folders, built with their empty marker and renamed into place",
  ],
  [
    `${APP}/modules/noli-native-controls/ios/NoliNativeFilePresentation.swift`,
    "iOS file write",
    4,
    "preview copies, in a held folder in the purged cache directory",
  ],
  [
    `${APP}/modules/noli-native-controls/ios/NoliNativeImageViewer.swift`,
    "iOS file write",
    1,
    "the copy Photos saves from, in a held folder in the purged cache directory",
  ],
  [
    `${APP}/modules/noli-native-controls/android/src/main/java/expo/modules/nolinativecontrols/NoliNativeControlsModule.kt`,
    "Android file write",
    2,
    "saves the image or video the user chose into the gallery, through MediaStore",
  ],
  [
    `${APP}/modules/noli-voice-transcription/android/src/main/java/expo/modules/nolivoicetranscription/RecordedPcm.kt`,
    "Android app directory",
    1,
    "dictation's PCM, in a held folder in cache/noli-cache, the purged cache directory",
  ],
  [
    `${APP}/modules/noli-voice-transcription/android/src/main/java/expo/modules/nolivoicetranscription/RecordedPcm.kt`,
    "Android file write",
    3,
    "dictation's PCM, in a held folder in cache/noli-cache, the purged cache directory",
  ],
  // JavaScript.
  [
    `${APP}/src/lib/composerImages.ts`,
    "Paths.cache",
    2,
    "only recognises the document and image pickers' copies, to delete them",
  ],
  [
    `${APP}/src/lib/purgedCache.ts`,
    "Paths.cache",
    1,
    "only deletes the libraries' own cache folders at launch (libraryCaches.ts)",
  ],
  [
    `${APP}/src/features/diffs/nativeReviewDiffTrace.ts`,
    "Paths.document",
    1,
    "opt-in diagnostics turned on at bundle time; ids and hashes only, never source or payloads",
  ],
  // The share inbox: the extension queues each share in Shares-v2/ in the App Group, protected at
  // creation and excluded from backup; the app stores it in the encrypted database, then deletes it.
  [
    `${APP}/plugins/share-extension/ShareIntoViewController.swift`,
    "App Group container",
    1,
    "the share extension writes its queue there, protected and out of backups",
  ],
  [
    `${APP}/plugins/share-extension/ShareIntoViewController.swift`,
    "iOS file write",
    5,
    "a share's folder, files (created protected, then written from the file opened) and manifest in Shares-v2",
  ],
  [
    `${APP}/src/features/sharing/IncomingShareProvider.tsx`,
    "Paths.document",
    1,
    "recognises the app's own copies, to delete them",
  ],
  [
    `${APP}/src/features/sharing/IncomingShareProvider.tsx`,
    "Paths.cache",
    2,
    "recognises the app's own copies, to delete them, and deletes expo-sharing's stale copies",
  ],
  [
    `${APP}/src/features/sharing/IncomingShareProvider.tsx`,
    "App Group container",
    2,
    "reads and deletes the share extension's queue",
  ],
  // Library patches that move the libraries' own copies into the purged cache, or delete them.
  // A patch's removed and context lines count too.
  [
    "patches/expo-paste-input@0.2.2.patch",
    "Android app directory",
    8,
    "moves pastes from the cache root into the purged cache's noli-composer-paste",
  ],
  [
    "patches/expo-paste-input@0.2.2.patch",
    "iOS app directory",
    1,
    "the purged cache's noli-composer-paste, made with protection complete",
  ],
  [
    "patches/expo-paste-input@0.2.2.patch",
    "iOS file write",
    2,
    "creates noli-composer-paste in the purged cache, or in tmp failing that",
  ],
  [
    "patches/expo-paste-input@0.2.2.patch",
    "iOS temporary directory",
    4,
    "tmp/noli-composer-paste, the fallback the app purges, and the bare-tmp writes it replaces",
  ],
  [
    "patches/expo-document-picker@58.0.5.patch",
    "iOS temporary directory",
    1,
    "deletes the picker's Inbox copy once its own copy is made",
  ],
];

// Patches change dependencies' code the app ships, so both kinds of pattern search them.
const PATCHES = tracked("patches").filter((file) => file.endsWith(".patch"));
const SCRIPT_FILES = [
  ...tracked(`${APP}/src`, `${APP}/modules`),
  `${APP}/index.ts`,
  ...PATCHES,
].filter(
  (file) =>
    /\.(?:[cm]?[jt]sx?|patch)$/.test(file) &&
    !/\.test(?:-support)?\.[cm]?[jt]sx?$/.test(file) &&
    !/\/(?:Tests|TestHost|androidTest|test|vendor|build|\.cxx|nitrogen|node_modules)\//.test(file),
);
const NATIVE_FILES = tracked(`${APP}/modules`, `${APP}/plugins`, "patches").filter(
  (file) =>
    /\.(?:swift|kt|java|mm?|c|cc|cpp|h|hpp|patch)$/.test(file) &&
    !/\/(?:Tests|TestHost|androidTest|test|vendor|build|\.cxx|nitrogen)\//.test(file),
);

for (const [kind, writers] of [
  ["script", SCRIPT_WRITERS],
  ["native", NATIVE_WRITERS],
] as const) {
  for (const [name, pattern, planted] of writers) {
    for (const text of planted) {
      check(
        occurrences(stripComments(text), pattern).length === 1,
        `control: the ${kind} pattern for ${name} catches ${text} once`,
      );
    }
  }
}
const COMMENTED =
  "// Paths.document\n/* cacheDir and\n FileManager.default.moveItem(at: a, to: b) */";
check(
  [...SCRIPT_WRITERS, ...NATIVE_WRITERS].every(
    ([, pattern]) => occurrences(stripComments(COMMENTED), pattern).length === 0,
  ),
  "control: a writer named only in a comment is not counted",
);
check(
  occurrences(
    stripComments('const url = "https://example";\nPaths.document'),
    /\bPaths\.document\b/g,
  ).join() === "2",
  "control: a string holding // is not a comment, and line numbers survive the stripping",
);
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
    const text = stripComments(NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8"));
    for (const [name, pattern] of writers) {
      const lines = occurrences(text, pattern);
      if (lines.length === 0) continue;
      const where = `${file} names ${name} on line${lines.length === 1 ? "" : "s"} ${lines.join(", ")}`;
      const allowed = ALLOWED.find(([path, writer]) => path === file && writer === name);
      if (allowed === undefined) {
        check(
          false,
          `${where}: seal it, move it into the encrypted database or the purged cache, or list it with its reason in scripts/check-writers.ts`,
        );
        continue;
      }
      used.add(`${file}\0${name}`);
      const [, , count, reason] = allowed;
      check(
        lines.length === count,
        lines.length === count
          ? `${where}: ${reason}`
          : `${where}, but ${count} ${count === 1 ? "is" : "are"} listed: check each one, then update the count in scripts/check-writers.ts`,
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
