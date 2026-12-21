import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  GO_BUILDINFO_MAGIC,
  assessApk,
  assessIosApp,
  countApk,
  countGoRuntimes,
  countIosApp,
  iosExecutable,
  main,
} from "./go-runtimes.mts";

const go = (copies = 1) =>
  Buffer.concat([
    Buffer.from("ELF..."),
    ...Array.from({ length: copies }, () => Buffer.concat([GO_BUILDINFO_MAGIC, Buffer.alloc(16)])),
  ]);

let scratch: string;
beforeEach(() => {
  scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "go-runtimes-"));
});
afterEach(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

/** A zip as an APK packs it: native libraries stored, everything else deflated. */
function writeZip(
  file: string,
  entries: Record<string, Buffer>,
  options: { readonly deflateLibraries?: boolean; readonly localPadding?: number } = {},
): void {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const stored = name.endsWith(".so") && options.deflateLibraries !== true;
    const body = stored ? data : NodeZlib.deflateRawSync(data);
    const nameBytes = Buffer.from(name, "utf8");
    const fields = (header: Buffer, at: number) => {
      header.writeUInt16LE(stored ? 0 : 8, at);
      header.writeUInt32LE(NodeZlib.crc32(data), at + 6);
      header.writeUInt32LE(body.length, at + 10);
      header.writeUInt32LE(data.length, at + 14);
      header.writeUInt16LE(nameBytes.length, at + 18);
    };
    // zipalign pads the local header's extra field only: the central directory has none.
    const padding = Buffer.alloc(options.localPadding ?? 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    fields(local, 8);
    local.writeUInt16LE(padding.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    fields(central, 10);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, padding, body);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + padding.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  NodeFS.writeFileSync(file, Buffer.concat([...locals, directory, end]));
}

describe("countGoRuntimes", () => {
  it("counts build-info blobs, not other Go strings", () => {
    expect(countGoRuntimes(go(0))).toBe(0);
    expect(countGoRuntimes(go(1))).toBe(1);
    expect(countGoRuntimes(go(2))).toBe(2);
    expect(countGoRuntimes(Buffer.from("Go buildinf: runtime.goexit go1.27.2"))).toBe(0);
  });
});

describe("assessApk", () => {
  const abis = (names: Record<string, number>) =>
    ["arm64-v8a", "x86_64"].flatMap((abi) =>
      Object.entries(names).map(([name, goRuntimes]) => ({
        name: `lib/${abi}/${name}`,
        goRuntimes,
      })),
    );

  it("accepts Mesh Core as the only Go library in every ABI", () => {
    expect(
      assessApk(abis({ "libnolimesh.so": 1, "libnoli_mesh_jni.so": 0, "libreactnative.so": 0 })),
    ).toEqual([]);
  });

  it("rejects a second Go library such as libtailscale or gomobile's libgojni", () => {
    expect(assessApk(abis({ "libnolimesh.so": 1, "libgojni.so": 1 }))).toEqual([
      "arm64-v8a: Go runtimes in libnolimesh.so, libgojni.so; only libnolimesh.so may have one",
      "x86_64: Go runtimes in libnolimesh.so, libgojni.so; only libnolimesh.so may have one",
    ]);
  });

  it("rejects an APK without Mesh Core, with Go only elsewhere, or with Go outside lib/", () => {
    expect(assessApk(abis({ "libreactnative.so": 0 }))).toContain(
      "arm64-v8a: no Go runtime: libnolimesh.so is missing",
    );
    expect(assessApk(abis({ "libtailscale.so": 1 }))[0]).toMatch(
      /only libnolimesh.so may have one/,
    );
    expect(assessApk([])).toEqual(["no native libraries: Mesh Core is not packaged"]);
    expect(
      assessApk([...abis({ "libnolimesh.so": 1 }), { name: "assets/payload.so", goRuntimes: 1 }]),
    ).toEqual(["assets/payload.so: a Go runtime outside lib/<abi>/"]);
  });

  it("requires each ABI it is told the APK holds", () => {
    const arm64Only = [{ name: "lib/arm64-v8a/libnolimesh.so", goRuntimes: 1 }];
    expect(assessApk(arm64Only)).toEqual([]);
    expect(assessApk(arm64Only, ["arm64-v8a", "x86_64"])).toEqual(["x86_64: missing from the APK"]);
  });

  it("reads an APK's stored libraries and deflated dex files", () => {
    const apk = NodePath.join(scratch, "app.apk");
    writeZip(apk, {
      "AndroidManifest.xml": Buffer.from("manifest"),
      "classes.dex": go(1),
      "lib/arm64-v8a/libnolimesh.so": go(1),
      "lib/arm64-v8a/libreactnative.so": go(0),
    });
    expect(countApk(apk)).toEqual([
      { name: "AndroidManifest.xml", goRuntimes: 0 },
      { name: "classes.dex", goRuntimes: 1 },
      { name: "lib/arm64-v8a/libnolimesh.so", goRuntimes: 1 },
      { name: "lib/arm64-v8a/libreactnative.so", goRuntimes: 0 },
    ]);
    // Go in a dex file sits outside lib/<abi>/: the check fails the APK.
    expect(main([apk])).toBe(1);
  });

  it("reads zipaligned and deflated libraries, and Go under any name", () => {
    const apk = NodePath.join(scratch, "app.apk");
    const libraries = {
      "lib/arm64-v8a/libnolimesh.so": go(1),
      "lib/arm64-v8a/libreactnative.so": go(0),
    };
    writeZip(apk, libraries, { localPadding: 3 });
    expect(main([apk])).toBe(0);
    writeZip(apk, libraries, { deflateLibraries: true });
    expect(main([apk])).toBe(0);
    writeZip(apk, { ...libraries, "assets/helper": go(1) });
    expect(assessApk(countApk(apk))).toEqual(["assets/helper: a Go runtime outside lib/<abi>/"]);
    const bundle = NodePath.join(scratch, "app.aab");
    writeZip(bundle, {
      "base/lib/arm64-v8a/libnolimesh.so": go(1),
      "base/dex/classes.dex": go(0),
      // Release bundles carry the libraries' symbols, which Play keeps and never installs.
      "BUNDLE-METADATA/com.android.tools.build.debugsymbols/arm64-v8a/libnolimesh.so.sym": go(1),
    });
    expect(main(["--abis", "arm64-v8a", bundle])).toBe(0);
    writeZip(apk, { "lib/arm64-v8a/libnolimesh.so": go(2) });
    expect(assessApk(countApk(apk))).toEqual(["arm64-v8a: libnolimesh.so carries 2 Go runtimes"]);
  });
});

describe("iOS bundles", () => {
  let app: string;
  beforeEach(() => {
    app = NodePath.join(scratch, "Noli.app");
    NodeFS.mkdirSync(NodePath.join(app, "Frameworks", "React.framework"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(app, "PlugIns", "Share.appex"), { recursive: true });
  });

  const macho = (body: Buffer) => Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), body]);

  it("accepts one Go runtime in the executable, and reads only Mach-O files", () => {
    NodeFS.writeFileSync(NodePath.join(app, "Noli"), macho(go(1)));
    NodeFS.writeFileSync(
      NodePath.join(app, "Frameworks", "React.framework", "React"),
      macho(go(0)),
    );
    NodeFS.writeFileSync(NodePath.join(app, "main.jsbundle"), go(1));
    const counts = countIosApp(app);
    expect(counts.map((count) => count.name).toSorted()).toEqual([
      "Frameworks/React.framework/React",
      "Noli",
    ]);
    expect(assessIosApp("Noli", counts)).toEqual([]);
    expect(main([`${app}/`])).toBe(0);
  });

  it("rejects a framework or the share extension bringing its own Go runtime", () => {
    NodeFS.writeFileSync(NodePath.join(app, "Noli"), macho(go(1)));
    NodeFS.writeFileSync(NodePath.join(app, "PlugIns", "Share.appex", "Share"), macho(go(1)));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual([
      "PlugIns/Share.appex/Share: a second Go runtime outside the app executable",
    ]);
  });

  it("rejects an executable without Mesh Core or with two Go archives", () => {
    NodeFS.writeFileSync(NodePath.join(app, "Noli"), macho(go(0)));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual([
      "Noli: Mesh Core's Go runtime is not linked",
    ]);
    NodeFS.writeFileSync(NodePath.join(app, "Noli"), macho(go(2)));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual(["Noli: 2 Go runtimes linked"]);
  });

  /** A universal binary: the fat header, then each slice at its offset. */
  const universal = (...slices: Buffer[]) => {
    const header = Buffer.alloc(8 + slices.length * 20);
    header.writeUInt32BE(0xcafebabe, 0);
    header.writeUInt32BE(slices.length, 4);
    let offset = header.length;
    slices.forEach((slice, index) => {
      header.writeUInt32BE(offset, 8 + index * 20 + 8);
      header.writeUInt32BE(slice.length, 8 + index * 20 + 12);
      offset += slice.length;
    });
    return Buffer.concat([header, ...slices]);
  };

  it("counts a universal executable per slice, each its own image", () => {
    NodeFS.writeFileSync(NodePath.join(app, "Noli"), universal(macho(go(1)), macho(go(1))));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual([]);
    NodeFS.writeFileSync(NodePath.join(app, "Noli"), universal(macho(go(1)), macho(go(0))));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual([
      "Noli: Mesh Core's Go runtime is not linked",
    ]);
  });

  it("finds the executable at the top of a renamed bundle", () => {
    const renamed = NodePath.join(scratch, "Renamed.app");
    NodeFS.renameSync(app, renamed);
    NodeFS.writeFileSync(NodePath.join(renamed, "Noli"), macho(go(1)));
    const counts = countIosApp(renamed);
    expect(iosExecutable(renamed, counts)).toBe("Noli");
    expect(main([renamed])).toBe(0);
  });
});
