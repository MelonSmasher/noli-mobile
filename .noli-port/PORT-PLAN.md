# Noli Mobile on T3 Code's mobile app: port plan

Written 2026-12-16. It plans the move of Noli Mobile from its own app, which speaks Noli 0.1.x's protocol through a Rust client, onto a renamed fork of T3 Code's mobile app that talks to Noli 0.2 (the T3 Code fork) over Noli Mesh only. It is the mobile counterpart of Noli's `.noli-prototype/PORT-PLAN.md`. Where that plan records a decision about mobile, this plan follows it.

## How to read this

- **Paths.**
  - `noli:` is `MelonSmasher/noli` at `main`, commit `64909f70` (version 0.2.0, on upstream v0.1.16).
  - `t3:` is `pingdotgg/t3code` at the stable tag `v0.1.16` (`64fe9a63`).
  - `mc:` is `MelonSmasher/noli-mesh-core` at `v0.2.0`.
  - `old:` is this repository at `master`, commit `1e7776d` (Noli Mobile 0.1.2).
  - A path with no prefix is in the new tree this plan builds.
- **`[INFERENCE]`** marks a claim taken from reading around the code, not from reading or running the thing itself. Each one is a check to make before building on it. Section 12 lists them.
- **Sizes.**
  - S: one seam and a new file or two.
  - M: a new module or feature with UI and tests.
  - L: a new subsystem.
  - XL: several subsystems.

## 1. Decisions

### 1.1 Made by the owner

| #   | Decision                                                                                                                                                                                                                                                                                                                    | Source                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| O1  | The phone app is based on T3's mobile app and built outside the Noli repository.                                                                                                                                                                                                                                            | `noli:` port plan §1.13, §10   |
| O2  | **Noli Mesh is the only remote route.** No T3 Connect, relay, Clerk accounts, direct host-and-code pairing, SSH or LAN pairing.                                                                                                                                                                                             | owner, this plan               |
| O3  | **No telemetry, and nothing phones home.** No crash reporting, traces, analytics, OTA updates or release checks.                                                                                                                                                                                                            | owner, this plan               |
| O4  | **Noli's design language.** On iOS the system chrome stays native: navigation bars, tab bar, split view and system sheets, which are glass because the OS draws them. Everything the app draws itself takes Noli's look.                                                                                                   | owner, 2026-12-16              |
| O5  | **Carry four features from old Noli Mobile:** Radio; Open VSX themes plus the Day and night appearance; the encrypted local cache; QR pairing.                                                                                                                                                                              | owner, 2026-12-16              |
| O6  | **First run covers phone setup only:** Welcome → Join Noli Mesh → pick a machine → compare emoji → approve on the machine → Chats.                                                                                                                                                                                        | owner, 2026-12-16              |
| O7  | **Upstream's UI stays intact and Noli's style goes into it.** Restyle what upstream already shows, in the places and states it shows it. Add an element or change when something displays only for a Noli feature.                                                                                                       | `noli:AGENTS.md` (2026-12-13)  |
| O8  | **Nothing replaces remote push in the first version.**                                                                                                                                                                                                                                                                      | `noli:` port plan §10          |
| O9  | **Mesh Core changes are made as needed,** without asking.                                                                                                                                                                                                                                                                   | `noli:` port plan revision 11  |
| O10 | **0.2.0 starts fresh.** On first launch it wipes everything 0.1.x left: the cache, drafts, attachments, keys and the Mesh node identity. Only the owner ever installed 0.1.x. | owner, 2026-12-18 |

### 1.2 Made by this plan

Each is argued in the section named. The owner can overturn any of them.

1. **Fork `t3:apps/mobile`, not `t3:apps/mobile-nitro`** (section 3.1).
2. **Consume Noli's packages through a git submodule.** It may pin any commit on Noli's `main`, since Noli has no release tag yet. Do not publish the packages (section 4.1).
3. **Mesh transport is the desktop's design, and it fails closed** (section 5):
   - a loopback listener per paired machine that makes one forwarded Mesh dial per connection;
   - a session minted over an unforwarded dial, in native code.
   - This needs one Mesh Core addition: `noli_mesh_dial_forwarded` in the C ABI. The desktop server proves its own helper honours the mark by checking the helper's stamped version at startup.
   - Each listener is bound once per process and refuses connections until a fresh session grant from this process proves the machine honours the forwarded mark. Only then does it forward. An unforwarded listener never exists, not even in a spike.
   - Paired machines are registered once per process and kept registered. In client-runtime, removing a registration clears that machine's drafts and outbox.
   - A paused Mesh machine uses a first-class *suspended* state, added to client-runtime on the Noli side. It does not overload the incompatible-client block.
4. **Take upstream's toolchain:** pnpm, Vite+ (`vp`), Vitest, Oxlint and effect-tsgo. Retire bun, Jest and ESLint (section 4.3).
5. **Keep this repository's build and release pipeline:** GitHub Actions, xcodebuild to TestFlight, Gradle to Play internal. Do not take EAS cloud, an EAS project or OTA updates (section 10).
6. **Keep the store identity:**
   - bundle ids `codes.noli.mobile`, `.dev` and `.preview`;
   - schemes `noli`, `noli-dev` and `noli-preview`;
   - the share extension `${bundleId}.expo-sharing-extension` and App Group `group.${bundleId}`, per variant as in `old:` (the App Group at `old:app.config.ts:218-224`, the extension target at `old:plugins/withNoliShareExtension.cjs:7`). Production is `codes.noli.mobile.expo-sharing-extension` and `group.codes.noli.mobile`. Upstream would make the extension `.sharing`, which is a new signing identity;
   - a Noli Expo slug in place of upstream's;
   - the signing keys.
7. **Version 0.2.0,** matching the desktop's 0.2.0. Keep the build-number formula from `old:app.config.ts`.
8. **Minimum OS:**
   - iOS 18.0, upstream's floor. Old Noli Mobile allowed iOS 17, so iOS 17 phones are dropped.
   - Upstream's on-device dictation needs iOS 26 (`t3:apps/mobile/modules/t3-voice-transcription/ios/T3VoiceTranscriptionModule.swift:9-26`). On iOS 18–25, and on Android once ML Kit is removed, dictation runs on a paired machine chosen in Settings → Voice (section 3.3). Dictation without a connected machine is lost there; 0.1.x had it on-device.
   - Android API 26, Mesh Core's floor; upstream's is 24.
9. **iPad and foldable layouts stay,** because upstream's UI stays intact (O7). Old Noli Mobile was phones-only and portrait-only.
10. **Work runs as on the desktop:**
    - a `staging` branch, promoted to `master` in trains;
    - tests written with each change and run in bulk at promotion. A PR runs only the cheap static checks (section 10.5);
    - the new tree replaces `master` at the cut-over.
11. **The preview tunnel is off in v1** (section 5.6). Upstream's SOCKS proxy accepts any local connection without authentication, then asks the app for authenticated tunnel access on that connection's behalf. Another app on the phone could use it to reach development servers on a paired machine. The preview entry is removed at registration, and the tunnel returns once its proxy authenticates its client.

### 1.3 Names

The owner's names map to the code like this:

| Owner's name             | In the UI                                                                                                                       | In the code                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| "design auto inference"  | **Auto.** The model picker entry is "Auto" ("Chooses a model and effort for this task"). The effort choice "Auto" is separate. | `AUTO_MODEL_SELECTION`, `OrchestrationV2AutoModelChoice`, `AutoEffortPolicy` (`noli:packages/contracts/src/autoSelection.ts`)    |
| "Prewalk"                | **Plan first.** Rows read "Plan on" and "Implement on". The Settings section is still titled "Prewalk".                         | `PrewalkPolicy`, `run.prewalk-ended`, `planFirst` on start-turn                                                                   |
| "model routing"          | **Routing** and **{provider} accounts** in Settings → Providers. The fallback setting is "When an account reaches its limit".  | `accountRouting.ts`, `accounts.*` RPCs, `onUsageLimit`                                                                            |

## 2. What exists today

| Codebase                     | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `t3:apps/mobile`             | Expo SDK 58, RN 0.88.1, React 19.3, React Compiler, Effect 4.2. About 2,000 files: 1,228 source files (about 194k lines) and 281 test files. 12 native modules and 13 config plugins. Imports 177 of client-runtime's 200 subpaths. uniwind themes are generated from `@t3tools/shared`. GT i18n in 11 locales. Ships to both stores as app version 2.5.0.                                                                                                                       |
| `t3:apps/mobile-nitro`       | A trial port to Margelo's Nitro UI. iOS comes first; Android is largely stubs. It is not standalone: it uses `apps/mobile`'s catalogs, theme, assets and native sources. Upstream is moving it fast.                                                                                                                                                                                                                                                       |
| `noli:` (0.2.0, unreleased)  | T3 v0.1.16 renamed to Noli. Removed: telemetry, T3 Connect, relay, Clerk, SSH, the Tailscale package, LAN pairing and direct endpoints. The server listens on 127.0.0.1 only. Noli Mesh is the remote route. Its packages are `private` and unpublished. `apps/mobile` and `apps/mobile-nitro` were deleted (`REMOVED_PATHS`). No release tag yet, only `qa-0.2.0-nightly.*`.                                                                                       |
| `mc:` (v0.2.0)               | A Tailscale node in a library. The phone build is controller-only and never listens. C ABI 2 (`bindings/c/noli_mesh.h`); iOS 17+ xcframework, Android API 26+ AAR. `noli_mesh_dial` returns an AF_UNIX socketpair fd. ABI 2 adds `noli_mesh_dial_forwarded`, whose streams the machine sees as forwarded (Go's `Node.DialForwarded`); ABI 1 (rc.9 and earlier) had no forwarded flag. |
| `old:` (0.1.2)               | Noli Mobile on Noli 0.1.x's protocol: `@melonsmasher/noli-contracts` 0.1.0, plus a Rust `noli-client-mobile` reached through JNA and UniFFI. Mesh Core v0.1.0 lives inside `modules/noli-runtime`. Nine native modules. Strong infrastructure: signing, reproducible prebuild, 16 KB pages, one Go runtime, licences, Maestro, XCUITest. Phones home to nothing.                                                                                                                 |

## 3. Base and scope

### 3.1 Why `apps/mobile`

- It is the app that ships: store presence, Android parity and every pipeline.
- Nitro cannot stand alone: it borrows `apps/mobile`'s catalogs, theme, assets and native code.
- The Mesh work sits at client-runtime's connection-registration seam, which Nitro shares unchanged (`t3:apps/mobile-nitro/README.md`). If upstream ever switches to Nitro, the seam carries over.

### 3.2 The upstream tag

- **The app takes the same upstream stable tag that Noli has merged.** That is v0.1.16 today.
- client-runtime changed heavily on upstream `main` after v0.1.16 (299 files, +44.5k/−32.6k).
- Never cherry-pick a newer upstream mobile feature. It arrives when Noli takes the release that carries it (`noli:.noli-prototype/UPSTREAM.md` §4).

### 3.3 Upstream mobile features: keep, drop or adapt

Seeded from reading `t3:apps/mobile/src/features`. Keep it as `.noli-port/upstream/decisions.md`, in the desktop's format.

| Area                                                                                             | Decision                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home, workspace shell, threads, composer, git sheets, review and diffs, files, terminal          | **Keep.**                                                                                                                                                                                                                                                       |
| PRs, Issues, Workflows, Usage, scheduled tasks, projects                                         | **Keep.** The Noli server keeps `issue`, `workflows`, `scheduledTasks` and `preview` (`noli:apps/server/src`).                                                                                                                                                   |
| Local preview tunnel (`features/browser` tunnel tab, `t3-preview-tunnel`) | **Off in v1** (decision 11). The native module is left out of autolinking, so every static path to it is cut too:<br>• `Stack.tsx:66` and the `ThreadLocalPreview` route;<br>• `ThreadRouteScreen.tsx:151` → `thread-inspector-preview.tsx:6,59` → `LocalPreviewRouteScreen` → `TunnelWebView.tsx:34-38`, which calls `requireNativeModule` when it loads.<br>The inspector's local-preview branch goes. `useOpenLocalPreview` (called from `ThreadFeed.tsx:3738,3910` and `BrowserTabMenu.tsx:166`) returns "unavailable" instead of navigating. The server-browser path stays. The source stays, so upstream merges stay clean. |
| Device mirror and server browser streams (`features/devices`, `PreviewStreamWebView`)            | **Keep.** The Noli server still serves both. They use the prepared connection and a `wsTicket`, not the SOCKS proxy.                                                                                                                                               |
| Voice input and read-aloud | **Keep upstream's, without ML Kit, and with nothing going from the phone to a provider directly** (coordinator, 2026-12-18, correcting this row's earlier "without cloud destinations"). Upstream's Android engine links Google's ML Kit GenAI speech recognizer (`t3-voice-transcription/android/build.gradle:21`). Remove it, but keep the module's `decodeRecording` (`T3VoiceTranscriptionModule.kt:110`). Dictation and read-aloud run on-device where a private engine exists. Otherwise they run on a paired machine the user chooses, including that machine's cloud engines when configured: `transcribeCloudPcm` and the cloud read-aloud calls go to the machine's routes, which hold the keys and call the provider, as on the desktop (Noli port plan §11.2). With no voice grant, upstream picks on-device transcription (`voiceDestination.ts:262-280`), so on Android, and on iOS below 26, nothing is preselected and no audio goes to a machine the user did not pick. Any speech path that reaches a provider from the phone itself, or through the relay or T3 Connect, is cut (O2, O3). The one exception is a sign-in the user starts: OpenRouter's sign-in opens OpenRouter in the system browser, as on the desktop, and the key it makes is stored on the machine. The Google-specific unavailable message is removed too. `old:modules/noli-voice` is retired. |
| Share extension and share inbox | **Keep `old:`'s extension controller with upstream's share UI.** `old:plugins/withNoliShareExtension.cjs:11-19` replaced expo-sharing's template because that template keeps every share under one key, so a second share replaces the first. `old:`'s controller also excludes files from backup and protects them as it writes them (`ShareIntoViewController.swift:56-58`). It writes to `Shares-v2/` (section 6.1), and upstream's `IncomingShareProvider` reads that queue on iOS. The controller opens `<scheme>://share` (`ShareIntoViewController.swift:172`), so the app's link handling absorbs that link with no unmatched-route error. Android keeps expo-sharing's intents. |
| Hardware keyboard and command palette (`features/keyboard`)                                      | **Keep upstream's.** Retire `old:modules/noli-composer-keys`.                                                                                                                                                                                                     |
| Cloud: `features/cloud`, Clerk, Connect onboarding, device approval, `T3ConnectProfilePage`      | **Drop** (O2).                                                                                                                                                                                                                                                  |
| Direct pairing and the rest of the old connection layer: `ConnectionsNewRouteScreen`, `pairing.ts`, `devAutoConnect.ts`; in `connection/storage.ts`, the DPoP token store and `putRemoteDpopTokenInCatalog`; in `connection/platform.ts`, `CloudSession`, `RelayDeviceIdentity`, `SshEnvironmentGateway` and the `relay` import; in `lib/runtime.ts`, `Dpop`, `ManagedRelayLayer` and `resolveCloudPublicConfig`; in `App.tsx`, `DEFAULT_HOSTED_APP_URL` | **Drop** (O2). Mesh pairing replaces it (section 7). These are cut where they are registered, and M1 is sized for that connection-layer surgery. |
| Learned routes UI (`EnvironmentRoutesSection`)                                                   | **Drop.** Noli removed `directEndpoints`, so nothing is learned.                                                                                                                                                                                                 |
| Linked threads and peer links (`state/{linkedThread,peerLinks,peerPairingCode}`)                | **Adapt.** Noli kept `peerLinks` and `peerPairingCode` for links and "App sign-in". Keep whatever compiles against `noli:packages/client-runtime`.                                                                                                                |
| Guest share, feedback, `outdatedServerUpdate`, provider install and update                       | **Drop.** The RPCs are gone from Noli. Mesh server update replaces the update prompts (section 8).                                                                                                                                                                 |
| Push: `agent-awareness`, `t3-agent-notifications`, `expo-notifications`, Live Activities, widgets (`expo-widgets`), `t3-widget-expiry`, `t3-subscription-widget` | **Drop** (O8). `expo-notifications` brings Firebase Messaging on Android and the push entitlement on iOS, so it goes too, along with the notification settings screen. Local notifications while the app runs are out of scope for v1. |
| `features/updates` (expo-updates), `features/observability`, crash opt-in in Diagnostics, system picture in picture | **Drop** (O3). The Diagnostics page goes whole (coordinator, 2026-12-18): it held only the OTA crash log, the crash-report opt-in and the traces switch. Picture in picture is cut because Mesh suspends in the background: its props and handlers in `PreviewStreamWebView.tsx` go, and every WebView refuses it. `expo-audio` background playback stays on for read aloud and Radio (coordinator, 2026-12-18), and the `audio` background mode serves both. Read aloud that a machine serves streams over the Mesh loopback, which refuses in the background (section 5.2), so it stops when its buffer runs out; on-device voices keep playing. On Android this declares `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, which the Play Console declaration in M4 has to cover. |
| `features/showcase`, `scripts/mobile-showcase*` | **Drop.** Store screenshots come from `old:`'s brand gallery and device helpers (section 10). |

The nine v0.1.16 mobile features the desktop dropped as "Mobile apps only" (`noli:.noli-prototype/upstream/decisions.md`) arrive with the base, so they are kept:

- `a7abd4520`, `9e3d84f81`, `ed478ae0a`, `249c01bb1`, `e941ec9f4`, `1efd5421a`, `5f21365ee` (and the mobile halves of `1e53a999a` and `db982ed7f`);
- the two Nitro ones (`348bf5c2d`, `3e503945c`) do not apply;
- `0eba1f173` (Connect sign-in) stays dropped.

## 4. Repository and toolchain (workstream RT, L)

### 4.1 Layout

```
noli-mobile/
  noli/                     git submodule: MelonSmasher/noli at a pinned commit or tag
  apps/mobile/              the renamed fork of t3:apps/mobile, the only app
    modules/noli-mesh/      new: Mesh Core plus the loopback forwarder (section 5)
    modules/noli-vault/     carried from old: (section 9.3)
    modules/noli-radio/     carried from old: (section 9.2)
    modules/noli-storage/   carried from old: no-backup directories
    modules/noli-qr-scanner/ carried from old: ZXing scanning, no Play services (section 9.4)
    modules/noli-*/         upstream's t3-* modules after the rename
  pnpm-workspace.yaml       generated: Noli's file plus a mobile overlay (below)
  native, assets, packages, tsconfig.*.json   symlinks into noli/, for upstream's paths relative to the repo root
  patches/                  upstream's mobile patches; Noli's stay in noli/patches/
  scripts/                  sync, fetch and gate scripts
  .noli-port/               this plan, upstream records, the outbound allowlist
```

**Why a submodule, not published packages:**

- `@noli/client-runtime`, `@noli/contracts` and `@noli/shared` are `private`. Their exports point at `./src/*.ts`.
- client-runtime's closure is 26 workspace packages: the provider, source-control, secret-provider and issue-tracker packages, all on `catalog:` versions.
- Publishing them means changing Noli's release workflow and keeping 26 versioned packages in step.
- A submodule pins exactly what the server was built from. It also brings `scripts/rebrand.ts`, the identity check and `assets/` with it.

**What the root must supply for Noli's packages to resolve** `[INFERENCE: spike S1]`:

- **A generated `pnpm-workspace.yaml`.** `scripts/sync-workspace.ts` builds it from `noli:pnpm-workspace.yaml` plus a mobile overlay taken from `t3:pnpm-workspace.yaml`, and fails on any conflict. Merging the catalog is not enough: upstream's mobile build depends on the rest of the file.
  - **`overrides`:** `@react-navigation/core` 7.24.0 (an older core crashes every native stack at launch), `expo-modules-core`, the React Native libraries and `@react-native/metro-config` (`t3:pnpm-workspace.yaml:115-232`).
  - **`packageExtensions`, `peerDependencyRules`** for the screens fork, **`allowBuilds`** for the markdown fork tarball, and **`strictPeerDependencies: true`** (`:13`, `:234`, `:333-346`).
  - **Noli's own overrides:** the Effect pins and the Claude Agent SDK binary cuts (`noli:pnpm-workspace.yaml:88-160`).
  - **Patch paths** rewritten to `noli/patches/` for Noli's patches.
  - **Workspace members:** `apps/mobile` and client-runtime's closure, listed directly as `noli/packages/<member>`, never through the `packages` symlink, so pnpm and Metro see one real path. That is 29 members, not 26: pnpm also needs the workspace targets of devDependencies, namely `effect-acp`, `provider-testing` and `source-control-testing` (S1). `noli/.repos/` is excluded from Metro, `tsc` and Oxlint.
  - **S1 checks** that `git status` inside `noli/` stays clean after install. Noli ignores the `node_modules` that pnpm writes there.
- **Patches, the pnpmfile and the lockfile** (all found by S1):
  - Upstream's 20 mobile patches are carried. Noli's patches are rewritten to `noli/patches/`, except five that nothing in the closure uses (`@ff-labs/fff-node`, `app-builder-lib`, `dbus-next`, `knip`, `node-pty`); pnpm fails on unused patches. The two repositories' shared patches are byte-identical. `@exodus/bytes` gets its patch back.
  - `.pnpmfile.cjs` is a **copy**, not a symlink: it finds `apps/mobile` through `__dirname`. It keeps the guard for the two pingdotgg fork tarballs in `apps/mobile/deps/`.
  - `pnpm-lock.yaml` is seeded from upstream's renamed lockfile. A fresh resolve drifts past upstream's pins, for example `@tabler/icons-react-native` 3.44 → 3.59, and adds type errors upstream never had.
- **Lint:** `oxlint-plugin-noli` is not under `packages/`, so it is referenced by path. The mobile lint rules Noli removed from it (`noli:scripts/lib/rebrand-table.ts:259-264`, including `no-ambiguous-detail-navigation`) come back in this repository.
- **Upstream's paths relative to the repo root.** Upstream assumes it sits inside T3's monorepo:
  - `app.config.ts` imports `scripts/lib/{brand-assets,public-config}.ts` and reads the root `.env*`;
  - `metro.config.js` imports the root third-party-licences generator and its config, and watches `packages/client-runtime/src/{device,preview}`;
  - `brandAssets.ts` requires `assets/{dev,nightly,prod}`;
  - `tsconfig.json` extends the root `tsconfig.effect.json`; `vite.config.ts` uses `packages/shared` test setup; `gt.config.json` scans `packages/*`;
  - `t3-voice-transcription` symlinks `native/apple-speech`, and `t3-terminal`'s CMake and build scripts climb to `native/libghostty-vt` (`android/src/main/cpp/CMakeLists.txt:16`).
  - **Directories and config files** are reached through root symlinks: `native → noli/native`, `assets → noli/assets`, `packages → noli/packages`, `tsconfig.*.json → noli/`. The `packages` symlink exists only for upstream's relative paths (tsconfig, `gt.config.json`, test setup), which then resolve unchanged `[INFERENCE: S1 checks that Metro, pnpm and tsc follow the symlinks]`.
  - **Scripts:** `brand-assets.ts` and the licence generator are one-line re-exports from `noli/scripts/lib/`; Noli's copies are identical to upstream's renamed ones. The licence generator must be a re-export, because it resolves paths relative to its own file. The root also needs its own `third-party-licenses.config.json` and `third-party-licenses/`, because Noli's config has dropped the mobile notices (uitextview, the Expo text editor, wasm2c). `public-config` shrinks to nothing, because no public service is configured.
  - **Formatting:** the root carries Noli's `fmt` block, or `vp fmt` runs with its defaults.
- **Metro and GT scope.**
  - Upstream's Metro watches the whole workspace root and blocks only `.t3/` (`t3:apps/mobile/metro.config.js:22-31`). With the submodule it would watch all of Noli. Its `blockList` gains `noli/apps/`, `noli/evals/`, `noli/.repos/`, `noli/native/` and `noli/scripts/`.
  - `gt.config.json` drops its `../mobile-nitro/src` entries (`gt.config.json:6,10`).
- **The Node version:** Node 26.14.0, which is Noli's engine.
- **Config plugins.** `expo-secure-store` comes out of `app.config.ts`'s `plugins`; the package stays. Its plugin sets the Android backup attributes (`t3:apps/mobile/app.config.ts:376`). `old:plugins/withNoBackupStorage.cjs:69-81` throws when they are already set, which breaks prebuild, and it already excludes every backup domain.

### 4.2 The rename

Noli's own table cannot run on the app:

- its `REMOVED_PATHS` deletes `apps/mobile/` (`noli:scripts/lib/rebrand-table.ts`);
- its `I18N_APPS` re-keys only the web and desktop catalogs.

Before Noli #320, `check-identity.ts` also resolved its root from its own location, listed that repository's tracked files and scanned only the server and desktop builds. So the fix started in Noli.

- **Noli-side change (S), done in Noli #320** (on Noli `staging`; the submodule pins `59dd804`, which also carries #321): `rebrand.ts` and `check-identity.ts` take a table module and a root. `rebrand.ts` also takes an optional tools root, and looks for `gt` at `<tools root>/node_modules/.bin/gt`, then at `<tools root>/apps/web/node_modules/.bin/gt`. Noli's own runs keep their table.
- **This repository's table** is `scripts/lib/rebrand-table-mobile.ts`. It reuses Noli's ordered text rules (`CONTENT_RULES`, `SEQUENCE_SAFE_RULES`, `PROTECTED_TEXT`), so the names stay identical.
- It brings its own:
  - removed and kept paths;
  - an empty catalog list, so a rename with it never re-keys in the upstream tree (the catalogs, `apps/mobile/src/i18n/translations`, are re-keyed here);
  - bundle-id rule;
  - built roots: the JS bundle, Info.plist and other plists, AndroidManifest and string resources.
- The upstream sync in section 11 uses the same table.
- **Tools.**
  - `rebrand.ts` takes a table module (`--table`) and a tools root (`--tools-root`); `check-identity.ts` takes a table and a root.
  - **A tools root does not make `gt` read Noli's packages** (corrected after Noli #320). `rebrand.ts` runs `gt generate` in the tree it renames, scanning that tree's own `packages/`, which are upstream's renamed copies. So the mobile table gives the rename no catalogs (an empty `I18N_APPS`), and the import (`scripts/import-upstream-mobile.ts`) re-keys them in this repository with its own step, below. The tools root here only supplies the formatter.
  - **Extraction.** The rename runs on a whole upstream tree. Only `apps/mobile/`, its patches, the licence config with its notices (`third-party-licenses.config.json`, `third-party-licenses/`) and, with `--seed-lockfile`, the lockfile are copied into this repository. Nothing else from that tree lands here.
  - **Re-keying.** The GT catalogs are re-keyed in this repository, not in the upstream tree. There, through the `packages` symlink, `gt` reads Noli's client-runtime and shared. In the upstream tree it read upstream's renamed copies instead: S1 counted 132 stale messages and 19 of Noli's missing.
  - **Licence files.** `KEPT_PATHS` keeps `LICENSE` files from moving, so a module's licence would stay in its old `t3-*` folder while the renamed config points at `noli-*`. A kept licence follows its renamed folder.
  - **Notices and vendored code.** Of licence and notice files, Noli's `KEPT_PATHS` keep only those named `LICENSE*` and `NOTICE*` and the `third-party-licenses/` folder (they also keep patches, tarballs and Noli's own tools). The mobile table also keeps `THIRD_PARTY_NOTICES.md` (the terminal module's and the fonts') and every module's `Vendor/` byte for byte. The rename once changed a `t3` macro parameter in vendored C, which then failed to compile.
  - **Bootstrap.** The rename moves files (`noli:scripts/rebrand.ts:284-297`), so the full pass never re-runs on its own output. The bare pass (`--bare`, or any run before this repository is installed) gives the rename no tools root, so nothing is formatted or re-keyed, and it alone takes `--seed-lockfile`:
    1. Run the bare pass on a fresh upstream tree, and stage its output here.
    2. Install this repository.
    3. Run the full pass on a **fresh** upstream tree, with this repository as the tools root, then re-key the catalogs here.

The mobile table:

- **`REMOVED_PATHS`:**
  - `features/cloud`, `features/updates`, `features/observability`, `features/agent-awareness`;
  - the cloud connection rows;
  - the push, widget and subscription modules;
  - `scripts/{upload-sourcemaps,sourcemap-upload}.mts`, `eas.json`, `clerk-theme.json`.
- **Identifiers the shared rules get wrong.**
  - `com.t3tools.t3code` → `codes.noli.mobile`. The shared rule maps it to `codes.noli`, which would create a new store listing.
  - The share extension: `${bundle}.sharing` → `${bundle}.expo-sharing-extension` (decision 6).
- **Account fields.** The shared rules turn several of these into values that look right but are wrong, and the identity check cannot catch them because none contains "T3" (S1). Examples: an EAS owner `melonsmasher` on T3's `projectId`; T3's `appleTeamId`; `clerk.noli.codes` and `app.noli.codes` associated domains; Gradle groups `com.noli.*`. The mobile table sets or deletes each explicitly:
  - `slug` becomes a Noli value;
  - delete EAS `projectId` and `owner`;
  - `appleTeamId` (comes from the environment, as in `old:`);
  - `ascAppId`;
  - Clerk `relyingParty`;
  - associated domains (`applinks:app.t3.codes`, `webcredentials:clerk.t3.codes`);
  - the Android `autoVerify` filter for `app.t3.codes`.
- **The preview tunnel's `t3lo.test`.** The rule ships now so the identity check passes. The length test waits until the tunnel returns.
  - It is a stand-in for `localhost` and must stay exactly 9 bytes, because the tunnel swaps it inside plain-HTTP byte streams (defined in `t3:apps/mobile/modules/t3-preview-tunnel/ios/T3TunnelWebView.swift:355`, used in `T3SocksListener.swift`).
  - The rule `t3(?=[a-z])` (`noli:scripts/lib/rebrand-table.ts:532`) would make it `nolilo.test`, 11 bytes.
  - Map it with an ordered rule, `t3lo\.test` → `noli.test` (9 bytes), placed ahead of that rule. `PROTECTED_TEXT` would leave it unrenamed (`noli:scripts/rebrand.ts:50-64`), and the identity check would fail.
- **Native names change in lockstep.** `t3-terminal`'s JNI symbols (`Java_expo_modules_t3terminal_GhosttyBridge_*`) must rename together with its Kotlin package, and its `"T3VT"` magic comment goes too (`t3:apps/mobile/modules/t3-terminal/android/src/main/cpp/t3_terminal_jni.cpp:13`). The first native Android build in M1a checks that it still links.
- **Never copy upstream's `.env.example`.** It carries T3's production Clerk key and `relay.t3.codes`.
- **Identity check.** Noli's `check-identity.ts`, given the mobile table and this repository's root, runs over the tree and the built artifacts.
  - Noli's built-file pattern takes no plists or bundles (`BUILT_EXTENSIONS`, `noli:scripts/lib/rebrand-table.ts:598`), the built `Info.plist` is binary, and a Hermes bundle is bytecode. So:
    - the mobile table adds `.plist`, `.pbxproj`, `.jsbundle` and `.bundle`;
    - plists are converted to text (`plutil -convert xml1`) before the scan;
    - the check scans the JavaScript bundle before Hermes compiles it. `old:`'s built-brand check stays until the new check is shown to cover the same artifacts.

### 4.3 Toolchain

**Take upstream's:** pnpm, `vp`, Vitest (`unit` and `react` projects), Oxlint with `oxlint-plugin-noli`, effect-tsgo, and GT i18n (`gt.config.json` scanning `apps/mobile/src`, `noli/packages/client-runtime` and `noli/packages/shared`).

**Retire:** bun, Jest (including `jest.android-sdk.config.js` and `jest.screenshots.config.js`), ESLint, `bun.lock` and the `old:` check scripts. Each check is ported to `vp` (section 10).

### 4.4 Branches and cut-over

- Build on `staging`. The first commit replaces the tree. `old:` stays in history.
- `master` takes `staging` at the cut-over, which is the 0.2.0 release (section 11, M4).
- Until then, `master` keeps building 0.1.x if a fix is needed.

## 5. Mesh transport (workstream MX, XL)

### 5.1 How the desktop does it

The phone copies this design.

1. **One loopback port per paired machine.**
   - `noli:apps/server/src/mesh/MeshForward.ts` opens one `127.0.0.1:0` listener per paired machine, with `pauseOnConnect`.
   - Each accepted TCP connection triggers `control.dial(instanceId, { forwarded: true })` through the Mesh helper. The two sockets are then piped both ways.
   - A denied dial is answered with a plain `HTTP/1.1 403` so the opener sees why.
2. **The session comes from a separate dial, not through the port.**
   - `Mesh.openRoute` (`noli:apps/server/src/mesh/Mesh.ts:392-460`) makes an **unforwarded** dial and POSTs `/api/mesh/session`.
   - The body is `{ protocol: {min: 2, max: 2}, clientVersion, clientKind }`.
   - The paired server answers on the Mesh identity alone:
     - `200 {bearerToken}`;
     - `409` with which side must update;
     - `403` if no grant exists.
3. **The receiving server guards identity-only paths.**
   - `noli:apps/server/src/mesh/http.ts:71-109` refuses the session, update, fleet-replica and MCP decision and token paths on **forwarded** streams.
   - It does so because "anything that can open the controller's loopback port carries that identity".
   - Over the Mesh ingress, every other path a controller may use is `/ws`, `/api/*` (except `/api/hooks/` and most of `/api/auth/`), `/.well-known/noli/environment` and the MCP link paths.
4. **The client registers an ordinary bearer connection.**
   - `noli:apps/web/src/mesh/routes.ts` (407 lines) registers a `BearerConnectionRegistration` on `http://127.0.0.1:<port>` with `connectionId` `mesh:<instanceId>` (`noli:packages/client-runtime/src/connection/mesh.ts`).
   - A refused session registers paused with a version-skew error, so its remote update stays reachable.
   - The route is reopened every 20 s and on Mesh status changes.

### 5.2 The phone's version

| Piece             | Desktop                                            | Phone                                                                                                                                                                                                                                                             |
| ----------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mesh node         | `noli-mesh` helper process, over IPC               | Mesh Core linked into the app through the C ABI (`modules/noli-mesh`)                                                                                                                                                                                              |
| Forwarded dial    | `control.dial({forwarded: true})`                  | **`noli_mesh_dial_forwarded`**, a new C ABI function (section 5.3)                                                                                                                                                                                                 |
| Loopback listener | Node `net.Server` in the local server              | Native. iOS: `NWListener` on `127.0.0.1`. Android: `ServerSocket(0, 50, 127.0.0.1)`. Plain byte piping fd ↔ TCP, with the fd handling S2 proves (section 11)                                                                                                       |
| Session           | `Mesh.openRoute` exchange over an unforwarded dial | Native `exchange(instanceId, method, path, body)` over `noli_mesh_dial`: a minimal HTTP/1.1 request and response with a size cap and timeout, ported from `meshRequest` in `Mesh.ts`. It is limited in native code to `POST /api/mesh/session`, `GET`/`POST /api/mesh/update` and `GET /.well-known/noli/environment`. It refuses any other path, because an unforwarded dial carries the phone's identity (`noli:apps/server/src/mesh/http.ts:71-77`)                        |
| Negotiation       | `Mesh.openRoute`                                   | The same rules, with the contracts' own `MeshSessionRequest`, `MeshSessionGrant`, `MeshSessionRefusal` and `selectMeshProtocolVersion`. A 200 grant whose versions share none with the phone is treated as a version skew, as on the desktop (`Mesh.ts:436-445`) |
| Registration      | `apps/web/src/mesh/routes.ts`                      | One route follower for the life of the process, built like the web's. A registration needs the machine's environment id, which only its descriptor gives (`noli:apps/web/src/mesh/routes.ts:46-65`). The follower fetches `/.well-known/noli/environment` through `exchange()`, so it works for a machine whose listener still refuses. That machine then becomes a platform registration with `connectionId` `mesh:<instanceId>`, on its listener's port. The follower applies every snapshot itself (`reconcilePlatform`); the platform source stays empty. The machine's instance id, environment id, label and the user's switch are stored, so registrations are seeded at launch and cached threads show while offline |
| Bearer            | Kept by the local server                           | **Session-only.** The registry stores bearers with `credentials.put` (`registry.ts:889-915`). The app's credential-store implementation keeps `mesh:*` bearers in memory: for them, `put` behaves like `putSession`. They never reach the Keychain or Keystore. The server answers each session request with the same token and rotates it on restart (`MeshSessions.ts:130-150`) |

**Listeners have two modes.** Each paired machine's listener is bound once per process and stays bound until the process ends. This avoids the stale-port problem at its source: another app cannot take a port the app still holds, and a registration's port never changes while the app runs.

- **Refusing:** each accepted connection is closed at once.
- **Forwarding:** each accepted connection makes one forwarded dial.

**Fail closed on the forwarded mark.**

- **Why a guard is needed:**
  - The mark reaches a host only when both machines run Mesh Core 0.2.0-rc.8 or later. An older helper ignores it without saying so (`mc:CHANGELOG.md`, rc.8).
  - A Noli server older than the `IDENTITY_ONLY_PATHS` guard would also answer identity-only paths on a marked stream.
- **Noli-side change (S):** the session grant gains an optional `forwardedGuard: true`. It is optional, so older clients are unaffected (Noli rule 7).
  - The server sends it only after a startup self-check of the helper it actually runs.
    - That helper may not be the bundled one, since `NOLI_MESH_BINARY` can replace it (`noli:apps/server/src/mesh/MeshHelper.ts:45`).
    - `<helper> --version` must report 0.2.0-rc.8 or later (`mc:cmd/noli-mesh/main.go:16`), compared by semver with pre-release order, so `0.2.0-rc.10` and `0.2.0` both pass. Release builds stamp the version (`mc:scripts/release/build.py:453`), and a source build reports `0.1.0` and gets no guard.
    - Noli restarts its helper when it exits (`noli:apps/server/src/mesh/MeshHelper.ts:93-131`). So the check runs on every spawn, and the verdict is dropped when the helper exits.
    - `MeshHelper` is only a layer today (`MeshHelper.ts:134`). It gains a small service that the session route reads.
    - The server already refuses a helper whose dial reply does not echo `forwarded` (`noli:apps/server/src/mesh/MeshControl.ts:329-339`).
  - The mark needs no Mesh Core capability, `desktop_ipc` bump or helper re-pin of its own. Today Noli pins Mesh Core 0.2.0 (Noli #344, in the `noli` submodule at `7938c8c`), whose helper carries it, and the phone pins the same release for its forwarded dial.
  - **Desktop 0.2.0 must ship this field.** Without it, phone 0.2.0 refuses every released machine.
- **When a listener starts forwarding:** only after a **fresh** 200 grant from this process that carries `forwardedGuard: true` and a shared protocol version. Nothing earlier counts. While it forwards, a periodic refresh that comes back without the guard sends it back to refusing.
  - **A 409, no shared version, or no guard:** the listener keeps refusing. The machine stays registered with a version-skew block, as the desktop registers a refused session, so its cache and drafts stay. The direction is kept (`noli:packages/contracts/src/mesh.ts:149`):
    - `server_update_required`, or no guard: the machine shows "Update Noli on {machine}", and `GET`/`POST /api/mesh/update` answers through `exchange()`;
    - `client_update_required`: the phone shows "Update this app".
  - **Offline or a session 403:** the listener keeps refusing, and the machine shows the state from the error table. It is not shown as a version skew.
  - **A later grant without the guard:** the listener goes back to refusing. The native module announces it (`guard_lost`) before the answer arrives. The follower suspends the machine at once, and lets that answer decide the verdict and the retry.
  - **A new token, the first included:** the descriptor is read again after the session, before the token is used. The server may have been recreated under a new environment since the last read.
  - **Only on its own registration:** a listener forwards, and a suspension ends, only once the registry holds the machine's own registration for that environment. The registry installs best effort: a failed install leaves the previous entry, which may be a retired binding pointing at port 9. Until then the machine stays suspended and is asked again. A verdict never ends a suspension; one the registry did not take is applied again, without asking the machine again.
- **Version skew is carried by the registration** (Noli #321). While a machine is refused, its platform registration carries `unsupported`; the follower's next registration without it clears the verdict, with no reload and no `setCompatibility` call (`registry.ts:792-801`). A verdict set through `setCompatibility` belongs to its caller, and only `setCompatibility(id, null)` clears it, so the follower never sets one that way. The connection does (an incompatible configuration, say), and that verdict outlives every registration for the same address (`registry.ts:792-801`). A Mesh route's address never changes, so the follower clears that one with `setCompatibility(id, null)` at the first grant after Retry or switching the machine on, and at a session with a new token (a restarted server, perhaps an updated one). While the latest registration is refused, the registry's switch (`setEnabled(true)`) cannot lift it. The follower's switch-on, like Retry, asks the machine again, and only a new answer lifts it, or Mesh Core no longer pairing the machine, which then starts clean if paired again. The follower uses the same field for a machine that denied this phone, and, as a defence, for a build whose Mesh Core has no forwarded dial (ABI 1, which the pin now refuses): both stay blocked, never forwarding.
- **The user's on/off switch** survives re-registration on a new port or with a new token (Noli #321). The registry keeps it only in memory, so the follower stores it with the machine's identity and label, and calls `setEnabled(false)` after seeding at launch. Switching a machine off holds it, as Forget does, until the switch is saved and its listener refuses.

**Noli-side change to client-runtime (S): a suspended platform state.** It covers backgrounding and refusing listeners. Two reasons it cannot overload `setCompatibility`:

- Any `unsupportedReason` renders as the "unsupported" phase (`noli:packages/client-runtime/src/connection/presentation.ts:61-71`). Upstream's thread screen shows that as "Client not supported" (`t3:apps/mobile/src/features/threads/ThreadRouteScreen.tsx:338-352`). Every resume and every offline machine would show it.
- A block survives re-registration only when the PR-routing key is unchanged (`registry.ts:794-801`). That key includes the loopback base URL (`pullRequestRoutingPermissions.ts:60-64`), so a rebind to a new port drops it silently.

The change:

- `EnvironmentRegistry` gains `setPlatformSuspended(environmentId, suspended)`. It disconnects without touching data, survives re-registration, and is presented as offline. A version-skew block still presents as a version skew, because presentation puts `unsupported` ahead of the suspension. So the phone leaves a blocked machine suspended: only a fresh grant ends a suspension.
- A platform registration takes an optional `suspended: true`, so a seeded entry starts suspended in the same step that installs it. Calling `setPlatformSuspended` afterwards would race the supervisor that `installEntryLocked` starts.
- `pullRequestRoutingConnectionKey` keys `mesh:*` targets by `connectionId`, not base URL. The PR-routing permission then survives any port change, and the phone stores no port.

**Errors, kept apart:**

| Signal                                            | Meaning                                                                                        | What the phone shows and does                                                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `NOLI_MESH_E_DENIED` from a dial                  | Revoked on that machine. The phone keeps its pin (`mc:bindings/c/noli_mesh.h:112-119`)        | "This machine no longer accepts this phone", with Forget and Pair again. The listener refuses. No retries, even at the next foreground, until the user taps Retry or forgets it, or Mesh Core stops pairing the machine (paired again, it starts clean). Verdicts are kept only in memory, so the next launch asks once more: a stored machine's descriptor read, or a session. A denial the transport reports as an event suspends the machine at once and is confirmed with one session first (the module's contract): the session's denial is the verdict, so a late event from before a new pairing costs a session, never a working machine |
| `NOLI_MESH_E_UNAVAILABLE`, or the 10 s dial bound | Offline, stopping or unreachable                                                               | Offline. Retries back off; `noli_mesh_wait_ready` after a cold start, after each resume and after the machine was unreachable, one wait per machine. A machine already forwarding keeps forwarding through a failed refresh, as its listener does |
| Session `403`                                     | No grant, or the server failed to issue a token (`noli:apps/server/src/mesh/http.ts:160-164`) | The listener refuses (the native transport withholds the guard on any answer but a guarded 200) and the machine stays suspended, shown offline; the follower retries with backoff. Not shown as a revoke |
| Session `409`, or a grant with no shared version  | Version skew                                                                                   | Blocked, with "Update" where the phone may ask for one. Asked again at Retry and at the next foreground, as the machine may have been updated meanwhile, and once an update the phone followed ends or its status names another version |
| Grant without `forwardedGuard`                    | Server too old for a safe listener                                                             | As 409                                                                                                                          |
| No forwarded dial in this build (ABI 1)           | Cannot ship: the lock, `pod install` and the JNI shim refuse any ABI but 2. The follower keeps the check as a defence | Blocked: "This build of the app cannot reach paired machines yet". The listener never forwards                                 |
| Stream EOF while connected                        | Re-pair, role change or revoke on that machine (since rc.7), or a network drop                 | The follower gets no EOF signal. Its 20 s session refresh, and a `denied` event from the next dial, catch it. A changed role shows when the client reloads the server's authenticated permissions |

The phone does not learn its role or grant generation from Mesh status, and the grant carries neither. Permissions come from the server's authenticated state, which client-runtime's permission atoms read again on reconnect.

**Removing a registration is the one destructive step.** It clears that machine's cache, drafts and outbox (`registry.ts:960-1027`). So:

- **Two lists, kept apart:**
  - the paired machines, read from Mesh status and shown in Settings;
  - the registration snapshot, which holds only machines whose environment id is known.
- **Complete snapshots only.** `reconcilePlatform` always gets the whole stored snapshot, and the follower is its only caller, so snapshots apply in order. A machine is added once its descriptor is read, and nothing leaves on a failed read, a starting node, a missing descriptor or a transient error.
- **Forget** first stops the machine's loop and holds it, so the environment cannot move while it is forgotten. It then suspends the entry and makes the listener refuse, removes the pairing in Mesh Core (a pairing left there would be learned again from status), and drops the machine from the stored snapshot. If Mesh Core cannot forget it, the machine is followed again and connects only after a fresh session. The registry refuses to remove a platform entry directly (`PlatformEnvironmentRemovalError`). Its removal through a snapshot is best effort, and an identical snapshot tries it again. So Forget applies the snapshot until the entry is gone, a few times, and otherwise fails. The same save that drops the machine lists its environment as being forgotten, and it stays listed until the registry lets it go: every later snapshot, the next Forget and the next launch try again. At launch, a listed environment is registered again, suspended, so that the first snapshot removes it with its data. Otherwise a kill would leave that data, the drafts and the outbox the user agreed to delete, for a machine paired again under the same environment to inherit.
- **Nothing is followed before the stored snapshot is read.** At a locked cold start, the stored machines may not be readable. Until they are, no machine is learned or asked for a session, so a machine the user switched off is never treated as new. The status, the next foreground and each command try the read again.
- **Two machines never hold one environment id.** The check runs inside the save that stores the binding.
- **A stored record this build cannot read whole** is set aside as it was. Every machine and retired binding in it that still reads is kept, with its switch, so a bad entry loses only itself.
- **A changed environment id.** A machine's descriptor may report a new environment id after its server is recreated or restored. Reconcile removes entries by environment id (`registry.ts:1030-1044`), so the old binding would be wiped. Instead:
  - the old binding stays registered and suspended, under its own `connectionId` (`mesh-retired:<instanceId>:<environmentId>`).
    - A registration needs base URLs (`noli:apps/web/src/mesh/routes.ts:71-77`), and a profile accepts only loopback ones (`noli:packages/client-runtime/src/connection/catalog.ts:19-43`), so it points at the discard port, `127.0.0.1:9`. It stays suspended and never connects. A live machine whose listener failed (`unbound`) also points there until it is bound again, and only ever while suspended: it is suspended before its port is cleared.
    - Its id deliberately fails client-runtime's `mesh:` prefix test (`connection/mesh.ts:3,13`), so it gets no Mesh bearer handling.
    - Removing it runs `credentials.remove` on that id, not the live machine's (`registry.ts:999-1008`);
  - the user sees "{machine} was reset", with a count of unsent drafts and outbox items;
  - the old binding is removed only after the user acknowledges;
  - a paired machine whose descriptor reports a retired environment id takes it over, with its cached threads, drafts and outbox: the same machine whose server came back, or one paired again under a new Mesh identity after its state was reset. Pairing was the user's approval of that machine. The binding's switch is stored with it, and a switched-off one stays off;
  - while another stored machine still holds that environment id (the old record of a machine paired again under a new identity), the new one waits, unregistered. Forgetting the old record lets it in, but Forget clears the environment's data first; handing the environment to the new identity without losing it is for Settings (PR 3) to offer. Settings also needs a Retry keyed by instance id, for machines that have no registration yet (a denial before the descriptor was read, or this wait).
- **What removes a machine:** only Forget, Reset this phone's identity, acknowledging a `state_reset`, or acknowledging a changed environment id.
  - Each first says how many unsent drafts and outbox items it would delete.
  - Until a `state_reset` is acknowledged, its machines stay registered and suspended.

**What iOS does to a suspended app's listener.** This was measured with a loopback probe on iPadOS 18.1.1 and 26.2, and on an iPhone 14 Pro with iOS 26.6.2 (section 12):

- **The port stays reserved.** While the app is suspended, another app's `bind` to the port fails with `EADDRINUSE`, with or without `SO_REUSEPORT`. This held on every device, for 90 s, 5 min and 30 min. The socket stays open in the app's process, so the port cannot change hands while the process lives, and a killed process leaves no stale request behind.
- **The listener may go dead.** On the iPads, after resume, `NWListener` still reported `ready` but connections were refused. On the iPhone, after about 95 s, it still worked. Connections made while it was suspended were queued, not refused. Either way, cancelling it and binding the same port again works at once, so the app always rebinds on resume.

So no request can reach another app. The lifecycle only has to keep the app working.

**Lifecycle,** the same on both platforms:

1. **On background,** in the native handler, synchronously:
   1. Every listener switches to refusing, and its accepted sockets close.
   2. In-flight waits, exchanges and dials are abandoned. The C ABI has no cancel for `wait_ready` or a dial in progress (`mc:bindings/c/noli_mesh.h:357-366,385`). A result from an older epoch is discarded, and a dial that completes late has its fd closed.
   3. Call `noli_mesh_suspend` within the allowance. The allowance is `old:`'s: iOS min(20 s, remaining − 2 s); Android `ProcessLifecycleOwner` with 5 s.

   The follower suspends each Mesh registration (`setPlatformSuspended`) when JavaScript hears the native background event, so client-runtime stops retrying against a refusing listener. On Android, Radio can keep the app running in the background.
2. **On foreground,** driven from the native resume callback, which emits one event per step to JavaScript. Upstream's AppState wakeups (`t3:apps/mobile/src/connection/platform.ts:39-69`) stay, but every Mesh registration is still suspended until its fresh session, so none of them reconnects against a dead listener.
   1. Call `resume`.
   2. **iOS:** cancel every listener and bind it again on the same port, whatever `NWListener` reports. If that port cannot be bound, bind a new one and update the registration while it is still suspended; the suspension survives re-registration.
   3. **Per machine, in parallel:** `noli_mesh_wait_ready(instanceId)` (the C call takes one instance), then a fresh session, then forwarding, then the end of that machine's suspension. Ending it earlier would only fail against a refusing listener.
      - **Version skew:** the machine gets the version-skew block and stays suspended. Presentation puts the block ahead of the suspension, so it shows the update message and not offline.
      - **Offline:** the machine stays suspended and shows as offline until the follower's next fresh session succeeds.
      - **The user's enable switch:** the suspension is separate from it, so `setEnabled(true)` does not end it.
3. **Cold start** (the node itself opens at the first foreground, never in a cold start in the background):
   1. Bind each listener, refusing, on port 0. The PR-routing key no longer includes the port.
   2. Seed the stored registrations with an empty token, as the web does for a refused session (`noli:apps/web/src/mesh/routes.ts:78-82`). They start suspended through the registration's own `suspended` flag, so no supervisor starts before the fresh grant. Then apply the stored switch (`setEnabled(false)`).
   3. Per machine, in parallel: `wait_ready`, then a fresh session (the grant replaces the empty token), then forwarding, then the end of the suspension.

**Threads.** `old:`'s runtimes run every Mesh Core call on one serial worker (`old:modules/noli-runtime/ios/MeshRuntime.swift:14-16`, `NoliMeshRuntime.kt:51-53`). That worker keeps only the lifecycle and control calls: `open`, `enable`, `suspend`, `resume`, `disconnect`, `reset`, `forget`, discovery and pairing. `wait_ready`, `exchange()` and dials run concurrently, per machine, on their own threads, so one slow machine never holds up another or the background suspend.

**Regression check.** The loopback probe is kept in this repository (`scripts/probes/loopback/`) and re-run on each new major iOS version. The guarantee above is the OS's, not the app's.

### 5.3 Mesh Core change (workstream MC, S)

- **Add the function:**
  ```c
  int32_t noli_mesh_dial_forwarded(noli_mesh_handle handle, const char *instance_id, int32_t *out_fd, char *err, size_t err_len);
  ```
  It has the same semantics as `noli_mesh_dial`, over `Node.DialForwarded` (`mc:mesh/api.go:129-135`).
- **Bump `mobile_c_abi` to 2.**
- **Release both mobile artifacts** (`noli-mesh-ios.tar.gz`, `noli-mesh-android.tar.gz`): done, as v0.2.0. The desktop helper and `desktop_ipc` stay as they are. Mesh Core has tagged releases it never published (rc.4, rc.5, rc.7 and rc.8; `mc:CHANGELOG.md`), so the spikes used locally built artifacts; the published release was an M1a exit criterion (section 11), now met.
- **Do not reuse `noli_mesh_dial` for the loopback port.** Its streams arrive unmarked. Any app on the phone that opened the port could then POST `/api/mesh/session` and get a full-control token for this phone.

### 5.4 What works unchanged once the route is a loopback URL

- **client-runtime's HTTP and WebSocket.** iOS sockets go through upstream's `t3-web-socket` (URLSession) to `ws://127.0.0.1:<port>`.
- **Images, attachments, uploads and file previews.** The client lifts its upload cap for `127.0.0.1` (`noli:packages/client-runtime/src/connection/routes.ts:168-180`). The server keeps its normal cap on the Mesh ingress, as it does for the desktop. S3 sends a large attachment.
- **Server browser and device streams,** which use the prepared connection and a `wsTicket`.

The local preview tunnel is off in v1 (section 5.6).

### 5.5 Sharing the registration with the web: later

- The phone builds its registration in the app (section 5.2). The wire types and negotiation it uses already live in `@noli/contracts`.
- Moving the shared part of `noli:apps/web/src/mesh/routes.ts` into client-runtime waits until M1a shows which parts really match.

### 5.6 Exposure

**What another app on the phone can do.** While Noli is in the foreground, another app could open a listener port. On Android this is real. On iOS it is treated the same way: apps with audio, VoIP or location background modes keep running.

It cannot take one over: on iOS the port stays reserved while Noli is suspended (section 5.2), and on Android the process keeps its listeners bound.

**What it would get:**

- Forwarded streams mint nothing.
- Everything else needs a bearer. The bearer is kept in the app's memory only (section 5.2), and it works only over this phone's Mesh identity (`noli:apps/server/src/mesh/MeshIngress.ts:59-63`).
- It could read `/.well-known/noli/environment`, and reach whatever else the server answers without a bearer.

**Comparison with the desktop.** The desktop accepts the same exposure from other local programs (the `MeshForward.ts` doc comment).

**Hardening done here:**

- Listeners forward only in the foreground. In the background they refuse.
- Android's network-security config allows cleartext only to `127.0.0.1`, and stops trusting user CAs.
- On iOS, `NSAllowsArbitraryLoads` is removed and no ATS key is added. The loopback probe showed that `http://127.0.0.1`, `http://localhost` and `ws://127.0.0.1` are allowed with no ATS keys on iPadOS 18.1.1 and 26.2.
- The device and server-browser WebViews are tried against this policy on both phones in M1a.

**The preview tunnel (decision 11).**

- Upstream's SOCKS proxy (`t3:apps/mobile/modules/t3-preview-tunnel`) accepts any local client without authentication. It then asks JavaScript for a ticketed tunnel URL on that client's behalf (`SocksListener.kt:128-150`, `TunnelWebView.tsx:108-112`).
- That would let another app reach development servers on a paired machine through the phone.
- It returns after v1, once the proxy authenticates its client, for example with per-listener SOCKS5 credentials that only the app's own WebView holds. When it returns:
  - the rename keeps its stand-in host at 9 bytes (section 4.2);
  - the cleartext policy gets a narrow exception for that host.

**The alternative.** HTTP and WebSocket could run directly on the fd in native code (SwiftNIO `withConnectedSocket`, an OkHttp socket factory). That removes the port, but every URL consumer would need adapting. Revisit only if the remaining exposure is judged unacceptable.

## 6. Native Mesh module (workstream NM, L)

New Expo module `apps/mobile/modules/noli-mesh`. It is built from the Mesh half of `old:modules/noli-runtime`. The Rust client half is not carried.

**Taken from `old:modules/noli-runtime`:**

| From                                                                                        | Use                                                                                                                       |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ios/MeshCore.swift`, `MeshRuntime.swift` (minus `installClient`), `MeshRuntime+Lifecycle.swift`, `MeshRuntime+Node.swift`, `KeyProtector.swift` | Node open, enable, status thread, NWPathMonitor, suspend and resume, state directory, Keychain protector                  |
| `android/.../NoliMeshNative.kt`, `cpp/noli_runtime_jni.c`, `CMakeLists.txt`, `NoliMeshRuntime.kt` (minus `startClient`/`feedServers`), `KeyProtector.kt`, `KeystoreKeyProtector.kt`, `NetworkReporter.kt` | JNI shim, Keystore protector (StrongBox when available), network reports before the first enable                         |
| The Mesh halves of `NoliRuntimeModule.{swift,kt}`, `src/runtime.ts`, `status.ts`, `errors.ts` | The JS API. `status.ts` gets local types in place of `@melonsmasher/noli-contracts`'                                      |
| Tests: `MeshRuntime{,Lifecycle,Node}Tests.swift`, the Mesh half of `NoliMeshRuntimeTest.kt` | Kept                                                                                                                      |
| `scripts/mesh-core.ts` plus `scripts/vendor/noli-mesh-core/*` and `mesh-core.lock.json`     | Fetch and verification. **Refresh the vendored verifier from the new release:** `mobile.py` hard-codes `contracts.state == 1`, and rc.9 ships `state: 2` |

**Not carried:**

- iOS: `MeshRuntime+Client.swift`, `MeshRuntime+Operations.swift`, `RustFutures.swift`;
- Android: `ClientFacade.kt`, JNA;
- JS: `src/client.ts`, `dialect*`, `terminal.ts`;
- `client-mobile.lock.json` and its scripts.

The Rust linkage is removed explicitly, not left to fail:

- the podspec's library search path for the client xcframework;
- `old:modules/noli-runtime/android/build.gradle:29-45`, which requires the client libraries when Gradle configures the project;
- the JNA dependency and its licence file.

**ABI version checks move to 2 together:** `old:modules/noli-runtime/ios/MeshCore.swift:61-65`, `android/.../NoliMeshNative.kt:13`, the lock and the verifier.

**Already there and carried:** `discover`, `pairStart`, `pairConfirm`, `pairCancel`, `forget`, `reset`, `disconnect`, `acknowledgeStateReset` and the status thread (`old:modules/noli-runtime/ios/NoliRuntimeModule.swift:64-153`).

**New in the module:**

- The dial wrappers: `noli_mesh_dial` and `noli_mesh_dial_forwarded`.
- The listener and forwarder (section 5.2). The fd does not carry half-close (`mc:bindings/c/noli_mesh.h:378-380`). When the TCP side half-closes, the forwarder keeps reading the fd until it reaches EOF, then closes both sides.
- `exchange()` over an unforwarded dial.

**Native package names.** The JNI symbols are bound to `codes.noli.mobile.runtime` (`old:.../cpp/noli_runtime_jni.c:216` and on). Keep that Java package for the new module, or rename every symbol with it.

**Rules this module keeps** (from Mesh Core):

- One Go runtime and one node per process. The share extension must never load the module. The check is `apps/mobile/modules/noli-mesh/scripts/go-runtimes.mts` (an `.apk` or `.app`), run on promotion by CI's Android release build, and Android builds only Mesh Core's ABIs, `arm64-v8a` and `x86_64`.
- The protector uses device-only, non-synchronising keys. The state directory is excluded from backups (`withNoBackupStorage`, `allowBackup: false`).
- Android reports its network before the first enable.
- Suspend within 60 s of going to the background.
- No VPN, Network Extension or TUN. The manifest check for `VpnService` stays.

**Nothing carries over from 0.1.x** (O10). The new module keeps `old:`'s names:

- the state directory: `Application Support/noli-mesh` on iOS, `noBackupFilesDir/noli-mesh` on Android;
- the Keychain service `<bundleId>.noli-mesh`;
- the Keystore aliases `noli-mesh-wrap.<generation>`.

Section 6.1 wipes all of them before the first `noli_mesh_open`.

A machine running Noli older than 0.2 has no `/api/mesh/session` and no descriptor. Its listener never forwards and it is never registered (section 5.2). It shows "This machine runs an older Noli", with Forget.

### 6.1 Upgrading from 0.1.2: start fresh

O10: nothing is migrated, and nothing is kept, the Mesh identity included.

**First launch: wipe whole directories, not a file list.** Listing 0.1.x's files keeps missing some (`radio.json`, `terminal.json`, `voice.json` and `composer-preferences.json`, as well as the inbox and the appearance and device settings). So the wipe deletes what the app owns, in two steps.

1. **Files, in native code, as the first step of the `bootStorage()` gate.** The gate holds every storage consumer and the Mesh module's `open`, so nothing of 0.2 has written yet. The step runs only once protected data is available: iOS can launch an app before the first unlock after a reboot, and its files are not readable then.
   - **The marker** has file protection `none` and holds nothing secret, so it is always readable.
   - **A failure to read it** is never taken as "absent". The gate stays closed, so no storage consumer starts and nothing opens old state. It retries when protected data becomes available, and asks for a relaunch if it still cannot read it.
   - **What it deletes:
     - on iOS: everything in Documents, `Library/Application Support`, `Library/Caches` and tmp, the app's own preferences (the `Library/Preferences/<bundle id>.plist` domain, removed through `UserDefaults.removePersistentDomain`; cfprefsd may write the file again for 0.2's own keys), URL loading's stores in `Library/HTTPStorages` and `Library/Cookies` (after the shared cookie store forgets its cookies), and this build's own App Group container with its preferences. A build can reach only its own variant's group.
       - An upgrade inventory of all of `Library/` (0.1.2, then 0.2 over it, on a simulator) found one more leftover: 0.1.x's `fetch` (Open VSX themes) left `HTTPStorages/<bundle id>/httpstorages.sqlite`, whose alt-svc records name the hosts it reached.
       - In a development build, Metro's bundle load opens `HTTPStorages` before the gate, so a file CFNetwork creates mid-delete can fail the wipe with ENOTEMPTY; the gate's next attempt finishes it. A release build sends no request before the gate.
       - Left alone: `SplashBoard` (iOS replaces the snapshots at the install and the first background), `Saved Application State` (UIKit's scene configuration, no content) and `WebKit` (0.1.x had no web view; 0.2's own is cleared at every launch, section 9.3, and its default store's cookies, also kept in `Library/Cookies`, with it).
     - on Android: everything in `files`, `no_backup`, `cache` and `databases`, plus each preferences file, removed with `Context.deleteSharedPreferences` (API 24+), not by deleting files under `shared_prefs`.
     - Two things are spared: 0.2's share queue, `Shares-v2/`, and the wipe's own marker.
2. **Keys, in the same gate step** (section 9.3), before the vault prepares its database and before the first `noli_mesh_open`:
   - on iOS, every Keychain item the app owns. Keychain items outlive an uninstall, and a leftover Mesh protector key would make Mesh Core report a `state_reset` instead of a first run;
   - on Android, the old Keystore aliases, for the vault and `noli-mesh-wrap.*`.

**0.2's share extension writes to `Shares-v2/`,** never to 0.1.x's `Shares/`. A share received after the install but before the first launch survives the wipe.

**The wipe also runs on a fresh install of 0.2.0,** where it clears what an earlier uninstall left in the Keychain.

- It is restartable: every step tolerates what is already gone.
- Its marker, in the no-backup directory, is written only after both steps succeed, so it never runs twice.

**Then the phone is new:** the first run, a new Tailscale sign-in, and pairing from scratch.

- The 0.1.x node stays in the tailnet as an offline device until it is removed in the Tailscale admin console.
- The release notes say so.

**Proof:** an upgrade test on both phones.

1. Install a 0.1.2 build with its Mesh node enabled and a draft saved. Pairing would need a Noli 0.1.x server, so it is skipped.
2. Install 0.2.0 over it. A second run kills the app halfway through the wipe and relaunches it.
3. Check:
   - the first run starts;
   - no old file, Keychain item or Keystore alias is left;
   - Mesh Core reports a first run, not a `state_reset`;
   - nothing is sent.

## 7. First run and pairing (workstream FR, M)

O6: phone setup only. The look follows the desktop's first run, its step rail in `noli:apps/web/src/firstRun/FirstRunSteps.tsx`. Upstream's `WelcomeRouteScreen` and `ConnectLaunch` are replaced at the navigator's entry. The Noli dot-matrix mark (`noli:apps/web/src/brand/dotMark.ts`) replaces upstream's `WelcomeIntro` motion.

1. **Welcome.** Wordmark and a short line on what the phone does. "Get started".
2. **Join Noli Mesh.**
   - The node starts.
   - Signing in to Tailscale opens the system browser.
   - The stages are carried from `old:src/features/onboarding/stage.ts`: starting, network unavailable, sign in, waiting for tailnet approval, flow logs required, failed, suspended, online.
3. **Pick a machine.**
   - "Paired", and "Noli machines on your tailnet", from `discover`.
   - "Scan a pairing code" (section 9.4).
   - "Look for machines again".
   - A warning when the same name has a new key.
4. **Compare emoji.**
   - `pairStart` returns the code. `noli:packages/shared/src/meshComparison.ts` turns it into the 11 SAS emoji, the same table the desktop's `MeshPairingPrompt` shows.
   - The phone shows them, with "Expires in …" over the 120 s window.
5. **Approve on the machine.**
   - The desktop copy names its real place: "Settings › Connections › Noli Mesh" in Noli 0.2 (check the label at implementation).
   - The CLI line is `noli mesh approve <request id>`, with `--chat-only` for chat-only access. `old:` still says `noli-server`.
   - The desktop offers "Full control" or "Chat only". Phones never get fleet sync.
6. **Confirm.** "I compared the emoji on both devices and they match, in the same order." → Confirm → Chats.

**Reverse states and other ways in:**

- Settings → Connections → Noli Mesh (replacing upstream's Environments screens) shows the phone's node, the paired machines and their presence.
- From there: Pair another, Forget, Turn off Mesh (`disconnect`), and Reset this phone's identity.
- A `state_reset` is explained and must be acknowledged.
- Forget, Reset and the acknowledgement each say first how many unsent drafts and outbox items they delete (section 5.2).
- The empty state on Home leads to the same pairing flow.

**Chat-only phones:** the server's scopes drop terminal, files, preview, settings writes and provider management. The UI hides those entry points through client-runtime's permission atoms, as the web does `[INFERENCE: check that upstream mobile gates them through permissionAtom]`.

## 8. Noli's own features in the app (workstream NF, L)

Most of this arrives by compiling against `noli/packages/client-runtime` and `contracts`. Missing imports and union members show where. The visible names are the desktop's English strings in `noli:apps/web/src/i18n/translations/en.json`.

| Feature                                                    | On the phone                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timeline rows                                              | Render what the desktop renders:<br>• "Moved to {target}" (a `user_message` carrying `fallback` renders only this row)<br>• "Now on {account}"<br>• "Auto chose {model}" / "Auto used the default, {model}"<br>• "Plan first on {planner}" / "Planned on…, implementing on…"<br>• `autoEffort`, `prewalkEnded`, `prewalkSuggested`, `modelSwitch`<br>• the rollover "Ask first" prompt with accept (`acceptRollover`) |
| Auto (model) and Auto (effort)                             | An "Auto" entry in the model picker and in the effort choices. "Auto for new threads" in Settings.                                                                                                                                                                                  |
| Plan first | The composer's `planFirst`: upstream mobile has no plan toggle, so it is a "Plan first" switch in the thread settings sheet's Options (the desktop puts it in the model picker's footer), named on the model chip while armed. A model the user picks disarms it and ends an open plan. The "This task may go better planned first" card sits above the composer. Settings › Providers › Prewalk: "Plan on", "Implement on", "Automatic". |
| Accounts and Routing | Settings → Providers, as the desktop lays it out on a server with accounts: each harness (Claude, Codex, Antigravity, OpenCode endpoints) lists only its accounts, each with its sign-in (upstream's `provider.auth.*` flows) and its settings (display name, on or off, order, weight, this machine only, remove), plus "Add account" for a sign-in account. "Routing" holds the per-harness schedules and "API-key fallback". "When an account reaches its limit" sits in Threads › Usage limits, where the desktop has it. A server without accounts keeps its providers' own sign-in rows. The model picker offers a routed harness once, under its plain name ("Claude"), as the desktop's `pickerProviderInstanceEntries` does; its accounts show only when one is picked, and an "Account" row in the model sheet's Options picks Automatic or one account. Adding an API-key account from the phone, and the Routing roles (Judge, Review, Council seats, which serve deferred features), are deferred. |
| Mesh server update                                         | "Update Noli on {machine}" for a paired server that must update. The phone calls `GET`/`POST /api/mesh/update` through `exchange()` and decodes `MeshUpdateStatus` from `@noli/contracts`. The `mesh.*` update RPCs need a scope Mesh sessions never get (`noli:packages/contracts/src/clientRpcPermissions.ts:35`), so they are not used. The status is asked only while the machine's row shows, and every 3 s while an update runs. When a followed update ends, the machine is asked for a session again. |
| Docker agent environments                                  | Docker approvals: the phone advertises them before it connects (`advertiseDockerApprovals()`) and shows them in its approval card and child-thread approvals, as `noli:apps/web/src/components/chat/DockerApproval.tsx` does. That is the server's sentence, or Codex's reworded run-outside-the-sandbox question, and only the answers the session's scopes allow, through `docker.answerApproval`: terminal operate, and access write too for "Always for this project". A chat-only phone sees the approval and why it cannot answer, with no answer buttons. A server-held approval never puts the composer in redirect mode, and a redirect never declines it. A thread's Docker shows in its Background work sheet, the phone's place for a thread's background things (it has no thread details panel): the thread lane's containers with state, CPU and memory, the lane's Stop and Start where the permission allows, a waiting request and the latest refusals; no map, access list or schematic. A "Docker" status line opens that sheet for a thread whose only background things are containers. The resources stream runs only while the thread screen or the sheet is focused, the app is in the foreground and the machine serves Docker; stats run only in the sheet. |
| Skills, thread references, forge profiles, agent instructions | Only where upstream mobile already has the matching surface and it compiles; otherwise deferred, by rule O7. **Skills:** the composer's `/` and `$` menus, chips and "View instructions" already match the desktop; Settings › Skills (install, turn off, delete) has no upstream surface and is deferred. **Thread references:** the `@` menu also offers threads on machines that serve `threadReferences`; at the send, the outbox issues each a live grant (`threadReferences.prepare/delegate/activate`), as the desktop's composer does, and hands the message back if one fails; a sent thread chip shows its live access and can revoke it. **Forge profiles** (forge accounts, CLI logins, the acting-account line) and **agent instructions** have no upstream surface and are deferred. |

**Deferred past v1.** Each adds work across repositories or an admin surface that the phone does not need in order to drive agents:

- the Usage "Ledger", "Provider credits" and "Judge" sections. Upstream's usage charts stay;
- the "Review changes" and "Council review" palette entries;
- managed-tools administration;
- fleet settings markers;
- Interface texture;
- Docker administration: Settings › Agents › Docker (the stack map, Prune and Clean up, Access, the volume browser), the Docker palette commands, container logs, and the deletion prompt's Docker preview.

## 9. Design and carried features

### 9.1 Design language (workstream DL, L)

Source: `noli:docs/internals/11_design-language.md`. Rule O4 applies, and so does O7: restyle what upstream shows.

**Noli-side enablers** (in the Noli repository, so the web and the phone cannot drift):

1. Move `noli:apps/web/src/brand/*.ts` into `@noli/shared/brand`. These are `braille`, `glyphs`, `spinner`, `effort`, `ghost`, `meter`, `dotMark`, `taskGlyph` and `svg`. They are pure TypeScript: SVG node trees and constants.
2. Not in v1: generating the web's CSS from shared TypeScript tokens. Instead, the app's theme generator carries the instrument tokens, radii, shadows and glow. A golden test pins them to the values in `noli:apps/web/src/index.css`, as `old:src/appearance/palette-golden.test.ts` does for palettes.
3. Evergruv as the default theme is set in the app, not in Noli. Today `noli:packages/shared/src/mobileTheme.ts:16-28` makes the renamed T3 palette (`noli-code`) the default and adds `material-you`. The app's `src/lib/mobileTheme.ts` re-exports that module (`t3:apps/mobile/src/lib/mobileTheme.ts:1-2`). It becomes a local module instead:
   - Evergruv is the default;
   - `noli-code` and `material-you` are removed.

**In the app:**

- **Themes.** `apps/mobile/scripts/generate-uniwind-themes.mts` builds the default light and dark themes from the app's default theme id, so it follows enabler 3.
  - The generator also gets the instrument tokens, pinned by the golden test.
  - Its Clerk output is stripped: `clerk-theme.json` and the `--color-clerk-*` variables (`generate-uniwind-themes.mts:26,175-228`). Otherwise it recreates the file that the `clerk` gate rejects.
- **Fonts.**
  - JetBrains Mono for chrome: labels, buttons, badges, paths, counters, status.
  - The desktop's sans (Inter) for prose. Upstream ships DM Sans.
  - Meslo or the desktop's code font for code.
  - The chrome text size is never below 10 pt.
- **Edges and surfaces.** Radii of 2, 3 and 4. Opaque app-drawn sheets, menus and floating buttons, with the hard `4px 4px 0` shadow. Upstream's `expo-glass-effect` uses become opaque, or follow the 85% opacity floor where the platform requires glass.
- **Controls.** Keycap buttons with a 2 px inset lip, rocker switches and `[×]` checkboxes. Highlight is inverse video. Focus is a 2 px dotted rectangle.
- **Glyphs.** One React Native SVG renderer over the shared geometry, like `old:src/brand/svg-node.tsx`, replaces upstream's status, tool, spinner, effort, sub-agent and meter visuals in the same places.
- **Motion.**
  - Stepped Reanimated animation on one shared clock (`old:src/brand/clock/BrandClock.tsx`) that runs on the UI thread. That is the phone's form of "no per-frame JavaScript".
  - It pauses offscreen and in the background, and holds a still frame under reduced motion.
  - The timings come from the shared constants that `noli:apps/web/src/brand/motion.test.ts` pins: a 2.8 s attention burst every 7.8 s, a 1 s stream cursor, and the 100 ms trail spinner.
- **System chrome (iOS).** Native navigation bars, tab bar, split view and sheets stay. Tint them from the theme and use the chrome font in titles where the platform allows it.
- **Android.** Material You theming is removed. The theme is always Noli's.
- **App icons and splash.** Taken from `noli/assets/{prod,dev,nightly}` through upstream's `brand-assets.ts` path. Android adaptive and notification icons are generated from the same sources. The splash uses the Evergruv canvas colours.

### 9.2 Radio, Open VSX themes and Day and night (workstream CF, M)

**Radio:**

- Carry `old:modules/noli-radio`: background playback and lock-screen controls through AVAudioSession on iOS and Media3 on Android.
- Carry the player UI and the braille scope from `old:src/features/radio`.
- Place it under Settings → Labs "Radio", as on the desktop.
- Station presets, search and artist lookups come with `old:`'s implementation: the `radio` subpath of `@melonsmasher/noli-presentation` 0.1.0, which has no contracts imports. Its 224 lines are copied into the app. Sharing it with the desktop's `noli:apps/web/src/radio/core.ts` waits.
- Network traffic only while the radio is on, matching `noli:` port plan §11.1.

**Open VSX themes:**

- Carry `old:src/appearance/{openvsx-host,native-io,useOpenVsx}.ts`: search and install from `open-vsx.org` with a 20 MB cap.
- Installed themes are applied at runtime through uniwind's `<ScopedVariables>`, the way upstream applies Material You (`t3:apps/mobile/src/features/settings/appearance/AppearancePreferencesProvider.tsx:392-394`).

**Day and night:** the appearance mode `day-night`, using `@noli/shared`'s `daylight.ts`. It replaces `old:`'s copy.

### 9.3 Encrypted local cache (workstream EC, M)

Carry `old:modules/noli-vault`:

- a Keychain or Keystore key;
- the SQLCipher auto-extension, so the key never reaches JavaScript;
- sealed files.

**Boot order: one `bootStorage()` gate.** Upstream touches storage in two places before anything could check it:

- It builds `Persistence.layer` inside the base runtime, gated only on protected data, and keeps a failed build for the life of the process (`t3:apps/mobile/src/lib/runtime.ts:39-48`). `MobileDatabase` captures its ready promise once and opens `DATABASE_NAME` with no directory (`mobile-database.ts:123-188`).
- `App.tsx` starts work as soon as it is imported: `hydrateWorkspaceSelections()` and about 15 services, among them the outbox, uploads and the share inbox (`App.tsx:125,228-248`).

So both wait behind one gate, which runs in order:

1. **Wait for protected data.** The gate uses the vault's own unlock event, not upstream's AppState heuristic (`t3:apps/mobile/src/lib/protectedData.ts:10-12`).
2. **The section 6.1 wipe.**
3. **The vault's `prepareCache`.** That installs the extension, sets the target and sets the key (`old:modules/noli-vault/common/noli_vault_sqlite.c:108-137`). While the vault reports `locked`, the gate waits for the unlock and tries again. It never fails the runtime layer, so a locked phone at launch cannot leave the process permanently broken.
4. **`openDatabaseAsync`,** in the no-backup `noli-storage` directory.
5. **Hydration and the storage-touching services.** Only then do these start.

**Database.** Upstream's `t3code-client.db` (renamed) holds shells, threads, configs, PRs and preferences.

- Open it under SQLCipher exactly as `old:` does: expo-sqlite's `useSQLCipher`, with noli-vault binding the key natively (`old:app.config.ts:341-353`).
- Move it from Documents/SQLite, which iCloud backs up (`t3:apps/mobile/src/persistence/mobile-database.ts:10`), into the no-backup directory.

**A backstop first.** At boot, on iOS, Documents and Application Support are excluded from backup and get file protection `completeUntilFirstUserAuthentication` (checked on devices in M1a, section 12 item 6). That is the class the vault and Mesh state already use (`old:modules/noli-vault/ios/CacheVault.swift:193-221`, `MeshRuntime+Node.swift:45-58`). `complete` would block their writes about 10 s after the screen locks, for example a Mesh suspend or a SQLite write while Radio plays. Only the purged cache directory uses `complete`. Android is already covered: `withNoBackupStorage` excludes every domain. The backstop catches writers missed below, including the ones a later upstream sync adds. On each sync, a static gate also flags any new writer:
- in JavaScript, `Paths.document` and `Paths.cache`;
- in native modules, `cacheDir`, `filesDir`, `temporaryDirectory` and `FileManager` writes. WebViews' own stores are listed under "No HTTP response reaches a disk cache" below.

**Every plaintext writer is listed and handled in M1b, before features add more.**

- **Persistent payloads are sealed through the vault or moved into the encrypted database:**
  - thread and triage outboxes, composer drafts and PR review drafts in `Paths.document`;
  - composer attachments (`t3:apps/mobile/src/lib/composerImages.ts:76,158`);
  - incoming share drafts, which upstream writes as JSON to `Paths.document/incoming-shares` (`t3:apps/mobile/src/features/sharing/incoming-share-storage.ts:6,29,44`);
  - the voice destination, `Paths.document/voice-audio-grant-id` (`voiceGrantStorage.ts:8-10`);
  - the share inbox. The share extension writes into the App Group container, protected at creation. On each foreground, the app imports those files into the vault. It deletes an original only after the import is durable.
- **Derived and temporary copies** live in one cache directory that is excluded from backups and has iOS file protection `complete`.
  - It is purged on launch and on background.
  - Exception: a file handed to another app (`beginForegroundHandoff`, `t3:apps/mobile/src/lib/attachmentDownload.ts:128-169`) is kept until the next launch, because the receiving app may still be reading it.
  - What it holds:
    - attachment downloads (`attachmentDownload.ts:98`);
    - file previews;
    - rendered diagrams (`native/MermaidCodeBlock.tsx:105`);
    - upload staging and inline images materialized for upload (`lib/attachmentUpload.ts:231`), and composer previews (`lib/composerImagePreview.ts:17`);
    - Android dictation's temporary PCM files, from both the recorded and the live paths (`t3-voice-transcription/.../RecordedPcm.kt:23`, `LiveVoiceRecorder.kt:69`), and iOS pasted images (`t3-composer-editor/ios/T3ComposerEditorView.swift:487`). All are redirected into this directory.
- **Libraries' own copies.** Several libraries write plaintext into the system cache or temporary directory, outside the purged one. Each launch deletes what an earlier process left (`libraryCaches.ts`; only entries older than the launch where a directory is shared). The app deletes camera captures, document-picker copies, fitted images and recordings once they are used. Photos picked from the library, the document picker's iOS Inbox copies and pasted images stay until the next launch, until they get the same treatment (the PR after the enriched-markdown fix):
  - whole folders: expo-image-picker (`ImagePicker`), expo-document-picker (`DocumentPicker`), expo-camera (`Camera`), expo-image-manipulator (`ImageManipulator`) and expo-audio (`Audio` on Android, `ExpoAudio` on iOS, `AudioStream` on both);
  - on iOS, all of `tmp`: the document picker's `<bundle id>-Inbox` copies and expo-paste-input's pasted images. No part of the app keeps a file there across a launch;
  - on Android, expo-paste-input's pasted images in the cache root, by their exact names;
  - on Android, expo-sharing's copies in `cache/expo-sharing`, cleared at the first read that finds no share pending.
- **Inline markdown images stay in memory.** react-native-enriched-markdown downloads inline workspace images (`private, max-age=3600`). Noli's build of the fork (`apps/mobile/deps/enriched-markdown`) keeps them in memory only: Android's OkHttp client has no disk cache, and iOS uses an ephemeral session whose URL cache has no disk capacity. A launch still deletes `cache/enrm_image_cache`, which builds before this one left on Android.
- **No HTTP response reaches a disk cache.** Cacheable responses, private ones included (`private, max-age`), stay in memory. Every HTTP client the app ships:
  - **iOS: the shared URL cache.** `NoliHTTPCacheSubscriber` (noli-storage) makes `URLCache.shared` memory-only at launch, before any request. That covers every default or shared `URLSession`: React Native's networking (`fetch`, XMLHttpRequest, so Open VSX), expo's `fetch`, expo-file-system and expo-asset downloads, expo-sharing, Noli's file presentation and the composer's image loads. What earlier builds left in `Caches/<bundle id>/Cache.db` is removed off the main thread at the same launch.
  - **Android: React Native's OkHttp client.** `NoliStoragePackage` gives `OkHttpClientProvider` a factory without the 10 MB disk cache (`cache/http-cache`) React Native adds; its cookie jar and timeouts stay. `fetch`, XMLHttpRequest, expo's `fetch` (`ExpoFetchModule` asks the provider) and anything else asking it use it; the factory keeps `ReactCookieJarContainer`, which expo's `fetch` requires. A launch deletes the `http-cache` earlier builds left.
  - **Clients with no disk cache already:** Radio (an ephemeral session on iOS); the WebSocket clients and the preview tunnel (no HTTP cache; the tunnel's OkHttp client has none); expo-file-system on Android (OkHttp without a cache); react-native-enriched-markdown (memory only, above).
  - **WebViews.** Every react-native-webview spreads `NOLI_WEB_VIEW` (`cacheEnabled={false}`, plus `incognito` on iOS) and sits inside `<WebViewSession>`, which mounts and unmounts with the WebView itself; a source test checks both. Without them, a workspace HTML preview's private responses, cookies and storage reached WebKit's and Chromium's persistent stores.
    - On iOS, each uses a non-persistent `WKWebsiteDataStore`: its cache, cookies, localStorage, IndexedDB and service workers never reach disk. A launch removes whatever earlier builds left in the default store.
    - On Android, Chromium still writes its HTTP cache, and the default profile's cookies, localStorage, IndexedDB, Cache Storage and service workers under `app_webview/Default`. They are cleared (`clearCache`, `WebStorageCompat.deleteBrowsingData` where the WebView has it, which takes service workers and Cache Storage too, else `WebStorage.deleteAllData`, and `removeAllCookies`) once the last WebView closes, and, once a WebView has opened, each time the app really leaves the foreground: the process's last activity stops with the app's own activity on top of its task (Home, Recents, another app, the screen locking). Another app's activity running inside the app's task (a file picker or camera a WebView opened) doesn't count, so a page isn't signed out mid-upload; a permission prompt or the share sheet only pauses the app, so it doesn't count either. The limits: if the user leaves from inside such a picker (Home while it is open), the app has already stopped and isn't told again, so the data stays until the next time the app leaves, its last WebView closes, or the next launch. A picker that opens in a task of its own clears as the app leaving does. And leaving and coming back within about 0.7 s (ProcessLifecycleOwner's delay) doesn't count as leaving. On a WebView without `DELETE_BROWSING_DATA` (androidx.webkit's `WebStorageCompat`; Android System WebView updates through Google Play), service workers and Cache Storage stay until the next launch deletes them. Android's `incognito` isn't used: it removes every cookie at each mount, under WebViews already open. Leaving the app clears the storage of a page still open too (its in-memory state survives; a reload starts it afresh), and every clear empties React Native networking's cookie jar, which shares `CookieManager` and which nothing in the app uses. A launch deletes every WebView layout's folders before Chromium loads: `cache/WebView`, all of `app_webview` (older WebViews keep the profile directly there), and `cache/org.chromium.android_webview`. Two closes in one turn clear once. So a page's data stays on disk only while a WebView is open (and, on an older WebView, its service workers and Cache Storage until the next launch).
    - DOM storage is off where the page doesn't use it: PDF, source files and the device and preview-stream viewers. HTML render, MCP apps, workspace HTML and EPUB keep it, for their pages.
    - The preview tunnel (`noli-preview-tunnel`) isn't linked into the app today (`expo.autolinking.exclude`). For when it is: its per-environment WebViews keep a previewed site signed in for the session. On iOS each environment's store is non-persistent. On Android each is a WebView profile (`app_webview/Profiles/noli-preview-tunnel-*`): on disk during the session, and deleted at the next launch, before any WebView exists. A forgotten environment's profile also goes at that launch. Nothing clears it on background, which would sign previewed apps out at every app switch.
  - **Disk caches that hold no private content:** expo-image keeps images in memory (`cachePolicy="memory"`), and its disk caches are cleared at each purge. expo-video caches to disk only for a source with `useCaching`, which the app never sets. React Native's `Image` loads only local files, `data:` URLs and public icons.
- **Images.** `expo-image` writes to its own disk cache (SDWebImage, Glide), outside that directory (`cachePolicy="memory-disk"` at `ThreadMarkdownImage.tsx:245` and `PullRequestPresentation.tsx:63`). Every `expo-image` use is set to `cachePolicy="memory"`. Project favicons already live in SQLite. Their downscaling stops round-tripping through `Image.writeToCacheAsync` (`lib/projectFaviconDatabaseCache.ts:46`) and uses the purged cache directory instead.

**Credentials.** Mesh bearers are session-only, in memory (section 5.2). The secure store keeps the paired machines' identities and labels. Every `SecureStore.setItemAsync` passes a `THIS_DEVICE_ONLY` accessibility class.
- The default is `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`.
- Where upstream already uses the stricter `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, as in `voiceGrantStorage.ts`, that stays.
- Elsewhere upstream passes none (`t3:apps/mobile/src/persistence/mobile-secure-storage.ts:39-41`), so its items can travel in device backups and migrations.
- These classes keep an item from migrating to another device through a backup or restore; it can still be backed up and restored to this one. The class takes effect on iOS writes (expo-secure-store applies it when it adds or updates an item, so an existing item takes it on its next write). Reads and deletes pass the same options for consistency. Android ignores it: `withNoBackupStorage` and Keystore keys that cannot be exported cover that side.
- The lint rule `noli-mobile/secure-store-device-only` (M1a) reports, anywhere in `apps/mobile` outside tests:
  - any expo-secure-store read, write or delete that does not pass one of these two classes in an inline object literal, or a `const` one used only as storage options, without spreads or computed keys;
  - any use of its storage functions other than a direct call, or of its namespace other than reading a member, casts included;
  - a re-export, a path inside the package, `require()`, `import()`, `import … = require()`, or loading its native module directly.
  So a call that upstream adds cannot fall back to the default.

**Recovery.** Carry `old:src/features/privacy` (protected-storage recovery).

- A database the vault cannot open is replaced and re-filled from the server, with a notice. It is never a crash.
- Unsent drafts and outbox items in such a database cannot be read, so they are lost. The notice says so.
- Nothing readable is wiped to recover.
- **Storage that stays closed** (a vault key that never loads again, as on some Android 8–12 devices) gets a still screen, in the device's language, with **Reset local data**. After a confirmation that names what goes and what stays, it erases only what the key has already made unreadable: the vault's keys, the encrypted database (cached chats, drafts, the outbox, settings) and the sealed files. It keeps the paired machines and the Mesh identity, and touches nothing on the machines. It is offered only on Android 8–12, after the vault failed to load its key. The vault refuses it unless `getKey` refuses the key (UnrecoverableKeyException) with no file error. A lock, a file error, an unknown failure, or any failure from API 33 (where the Keystore's code tells a gone key apart) erases nothing. iOS has no Keychain failure known to be permanent, so it has no reset. It never runs while the gate opens storage. If the keys can't be removed, nothing is erased. The gate then tries again, or asks for a relaunch if it had stopped.

### 9.4 QR pairing (workstream QR, M; Noli-side work included)

**Desktop (Noli repository):** the QR pairing hint (`noli:` port plan §12 item 6, open).

- Define the payload in `noli:packages/contracts/src/mesh.ts`: a version, the machine's instance id and an expiry. The instance id already is the SHA-256 of the machine's application key (`mc:mesh/identity.go:17-20`), so no fingerprint is added.
- Show it in the desktop's Mesh pairing settings.
- `old:`'s `decodePairingHint` and Noli 0.1.x's `pairing_hint.rs` are the reference.

**Phone:**

- Scan with `old:modules/noli-qr-scanner`, which uses ZXing on Android with no Play services and no network. Upstream's `expo-camera` keeps taking photos with `barcodeScannerEnabled: false`, because its Android barcode path uses ML Kit.
- After `discover`, the phone takes the peer in status `peers` whose `instance_id` matches the hint exactly, then calls `pairStart(peer_id)`. Mesh Core re-checks the instance id against the peer's TLS key (`mc:mesh/pairing.go:115-118`).
- A missing peer or an expired hint is refused with a reason. A machine is never picked by its name.
- Emoji comparison stays mandatory. A QR code never skips it.

**Mesh Core:** no change.

## 10. Telemetry removal, infrastructure, CI and release (workstreams TL and CI, L)

### 10.1 What upstream mobile sends out, and what happens to it

| Outbound                                                                     | Where                                                                                     | Action                                                                                           |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Crash reports through `expo-observe` to the relay                            | `features/observability/observe.ts`, `index.ts`, `RenderErrorBoundary.tsx`, `app.config.ts` `extra.eas.observe` | Remove. Keep the error boundary's UI.                                                            |
| OTLP traces to `api.axiom.co`                                                | `features/observability/tracing.ts`, `shared/relayTracing.ts` (already gone in Noli)      | Remove.                                                                                          |
| OTA from `u.expo.dev/d763fcb8-…`                                             | `expo-updates`, `features/updates/app-updates.ts`                                         | Remove the dependency and the feature.                                                           |
| Sourcemaps to Cloudflare R2                                                  | `scripts/upload-sourcemaps.mts`, the `eas-build-on-success` hook                          | Remove.                                                                                          |
| Clerk at `clerk.t3.codes`, and the relay                                     | `features/cloud`, `@clerk/expo`, `@clerk/expo-native-components` and its patch (`package.json:55-56`) | Remove (section 3.3).                                                                            |
| Relay push and FCM                                                           | `features/agent-awareness`, `t3-agent-notifications`, `googleServicesFile`                | Remove. No Firebase project.                                                                     |
| GitHub releases check                                                        | `features/settings/environment-maintenance.ts`                                            | Remove. The desktop's own updater covers machines.                                               |
| Legal pages at `t3.codes/*`                                                  | `features/settings/lib/legal-document-url.ts`                                             | Point at this repository's `docs/privacy.md` and `docs/support.md`, opened in the system browser only on tap. |
| Analytics device id                                                          | `persistence/mobile-storage.ts:194` (`loadOrCreateAnalyticsDeviceId`), the `AnalyticsDevice` capability in `connection/platform.ts` | Remove both. Noli's client-runtime no longer reads it.                                           |
| Forge avatars loaded straight from the provider's URLs                       | `features/pull-requests/PullRequestPresentation.tsx:57-63`                                | Use upstream's local fallback avatars. No third-party image request.                            |
| Firebase Messaging and the push entitlement                                  | `expo-notifications` (`package.json`, `SettingsNotificationsRouteScreen.tsx`)             | Remove the dependency and the screen.                                                           |
| Google ML Kit speech on Android                                              | `t3-voice-transcription/android/build.gradle:21`                                          | Remove; keep `decodeRecording`. Dictation runs on a chosen paired machine (section 3.3).        |
| Google ML Kit barcode scanning on Android                                    | `expo-camera` `barcodeScannerEnabled: true` (`app.config.ts:421`)                         | Set it to `false`. `noli-qr-scanner` scans (section 9.4).                                       |
| Leftover pods from Clerk's App Check                                         | `extraPods` `GoogleUtilities`, `RecaptchaInterop` (`app.config.ts:456-459`)               | Remove.                                                                                         |
| Remote images in agent markdown                                              | `markdownLinks.ts:345`, `features/threads/ThreadMarkdownImage.tsx:47-61`                 | Not loaded in v1: an image from any host is also a tracking beacon. It renders as its link, which opens in the system browser on tap. Images served by the paired machine load as before. |
| Android system read-aloud voices that need the network | `features/read-aloud/playback.ts`, `features/read-aloud/systemVoices.ts`; expo-speech's Android voice list | Removed in M1a (coordinator, 2026-12-19). `patches/expo-speech@58.0.4.patch` makes each Android voice report whether it needs the network (a voice whose data is not installed counts, and so does Google's per-language voice, which stands for whatever voice the engine would pick, a server voice included), and `speak` refuses any voice that does, the engine's default included, so a voice must be named. It speaks only once the engine has taken that voice, and never calls `setLanguage`, which could leave the engine on a server voice. Read aloud names the voice the user picked, in whatever language it reads, or else an offline voice for the language; with none, it does not read, and Settings → Read aloud says so and offers a paired machine's read aloud. |
| Third-party subresources in agent-written and user-opened web content (HTML renders, workspace HTML and EPUB previews, MCP apps) | `features/threads/HtmlRenderWebView.tsx`, `features/files/WorkspaceFileWebPreview.tsx`, `features/files/EpubFilePreview.tsx`, `features/threads/McpAppWebView.tsx` | Kept in v1 (coordinator, 2026-12-18; the owner may overturn it): such content may load what it names, as on the desktop and upstream. HTML renders keep the server's sandbox and MCP apps the server's CSP. The dynamic capture runs without such content. Follow-up on Noli's side, not a v1 item: resource directives in `HTML_CONTENT_SECURITY_POLICY` and a mobile MCP-app policy. |
| Link previews on a long press in iOS markdown | `native/EnrichedMarkdownText.tsx`, through the enriched-markdown fork's text view | Kept in v1 (coordinator, 2026-12-19): a long press is an explicit user action, like opening the link, and UIKit's preview then loads the page. Web views turn previews off. Here `enableLinkPreview={false}` is not enough: every link carries the app's Open, Copy and Share menu, which the fork returns with `configurationWithMenu:`. The terminal's text view returns its menu through the same call (`UITextItem.MenuConfiguration(menu:)`), so a device check settles both: if that call keeps UIKit's preview, a configuration with a nil preview removes it, in the terminal and in the fork. |

### 10.2 Gates

- **Static (every PR):**
  - Denylist in manifests and the lockfile: `@clerk/*`, `expo-updates`, `expo-observe`, `expo-notifications`, `firebase`, `@sentry/*`, `posthog`, `@react-native-firebase/*`.
  - Source patterns: `t3.codes`, `axiom.co`, `u.expo.dev`, any identifier with `relay` in it, `clerk`, and the `noli.codes` domain, which the rename makes of every T3 host. Bare `relay` and `axiom` would also match the MCP app's message relay, prose and an MCP server named in an example, so the gate (`scripts/check-outbound.ts`, M1a) allows the few relay words the app uses and matches Axiom's host. Only the composer's copied-thread-link recognition may name `app.noli.codes`, and only `withoutCameraDocumentScanner` may name the ML Kit manifest entry it removes, each as exact strings in named files. It reads the app's source, native sources and resources, and `patches/`.
  - Native build files, config plugins and patches must not declare ML Kit (Gradle or CocoaPods names), Play services, Firebase, datatransport, GoogleUtilities, App Check or a Google services file.
  - Each check (packages in a manifest and in a lockfile, source, native) must catch planted forms and pass allowed ones, built into the gate, before its search counts.
  - This is a mobile port of `noli:.noli-prototype/checks/gate.mjs`'s `removal` gate.
- **Native dependencies (at promotion, and once in M1a).** They need native resolution, so they are not checked per PR:
  - the resolved Gradle dependency tree must not contain `com.google.mlkit`, `com.google.firebase`, `com.google.android.gms` or `com.google.android.datatransport`;
  - `Podfile.lock` must not contain Firebase, GoogleUtilities, GoogleDataTransport, App Measurement, ML Kit or App Check pods, and no Xcode project may name a Swift package from those families;
  - the merged release manifest must not name `com.google.mlkit`, `com.google.firebase` or `com.google.android.datatransport`, nor offer or bind a VPN service, and its permissions must be on the allowlist in `check-native-dependencies.mts`. In M1a its one Play services entry is expo-image-picker's disabled photo-picker backport marker (`com.google.android.gms.metadata.ModuleDependencies`), which asks Play services for the system photo picker on Android 10 and below.
- **Dynamic (at each promotion, starting in M1a):**
  - Capture a scripted session on the Android emulator (`-tcpdump`) and on the iOS Simulator on the Mac (PKTAP, which names each packet's process). The script opens Chats, a thread, PRs and Issues, sends an attachment, uses the share sheet and walks Settings.
  - Compare the capture with `.noli-port/outbound-allowed.json`, which uses the schema of `noli:.noli-prototype/checks/outbound-allowed.json`. Allowed:
    - Mesh Core's own traffic (Tailscale control, DERP, STUN);
    - Open VSX hosts while installing a theme;
    - radio hosts while the radio plays.
  - Fail on anything else, on an unparseable line, and on an empty capture.

### 10.3 Infrastructure carried from `old:`

Rewritten as `vp` scripts. All of it is protocol-independent:

| Area            | Items                                                                                                                                                                                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signing         | Android release signing (`withAndroidReleaseSigning`: environment keystore, no debug fallback), deterministic Xcode UUIDs (`old:`'s `withDeterministicXcodeUuids`, in place of upstream's `withIosCocoaPodsUuidCache`, `t3:apps/mobile/app.config.ts:463`)                                                                                                                                                         |
| Build checks    | Reproducible prebuild, 16 KB pages, one Go runtime, no `VpnService` in the manifest, `withGradleMemory`, `withNativeVariant`, `withNativeFingerprint`                                                                                                                              |
| Artifact checks | Built-brand and bundle-exclusion checks (replaced by `check-identity.ts --built` where they overlap), dependency pins (adapted to pnpm)                                                                                                                                            |
| Licences        | `scripts/licences` → `third-party-licenses.json`. Includes Mesh Core's Go modules from its SBOM. Drops the client-mobile notices. Adds T3 Code's MIT notice in `LICENSE` and `NOTICE`, and Evergruv                                                                              |
| Devices         | `scripts/ios-device.ts`, `android-device.ts`, `remote-emulator.sh`, `pin-android-emulator.sh`, `predictive-back`                                                                                                                                                                 |
| Native lint     | SwiftLint, ktlint and detekt, which upstream also runs                                                                                                                                                                                                                            |
| Store fixes     | The photo-library purpose string App Store processing requires (ITMS-90683; upstream sets `photosPermission: false`, which is what got build 0.1.1 refused); `buildArchs: ["arm64-v8a", "x86_64"]`, the ABIs Mesh Core ships, which the 16 KB check needs (`old:app.config.ts:330-358`) |

### 10.4 Tests

- **Upstream's Vitest suites come with the code.**
- **Carried from `old:`:**
  - the Mesh XCUITest (`NoliMeshUITests.swift`) and the Maestro `mesh-needs-login` flow, rewritten for the new first run;
  - the Mesh module's Swift and Kotlin tests;
  - the brand gallery, whose pixel baselines are regenerated after 0.2.0.
- **New:**
  - the 0.1.2 → 0.2.0 upgrade test (section 6.1);
  - **the transport tests of section 5.2, for M1a.** Each of these must hold:
    - a host without the guard, or with an unstamped helper, never gets a forwarding listener;
    - a stored guard does not count at cold start;
    - a revoke reads as one;
    - a recovered version skew is cleared, on the same port and on a new one;
    - `exchange()` refuses any path outside its allowlist;
    - Forget, Reset, `state_reset` and a changed environment id warn before deleting unsent work;
    - in the background, connections reach only the app's own refusing listener;
    - on resume, every listener is rebound, on the same port, and answers, even though `NWListener` reported `ready`;
    - work interrupted by the background resumes after the foreground.
  - **the storage tests, added for M1b:**
    - a launch while the phone is locked waits, then recovers on unlock;
    - an interrupted wipe finishes on the next launch, and a share received before the first launch survives it;
  - the module's fd tests from S2.
- **Retired:** the About-screen contract checks and every test of the old protocol.

### 10.5 CI and release

- **CI:**
  - On a PR: only the nearly free checks. These are format, lint, typecheck, the static outbound gate and the identity check. Suites do not run per PR (decision 10).
  - On promotion:
    - Android builds for the three variants;
    - an iOS simulator build;
    - reproducible prebuild, 16 KB pages and one Go runtime;
    - Vitest, Maestro, XCUITest, and from M1b the upgrade test;
    - the native dependency gate and the dynamic outbound gate;
    - a signed iOS archive with the share extension, using the existing team and identifiers.
  - **Where they run** (M4 groundwork, 2026-12-19). `ci.yml` runs these for a PR into `master`, a manual run and a release, never for a PR into `staging`:
    - the Android release builds of the three variants, each with its signer, one Go runtime, 16 KB pages (`check-16k.mts`), and the native dependency gate with a permission allowlist (`check-native-dependencies.mts`);
    - the iOS simulator release build of the production app, checking the share extension, one Go runtime, no dev launcher Bonjour service, and no denied pod;
    - a reproducible prebuild of both platforms (`check-prebuild-reproducible.mts`; `withDeterministicXcodeUuids` makes the iOS project reproducible);
    - the built identity check (`check-identity --built`), after those prebuilds, over a Metro export (`expo export --platform all --no-bytecode`) and the prebuilt projects. The licence list credits the vendored react-native-screens fork with its upstream URL; the mobile table names that list (`BUILT_LICENCE_RECORDS`), and Noli #328 exempts only its exact records;
    - Vitest (the `unit` and `react` projects);
    - the Maestro flows (`apps/mobile/e2e/maestro`, `maestro-android`): deterministic, with no server, in English and German and at Android's largest text size, over the first run to the Tailscale step, Settings, the component catalog and the share draft, on an emulator with the development build.
  - **Manual until automated.** Each promotion run lists these in its summary (`manual-gates`):
    - **Maestro on the iOS Simulator** (`apps/mobile/e2e/maestro/ios.mts`): the English and German passes on a development build for the simulator, as the production `ios-simulator` artifact has no component catalog; the runner makes and deletes its own simulator. The share draft and large text are checked by hand there.
    - **XCUITest:** the Mesh UI test target (`NoliMeshUITests.swift` and a `withIosUiTests` port) and an iOS Simulator. The target isn't ported yet.
    - **The 0.1.2 → 0.2.0 upgrade test** (section 6.1): a phone of each platform, or an emulator and a simulator, with 0.1.2 installed and its data in place. A device upgrade needs 0.1.2 and 0.2.0 signed with the same key.
    - **The dynamic outbound gate** (section 10.2): the scripted session on the emulator with `-tcpdump`, and on the iOS Simulator on the Mac with PKTAP (`apps/mobile/e2e/ios-outbound`), through a scoped root wrapper there. It also needs `.noli-port/outbound-allowed.json`.
    - **The signed iOS archive:** the paid team and the App Store Connect key. `release.yml` archives and signs on a `v*` tag; before that, it is signed by hand.
    - **Native module tests on iOS:** on a simulator, the Mesh module's and storage's Swift tests (`scripts/ios-tests.sh` in each; the Mesh one needs XcodeGen), the composer editor's and review diff's (`tests/run-ios.sh`), and the hosted unit tests of the vault, radio and the QR scanner (their podspecs' `test_spec`). The modules' JVM tests (Kotlin, with Robolectric where they need Android) run in CI's development release build: every module with `android/src/test`, and review diff's own test project (`tests/run-android.sh`). `scripts/ci.test.ts` keeps that step whole, and keeps these manual lines naming every suite nothing runs.
    - **Android instrumented module tests:** the `androidTest` suites of the Mesh module (its fd tests against the real library, section 10.4), storage, the vault, radio and the QR scanner, as `connectedDebugAndroidTest` on an emulator.
- **Release:** `old:.github/workflows/release.yml`, with the same steps:
  - a `v*` tag on `master` that matches the app version;
  - a GitHub release with notes;
  - TestFlight through an xcodebuild archive and the App Store Connect key;
  - Play internal through workload identity federation and `play-upload`;
  - store review submitted by hand;
  - the same secrets.
- **What it needs changed** (it reads the old layout, `release.yml:47-48,146`):
  - check out with `submodules: true`;
  - pnpm and Node 26.14.0 instead of bun;
  - `apps/mobile/` paths;
  - `APP_VERSION` exported from `apps/mobile/app.config.ts`;
  - no `client-mobile` step.
- **Store work for 0.2.0:**
  - iPad screenshots, because decision 9 keeps iPad support, and an app cannot drop iPad support in a later update;
  - `old:`'s Android `blockedPermissions` (system alert window, external storage; `old:app.config.ts:295-299`), merged with upstream's (`t3:apps/mobile/app.config.ts:318`).

### 10.6 Docs

- `README.md`: build steps with pnpm and the submodule; pairing with `noli mesh approve`.
- `docs/privacy.md`:
  - still "no analytics, crash reporting or tracking";
  - keep the Tailscale section;
  - add Open VSX and the radio as opt-in traffic;
  - add that on iOS 26 or later, the first on-device dictation downloads Apple's speech model from Apple (`t3:native/apple-speech/AppleSpeechEngine.swift:58-59`).
  - The first signed iOS archive confirms the speech-recognition purpose string (`old:app.config.ts:92-96`).
- `docs/support.md`: the new CLI commands and settings paths.

## 11. Order of work

### Now, before M0

- **Prepare the devices** (section 14). S3 needs both phones on the network that the dev server's tailnet uses.
- **Spikes run on branch builds,** so no train or release blocks them:
  - a Noli branch carrying the Noli-side changes;
  - Mesh Core artifacts built locally;
  - the staged rc.9 release helper, or a dev helper built with `-ldflags "-X main.version=0.2.0-rc.9"`. An unstamped helper reports `0.1.0`, and S3 would then fail closed.

  Until M1a, the submodule may pin that Noli branch commit.
- **The Noli-side changes,** on that branch:
  - the table-module, root and tools-root parameters for `rebrand.ts` and `check-identity.ts` (section 4.2), needed by S1;
  - S3 needs all of these (section 5.2):
    - the `forwardedGuard` grant field, behind the helper version check;
    - client-runtime's suspended state;
    - `connectionId`-keyed PR routing.
  - Enabler 1 and the QR hint follow later, for M2 and M3.

### M0: spikes, in this order

| Spike | Question | Pass |
| ----- | -------- | ---- |
| S1 | Does the workspace resolve? Covers the submodule, the generated workspace file, Noli's and upstream's patches, the root helpers of section 4.1, and Noli's rename run with the mobile table on a whole upstream tree. | A first `pnpm install` writes the lockfile, and a second, frozen install passes. `git status` inside `noli/` stays clean. Then `tsc` lists every error to burn down. A bundle and native builds are not expected yet: they need the section 3.3 cuts. |
| S2 | Mesh Core `noli_mesh_dial_forwarded` and the native module's threads and fd handling: ownership and close, partial writes, cancellation, bounded backpressure, EOF in each direction, and per-machine concurrency beside the serial lifecycle worker. | Locally built mobile artifacts pass the refreshed verifier. Native tests cover the fd and threading cases. Against a dev Noli server from the branch:<br>• the session path returns 404 over a forwarded stream and 200 over an unforwarded one;<br>• the grant carries `forwardedGuard` with a stamped helper of rc.8 or later, and omits it with a source-built helper. |
| S3 | Does the forwarded loopback route work end to end on real phones? | On the Pixel and the iPhone, a dev build with only the Mesh module and a bare client-runtime connection runs against a dev Noli server (its own `--base-dir`, never `~/.noli`). It must:<br>• pair and get a session over `exchange()`;<br>• move its listener from refusing to forwarding;<br>• load `/.well-known/noli/environment`, open `/ws`, stream a thread and send a large attachment;<br>• go to the background with an upload in flight and come back: the listener is rebound on the same port, and the upload resumes.<br>**There is no unforwarded listener, even here.** |

### M1a: the renamed app connects over Mesh

- **Workstreams:**
  - RT;
  - the section 3.3 cuts, including the connection-layer surgery;
  - TL;
  - MC and NM;
  - MX;
  - Settings → Connections → Noli Mesh with its pairing flow (section 7, without the first-run frame), so M1a can pair;
  - the native background and foreground lifecycle, with listeners rebound on resume (section 5.2);
  - the iOS backup and file-protection backstop (section 9.3), so M1a phones keep no thread data in iCloud-backed storage;
  - the per-PR checks of section 10.5.
- **First, a bootable app.** The section 3.3 cuts land, then the app launches on a simulator and an emulator. The first native Android build checks the `t3-terminal` JNI rename.
- **Exit:**
  - The renamed app builds on `staging`. It reaches paired machines only over forwarded Mesh routes, on both phones. It fails closed for an older host or an unstamped helper.
  - Nothing from section 10.1 remains. The static outbound gate, the native dependency gate and the identity check pass, and a first dynamic capture is clean.
  - The M1a tests of section 10.4 pass, on fresh installs with test data only. The released-port test runs on the iOS Simulator.
  - Mesh Core's release with `noli_mesh_dial_forwarded` is published, and the Noli-side changes are on Noli's `main`. The submodule pins `main`.
  - **A promotion runs every suite** before M1b starts.

### M1b: storage, the wipe and the share inbox

- **Workstreams:**
  - EC: the `bootStorage()` gate and the plaintext writers (section 9.3), with the database under SQLCipher as `old:` already runs it;
  - the 0.1.x wipe (section 6.1);
  - the share inbox.
- **Exit:**
  - Every plaintext writer in section 9.3 is sealed or in the purged cache, and the static writer gate runs.
  - The 0.1.2 → 0.2.0 upgrade test passes on both phones, including one interrupted wipe.
  - A launch while the phone is locked recovers once it unlocks.
  - A signed iOS archive with the share extension builds with the existing team and identifiers.
  - The M1a and M1b tests of section 10.4 pass at this promotion.

### M2: first run and the look

- **Workstreams:** FR's first-run frame, and DL with its Noli-side enabler 1.
- **Exit:**
  - A fresh install gets from Welcome to a streaming thread through Mesh pairing.
  - Every app-drawn surface follows the design language. Regenerating the brand gallery's pixel baselines waits until after 0.2.0.

### M3: Noli features and carried features

- **Workstreams:** NF (section 8, without its deferred list), CF, and QR with the desktop's QR hint.
- **Exit:**
  - Section 8's rows render on the phone with the desktop's strings.
  - Radio, Open VSX themes, Day and night and QR pairing work on both phones.

### M4: release and cut-over

- **Workstreams:** the promotion gates of section 10.5, docs and store text.
- **Exit:**
  - A promotion passes every gate in section 10.5.
  - 0.2.0 reaches TestFlight and Play internal from `master`.
- **Dependency.** Desktop 0.2.0 must ship `forwardedGuard` (section 5.2).

**Upstream sync, after 0.2.0.**

- **Now:** record the base as upstream v0.1.16 in `.noli-port/upstream/LEDGER.md`.
- **When Noli first merges a newer stable tag, the phone follows in its own train:**
  1. Bump the submodule.
  2. Take `t3:apps/mobile` at the same tag, renamed with the mobile table.
  3. Merge.
  4. Record the result.
- **The tool for that is built then, not for 0.2.0.** `noli/scripts/upstream-sync.ts` assumes Noli's layout: `main`, `.noli-prototype/upstream`, base tag v0.1.15 and the whole monorepo tree (`noli:scripts/upstream-sync.ts:35-51,146-156`). So it is no thin wrapper.
- **Rules from `noli:.noli-prototype/UPSTREAM.md`:**
  - cut at a boundary;
  - add beside;
  - stable releases only;
  - a protocol change moves the server and the phone together.

## 12. Checks before building on an inference

1. pnpm resolves the generated workspace from a submodule: overrides, patches and `.pnpmfile.cjs`. pnpm, Metro and `tsc` follow the root symlinks (S1).
2. Metro bundles only the `/client` and `/shared` subpaths of the provider packages, not their SDKs (M1a, first bundle).
3. While a Mesh registration is suspended, no consumer gets a prepared connection (section 5.2, S3).
4. The phone's role and scopes hide the right entry points through client-runtime's permission atoms, which about 40 upstream mobile files already use (M1a).
5. The device and server-browser WebViews work under the loopback-only cleartext policy (section 5.6, M1a).
6. On iOS, new files inherit the file-protection class set on Documents and Application Support (section 9.3, M1a). **Settled** (iOS device run, 2026-12-18, iPadOS 18.1.1 and 26.2): new files in Documents and Application Support already take `completeUntilFirstUserAuthentication`, and a folder set to `.complete` passes its class to new files, new subfolders and their files.
7. `noli:packages/shared/src/daylight.ts` imports JSON with `with { type: "json" }`. Babel with `babel-preset-expo` accepts it (S1). Only a Metro bundle settles it (M1a). If Metro does not, Noli switches it to a plain JSON import.

These were settled while this plan was reviewed, by S1, or by the loopback probe:

- **Loopback probe** (2026-12-18). Two apps, a listener and a squatter, ran on iPadOS 18.1.1 and 26.2, and on an iPhone 14 Pro with iOS 26.6.2 over USB. Over Wi-Fi the iPhone needed a wired connection first, after its iOS update.
  - The squatter could never bind the suspended listener's port: `EADDRINUSE`, with and without `SO_REUSEPORT`. That held over 90 s, 5 min and 30 min on the iPads, and over about 95 s on the iPhone. No request ever reached it.
  - On resume, the iPads' listener refused connections while `NWListener` still reported `ready`. The iPhone's still worked. On both, cancelling it and binding the same port again worked at once.
  - `http://127.0.0.1`, `http://localhost` and `ws://127.0.0.1` are allowed with no ATS keys.

- **S1 (`spike/s1-workspace`, `d13ab73`):**
  - The workspace resolves, both installs pass, and `noli/` stays clean.
  - `tsc` reports 282 errors in 92 files, where upstream's own app reports 0. 136 of them are in files section 3.3 deletes; the rest are mostly the connection layer.
  - Estimate to a bootable app: about 2–3 weeks.
  - `expo config` gives `codes.noli.mobile` and the `noli` scheme, and `metro.config.js` loads through the symlinks.

- Noli's server still serves device and server-browser streams (`/api/device-hub`).
- Noli's client-runtime no longer reads an analytics device id.
- `old:` already runs expo-sqlite under SQLCipher with the vault's key, so that is a task, not a spike.
- `expo-camera`'s Android barcode path uses ML Kit, so `noli-qr-scanner` stays.
- `t3:apps/mobile/modules/t3-subscription-widget` exists, as an Android-only resources module. A reviewer thought it did not.
- `setCompatibility` only updates the in-memory entry and disconnects the supervisor, and clearing it calls `connect`. It clears no data (`registry.ts:1269-1301`). It still cannot pause a machine for the background: it shows as "unsupported", and a port change drops it. Hence the suspended state.
- Mesh Core's `status` reports no version or capability (`mc:mesh/helper.go:46-61`), but release builds stamp the helper's version (`mc:scripts/release/build.py:453`), and `noli-mesh --version` prints it. So the desktop server checks its own helper's version, and Mesh Core gains no capability field.
- uniwind applies themes at runtime through `<ScopedVariables>`, as upstream's Material You does.
- Upstream does not park connections when the app goes to the background (`t3:apps/mobile/src/connection/platform.ts:39-69`). That is why listeners stay bound and refuse instead.
- A QR hint needs only the instance id: Mesh Core's instance id is the key fingerprint, and pairing re-checks it.
- Upstream does not fall back to a machine's transcriber on its own: with no voice grant it picks on-device (`voiceDestination.ts:262-280`). A paired machine must be chosen as the destination.

## 13. Risks

- **Upstream churn.** About 1,100 commits per stable release, and client-runtime reshaped after v0.1.16. The submodule pin keeps the phone and the server in step, but each sync is real work. Upstream's two fork tarballs (`react-native-screens` and `react-native-enriched-markdown`) and about 30 patches ride along. Noli rebuilds the enriched-markdown one with its own patches (`apps/mobile/deps/enriched-markdown`), so a sync moves its base commit and checks the patches still apply.
- **The 26-package install closure.** It makes installs heavy. If the first M1a bundle pulls in provider SDKs, the fix belongs in Noli's client-runtime manifest.
- **The private fast dev loop.** Upstream's task cache, Blacksmith runners and device pool belong to pingdotgg. Native builds here are local Xcode on the Mac and local Gradle.
- **iOS 18 floor.** It drops iOS 17 users of 0.1.x.
- **iPad and foldable layouts.** They add QA surface. The two iPads attached to the Mac cover iPad.
- **Re-pair and role changes end live streams by design** (rc.7). Reconnect must be quiet, and a revoke must read as one.
- **App Store review** of a remote-control app with an in-app Tailscale node. 0.1.x already passed TestFlight; the full review is still ahead.

## 14. Devices

- **iOS:** an iPhone 14 Pro (iOS 26.6.2) and two iPads (iPadOS 18.1.1 and 26.2), reached through a Mac on the same network with Xcode 27. After its iOS update, the iPhone needed one wired connection to the Mac before wireless development worked again.
- **Android:** a Pixel over `adb`, not connected yet. Reconnect it, or `adb pair` / `adb connect`, before S3.
