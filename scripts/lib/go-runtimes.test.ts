/** @jest-environment node */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  GO_BUILDINFO_MAGIC,
  assessApk,
  assessIosApp,
  countGoRuntimes,
  countIosApp,
} from "./go-runtimes";

const go = (copies = 1) =>
  Buffer.concat([
    Buffer.from("ELF..."),
    ...Array.from({ length: copies }, () => Buffer.concat([GO_BUILDINFO_MAGIC, Buffer.alloc(16)])),
  ]);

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
      assessApk(
        abis({ "libnolimesh.so": 1, "libreactnative.so": 0, "libnoli_client_mobile.so": 0 }),
      ),
    ).toEqual([]);
  });

  it("rejects a second Go library such as libtailscale or gomobile's libgojni", () => {
    expect(assessApk(abis({ "libnolimesh.so": 1, "libgojni.so": 1 }))).toEqual([
      "arm64-v8a: Go runtimes in libnolimesh.so, libgojni.so; only libnolimesh.so may have one",
      "x86_64: Go runtimes in libnolimesh.so, libgojni.so; only libnolimesh.so may have one",
    ]);
  });

  it("rejects an APK without Mesh Core, or with Go only elsewhere", () => {
    expect(assessApk(abis({ "libreactnative.so": 0 }))).toContain(
      "arm64-v8a: no Go runtime: libnolimesh.so is missing",
    );
    expect(assessApk(abis({ "libtailscale.so": 1 }))[0]).toMatch(
      /only libnolimesh.so may have one/,
    );
    expect(assessApk([])).toEqual(["no native libraries: Mesh Core is not packaged"]);
  });

  it("rejects Go code hidden outside the native library directories", () => {
    expect(
      assessApk([...abis({ "libnolimesh.so": 1 }), { name: "assets/payload.so", goRuntimes: 1 }]),
    ).toEqual(["assets/payload.so: a Go runtime outside lib/<abi>/"]);
  });
});

describe("iOS bundles", () => {
  let app: string;
  beforeEach(() => {
    app = path.join(mkdtempSync(path.join(tmpdir(), "go-runtimes-")), "Noli.app");
    mkdirSync(path.join(app, "Frameworks", "React.framework"), { recursive: true });
  });
  afterEach(() => rmSync(path.dirname(app), { recursive: true, force: true }));

  const macho = (body: Buffer) => Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), body]);

  it("accepts one Go runtime in the executable", () => {
    writeFileSync(path.join(app, "Noli"), macho(go(1)));
    writeFileSync(path.join(app, "Frameworks", "React.framework", "React"), macho(go(0)));
    writeFileSync(path.join(app, "main.jsbundle"), go(1)); // not Mach-O: not a binary image
    const counts = countIosApp(app);
    expect(counts.map((count) => count.name).sort()).toEqual([
      "Frameworks/React.framework/React",
      "Noli",
    ]);
    expect(assessIosApp("Noli", counts)).toEqual([]);
  });

  it("rejects a framework that brings its own Go runtime", () => {
    writeFileSync(path.join(app, "Noli"), macho(go(1)));
    writeFileSync(path.join(app, "Frameworks", "React.framework", "React"), macho(go(1)));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual([
      "Frameworks/React.framework/React: a second Go runtime outside the app executable",
    ]);
  });

  it("rejects an executable without Mesh Core or with two Go archives", () => {
    writeFileSync(path.join(app, "Noli"), macho(go(0)));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual([
      "Noli: Mesh Core's Go runtime is not linked",
    ]);
    writeFileSync(path.join(app, "Noli"), macho(go(2)));
    expect(assessIosApp("Noli", countIosApp(app))).toEqual(["Noli: 2 Go runtimes linked"]);
  });
});
