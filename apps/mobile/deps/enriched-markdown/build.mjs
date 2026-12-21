#!/usr/bin/env node
// Rebuilds the enriched-markdown tarball from the public fork plus Noli's patches (deps/README.md).
// No option: build into apps/mobile/deps. --check: rebuild in a temporary folder and compare with
// provenance.json. --record: build, then write provenance.json.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const deps = NodePath.resolve(here, "..");
const provenancePath = NodePath.join(here, "provenance.json");
const provenance = JSON.parse(NodeFS.readFileSync(provenancePath, "utf8"));
const mode = process.argv[2] ?? "--build";
if (!["--build", "--check", "--record"].includes(mode)) {
  throw new Error(`Unknown option ${mode}: use --check or --record, or nothing to build.`);
}

const hash = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const sha256 = (file) => hash(NodeFS.readFileSync(file));
const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "noli-enriched-markdown-"));
const source = NodePath.join(work, "source");
// Isolated from this machine's git config: the fork's postinstall runs `lefthook install`, which
// writes into a global core.hooksPath if one is set. Lefthook is off for every step.
// A caller's own repository variables (GIT_DIR, GIT_INDEX_FILE… set inside a hook) are dropped too.
const callerEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);
const isolated = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", LEFTHOOK: "0" };
const run = (command, args, cwd = source, env = {}) =>
  NodeChildProcess.execFileSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...callerEnv, ...isolated, ...env },
  });

try {
  // The public fork's commit, fetched alone.
  run("git", ["init", "--quiet", source], work);
  run("git", ["fetch", "--quiet", "--depth", "1", provenance.repository, provenance.baseCommit]);
  run("git", ["checkout", "--quiet", "FETCH_HEAD"]);

  // Each patch becomes one commit with a fixed identity and date, so the commit pack-t3.mjs records
  // in t3-fork.json is the same on every machine.
  const identity = {
    GIT_AUTHOR_NAME: "Noli",
    GIT_AUTHOR_EMAIL: "noli@users.noreply.github.com",
    GIT_COMMITTER_NAME: "Noli",
    GIT_COMMITTER_EMAIL: "noli@users.noreply.github.com",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  };
  for (const patch of provenance.patches) {
    const file = NodePath.join(here, patch.file);
    if (sha256(file) !== patch.sha256)
      throw new Error(`${patch.file} does not match provenance.json.`);
    run("git", ["apply", "--whitespace=nowarn", file]);
    run("git", ["add", "--all"]);
    // No hooks: the fork's own, or a global hooks path, would lint before anything is installed.
    run(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "--quiet",
        "--no-verify",
        "--no-gpg-sign",
        "-m",
        patch.subject,
      ],
      source,
      identity,
    );
  }

  // The fork's own build, with the Yarn it pins.
  const yarn = NodePath.join(source, ".yarn/releases/yarn-4.11.0.cjs");
  run(process.execPath, [yarn, "install", "--immutable"]);
  run(process.execPath, [yarn, "workspace", "react-native-enriched-markdown", "prepare"]);
  const out = NodePath.join(work, "out");
  run(process.execPath, ["scripts/pack-t3.mjs", out]);

  const [packed] = NodeFS.readdirSync(out).filter((name) => name.endsWith(".tgz"));
  const commit = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
    env: { ...callerEnv, ...isolated },
    cwd: source,
    encoding: "utf8",
  }).trim();
  const name = `react-native-enriched-markdown-${provenance.version}-${commit.slice(0, 8)}.tgz`;
  const digest = sha256(NodePath.join(out, packed));
  const tarDigest = hash(NodeZlib.gunzipSync(NodeFS.readFileSync(NodePath.join(out, packed))));
  console.log(`${name}\n  commit ${commit}\n  sha256 ${digest}\n  tar sha256 ${tarDigest}`);

  if (mode === "--check") {
    // The tar is the contents byte for byte; the gzip layer can differ with the zlib that wrote it.
    if (commit !== provenance.commit || name !== provenance.tarball) {
      throw new Error(
        `The patches made ${commit} (${name}), not provenance.json's ${provenance.commit} (${provenance.tarball}).`,
      );
    }
    if (tarDigest !== provenance.tarSha256) {
      throw new Error(
        `The rebuild's contents differ from provenance.json (${provenance.tarball}).`,
      );
    }
    // The archive the app installs is checked whole; only a fresh rebuild's gzip layer may differ.
    const committed = NodePath.join(deps, provenance.tarball);
    const committedBytes = NodeFS.readFileSync(committed);
    if (
      hash(committedBytes) !== provenance.sha256 ||
      hash(NodeZlib.gunzipSync(committedBytes)) !== provenance.tarSha256
    ) {
      throw new Error(`${provenance.tarball} in apps/mobile/deps does not match provenance.json.`);
    }
    console.log(
      digest === provenance.sha256
        ? "The rebuild matches provenance.json byte for byte."
        : "The rebuild's contents match provenance.json; only its gzip compression differs.",
    );
  } else {
    // Copied, not renamed: the temporary folder can be on another file system.
    const target = NodePath.join(deps, name);
    // An archive the lockfile already pins is never replaced by other bytes (another zlib).
    if (NodeFS.existsSync(target) && sha256(target) !== digest) {
      throw new Error(
        `${name} exists with other bytes (another zlib?). --check compares it with provenance.json; to replace it, delete it first.`,
      );
    }
    NodeFS.copyFileSync(NodePath.join(out, packed), target);
    if (mode === "--record") {
      NodeFS.writeFileSync(
        provenancePath,
        JSON.stringify(
          { ...provenance, commit, tarball: name, sha256: digest, tarSha256: tarDigest },
          null,
          2,
        ) + "\n",
      );
    }
  }
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}
