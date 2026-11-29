import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { type BunLock, parseBunLock } from "./dependency-pins";
import { runChecked } from "./process";

/** The public npm registry the noli packages are published to and installed from. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";
export const CONTRACTS_PACKAGE = "@melonsmasher/noli-contracts";
export const PIN_FILE = "noli-contracts-provenance.json";

/** One package of the noli release, pinned to the tarball the release recorded. */
export interface PinnedPackage {
  readonly package: string;
  readonly version: string;
  /** SRI SHA-512 of the published tarball. */
  readonly integrity: string;
}

/**
 * The committed trust anchor for the noli packages: the npm integrity of each
 * tarball, the noli commit they were built from and the provenance.json the
 * GitHub release `packages-v<version>` attached, pinned by its SHA-256. The
 * top-level entry is the contracts package; `releasedWith` lists the other
 * packages of the same release (noli-presentation). The app reads
 * `sourceCommit` for Settings → About.
 */
export interface ContractsPin extends PinnedPackage {
  /** noli commit the release workflow built the packages from. */
  readonly sourceCommit: string;
  /** provenance.json asset of the noli GitHub release. */
  readonly provenanceUrl: string;
  /** SHA-256 (hex) of that provenance.json. */
  readonly provenanceSha256: string;
  readonly releasedWith: readonly PinnedPackage[];
}

/** The parts of the noli release's provenance.json this check relies on. */
export interface Provenance {
  readonly tag: string;
  readonly version: string;
  readonly source_commit: string;
  readonly registry: string;
  readonly packages: readonly {
    readonly name: string;
    readonly version: string;
    readonly sha256: string;
    readonly integrity: string;
  }[];
  readonly schemas: Readonly<Record<string, string>>;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** What the project declares and installed for one pinned package. */
export interface InstalledPackage {
  /** package.json dependency spec. */
  readonly spec: string | undefined;
  /** node_modules/<package> (or a copy of it). */
  readonly installedDir: string;
}

export interface CheckInputs {
  readonly pin: ContractsPin;
  readonly lock: BunLock;
  /** Keyed by package name; every pinned package must be present. */
  readonly installed: Readonly<Record<string, InstalledPackage>>;
  readonly fetch: Fetch;
}

/** A violation, attributed to the package it concerns. */
export interface Problem {
  readonly package: string;
  readonly message: string;
}

const MAX_REDIRECTS = 5;

/**
 * GETs `url` anonymously, following redirects (GitHub release assets redirect
 * to signed object-storage URLs).
 */
export async function fetchBytes(fetcher: Fetch, url: string): Promise<Buffer> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetcher(current, { redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`GET ${redactUrl(current)} redirected without a Location header.`);
      }
      current = new URL(location, current).toString();
      continue;
    }
    if (!response.ok) throw new Error(`GET ${redactUrl(current)} returned ${response.status}.`);
    return Buffer.from(await response.arrayBuffer());
  }
  throw new Error(`GET ${redactUrl(url)} redirected more than ${MAX_REDIRECTS} times.`);
}

/** Object-storage redirects carry signatures in the query; never print them. */
function redactUrl(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

/** npm's tarball URL for `name@version` on the public registry. */
export function npmTarballUrl(name: string, version: string): string {
  return `${NPM_REGISTRY}${name}/-/${name.split("/").pop()}-${version}.tgz`;
}

export function sri(algorithm: "sha512", bytes: Buffer): string {
  return `${algorithm}-${createHash(algorithm).update(bytes).digest("base64")}`;
}

const sha256Hex = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Relative file paths under `root`, sorted. */
function listFiles(root: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(root, relative));
    else files.push(relative);
  }
  return files.sort();
}

/** Byte-for-byte comparison of the installed package with the tarball's `package/` tree. */
export function compareInstalled(tarball: Buffer, installedDir: string): string[] {
  const scratch = mkdtempSync(path.join(tmpdir(), "noli-contracts-"));
  try {
    const archive = path.join(scratch, "package.tgz");
    writeFileSync(archive, tarball);
    runChecked("tar", ["-xzf", archive, "-C", scratch]);
    const unpacked = path.join(scratch, "package");
    const expected = listFiles(unpacked);
    const actual = listFiles(installedDir);
    const problems: string[] = [];
    for (const file of expected) {
      if (!actual.includes(file)) problems.push(`installed package is missing ${file}.`);
      else if (
        !readFileSync(path.join(unpacked, file)).equals(readFileSync(path.join(installedDir, file)))
      ) {
        problems.push(`installed ${file} differs from the verified tarball.`);
      }
    }
    for (const file of actual) {
      if (!expected.includes(file)) problems.push(`installed package has extra file ${file}.`);
    }
    return problems;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Reads SCHEMA_SHA256 from the installed package's generated manifest. */
function installedSchemaHashes(installedDir: string): Record<string, string> {
  const source = readFileSync(path.join(installedDir, "generated", "manifest.js"), "utf8");
  const match = /export const SCHEMA_SHA256 = Object\.freeze\((\{[\s\S]*?\})\);/.exec(source);
  if (!match?.[1]) throw new Error("generated/manifest.js has no SCHEMA_SHA256 export.");
  return JSON.parse(match[1]) as Record<string, string>;
}

/**
 * Checks one pinned package against the release: package.json spec, installed
 * version, bun.lock source and integrity, the provenance.json entry, the
 * tarball's hashes and the installed tree. An unverified tarball is never
 * unpacked.
 */
async function checkPackage(
  pinned: PinnedPackage,
  installed: InstalledPackage | undefined,
  provenance: Provenance,
  inputs: CheckInputs,
): Promise<string[]> {
  const name = pinned.package;
  if (!installed) return [`no installed copy of ${name} was given to the check.`];
  const problems: string[] = [];
  if (installed.spec !== pinned.version) {
    problems.push(
      `package.json pins ${name} ${String(installed.spec)}, ${PIN_FILE} ${pinned.version}.`,
    );
  }
  const manifest = JSON.parse(
    readFileSync(path.join(installed.installedDir, "package.json"), "utf8"),
  ) as { version?: string };
  if (manifest.version !== pinned.version) {
    problems.push(`installed ${name} is ${String(manifest.version)}, pinned ${pinned.version}.`);
  }

  const [resolved, tarballSource, , lockIntegrity] = inputs.lock.packages[name] ?? [];
  if (resolved !== `${name}@${pinned.version}`) {
    return [...problems, `bun.lock does not resolve ${name}@${pinned.version}.`];
  }
  // bun.lock records "" for packages from the default registry (npmjs).
  if (tarballSource !== "") {
    return [
      ...problems,
      `bun.lock fetches ${name} from ${String(tarballSource)}, not from ${NPM_REGISTRY}.`,
    ];
  }
  if (lockIntegrity !== pinned.integrity) {
    problems.push(
      `bun.lock records ${String(lockIntegrity)} for ${name}@${pinned.version}, ${PIN_FILE} ${pinned.integrity}.`,
    );
  }

  const released = provenance.packages.find((p) => p.name === name);
  if (!released || released.version !== pinned.version) {
    return [...problems, `provenance.json does not list ${name}@${pinned.version}.`];
  }
  if (released.integrity !== pinned.integrity) {
    problems.push(
      `provenance.json records ${released.integrity} for ${name}@${pinned.version}, ${PIN_FILE} ${pinned.integrity}.`,
    );
  }

  const tarball = await fetchBytes(inputs.fetch, npmTarballUrl(name, pinned.version));
  const sha512 = sri("sha512", tarball);
  const tarballProblems: string[] = [];
  if (sha512 !== released.integrity) {
    tarballProblems.push(
      `tarball SHA-512 is ${sha512}; provenance.json records ${released.integrity}.`,
    );
  }
  if (sha256Hex(tarball) !== released.sha256) {
    tarballProblems.push("tarball SHA-256 does not match provenance.json.");
  }
  if (tarballProblems.length > 0) return [...problems, ...tarballProblems];
  return [...problems, ...compareInstalled(tarball, installed.installedDir)];
}

/**
 * Returns one problem per violation; empty means every installed noli package
 * is the tarball the noli release recorded. Release-level problems (registry,
 * source commit, schemas) are attributed to the contracts package.
 */
export async function checkContractsProvenance(inputs: CheckInputs): Promise<Problem[]> {
  const { pin } = inputs;
  const contracts = (message: string): Problem => ({ package: CONTRACTS_PACKAGE, message });
  if (pin.package !== CONTRACTS_PACKAGE) {
    return [contracts(`${PIN_FILE} names ${pin.package}, not ${CONTRACTS_PACKAGE}.`)];
  }
  const provenanceBytes = await fetchBytes(inputs.fetch, pin.provenanceUrl);
  const provenanceSha256 = sha256Hex(provenanceBytes);
  if (provenanceSha256 !== pin.provenanceSha256) {
    // Nothing in an unpinned provenance.json is trusted.
    return [
      contracts(
        `provenance.json hashes to ${provenanceSha256}, ${PIN_FILE} ${pin.provenanceSha256}.`,
      ),
    ];
  }
  const provenance = JSON.parse(provenanceBytes.toString("utf8")) as Provenance;
  const problems: Problem[] = [];
  if (provenance.tag !== `packages-v${pin.version}` || provenance.version !== pin.version) {
    problems.push(
      contracts(
        `provenance.json is for ${provenance.tag} (${provenance.version}), not packages-v${pin.version}.`,
      ),
    );
  }
  if (provenance.registry !== NPM_REGISTRY) {
    problems.push(contracts(`provenance.json names registry ${provenance.registry}.`));
  }
  if (provenance.source_commit !== pin.sourceCommit) {
    problems.push(
      contracts(
        `provenance.json records source commit ${provenance.source_commit}, ${PIN_FILE} ${pin.sourceCommit}.`,
      ),
    );
  }

  for (const pinned of [pin, ...pin.releasedWith]) {
    const messages = await checkPackage(
      pinned,
      inputs.installed[pinned.package],
      provenance,
      inputs,
    );
    problems.push(...messages.map((message) => ({ package: pinned.package, message })));
  }

  // The schemas are part of the contracts package; only a verified tree is read.
  const contractsDir = inputs.installed[CONTRACTS_PACKAGE]?.installedDir;
  if (contractsDir && !problems.some((p) => p.package === CONTRACTS_PACKAGE)) {
    const hashes = installedSchemaHashes(contractsDir);
    for (const [schema, expected] of Object.entries(provenance.schemas)) {
      if (hashes[schema] !== expected) {
        problems.push(
          contracts(
            `installed SCHEMA_SHA256 lists ${String(hashes[schema])} for ${schema}; provenance.json ${expected}.`,
          ),
        );
      }
      if (sha256Hex(readFileSync(path.join(contractsDir, "schemas", schema))) !== expected) {
        problems.push(contracts(`installed schemas/${schema} does not hash to ${expected}.`));
      }
    }
  }
  return problems;
}

/** "contracts" for @melonsmasher/noli-contracts: the prefix of each printed problem. */
export function shortName(name: string): string {
  return name.replace(/^@melonsmasher\/noli-/, "");
}

/**
 * `--installed <package>=<dir>` checks a copy of a package instead of its
 * node_modules install (CI's negative controls). Problems print to stderr as
 * `<short name>: <message>`; a passing check prints nothing there.
 */
export async function main(root: string, argv: readonly string[]): Promise<number> {
  try {
    const overrides = new Map<string, string>();
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] !== "--installed") throw new Error(`unknown argument ${argv[i]}`);
      const match = /^(@[^=]+)=(.+)$/.exec(argv[++i] ?? "");
      if (!match) throw new Error("--installed takes <package>=<dir>");
      overrides.set(match[1]!, path.resolve(match[2]!));
    }
    const pin = JSON.parse(readFileSync(path.join(root, PIN_FILE), "utf8")) as ContractsPin;
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const pinned = [pin, ...pin.releasedWith];
    for (const name of overrides.keys()) {
      if (!pinned.some((p) => p.package === name)) throw new Error(`${name} is not pinned`);
    }
    const installed = Object.fromEntries(
      pinned.map((p) => [
        p.package,
        {
          spec: pkg.dependencies?.[p.package],
          installedDir:
            overrides.get(p.package) ?? path.join(root, "node_modules", ...p.package.split("/")),
        },
      ]),
    );
    const problems = await checkContractsProvenance({
      pin,
      lock: parseBunLock(readFileSync(path.join(root, "bun.lock"), "utf8")),
      installed,
      fetch,
    });
    for (const problem of problems)
      console.error(`${shortName(problem.package)}: ${problem.message}`);
    if (problems.length > 0) return 1;
    for (const p of pinned) {
      console.log(
        `Noli package provenance: ${p.package}@${p.version} installed from ${p.integrity} (noli ${pin.sourceCommit}).`,
      );
    }
    return 0;
  } catch (error) {
    console.error(`contracts: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
