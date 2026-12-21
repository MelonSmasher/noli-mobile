// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A build-time script that copies a renamed source tree.
// Takes upstream T3 Code's phone app into this repository, renamed with the mobile table
// (section 4.2 of .noli-port/PORT-PLAN.md):
//   node scripts/import-upstream-mobile.ts <upstream checkout> [--bare] [--seed-lockfile]
// It is the initial import, and it owns every tracked file under apps/mobile: run it only on an
// import branch, never over the fork's own changes. Later upstream releases are merged as a
// renamed tree instead (section 11 of the plan).
// 1. A fresh copy of the checkout is renamed with scripts/lib/rebrand-table-mobile.ts. When this
//    repository is installed, it is also the tools root, so renamed files are formatted with this
//    repository's formatter config.
// 2. Only `apps/mobile/`, the mobile patches the workspace overlay names and the licence config
//    are copied here, and with --seed-lockfile, upstream's renamed lockfile becomes
//    pnpm-lock.yaml. Nothing else from the upstream tree lands here. The tracked files under
//    those paths are replaced; the script refuses to run over uncommitted changes to them.
// 3. When this repository is installed, the GT catalogs are re-keyed here rather than in the
//    upstream tree: through the `packages` symlink, `gt` reads Noli's client-runtime and shared,
//    not upstream's renamed copies.
// With no install, or with --bare, steps 1 and 3 skip formatting and re-keying: the bootstrap
// pass, which alone takes --seed-lockfile. Stage its output (`git add`), install, then run the
// full pass on the same checkout.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { makeRebrand, readTrackedText, rebrandTree } from "../noli/scripts/rebrand.ts";
import * as MobileTable from "./lib/rebrand-table-mobile.ts";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const APP = "apps/mobile";
const CATALOGS = "apps/mobile/src/i18n/translations";

const { positionals, values } = NodeUtil.parseArgs({
  allowPositionals: true,
  options: { bare: { type: "boolean" }, "seed-lockfile": { type: "boolean" } },
});
const [upstream] = positionals;
if (upstream === undefined || positionals.length > 1) {
  console.error(
    "usage: node scripts/import-upstream-mobile.ts <upstream checkout> [--bare] [--seed-lockfile]",
  );
  process.exit(2);
}

const run = (command: string, args: ReadonlyArray<string>, cwd: string) =>
  NodeChildProcess.execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 28,
  });

const seedLockfile = values["seed-lockfile"] === true;
if (
  seedLockfile &&
  values.bare !== true &&
  NodeFS.existsSync(NodePath.join(ROOT, "node_modules"))
) {
  // Upstream's lockfile seeds the first install; on the full pass it would undo that install.
  console.error("import-upstream-mobile: --seed-lockfile belongs on the bare pass (add --bare)");
  process.exit(2);
}
const installed =
  values.bare !== true &&
  NodeFS.existsSync(NodePath.join(ROOT, "node_modules/.bin/vp")) &&
  NodeFS.existsSync(NodePath.join(ROOT, "node_modules/.bin/gt"));

type Catalog = Record<string, unknown>;
const readCatalogs = (dir: string): Map<string, Catalog> =>
  new Map(
    NodeFS.readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .toSorted()
      .map((name) => [
        name,
        JSON.parse(NodeFS.readFileSync(NodePath.join(dir, name), "utf8")) as Catalog,
      ]),
  );

// The import replaces what it owns: the tracked and staged files under these paths. It refuses to
// run over unstaged changes to them, and over any other file, untracked or ignored, that an
// incoming one would replace; other ignored files (prebuild output, local env files) stay.
const OWNED = [
  APP,
  "patches",
  "third-party-licenses",
  "third-party-licenses.config.json",
  ...(seedLockfile ? ["pnpm-lock.yaml"] : []),
];
const changed = run("git", ["diff", "--name-only", "--", ...OWNED], ROOT);
if (changed.trim() !== "") {
  console.error(
    `import-upstream-mobile: stage, commit or discard these changes first:\n${changed}`,
  );
  process.exit(1);
}
const tracked = (paths: ReadonlyArray<string>) =>
  run("git", ["ls-files", "-z", "--", ...paths], ROOT)
    .split("\0")
    .filter(Boolean);

// The app takes the stable tag Noli has merged (section 3.2 of the plan): the last merged row of
// Noli's upstream ledger. The checkout must sit on that tag.
const ledger = NodeFS.readFileSync(
  NodePath.join(ROOT, "noli/.noli-prototype/upstream/LEDGER.md"),
  "utf8",
);
const mergedTag = [
  ...ledger.matchAll(/^\| (v\d+\.\d+\.\d+) +\| [^|]*\| \d{4}-\d{2}-\d{2} +\|/gm),
].at(-1)?.[1];
const revision = run("git", ["rev-parse", "HEAD"], upstream).trim();
const tags = run("git", ["tag", "--points-at", "HEAD"], upstream).split("\n");
if (mergedTag === undefined || !tags.includes(mergedTag)) {
  console.error(
    `import-upstream-mobile: ${revision} is not ${mergedTag ?? "a stable tag"}, the release Noli's ledger records as merged`,
  );
  process.exit(1);
}
const tag = mergedTag;

/**
 * Values the shared rules would turn into ones that look right and are wrong, so the identity
 * check cannot see them (section 4.2): T3's account fields, OTA channel and hosts, and names in
 * namespaces Noli does not own. The table removes or sets each; one left means a rule no longer
 * matches upstream's text.
 */
const ACCOUNT_LEFTOVERS: ReadonlyArray<{ readonly files: RegExp; readonly pattern: RegExp }> = [
  {
    files: /^apps\/mobile\/app\.config\.ts$/,
    pattern:
      /ARK85ZXQ4Z|u\.expo\.dev|relyingParty|associatedDomains|autoVerify|HOSTED_APP_HOST|projectId:|^ *owner:/m,
  },
  {
    files: /^apps\/mobile\/package\.json$/,
    pattern:
      /"(?:@clerk\/[^"]+|expo-auth-session|expo-notifications|expo-observe|expo-updates|expo-widgets|aws4fetch|eas[:-][^"]*|dev:client:preview[^"]*|showcase|screenshots)"/,
  },
  {
    files: /^apps\/mobile\//,
    pattern: /\bcom\.noli\.|\bnoli\.com\b|\bclerk\.noli\.codes\b|\bnolilo\.test\b/,
  },
];
/** Every file below `dir`, and with `symlinks`, every symlink too. */
const walk = (dir: string, prefix: string, symlinks = false): Array<string> =>
  NodeFS.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(NodePath.join(dir, entry.name), `${prefix}${entry.name}/`, symlinks)
      : entry.isFile() || (symlinks && entry.isSymbolicLink())
        ? [`${prefix}${entry.name}`]
        : [],
  );

// 1. Rename a fresh copy: the rename moves files, so it never runs twice on one tree.
const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "noli-mobile-import-"));
try {
  const tree = NodePath.join(scratch, "tree");
  run(
    "git",
    ["clone", "--quiet", "--shared", "--no-checkout", NodePath.resolve(upstream), tree],
    ROOT,
  );
  run("git", ["checkout", "--quiet", "--detach", revision], tree);
  const catalogsBefore = readCatalogs(NodePath.join(tree, CATALOGS));
  // With no catalogs in the table, their text is renamed like any file; step 3 replaces them.
  const rebrand = makeRebrand({ ...MobileTable, I18N_APPS: [] });
  rebrandTree(tree, { rebrand, toolsRoot: installed ? ROOT : undefined });
  const leftovers = walk(NodePath.join(tree, APP), `${APP}/`).flatMap((file) => {
    if (rebrand.isKept(file) || file.startsWith(`${CATALOGS}/`)) return [];
    const rules = ACCOUNT_LEFTOVERS.filter(({ files }) => files.test(file));
    if (rules.length === 0) return [];
    const text = readTrackedText(NodePath.join(tree, file), file);
    return text !== undefined && rules.some(({ pattern }) => pattern.test(text)) ? [file] : [];
  });
  if (leftovers.length > 0) {
    throw new Error(
      `import-upstream-mobile: the table left upstream's account fields or borrowed names in:\n  ${leftovers.join("\n  ")}`,
    );
  }

  // 2. Check every input exists before this repository is touched, then replace the tracked files
  // the import owns with the renamed ones.
  const overlay = NodeFS.readFileSync(NodePath.join(ROOT, "pnpm-workspace.mobile.yaml"), "utf8");
  // Read without a YAML parser, since the bare pass runs before anything is installed; so every
  // entry of the section must have the one shape this reads.
  const lines = overlay.split("\n");
  const start = lines.indexOf("patchedDependencies:");
  // The section runs to the next top-level key; comments may sit at any indentation.
  const end = lines.findIndex((line, index) => index > start && /^[^\s#]/.test(line));
  const section = start === -1 ? [] : lines.slice(start + 1, end === -1 ? undefined : end);
  const patches = section.flatMap((line) => {
    if (line.trim() === "" || line.trim().startsWith("#")) return [];
    const entry = /^ {2}\S.*: (['"]?)(patches\/[^'"\s]+\.patch)\1(?: +#.*)?$/.exec(line);
    if (entry === null) {
      throw new Error(`import-upstream-mobile: cannot read this patchedDependencies line: ${line}`);
    }
    return [entry[2]!];
  });
  if (patches.length === 0) throw new Error("import-upstream-mobile: the overlay names no patch");
  const LICENCES = ["third-party-licenses.config.json", "third-party-licenses"];
  const inputs = [APP, ...patches, ...LICENCES, ...(seedLockfile ? ["pnpm-lock.yaml"] : [])];
  const missing = inputs.filter((path) => !NodeFS.existsSync(NodePath.join(tree, path)));
  if (missing.length > 0) {
    throw new Error(`import-upstream-mobile: the renamed tree has no ${missing.join(", ")}`);
  }
  const owned = new Set(tracked(OWNED));
  const incoming = inputs.flatMap((path) =>
    NodeFS.statSync(NodePath.join(tree, path)).isDirectory()
      ? walk(NodePath.join(tree, path), `${path}/`, true)
      : [path],
  );
  const collisions = incoming.filter((file) => {
    const existing = NodeFS.lstatSync(NodePath.join(ROOT, file), { throwIfNoEntry: false });
    return existing !== undefined && !existing.isDirectory() && !owned.has(file);
  });
  if (collisions.length > 0) {
    throw new Error(
      `import-upstream-mobile: these files are not the import's own and would be replaced; stage or move them:\n  ${collisions.join("\n  ")}`,
    );
  }

  for (const file of owned) NodeFS.rmSync(NodePath.join(ROOT, file), { force: true });
  const copy = (path: string) =>
    NodeFS.cpSync(NodePath.join(tree, path), NodePath.join(ROOT, path), {
      recursive: true,
      verbatimSymlinks: true,
    });
  // The licence config and its notices: Noli's copies no longer carry the phone's.
  for (const path of [APP, ...patches, ...LICENCES]) copy(path);
  if (seedLockfile) copy("pnpm-lock.yaml");

  // 3. Re-key the catalogs here. `gt generate` keys each message by a hash of its English text, so
  // a renamed message gets a new key and an English seed in every locale; the old translation is
  // carried over, renamed, as Noli's own rename does.
  const catalogDir = NodePath.join(ROOT, CATALOGS);
  if (installed) {
    for (const [name, catalog] of catalogsBefore) {
      NodeFS.writeFileSync(
        NodePath.join(catalogDir, name),
        `${JSON.stringify(catalog, null, 2)}\n`,
      );
    }
    run(NodePath.join(ROOT, "node_modules/.bin/gt"), ["generate"], NodePath.join(ROOT, APP));
    const renameMessage = (message: unknown, path: string): unknown =>
      JSON.parse(rebrand.rebrandText(JSON.stringify(message), path));
    // A message's identity for matching: adjacent text pieces joined, since JSX can split them.
    const identity = (message: unknown): string => {
      const join = (value: unknown): unknown => {
        if (!Array.isArray(value)) return value;
        const joined: Array<unknown> = [];
        for (const item of value.map(join)) {
          const last = joined.at(-1);
          if (typeof item === "string" && typeof last === "string") {
            joined[joined.length - 1] = last + item;
          } else joined.push(item);
        }
        return joined.length === 1 && typeof joined[0] === "string" ? joined[0] : joined;
      };
      return JSON.stringify(join(message));
    };
    const after = readCatalogs(catalogDir);
    const oldSource = catalogsBefore.get("en.json") ?? {};
    const newSource = after.get("en.json") ?? {};
    const oldKeyByRenamedSource = new Map<string, string>();
    for (const [key, message] of Object.entries(oldSource)) {
      const renamed = identity(renameMessage(message, CATALOGS));
      if (!oldKeyByRenamedSource.has(renamed)) oldKeyByRenamedSource.set(renamed, key);
    }
    for (const [name, catalog] of after) {
      if (name === "en.json") continue;
      const old = catalogsBefore.get(name) ?? {};
      for (const [key, message] of Object.entries(catalog)) {
        const previousKey = key in old ? key : oldKeyByRenamedSource.get(identity(newSource[key]));
        if (previousKey === undefined || !(previousKey in old)) continue;
        const translated = old[previousKey];
        // An entry still holding its English seed stays a seed of the new English text.
        if (NodeUtil.isDeepStrictEqual(translated, oldSource[previousKey])) continue;
        const renamed = renameMessage(translated, NodePath.join(CATALOGS, name));
        if (!NodeUtil.isDeepStrictEqual(renamed, message)) catalog[key] = renamed;
      }
      NodeFS.writeFileSync(
        NodePath.join(catalogDir, name),
        `${JSON.stringify(catalog, null, 2)}\n`,
      );
    }
    run(NodePath.join(ROOT, "node_modules/.bin/vp"), ["fmt", CATALOGS], ROOT);
  }

  console.log(
    `imported ${APP} and ${patches.length} patches from ${tag} (${revision})` +
      (installed
        ? " (full pass: formatted, catalogs re-keyed)"
        : " (bare pass: install, then run again)"),
  );
} finally {
  NodeFS.rmSync(scratch, { recursive: true, force: true });
}
