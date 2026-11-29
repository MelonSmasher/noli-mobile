import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { LicenceEntry, LicenceManifest } from "../../src/licences/manifest";
import { PLATFORMS, type Platform, readLock, vendorPath } from "./mesh-core";
import { PROJECT_ROOT } from "./process";

export const MANIFEST_FILE = "third-party-licenses.json";

/**
 * SPDX identifiers accepted in the shipped app: the permissive licences present
 * in the production closure, plus OFL-1.1 for the bundled font. Anything else
 * fails generation; a reviewed per-package exception goes in LICENCE_EXCEPTIONS.
 */
export const LICENCE_ALLOWLIST: Readonly<Record<string, true>> = {
  "0BSD": true,
  "Apache-2.0": true,
  "BSD-2-Clause": true,
  "BSD-3-Clause": true,
  "BlueOak-1.0.0": true,
  "CC-BY-4.0": true,
  "CC0-1.0": true,
  ISC: true,
  MIT: true,
  "OFL-1.1": true,
  // Permissive (the ICU4X crates linked by the Rust client facade).
  "Unicode-3.0": true,
  "Python-2.0": true,
  Unlicense: true,
};

export interface LicenceException {
  /** The exact declared expression this exception accepts. */
  readonly license: string;
  readonly reason: string;
}

/**
 * Reviewed non-allowlisted licences, keyed by name@version, accepted for that
 * package only (npm packages here, linked native crates in
 * NATIVE_LICENCE_EXCEPTIONS). An exception whose package is gone is a failure.
 */
export const LICENCE_EXCEPTIONS: Readonly<Record<string, LicenceException>> = {
  "lightningcss@1.33.0": {
    license: "MPL-2.0",
    reason:
      "File-level copyleft, used unmodified as Metro's CSS transformer via expo -> @expo/metro-config; " +
      "no lightningcss source is changed or shipped in the app bundle.",
  },
};

/**
 * Bundled files and linked native artifacts that are not npm packages and not
 * read from Mesh Core's packages. Later items append their entries (Rust
 * crates, Ghostty notices as `kind: "native"`). Paths are relative to the
 * project root.
 */
export interface BundledArtifact {
  readonly kind: "asset" | "native";
  readonly name: string;
  /** Literal version, or a TrueType/OpenType file whose `name` table (nameID 5) gives it. */
  readonly version: string | { readonly fontFile: string };
  readonly license: string;
  readonly source: string;
  readonly textFile: string;
}

export const BUNDLED_ARTIFACTS: readonly BundledArtifact[] = [
  {
    kind: "asset",
    name: "JetBrains Mono NL Nerd Font Mono",
    version: { fontFile: "assets/fonts/JetBrainsMonoNLNerdFontMono-Regular.ttf" },
    license: "OFL-1.1",
    source: "https://github.com/ryanoasis/nerd-fonts",
    textFile: "assets/fonts/OFL.txt",
  },
  {
    // JNA, which the Rust client facade's Kotlin bindings load through
    // (modules/noli-runtime/android/build.gradle). Dual-licensed; used under
    // Apache-2.0. Text: META-INF/LICENSE and META-INF/AL2.0 of the AAR
    // (sha256 b57125cb7d16253f0d65a80f7d3a4c3664effa711b8bdbb7f87fb572ce1624ed).
    kind: "native",
    name: "net.java.dev.jna:jna",
    version: "5.19.1",
    license: "Apache-2.0 OR LGPL-2.1-or-later",
    source: "https://github.com/java-native-access/jna",
    textFile: "modules/noli-runtime/android/licences/jna-5.19.1.txt",
  },
  {
    // Media3 (ExoPlayer, its audio processors and MediaSessionService), the
    // radio's Android playback engine (modules/noli-radio/android/build.gradle):
    // media3-exoplayer and media3-session with the media3-common, -container,
    // -database, -datasource, -decoder and -extractor modules they bring.
    // Text: https://www.apache.org/licenses/LICENSE-2.0.txt, which the
    // androidx/media repository's LICENSE carries.
    kind: "native",
    name: "androidx.media3",
    version: "1.9.1",
    license: "Apache-2.0",
    source: "https://github.com/androidx/media",
    textFile: "modules/noli-radio/android/licences/apache-2.0.txt",
  },
  {
    // Guava, which media3-common brings for ListenableFuture (the radio's
    // media session uses it too). Text: as for Media3.
    kind: "native",
    name: "com.google.guava:guava",
    version: "33.3.1-android",
    license: "Apache-2.0",
    source: "https://github.com/google/guava",
    textFile: "modules/noli-radio/android/licences/apache-2.0.txt",
  },
  {
    // CameraX, the pairing-code scanner's Android camera
    // (modules/noli-qr-scanner/android/build.gradle): camera-core, -camera2,
    // -lifecycle and -view with the camera2-pipe, -video and other AndroidX modules
    // they bring. Text: https://www.apache.org/licenses/LICENSE-2.0.txt, which
    // the AndroidX repository's LICENSE.txt carries.
    kind: "native",
    name: "androidx.camera",
    version: "1.6.2",
    license: "Apache-2.0",
    source: "https://android.googlesource.com/platform/frameworks/support/+/androidx-main/camera",
    textFile: "modules/noli-qr-scanner/android/licences/apache-2.0.txt",
  },
  {
    // libyuv, compiled into CameraX's libimage_processing_util_jni.so, which
    // camera-core 1.6.2 ships (its POM lists BSD-3-Clause beside Apache-2.0
    // for it). The AAR names no libyuv revision, so the version is the
    // CameraX release that carries it. Text: libyuv's LICENSE
    // (https://chromium.googlesource.com/libyuv/libyuv/+/refs/heads/main/LICENSE).
    kind: "native",
    name: "libyuv (in androidx.camera:camera-core)",
    version: "1.6.2",
    license: "BSD-3-Clause",
    source: "https://chromium.googlesource.com/libyuv/libyuv",
    textFile: "modules/noli-qr-scanner/android/licences/libyuv.txt",
  },
  {
    // ZXing's core, the pairing-code scanner's Android QR decoder
    // (modules/noli-qr-scanner/android/build.gradle): pure Java, on the
    // device. The jar (sha256
    // 71de5d89341b5fcf5dd89da7f44e84d825d0e084cdf3ec77c9abe26b0f0ceb13)
    // carries no licence file or NOTICE; its POM and repository name
    // Apache-2.0. Text: as for CameraX.
    kind: "native",
    name: "com.google.zxing:core",
    version: "3.5.4",
    license: "Apache-2.0",
    source: "https://github.com/zxing/zxing",
    textFile: "modules/noli-qr-scanner/android/licences/apache-2.0.txt",
  },
  {
    // SQLCipher, compiled into expo-sqlite on both platforms because
    // app.config.ts sets `useSQLCipher` (the encrypted cache).
    // Text: the licence header of expo-sqlite 58's vendor/sqlcipher/sqlite3.c
    // (SQLCipher 4.17.0 over SQLite 3.53.3, which is public domain).
    kind: "native",
    name: "SQLCipher",
    version: "4.17.0",
    license: "BSD-3-Clause",
    source: "https://github.com/sqlcipher/sqlcipher",
    textFile: "modules/noli-vault/licences/sqlcipher-4.17.0.txt",
  },
  {
    // OpenSSL's libcrypto, which expo-sqlite's SQLCipher build uses on Android
    // (SQLCIPHER_CRYPTO_OPENSSL); packaged from the prefab AAR
    // io.github.ronickg:openssl:3.3.2-1. OpenSSL 3 is Apache-2.0 (the POM's
    // "OpenSSL and SSLeay" names the 1.x licence). Text: the AAR's
    // META-INF/LICENSE.txt (AAR sha256
    // bdd7fdc6d5534b0c3d1d1b233de4c7a688086aa8b13dcee70699a178a89ee298).
    kind: "native",
    name: "OpenSSL",
    version: "3.3.2",
    license: "Apache-2.0",
    source: "https://github.com/openssl/openssl",
    textFile: "modules/noli-vault/licences/openssl-3.3.2.txt",
  },
  // The terminal renderer (modules/noli-terminal): upstream Ghostty's
  // libghostty-vt, vendored by scripts/libghostty-vt.ts at the commit in
  // modules/noli-terminal/libghostty-vt.lock.json, and what its static and
  // shared libraries link in (archive members wuffs-v0.4.o and compiler_rt.o;
  // uucode's generated Unicode tables). Notices: modules/noli-terminal/THIRD_PARTY_NOTICES.md.
  {
    kind: "native",
    name: "ghostty (libghostty-vt)",
    version: "06d872fa663ba1edab65126ddbb2705c0d565468",
    license: "MIT",
    source: "https://github.com/ghostty-org/ghostty",
    textFile: "modules/noli-terminal/vendor/libghostty-vt/LICENSE",
  },
  {
    // Dual-licensed; used under MIT.
    kind: "native",
    name: "wuffs",
    version: "7411f488fe2e2c205c3d3b3d28638b7356522930",
    license: "Apache-2.0 OR MIT",
    source: "https://github.com/google/wuffs",
    textFile: "modules/noli-terminal/licences/wuffs.txt",
  },
  {
    kind: "native",
    name: "uucode",
    version: "9d55524551411b493cca41ca06363625d90aff1e",
    license: "MIT AND Unicode-3.0",
    source: "https://github.com/jacobsandlund/uucode",
    textFile: "modules/noli-terminal/licences/uucode.txt",
  },
  {
    // T3 Code's Android libghostty-vt build patches (adapted in
    // modules/noli-terminal/scripts/patches, compiled into the Android
    // libraries) and the terminal module's structure (JNI snapshot, key bar),
    // from its apps/mobile/modules/t3-terminal.
    kind: "native",
    name: "T3 Code (terminal module patches)",
    version: "15903f11ab5e6252f543383b791c640a2dfbc5d1",
    license: "MIT",
    source: "https://github.com/pingdotgg/t3code",
    textFile: "modules/noli-terminal/licences/t3code.txt",
  },
  {
    // Zig's compiler_rt and standard library, compiled into libghostty-vt.
    kind: "native",
    name: "zig (compiler_rt, std)",
    version: "0.16.0",
    license: "MIT",
    source: "https://ziglang.org",
    textFile: "modules/noli-terminal/licences/zig.txt",
  },
];

/**
 * Reviewed licence-text overrides for npm packages that publish no licence
 * file, keyed by name@version: a file inside the package that holds the
 * licence text, or the text itself. An override whose package left the closure
 * is a failure, so the table cannot go stale.
 */
export type TextOverride =
  | { readonly reason: string; readonly textFile: string }
  | { readonly reason: string; readonly text: string };

const MIT_TERMS = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

const META_MIT: TextOverride = {
  reason:
    "Meta package published without a licence file; its sources point to the MIT LICENSE at " +
    "the repository root, identical in facebook/react-native, metro, flow, hermes, react and dotslash.",
  text: `MIT License\n\nCopyright (c) Meta Platforms, Inc. and affiliates.\n\n${MIT_TERMS}`,
};

const BPLIST_PARSER: TextOverride = {
  reason: "Published without a licence file; README.md carries the MIT text quoted here.",
  text: `(The MIT License)

Copyright (c) 2012 Near Infinity Corporation

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
`,
};

const META_MIT_PACKAGES = [
  "@react-native/asset-utils@0.88.1",
  "@react-native/babel-plugin-codegen@0.88.0",
  "@react-native/babel-plugin-codegen@0.88.1",
  "@react-native/babel-preset@0.88.0",
  "@react-native/codegen@0.88.0",
  "@react-native/codegen@0.88.1",
  "@react-native/community-cli-plugin@0.88.1",
  "@react-native/debugger-shell@0.88.1",
  "@react-native/dev-middleware@0.88.1",
  "@react-native/gradle-plugin@0.88.1",
  "@react-native/js-polyfills@0.88.0",
  "@react-native/js-polyfills@0.88.1",
  "@react-native/metro-babel-transformer@0.88.0",
  "@react-native/metro-config@0.88.0",
  "@react-native/normalize-colors@0.88.1",
  "@react-native/virtualized-lists@0.88.1",
  "babel-plugin-react-compiler@1.0.0",
  "fb-dotslash@0.5.8",
  "flow-estree@0.327.0",
  "flow-estree@0.331.0",
  "flow-parser@0.327.0",
  "flow-parser@0.331.0",
  "hermes-compiler@260318099.0.5",
  "metro@0.87.1",
  "metro-babel-transformer@0.87.1",
  "metro-cache@0.87.1",
  "metro-cache-key@0.87.1",
  "metro-config@0.87.1",
  "metro-core@0.87.1",
  "metro-file-map@0.87.1",
  "metro-minify-terser@0.87.1",
  "metro-resolver@0.87.1",
  "metro-runtime@0.87.1",
  "metro-source-map@0.87.1",
  "metro-symbolicate@0.87.1",
  "metro-transform-plugins@0.87.1",
  "metro-transform-worker@0.87.1",
  "ob1@0.87.1",
  "react-devtools-core@6.1.5",
];

export const TEXT_OVERRIDES: Readonly<Record<string, TextOverride>> = {
  ...Object.fromEntries(META_MIT_PACKAGES.map((key) => [key, META_MIT])),
  "@react-native/debugger-frontend@0.88.1": {
    reason: "The BSD-3-Clause text (Meta + Chromium authors) ships under dist/third-party/.",
    textFile: "dist/third-party/LICENSE",
  },
  "bplist-parser@0.3.1": BPLIST_PARSER,
  "bplist-parser@0.3.2": BPLIST_PARSER,
  "boolbase@1.0.0": {
    reason:
      "Published without a licence file; text from github.com/fb55/boolbase LICENSE (master).",
    text: `Copyright (c) 2014-2015, Felix Boehm <me@feedic.com>

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
`,
  },
  "jimp-compact@0.16.1": {
    reason:
      'Published without a licence file; README.md says "MIT - Based on Jimp" and links Jimp\'s ' +
      "LICENSE, quoted here from github.com/oliver-moran/jimp at v0.16.1.",
    text: `MIT License\n\nCopyright (c) 2018 Oliver Moran\n\n${MIT_TERMS}`,
  },
  "standard-navigation@0.0.8": {
    reason:
      "Published without a licence file; text from github.com/react-navigation/standard-navigation " +
      "LICENSE (main).",
    text: `MIT License\n\nCopyright (c) 2026 React Navigation Contributors\n\n${MIT_TERMS}`,
  },
  "structured-headers@0.4.1": {
    reason:
      "Published without a licence file; text from github.com/evert/structured-header LICENSE (main).",
    text: `MIT License\n\nCopyright (c) 2018-2026 Evert Pot\n\n${MIT_TERMS}`,
  },
};

/**
 * Reviewed SPDX expressions of the Go modules linked into Mesh Core, keyed by
 * module@version. The packages ship each module's notice files but no licence
 * ids (by design), so every id here was read off those notices. A module in
 * either platform's inventory without an entry, or an entry matching no
 * module, is a failure, so the table cannot go stale.
 */
export const GO_MODULE_LICENCES: Readonly<Record<string, string>> = {
  "filippo.io/edwards25519@v1.2.0": "BSD-3-Clause",
  // Three-clause text naming "the author" rather than the copyright holders.
  "github.com/creachadair/msync@v0.8.1": "BSD-3-Clause",
  "github.com/fxamacker/cbor/v2@v2.9.0": "MIT",
  "github.com/gaissmai/bart@v0.26.1": "MIT",
  "github.com/go-json-experiment/json@v0.0.0-20260214004413-d219187c3433": "BSD-3-Clause",
  "github.com/golang/groupcache@v0.0.0-20241129210726-2c02b8208cf8": "Apache-2.0",
  "github.com/google/btree@v1.1.3": "Apache-2.0",
  "github.com/hdevalence/ed25519consensus@v0.2.0": "BSD-3-Clause",
  // Two clauses only: no non-endorsement clause.
  "github.com/huin/goupnp@v1.3.0": "BSD-2-Clause",
  // LICENSE: BSD-3-Clause (Go, snappy), Apache-2.0 for gzhttp/*, MIT for
  // s2/cmd/internal/{readahead,filepathx}/*; zstd/internal/xxhash is MIT.
  "github.com/klauspost/compress@v1.19.1": "Apache-2.0 AND BSD-3-Clause AND MIT",
  "github.com/mdlayher/socket@v0.5.0": "MIT",
  "github.com/pires/go-proxyproto@v0.8.1": "Apache-2.0",
  "github.com/tailscale/peercred@v0.0.0-20250107143737-35a0c7bd7edc": "BSD-3-Clause",
  "github.com/tailscale/web-client-prebuilt@v0.0.0-20250124233751-d4cd19a26976": "BSD-3-Clause",
  // The MIT permission and warranty text without a title or copyright line.
  "github.com/tailscale/wireguard-go@v0.0.0-20260715223240-2e01ba5b00f0": "MIT",
  "github.com/x448/float16@v0.8.4": "MIT",
  "go4.org/mem@v0.0.0-20240501181205-ae6ca9944745": "Apache-2.0",
  "go4.org/netipx@v0.0.0-20231129151722-fdeea329fbba": "BSD-3-Clause",
  "golang.org/x/crypto@v0.54.0": "BSD-3-Clause",
  "golang.org/x/exp@v0.0.0-20260410095643-746e56fc9e2f": "BSD-3-Clause",
  "golang.org/x/net@v0.56.0": "BSD-3-Clause",
  "golang.org/x/oauth2@v0.36.0": "BSD-3-Clause",
  "golang.org/x/sync@v0.22.0": "BSD-3-Clause",
  "golang.org/x/sys@v0.47.0": "BSD-3-Clause",
  "golang.org/x/term@v0.45.0": "BSD-3-Clause",
  "golang.org/x/text@v0.40.0": "BSD-3-Clause",
  "golang.org/x/time@v0.15.0": "BSD-3-Clause",
  // LICENSE: Apache-2.0, plus "some files" under MIT and under BSD-3-Clause.
  "gvisor.dev/gvisor@v0.0.0-20260224225140-573d5e7127a8": "Apache-2.0 AND BSD-3-Clause AND MIT",
  // LICENSE is BSD-3-Clause; the second notice file, license_test.go, checks
  // for the `SPDX-License-Identifier: BSD-3-Clause` header.
  "tailscale.com@v1.102.5": "BSD-3-Clause",
};

const MESH_CORE = {
  name: "noli-mesh-core",
  license: "MIT",
  source: "https://github.com/MelonSmasher/noli-mesh-core",
} as const;
const GO_TOOLCHAIN = { name: "go", license: "BSD-3-Clause", source: "https://go.dev/" } as const;
const MESH_CORE_FETCH = "bun scripts/mesh-core.ts fetch ios android";

export class LicencePolicyError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Licence policy failed:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "LicencePolicyError";
  }
}

const UNIFFI_MPL: LicenceException = {
  license: "MPL-2.0",
  reason:
    "File-level copyleft. UniFFI's runtime crates are compiled unmodified into the Rust client " +
    "facade; their source is the published crate, and the licence text ships here.",
};

/** Reviewed non-allowlisted licences of crates linked into the Rust client facade. */
export const NATIVE_LICENCE_EXCEPTIONS: Readonly<Record<string, LicenceException>> = {
  "uniffi@0.32.2": UNIFFI_MPL,
  "uniffi_core@0.32.2": UNIFFI_MPL,
  "uniffi_pipeline@0.32.2": UNIFFI_MPL,
};

export interface GenerateOptions {
  readonly root: string;
  readonly artifacts?: readonly BundledArtifact[];
  readonly allowlist?: Readonly<Record<string, true>>;
  readonly exceptions?: Readonly<Record<string, LicenceException>>;
  readonly overrides?: Readonly<Record<string, TextOverride>>;
  /**
   * SPDX ids of Mesh Core's Go modules; `null` for a root that links no native
   * runtime (neither Mesh Core nor the Rust client facade).
   */
  readonly goModuleLicences?: Readonly<Record<string, string>> | null;
  readonly nativeExceptions?: Readonly<Record<string, LicenceException>>;
}

interface PackageJson {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly license?: unknown;
  readonly licenses?: unknown;
  readonly repository?: unknown;
  readonly homepage?: unknown;
  readonly dependencies?: unknown;
  readonly optionalDependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly peerDependenciesMeta?: unknown;
  readonly os?: unknown;
  readonly cpu?: unknown;
  readonly libc?: unknown;
}

interface InstalledPackage {
  readonly dir: string;
  readonly json: PackageJson;
  readonly name: string;
  readonly version: string;
}

function readJson(file: string): PackageJson {
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return value as PackageJson;
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(value)) if (typeof v === "string") out[key] = v;
  return out;
}

function isOptionalPeer(meta: unknown, name: string): boolean {
  if (typeof meta !== "object" || meta === null || !(name in meta)) return false;
  const entry: unknown = Object.entries(meta).find(([key]) => key === name)?.[1];
  return (
    typeof entry === "object" && entry !== null && "optional" in entry && entry.optional === true
  );
}

/**
 * Node's module lookup for a bare package name from `fromDir`: each ancestor's
 * `node_modules`, nearest first, stopping at the project root. Returns the
 * real path of the package directory.
 */
export function resolvePackageDir(root: string, fromDir: string, name: string): string | null {
  let dir = fromDir;
  for (;;) {
    if (path.basename(dir) !== "node_modules") {
      const candidate = path.join(dir, "node_modules", name);
      if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    }
    if (dir === root) return null;
    const parent = path.dirname(dir);
    if (parent === dir || !(parent + path.sep).startsWith(root + path.sep)) return null;
    dir = parent;
  }
}

function loadPackage(dir: string): InstalledPackage {
  const json = readJson(path.join(dir, "package.json"));
  if (typeof json.name !== "string" || typeof json.version !== "string") {
    throw new Error(`${dir}/package.json has no name or version`);
  }
  return { dir, json, name: json.name, version: json.version };
}

interface DependencyEdge {
  readonly name: string;
  /** False for optionalDependencies and peers: a missing package is skipped, not a failure. */
  readonly required: boolean;
}

function dependencyEdges(json: PackageJson, includePeers: boolean): DependencyEdge[] {
  const optional = stringRecord(json.optionalDependencies);
  const edges = new Map<string, boolean>();
  for (const name of Object.keys(stringRecord(json.dependencies))) {
    edges.set(name, !(name in optional));
  }
  for (const name of Object.keys(optional)) edges.set(name, false);
  if (includePeers) {
    for (const name of Object.keys(stringRecord(json.peerDependencies))) {
      if (!isOptionalPeer(json.peerDependenciesMeta, name) && !edges.has(name)) {
        edges.set(name, false);
      }
    }
  }
  return [...edges.entries()]
    .map(([name, required]) => ({ name, required }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The production closure of the root package: `dependencies` (never
 * devDependencies), then each package's dependencies, installed
 * optionalDependencies and installed non-optional peerDependencies.
 *
 * Optional packages restricted by `os`/`cpu`/`libc` are prebuilt binaries for
 * the build host (e.g. lightningcss-darwin-arm64); they differ between macOS
 * and Linux installs, so they are left out to keep the manifest identical on
 * every host. Their parent package carries the licence.
 */
export function productionClosure(root: string, problems: string[]): Map<string, InstalledPackage> {
  const rootJson = readJson(path.join(root, "package.json"));
  const found = new Map<string, InstalledPackage>();
  const visitedDirs = new Set<string>();
  const queue: { pkgDir: string; edges: DependencyEdge[]; from: string }[] = [
    {
      pkgDir: root,
      edges: dependencyEdges({ dependencies: rootJson.dependencies }, false),
      from: "package.json",
    },
  ];
  while (queue.length > 0) {
    const { pkgDir, edges, from } = queue.shift()!;
    for (const edge of edges) {
      const dir = resolvePackageDir(root, pkgDir, edge.name);
      if (dir === null) {
        if (edge.required) problems.push(`${edge.name} (required by ${from}) is not installed`);
        continue;
      }
      if (visitedDirs.has(dir)) continue;
      visitedDirs.add(dir);
      const pkg = loadPackage(dir);
      if (!edge.required && (pkg.json.os ?? pkg.json.cpu ?? pkg.json.libc) !== undefined) continue;
      const key = `${pkg.name}@${pkg.version}`;
      if (!found.has(key)) found.set(key, pkg);
      queue.push({ pkgDir: dir, edges: dependencyEdges(pkg.json, true), from: key });
    }
  }
  return found;
}

function legacyLicenceType(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && "type" in value) {
    return typeof value.type === "string" ? value.type : null;
  }
  return null;
}

/** The SPDX expression declared by `license`, or by the legacy `licenses` field. */
export function declaredLicence(json: PackageJson): string | null {
  const direct = legacyLicenceType(json.license);
  if (direct !== null) return direct.trim() || null;
  const legacy = json.licenses;
  const items = Array.isArray(legacy) ? legacy : legacy === undefined ? [] : [legacy];
  const types = items.map(legacyLicenceType);
  const parts = types.flatMap((t) => (t === null || t.trim() === "" ? [] : [t.trim()]));
  if (parts.length === 0 || parts.length !== types.length) return null;
  if (parts.length === 1) return parts[0]!;
  return parts.map((t) => (/\s/.test(t) ? `(${t})` : t)).join(" OR ");
}

/**
 * Whether an SPDX expression is satisfied by the allowlist: OR needs one
 * allowed alternative, AND needs all operands. `X WITH Y` must be allowlisted
 * as written. Malformed expressions are not allowed.
 */
export function isLicenceAllowed(
  expression: string,
  allowlist: Readonly<Record<string, true>>,
): boolean {
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const isOperator = (t: string | undefined, op: string): boolean => t?.toUpperCase() === op;

  function primary(): boolean {
    const token = tokens[pos++];
    if (token === undefined) throw new Error("unexpected end");
    if (token === "(") {
      const value = orExpr();
      if (tokens[pos++] !== ")") throw new Error("missing )");
      return value;
    }
    if (token === ")" || ["AND", "OR", "WITH"].includes(token.toUpperCase())) {
      throw new Error(`unexpected ${token}`);
    }
    if (isOperator(peek(), "WITH")) {
      pos++;
      const exception = tokens[pos++];
      if (exception === undefined || exception === "(" || exception === ")") {
        throw new Error("bad WITH");
      }
      return allowlist[`${token} WITH ${exception}`] === true;
    }
    return allowlist[token] === true;
  }
  function andExpr(): boolean {
    let value = primary();
    while (isOperator(peek(), "AND")) {
      pos++;
      const right = primary();
      value = value && right;
    }
    return value;
  }
  function orExpr(): boolean {
    let value = andExpr();
    while (isOperator(peek(), "OR")) {
      pos++;
      const right = andExpr();
      value = value || right;
    }
    return value;
  }

  try {
    const value = orExpr();
    return pos === tokens.length && value;
  } catch {
    return false;
  }
}

const LICENCE_FILE = /^(?:un)?(?:licen[cs]e|copying)(?:[-_.][a-z0-9.-]+)?$/i;
const NON_TEXT_EXTENSION = /\.(?:js|cjs|mjs|ts|json|map|html)$/i;

/**
 * NOTICE files (Apache-2.0 section 4(d)) and bundled-material notices such as
 * @melonsmasher/noli-presentation's THIRD_PARTY_NOTICES, which carries the
 * Evergruv theme's MIT notice. They travel with the licence text.
 */
const NOTICE_FILE = /^(?:third[-_]party[-_])?notices?(?:[-_.][a-z0-9.-]+)?$/i;

function filesMatching(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir)
    .filter((name) => pattern.test(name) && !NON_TEXT_EXTENSION.test(name))
    .filter((name) => statSync(path.join(dir, name)).isFile())
    .sort();
}

/** Licence files directly inside a package directory, sorted by name. */
export function findLicenceFiles(dir: string): string[] {
  return filesMatching(dir, LICENCE_FILE);
}

export function normaliseText(text: string): string {
  return `${text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trimEnd()}\n`;
}

/** Repository URL (browser form) or homepage, when the package declares one. */
export function packageSource(json: PackageJson): string | null {
  const repo = json.repository;
  const raw =
    typeof repo === "object" && repo !== null && "url" in repo ? repo.url : (repo ?? undefined);
  if (typeof raw === "string" && raw.trim() !== "") {
    let url = raw.trim();
    const shorthand = /^(github|gitlab|bitbucket):(.+)$/.exec(url);
    if (shorthand) {
      url = `https://${shorthand[1]}.${shorthand[1] === "bitbucket" ? "org" : "com"}/${shorthand[2]}`;
    } else if (/^[\w.-]+\/[\w.-]+$/.test(url)) {
      url = `https://github.com/${url}`;
    }
    url = url
      .replace(/^git\+/, "")
      .replace(/^git:\/\//, "https://")
      .replace(/^ssh:\/\/(?:git@)?/, "https://")
      .replace(/^git@([^:]+):/, "https://$1/")
      .replace(/\.git$/, "");
    return url;
  }
  return typeof json.homepage === "string" && json.homepage.trim() !== ""
    ? json.homepage.trim()
    : null;
}

/** The version string of a TrueType/OpenType font from its `name` table (nameID 5). */
export function readFontVersion(file: string): string {
  const data = readFileSync(file);
  const fail = (why: string): never => {
    throw new Error(`${file}: ${why}`);
  };
  if (data.length < 12) fail("not a font file");
  const numTables = data.readUInt16BE(4);
  let nameOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const record = 12 + 16 * i;
    if (record + 16 > data.length) fail("truncated table directory");
    if (data.toString("latin1", record, record + 4) === "name") {
      nameOffset = data.readUInt32BE(record + 8);
    }
  }
  if (nameOffset < 0 || nameOffset + 6 > data.length) fail("no name table");
  const count = data.readUInt16BE(nameOffset + 2);
  const stringBase = nameOffset + data.readUInt16BE(nameOffset + 4);
  let mac: string | null = null;
  for (let i = 0; i < count; i++) {
    const record = nameOffset + 6 + 12 * i;
    if (record + 12 > data.length) fail("truncated name table");
    const platform = data.readUInt16BE(record);
    const encoding = data.readUInt16BE(record + 2);
    const language = data.readUInt16BE(record + 4);
    const nameId = data.readUInt16BE(record + 6);
    const length = data.readUInt16BE(record + 8);
    const start = stringBase + data.readUInt16BE(record + 10);
    if (nameId !== 5 || start + length > data.length) continue;
    const bytes = data.subarray(start, start + length);
    if (platform === 3 && encoding === 1 && language === 0x409) {
      return Buffer.from(bytes).swap16().toString("utf16le").trim();
    }
    if (platform === 1 && encoding === 0) mac = bytes.toString("latin1").trim();
  }
  return mac ?? fail("no version string (nameID 5)");
}

/**
 * `Version 2.304; ttfautohint (...);Nerd Fonts 3.4.0` -> `2.304 (Nerd Fonts 3.4.0)`.
 * Any other shape is used verbatim.
 */
export function fontVersionLabel(nameId5: string): string {
  const version = /^Version\s+([^;\s]+)/i.exec(nameId5);
  if (!version) return nameId5;
  const nerdFonts = /Nerd Fonts\s+([^;\s]+)/.exec(nameId5);
  return nerdFonts ? `${version[1]} (Nerd Fonts ${nerdFonts[1]})` : version[1]!;
}

export interface InventoryRow {
  readonly module: string;
  readonly version: string;
  readonly files: number;
}

const INVENTORY_ROW = /^(\S+)\t(\S+)\t(\d+) notice file\(s\)$/;

/**
 * The rows of a Mesh Core `notices/MODULES.txt`: `module<TAB>version<TAB>N
 * notice file(s)`. Lines without a tab are its prose header.
 */
export function parseModuleInventory(text: string): InventoryRow[] {
  const rows: InventoryRow[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.includes("\t")) continue;
    const match = INVENTORY_ROW.exec(line);
    if (match === null) {
      throw new Error(`notices/MODULES.txt line ${index + 1} is not a module row: ${line}`);
    }
    rows.push({ module: match[1]!, version: match[2]!, files: Number(match[3]) });
  }
  return rows;
}

/** Files below `dir`, as `/`-separated paths relative to it. */
function filesUnder(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesUnder(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

export interface GoModuleNotice {
  readonly module: string;
  readonly version: string;
  /** All of the module's notice files, sorted by path and concatenated. */
  readonly text: string;
}

export interface MeshCorePackage {
  /** The `noli-mesh` package version in the SBOM. */
  readonly version: string;
  /** The Go toolchain package version in the SBOM, e.g. `go1.27.2`. */
  readonly goVersion: string;
  readonly licence: string;
  readonly goLicence: string;
  readonly modules: readonly GoModuleNotice[];
}

/**
 * Reads one fetched Mesh Core package directory (already resolved). Throws on
 * the first missing or inconsistent file, with paths relative to the package.
 */
export function readMeshCorePackage(dir: string): MeshCorePackage {
  const read = (rel: string): string => {
    const file = path.join(dir, rel);
    if (!existsSync(file)) throw new Error(`${rel} does not exist`);
    return readFileSync(file, "utf8");
  };
  const sbom = JSON.parse(read("sbom.spdx.json")) as { packages?: unknown };
  const packages = (Array.isArray(sbom.packages) ? sbom.packages : []) as {
    SPDXID?: unknown;
    versionInfo?: unknown;
  }[];
  const versionOf = (id: string): string => {
    const version = packages.find((p) => p.SPDXID === id)?.versionInfo;
    if (typeof version !== "string") throw new Error(`sbom.spdx.json has no ${id} version`);
    return version;
  };
  const listed = new Set(["GO-LICENSE", "MODULES.txt"]);
  const modules = parseModuleInventory(read("notices/MODULES.txt")).map((row) => {
    const name = `${row.module.split("/").join("__")}@${row.version}`;
    listed.add(name);
    const noticeDir = path.join(dir, "notices", name);
    const files = existsSync(noticeDir) ? filesUnder(noticeDir).sort() : [];
    if (files.length !== row.files) {
      throw new Error(
        `notices/${name} holds ${files.length} notice file(s), MODULES.txt lists ${row.files}`,
      );
    }
    const text = files
      .map((f) => normaliseText(readFileSync(path.join(noticeDir, f), "utf8")))
      .join("\n");
    return { module: row.module, version: row.version, text };
  });
  for (const name of readdirSync(path.join(dir, "notices")).sort()) {
    if (!listed.has(name)) throw new Error(`notices/${name} is not in MODULES.txt`);
  }
  return {
    version: versionOf("SPDXRef-noli-mesh"),
    goVersion: versionOf("SPDXRef-Go-Toolchain"),
    licence: read("LICENSE"),
    goLicence: read("notices/GO-LICENSE"),
    modules,
  };
}

export interface NativeNotice {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly source: string;
  readonly text: string;
}

/**
 * Mesh Core, the Go runtime and every Go module linked into it: the union of
 * the iOS and Android packages, each read once through its resolved vendor
 * symlink. A missing or stale package is a failure naming the fetch command.
 */
export function meshCoreNotices(
  root: string,
  licences: Readonly<Record<string, string>>,
  problems: string[],
): NativeNotice[] {
  const moduleDir = path.join(root, "modules", "noli-runtime");
  const lockFile = path.join(moduleDir, "mesh-core.lock.json");
  if (!existsSync(lockFile)) {
    problems.push(`Mesh Core: ${path.relative(root, lockFile)} does not exist`);
    return [];
  }
  let lockVersion: string;
  try {
    lockVersion = readLock(lockFile).version;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    problems.push(`Mesh Core: ${message.replace(root + path.sep, "")}`);
    return [];
  }

  const found = new Map<string, { notice: NativeNotice | null; platform: Platform }>();
  const moduleKeys = new Set<string>();
  let complete = true;
  /** `license` null: a Go module without a reviewed SPDX id. */
  const add = (
    platform: Platform,
    notice: Omit<NativeNotice, "license">,
    license: string | null,
  ) => {
    const key = `${notice.name}@${notice.version}`;
    const text = normaliseText(notice.text);
    const previous = found.get(key);
    if (previous !== undefined) {
      if (previous.notice !== null && previous.notice.text !== text) {
        problems.push(
          `native ${key}: notices differ between the ${previous.platform} and ${platform} packages`,
        );
      }
      return;
    }
    if (license === null) {
      problems.push(`Go module ${key}: no reviewed SPDX id in GO_MODULE_LICENCES`);
    } else if (text.trim() === "") {
      problems.push(`native ${key}: the ${platform} package ships no notice text`);
    }
    const usable = license !== null && text.trim() !== "";
    found.set(key, { notice: usable ? { ...notice, license, text } : null, platform });
  };

  for (const platform of PLATFORMS) {
    const link = vendorPath(platform, moduleDir);
    const where = path.relative(root, link);
    let pkg: MeshCorePackage;
    try {
      pkg = readMeshCorePackage(realpathSync(link));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      problems.push(
        `Mesh Core ${platform} package ${where}: ${existsSync(link) ? message : "not fetched"}; ` +
          `run ${MESH_CORE_FETCH}`,
      );
      complete = false;
      continue;
    }
    if (pkg.version !== lockVersion) {
      problems.push(
        `Mesh Core ${platform} package ${where} is ${pkg.version} but the lock pins ` +
          `${lockVersion}; run ${MESH_CORE_FETCH}`,
      );
      complete = false;
      continue;
    }
    add(
      platform,
      { name: MESH_CORE.name, version: lockVersion, source: MESH_CORE.source, text: pkg.licence },
      MESH_CORE.license,
    );
    add(
      platform,
      {
        name: GO_TOOLCHAIN.name,
        version: pkg.goVersion,
        source: GO_TOOLCHAIN.source,
        text: pkg.goLicence,
      },
      GO_TOOLCHAIN.license,
    );
    for (const { module, version, text } of pkg.modules) {
      const key = `${module}@${version}`;
      moduleKeys.add(key);
      add(
        platform,
        { name: module, version, source: `https://pkg.go.dev/${key}`, text },
        Object.hasOwn(licences, key) ? licences[key]! : null,
      );
    }
  }
  // With a package missing the union is partial; its modules would look stale.
  if (complete) {
    for (const key of Object.keys(licences).sort()) {
      if (!moduleKeys.has(key)) {
        problems.push(`Go module licence ${key} matches no module in the Mesh Core packages`);
      }
    }
  }
  return [...found.values()].flatMap(({ notice }) => (notice === null ? [] : [notice]));
}

function compareEntries(a: LicenceEntry, b: LicenceEntry): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.version !== b.version) return a.version < b.version ? -1 : 1;
  return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
}

/**
 * The Rust client facade's licence manifest (`licenses.json` of the verified
 * `noli-client-mobile` release under modules/noli-runtime/vendor), already in
 * this manifest's shape: every linked crate and rust-std. Each entry's text
 * must be present; a missing release fails with the fetch hint.
 */
export function clientMobileNotices(root: string, problems: string[]): NativeNotice[] {
  const link = path.join(root, "modules", "noli-runtime", "vendor", "client-mobile");
  const file = path.join(link, "licenses.json");
  if (!existsSync(file)) {
    problems.push(
      `Rust client facade: ${path.relative(root, file)} is missing; run bun scripts/client-mobile.ts fetch`,
    );
    return [];
  }
  let manifest: { schemaVersion?: unknown; entries?: unknown; texts?: unknown };
  try {
    manifest = JSON.parse(readFileSync(realpathSync(file), "utf8")) as typeof manifest;
  } catch {
    problems.push("Rust client facade: licenses.json is not JSON");
    return [];
  }
  const texts = manifest.texts as Record<string, unknown> | undefined;
  if (
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.entries) ||
    typeof texts !== "object" ||
    texts === null
  ) {
    problems.push("Rust client facade: licenses.json is not a schemaVersion 1 licence manifest");
    return [];
  }
  const notices: NativeNotice[] = [];
  for (const raw of manifest.entries as Record<string, unknown>[]) {
    const { name, version, license, source, textId } = raw;
    const text = typeof textId === "string" ? texts[textId] : undefined;
    if (
      typeof name !== "string" ||
      typeof version !== "string" ||
      typeof license !== "string" ||
      typeof text !== "string" ||
      text.trim() === ""
    ) {
      problems.push(
        `Rust client facade: malformed licence entry ${JSON.stringify(raw).slice(0, 120)}`,
      );
      continue;
    }
    if (typeof source !== "string") {
      problems.push(`Rust client facade: ${name}@${version} has no source`);
      continue;
    }
    notices.push({ name, version, license, source, text });
  }
  return notices;
}

/** Builds the manifest, or throws LicencePolicyError listing every failure. */
export function generateManifest(options: GenerateOptions): LicenceManifest {
  const root = realpathSync(options.root);
  const allowlist = options.allowlist ?? LICENCE_ALLOWLIST;
  const exceptions = options.exceptions ?? LICENCE_EXCEPTIONS;
  const overrides = options.overrides ?? TEXT_OVERRIDES;
  const artifacts = options.artifacts ?? BUNDLED_ARTIFACTS;
  const goModuleLicences =
    options.goModuleLicences === undefined ? GO_MODULE_LICENCES : options.goModuleLicences;
  const problems: string[] = [];
  const texts = new Map<string, string>();
  const entries: LicenceEntry[] = [];

  const addText = (text: string): string => {
    const normalised = normaliseText(text);
    const id = createHash("sha256").update(normalised, "utf8").digest("hex");
    texts.set(id, normalised);
    return id;
  };

  const closure = productionClosure(root, problems);
  for (const [key, pkg] of closure) {
    const license = declaredLicence(pkg.json);
    if (license === null) {
      problems.push(`${key}: no license declared (${path.relative(root, pkg.dir)}/package.json)`);
      continue;
    }
    if (!isLicenceAllowed(license, allowlist) && exceptions[key]?.license !== license) {
      problems.push(`${key}: licence "${license}" is not on the allowlist`);
      continue;
    }
    const override = overrides[key];
    const files = findLicenceFiles(pkg.dir);
    let text: string | null = null;
    if (override !== undefined) {
      if (files.length > 0) {
        problems.push(`${key}: ships ${files.join(", ")}; remove its text override`);
      } else if ("text" in override) {
        text = override.text;
      } else {
        const file = path.join(pkg.dir, override.textFile);
        if (existsSync(file)) text = readFileSync(file, "utf8");
        else problems.push(`${key}: override text file ${override.textFile} does not exist`);
      }
    } else if (files.length === 0) {
      problems.push(`${key}: no licence text file in ${path.relative(root, pkg.dir)}`);
    } else {
      text = [...files, ...filesMatching(pkg.dir, NOTICE_FILE)]
        .map((f) => normaliseText(readFileSync(path.join(pkg.dir, f), "utf8")))
        .join("\n");
    }
    if (text === null) continue;
    entries.push({
      kind: "npm",
      name: pkg.name,
      version: pkg.version,
      license,
      source: packageSource(pkg.json),
      textId: addText(text),
    });
  }
  for (const key of Object.keys(overrides).sort()) {
    if (!closure.has(key)) problems.push(`text override ${key} matches no package in the closure`);
  }
  for (const key of Object.keys(exceptions).sort()) {
    if (!closure.has(key))
      problems.push(`licence exception ${key} matches no package in the closure`);
  }

  for (const artifact of artifacts) {
    const label = `${artifact.kind} ${artifact.name}`;
    if (!isLicenceAllowed(artifact.license, allowlist)) {
      problems.push(`${label}: licence "${artifact.license}" is not on the allowlist`);
      continue;
    }
    const textFile = path.join(root, artifact.textFile);
    if (!existsSync(textFile)) {
      problems.push(`${label}: licence text ${artifact.textFile} does not exist`);
      continue;
    }
    let version: string;
    try {
      version =
        typeof artifact.version === "string"
          ? artifact.version
          : fontVersionLabel(readFontVersion(path.join(root, artifact.version.fontFile)));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      problems.push(`${label}: ${message.replace(root + path.sep, "")}`);
      continue;
    }
    entries.push({
      kind: artifact.kind,
      name: artifact.name,
      version,
      license: artifact.license,
      source: artifact.source,
      textId: addText(readFileSync(textFile, "utf8")),
    });
  }

  if (goModuleLicences !== null) {
    for (const notice of meshCoreNotices(root, goModuleLicences, problems)) {
      const key = `${notice.name}@${notice.version}`;
      if (!isLicenceAllowed(notice.license, allowlist)) {
        problems.push(`native ${key}: licence "${notice.license}" is not on the allowlist`);
        continue;
      }
      entries.push({
        kind: "native",
        name: notice.name,
        version: notice.version,
        license: notice.license,
        source: notice.source,
        textId: addText(notice.text),
      });
    }
  }

  if (goModuleLicences !== null) {
    const exceptionsUsed = new Set<string>();
    const nativeExceptions = options.nativeExceptions ?? NATIVE_LICENCE_EXCEPTIONS;
    for (const notice of clientMobileNotices(root, problems)) {
      const key = `${notice.name}@${notice.version}`;
      if (!isLicenceAllowed(notice.license, allowlist)) {
        if (nativeExceptions[key]?.license !== notice.license) {
          problems.push(`native ${key}: licence "${notice.license}" is not on the allowlist`);
          continue;
        }
        exceptionsUsed.add(key);
      }
      entries.push({
        kind: "native",
        name: notice.name,
        version: notice.version,
        license: notice.license,
        source: notice.source,
        textId: addText(notice.text),
      });
    }
    for (const key of Object.keys(nativeExceptions).sort()) {
      if (!exceptionsUsed.has(key)) {
        problems.push(`native licence exception ${key} matches no linked crate`);
      }
    }
  }

  if (problems.length > 0) throw new LicencePolicyError(problems);
  entries.sort(compareEntries);
  const sortedTexts: Record<string, string> = {};
  for (const id of [...texts.keys()].sort()) sortedTexts[id] = texts.get(id)!;
  return { schemaVersion: 1, entries, texts: sortedTexts };
}

export function serializeManifest(manifest: LicenceManifest): string {
  const ordered = {
    schemaVersion: manifest.schemaVersion,
    entries: manifest.entries.map((e) => ({
      kind: e.kind,
      name: e.name,
      version: e.version,
      license: e.license,
      source: e.source,
      textId: e.textId,
    })),
    texts: manifest.texts,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** Human-readable differences between the committed and the regenerated manifest. */
export function describeDifferences(committed: string, fresh: LicenceManifest): string[] {
  let old: LicenceManifest;
  try {
    old = JSON.parse(committed) as LicenceManifest;
  } catch {
    return [`${MANIFEST_FILE} is not valid JSON`];
  }
  if (!Array.isArray(old.entries) || typeof old.texts !== "object" || old.texts === null) {
    return [`${MANIFEST_FILE} does not have the manifest shape`];
  }
  const keyOf = (e: LicenceEntry): string => `${e.kind} ${e.name}@${e.version}`;
  const oldEntries = new Map(old.entries.map((e) => [keyOf(e), JSON.stringify(e)]));
  const newEntries = new Map(fresh.entries.map((e) => [keyOf(e), JSON.stringify(e)]));
  const out: string[] = [];
  for (const [key, value] of newEntries) {
    const previous = oldEntries.get(key);
    if (previous === undefined) out.push(`missing entry ${key}`);
    else if (previous !== value) out.push(`changed entry ${key}`);
  }
  for (const key of oldEntries.keys()) {
    if (!newEntries.has(key)) out.push(`unexpected entry ${key}`);
  }
  for (const [id, text] of Object.entries(fresh.texts)) {
    if (old.texts[id] !== text) out.push(`text ${id} missing or changed`);
  }
  for (const id of Object.keys(old.texts)) {
    if (!(id in fresh.texts)) out.push(`unexpected text ${id}`);
  }
  if (out.length === 0) out.push("formatting differs (regenerate to restore canonical output)");
  return out;
}

export interface CheckResult {
  readonly ok: boolean;
  readonly messages: readonly string[];
}

/** Regenerates in memory and compares with the committed manifest. */
export function checkManifest(options: GenerateOptions): CheckResult {
  const file = path.join(options.root, MANIFEST_FILE);
  const fresh = generateManifest(options);
  if (!existsSync(file)) return { ok: false, messages: [`${MANIFEST_FILE} does not exist`] };
  const committed = readFileSync(file, "utf8");
  if (committed === serializeManifest(fresh)) return { ok: true, messages: [] };
  return { ok: false, messages: describeDifferences(committed, fresh) };
}

export function writeManifest(options: GenerateOptions): LicenceManifest {
  const manifest = generateManifest(options);
  writeFileSync(path.join(options.root, MANIFEST_FILE), serializeManifest(manifest));
  return manifest;
}

const USAGE = "usage: bun scripts/licences.ts generate|check";

export function main(
  argv: readonly string[],
  options: GenerateOptions = { root: PROJECT_ROOT },
): number {
  const [command, ...rest] = argv;
  if (rest.length > 0 || (command !== "generate" && command !== "check")) {
    console.error(USAGE);
    return 1;
  }
  try {
    if (command === "generate") {
      const manifest = writeManifest(options);
      console.log(
        `wrote ${MANIFEST_FILE}: ${manifest.entries.length} entries, ${Object.keys(manifest.texts).length} texts`,
      );
      return 0;
    }
    const result = checkManifest(options);
    if (result.ok) {
      console.log(`${MANIFEST_FILE} is up to date`);
      return 0;
    }
    console.error(`${MANIFEST_FILE} is stale; run bun scripts/licences.ts generate:`);
    for (const message of result.messages) console.error(`  - ${message}`);
    return 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
