/** @jest-environment node */
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CONTRACTS_PACKAGE,
  type CheckInputs,
  type ContractsPin,
  type Fetch,
  NPM_REGISTRY,
  type Provenance,
  checkContractsProvenance,
  fetchBytes,
  npmTarballUrl,
  shortName,
  sri,
} from "./contracts-provenance";
import type { BunLock } from "./dependency-pins";
import { runChecked } from "./process";

const VERSION = "0.1.0";
const COMMIT = "c8fea1876461954080f5d5bc23d2ce4d1a3afce4";
const PROVENANCE_URL =
  "https://github.com/MelonSmasher/noli/releases/download/packages-v0.1.0/provenance.json";
const SCHEMA = '{"title":"client"}\n';
const SCHEMA_SHA = createHash("sha256").update(SCHEMA).digest("hex");

const PRESENTATION = "@melonsmasher/noli-presentation";

interface Packed {
  readonly tarball: Buffer;
  readonly installedDir: string;
}

let scratch: string;
let contracts: Packed;
let presentation: Packed;

/** Packs a package tree the way npm does (a `package/` prefix) and installs a copy. */
function pack(name: string, files: Record<string, string>): Packed {
  const slug = path.basename(name);
  const tree = path.join(scratch, slug, "src", "package");
  for (const [file, text] of Object.entries({
    "package.json": JSON.stringify({ name, version: VERSION }),
    ...files,
  })) {
    mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    writeFileSync(path.join(tree, file), text);
  }
  const archive = path.join(scratch, slug, "pkg.tgz");
  runChecked("tar", ["-czf", archive, "-C", path.dirname(tree), "package"]);
  const installedDir = path.join(scratch, slug, "installed");
  cpSync(tree, installedDir, { recursive: true });
  return { tarball: readFileSync(archive), installedDir };
}

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "contracts-test-"));
  contracts = pack(CONTRACTS_PACKAGE, {
    "generated/manifest.js": `export const SCHEMA_SHA256 = Object.freeze({\n    "noli-client.schema.json": "${SCHEMA_SHA}"\n});\n`,
    "schemas/noli-client.schema.json": SCHEMA,
  });
  presentation = pack(PRESENTATION, { "themes/palette.js": "export const palette = 1;\n" });
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const released = (name: string, { tarball }: Packed) => ({
  name,
  version: VERSION,
  sha256: createHash("sha256").update(tarball).digest("hex"),
  integrity: sri("sha512", tarball),
});

function provenance(overrides: Partial<Provenance> = {}): Provenance {
  return {
    tag: `packages-v${VERSION}`,
    version: VERSION,
    source_commit: COMMIT,
    registry: NPM_REGISTRY,
    packages: [released(CONTRACTS_PACKAGE, contracts), released(PRESENTATION, presentation)],
    schemas: { "noli-client.schema.json": SCHEMA_SHA },
    ...overrides,
  };
}

const sha256Hex = (text: string) => createHash("sha256").update(text).digest("hex");

interface Served {
  /** provenance.json as served; the pin records its hash unless `pinnedProvenance` says otherwise. */
  readonly provenance?: Provenance;
  readonly tarballs?: Readonly<Record<string, Buffer>>;
}

/** GitHub and npmjs serving `served` (defaults: the genuine provenance and tarballs). */
function hosts(served: Served = {}): Fetch {
  return async (url) => {
    if (url === PROVENANCE_URL)
      return new Response(JSON.stringify(served.provenance ?? provenance()));
    for (const [name, packed] of [
      [CONTRACTS_PACKAGE, contracts],
      [PRESENTATION, presentation],
    ] as const) {
      if (url === npmTarballUrl(name, VERSION))
        return new Response(new Uint8Array(served.tarballs?.[name] ?? packed.tarball));
    }
    return new Response("not found", { status: 404 });
  };
}

const lockEntry = (name: string, { tarball }: Packed): BunLock["packages"][string] => [
  `${name}@${VERSION}`,
  "",
  {},
  sri("sha512", tarball),
];

function inputs(overrides: Partial<CheckInputs> = {}, served: Served = {}): CheckInputs {
  const pin: ContractsPin = {
    package: CONTRACTS_PACKAGE,
    version: VERSION,
    integrity: sri("sha512", contracts.tarball),
    sourceCommit: COMMIT,
    provenanceUrl: PROVENANCE_URL,
    provenanceSha256: sha256Hex(JSON.stringify(served.provenance ?? provenance())),
    releasedWith: [
      { package: PRESENTATION, version: VERSION, integrity: sri("sha512", presentation.tarball) },
    ],
  };
  const lock: BunLock = {
    workspaces: { "": { dependencies: { [CONTRACTS_PACKAGE]: VERSION, [PRESENTATION]: VERSION } } },
    packages: {
      [CONTRACTS_PACKAGE]: lockEntry(CONTRACTS_PACKAGE, contracts),
      [PRESENTATION]: lockEntry(PRESENTATION, presentation),
    },
  };
  return {
    pin,
    lock,
    installed: {
      [CONTRACTS_PACKAGE]: { spec: VERSION, installedDir: contracts.installedDir },
      [PRESENTATION]: { spec: VERSION, installedDir: presentation.installedDir },
    },
    fetch: hosts(served),
    ...overrides,
  };
}

/** Problems as the CLI prints them. */
async function check(overrides: Partial<CheckInputs> = {}, served: Served = {}): Promise<string[]> {
  const problems = await checkContractsProvenance(inputs(overrides, served));
  return problems.map((p) => `${shortName(p.package)}: ${p.message}`);
}

function tamper(buffer: Buffer): Buffer {
  const copy = Buffer.from(buffer);
  copy.writeUInt8(copy.readUInt8(0) ^ 0xff, 0);
  return copy;
}

describe("checkContractsProvenance", () => {
  it("accepts installs that match the tarballs the release recorded", async () => {
    await expect(check()).resolves.toEqual([]);
  });

  it.each([
    ["contracts", CONTRACTS_PACKAGE],
    ["presentation", PRESENTATION],
  ])(
    "rejects a %s registry tarball whose SHA-512 differs from provenance.json (negative control)",
    async (short, name) => {
      // Same name and version, one byte changed: what a replaced package looks like.
      const genuine = name === CONTRACTS_PACKAGE ? contracts : presentation;
      const tampered = tamper(genuine.tarball);
      const problems = await check({}, { tarballs: { [name]: tampered } });
      expect(problems).toContain(
        `${short}: tarball SHA-512 is ${sri("sha512", tampered)}; provenance.json records ${sri("sha512", genuine.tarball)}.`,
      );
      // The other package still verifies: nothing is reported for it.
      expect(problems.every((p) => p.startsWith(`${short}:`))).toBe(true);
    },
  );

  it("rejects a provenance.json that is not the pinned one and trusts nothing in it", async () => {
    const genuine = inputs();
    const forged = provenance({ source_commit: "0".repeat(40) });
    const problems = await checkContractsProvenance({
      ...genuine,
      fetch: hosts({ provenance: forged }),
    });
    expect(problems.map((p) => `${shortName(p.package)}: ${p.message}`)).toEqual([
      `contracts: provenance.json hashes to ${sha256Hex(JSON.stringify(forged))}, noli-contracts-provenance.json ${genuine.pin.provenanceSha256}.`,
    ]);
  });

  it("rejects a bun.lock integrity that differs from the pin", async () => {
    const base = inputs();
    const other = sri("sha512", Buffer.from("other"));
    const problems = await check({
      lock: {
        ...base.lock,
        packages: {
          ...base.lock.packages,
          [PRESENTATION]: [`${PRESENTATION}@${VERSION}`, "", {}, other],
        },
      },
    });
    expect(problems).toEqual([
      `presentation: bun.lock records ${other} for ${PRESENTATION}@${VERSION}, noli-contracts-provenance.json ${base.pin.releasedWith[0]!.integrity}.`,
    ]);
  });

  it("rejects provenance.json that records another tarball than the committed pin", async () => {
    const other = sri("sha512", Buffer.from("other"));
    const base = provenance();
    const problems = await check(
      {},
      {
        provenance: {
          ...base,
          packages: base.packages.map((p) =>
            p.name === PRESENTATION ? { ...p, integrity: other } : p,
          ),
        },
      },
    );
    expect(
      problems.some((p) => p.startsWith(`presentation: provenance.json records ${other}`)),
    ).toBe(true);
    expect(problems.some((p) => p.startsWith("presentation: tarball SHA-512"))).toBe(true);
  });

  it("rejects a release that does not list a pinned package", async () => {
    const base = provenance();
    const problems = await check(
      {},
      { provenance: { ...base, packages: base.packages.filter((p) => p.name !== PRESENTATION) } },
    );
    expect(problems).toEqual([
      `presentation: provenance.json does not list ${PRESENTATION}@${VERSION}.`,
    ]);
  });

  it("rejects a source commit that differs from the release", async () => {
    const problems = await check({}, { provenance: provenance({ source_commit: "0".repeat(40) }) });
    expect(problems).toEqual([
      `contracts: provenance.json records source commit ${"0".repeat(40)}, noli-contracts-provenance.json ${COMMIT}.`,
    ]);
  });

  it("rejects a provenance.json of another release or registry", async () => {
    const problems = await check(
      {},
      { provenance: provenance({ tag: "packages-v0.2.0", registry: "https://npm.example/" }) },
    );
    expect(problems).toEqual([
      `contracts: provenance.json is for packages-v0.2.0 (${VERSION}), not packages-v${VERSION}.`,
      "contracts: provenance.json names registry https://npm.example/.",
    ]);
  });

  it("rejects installed trees that differ from the verified tarballs", async () => {
    const changedContracts = path.join(scratch, "modified-contracts");
    cpSync(contracts.installedDir, changedContracts, { recursive: true });
    writeFileSync(
      path.join(changedContracts, "schemas", "noli-client.schema.json"),
      '{"title":"changed"}\n',
    );
    writeFileSync(path.join(changedContracts, "extra.js"), "");
    const changedPresentation = path.join(scratch, "modified-presentation");
    cpSync(presentation.installedDir, changedPresentation, { recursive: true });
    writeFileSync(path.join(changedPresentation, "themes", "palette.js"), "export {};\n");
    const problems = await check({
      installed: {
        [CONTRACTS_PACKAGE]: { spec: VERSION, installedDir: changedContracts },
        [PRESENTATION]: { spec: VERSION, installedDir: changedPresentation },
      },
    });
    expect(problems).toEqual([
      "contracts: installed schemas/noli-client.schema.json differs from the verified tarball.",
      "contracts: installed package has extra file extra.js.",
      "presentation: installed themes/palette.js differs from the verified tarball.",
    ]);
  });

  it("rejects a lockfile that fetches from another registry than npmjs", async () => {
    const mirror = "https://npm.example/@melonsmasher/noli-presentation/-/x.tgz";
    const base = inputs();
    const problems = await check({
      lock: {
        ...base.lock,
        packages: {
          ...base.lock.packages,
          [PRESENTATION]: [
            `${PRESENTATION}@${VERSION}`,
            mirror,
            {},
            sri("sha512", Buffer.from("")),
          ],
        },
      },
    });
    expect(problems).toEqual([
      `presentation: bun.lock fetches ${PRESENTATION} from ${mirror}, not from ${NPM_REGISTRY}.`,
    ]);
  });

  it("rejects a package.json spec that drifts from the pin", async () => {
    const problems = await check({
      installed: {
        ...inputs().installed,
        [PRESENTATION]: { spec: "0.2.0", installedDir: presentation.installedDir },
      },
    });
    expect(problems).toEqual([
      `presentation: package.json pins ${PRESENTATION} 0.2.0, noli-contracts-provenance.json ${VERSION}.`,
    ]);
  });

  it("fails when a pinned package has no installed copy to check", async () => {
    const problems = await check({
      installed: { [CONTRACTS_PACKAGE]: inputs().installed[CONTRACTS_PACKAGE]! },
    });
    expect(problems).toEqual([
      `presentation: no installed copy of ${PRESENTATION} was given to the check.`,
    ]);
  });
});

describe("npmTarballUrl", () => {
  it("names the public registry's tarball for a scoped package", () => {
    expect(npmTarballUrl(CONTRACTS_PACKAGE, VERSION)).toBe(
      "https://registry.npmjs.org/@melonsmasher/noli-contracts/-/noli-contracts-0.1.0.tgz",
    );
  });
});

describe("fetchBytes", () => {
  it("requests anonymously and follows redirects", async () => {
    const requests: [string, RequestInit][] = [];
    const fetch: Fetch = async (url, init) => {
      requests.push([url, init]);
      if (url === PROVENANCE_URL) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://objects.example/provenance.json?X-Amz-Signature=s" },
        });
      }
      return new Response("{}");
    };
    await expect(fetchBytes(fetch, PROVENANCE_URL)).resolves.toEqual(Buffer.from("{}"));
    expect(requests.map(([url, init]) => [url, init.headers, init.redirect])).toEqual([
      [PROVENANCE_URL, undefined, "manual"],
      ["https://objects.example/provenance.json?X-Amz-Signature=s", undefined, "manual"],
    ]);
  });

  it("reports HTTP errors without signed query strings", async () => {
    const fetch: Fetch = async () => new Response("denied", { status: 403 });
    await expect(fetchBytes(fetch, `${PROVENANCE_URL}?sig=abc`)).rejects.toThrow(
      `GET ${PROVENANCE_URL} returned 403.`,
    );
  });

  it("does not print a signed redirect target that answers 3xx without Location", async () => {
    const signed = "https://objects.example/provenance.json?X-Amz-Signature=secret-signature";
    const fetch: Fetch = async (url) =>
      url === PROVENANCE_URL
        ? new Response(null, { status: 302, headers: { location: signed } })
        : new Response(null, { status: 307 });
    const failure = fetchBytes(fetch, PROVENANCE_URL);
    await expect(failure).rejects.toThrow(
      "GET https://objects.example/provenance.json redirected without a Location header.",
    );
    await expect(failure).rejects.not.toThrow(/secret-signature/);
  });
});
