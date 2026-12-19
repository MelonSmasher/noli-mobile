// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A build-time script that writes the workspace file.
// Writes the root pnpm-workspace.yaml from noli/pnpm-workspace.yaml plus this repository's mobile
// overlay, pnpm-workspace.mobile.yaml (section 4.1 of .noli-port/PORT-PLAN.md):
//   node scripts/sync-workspace.ts [--check]
// - The members are apps/mobile and client-runtime's workspace closure, by their real paths under
//   noli/packages, never through the `packages` symlink, so pnpm and Metro see one path each.
// - Noli's patch paths point into noli/patches. Its patches for packages outside the closure are
//   dropped, because pnpm fails an install on a patch nothing uses.
// - Overlay entries are added with their comments. One that differs from Noli's fails the sync.
// `--check` fails when the file on disk differs from what would be written.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as YAML from "yaml";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const NOLI = NodePath.join(ROOT, "noli");
const TARGET = NodePath.join(ROOT, "pnpm-workspace.yaml");

/**
 * Noli's patches for its server, desktop and root tools, which nothing in the closure installs.
 * Each must still exist in Noli's file, so a patch Noli drops or renames is noticed here; a new
 * Noli patch outside the closure fails `pnpm install` with ERR_PNPM_UNUSED_PATCH.
 */
const NOLI_PATCHES_OUTSIDE_CLOSURE = [
  "@ff-labs/fff-node@0.11.0",
  "app-builder-lib@26.16.1",
  "dbus-next@0.10.2",
  "knip@6.53.0",
  "node-pty@1.2.0-beta.15",
];

/** The roots of the closure: the packages apps/mobile imports. */
const CLOSURE_ROOTS = ["@noli/client-runtime", "@noli/contracts", "@noli/shared"];

/** client-runtime's workspace closure: dependencies, peers, optionals and devDependencies. */
const closure = (): Array<string> => {
  const byName = new Map<string, { dir: string; manifest: Record<string, unknown> }>();
  for (const dir of NodeFS.readdirSync(NodePath.join(NOLI, "packages"))) {
    const file = NodePath.join(NOLI, "packages", dir, "package.json");
    if (!NodeFS.existsSync(file)) continue;
    const manifest = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Record<string, unknown>;
    byName.set(String(manifest.name), { dir: `noli/packages/${dir}`, manifest });
  }
  const seen = new Set<string>();
  const queue = [...CLOSURE_ROOTS];
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    const entry = byName.get(name);
    if (entry === undefined) throw new Error(`sync-workspace: ${name} is not in noli/packages`);
    seen.add(name);
    // pnpm installs every member's devDependencies, and `workspace:` must resolve to a member.
    for (const field of [
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
      "devDependencies",
    ]) {
      const deps = (entry.manifest[field] ?? {}) as Record<string, string>;
      for (const [dep, spec] of Object.entries(deps)) {
        if (spec.startsWith("workspace:")) queue.push(dep);
      }
    }
  }
  return [...seen].map((name) => byName.get(name)!.dir).toSorted();
};

const keyOf = (pair: YAML.Pair): string =>
  YAML.isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
const plain = (node: unknown): string => JSON.stringify(YAML.isNode(node) ? node.toJSON() : node);

/** Merges an overlay node into Noli's, adding what Noli lacks; a different value is a conflict. */
const merge = (
  into: YAML.YAMLMap | YAML.YAMLSeq,
  from: YAML.YAMLMap | YAML.YAMLSeq,
  path: string,
  conflicts: Array<string>,
) => {
  if (YAML.isSeq(from) && YAML.isSeq(into)) {
    for (const item of from.items) {
      if (!into.items.some((existing) => plain(existing) === plain(item))) {
        into.items.push((item as YAML.Node).clone());
      }
    }
    return;
  }
  if (!YAML.isMap(from) || !YAML.isMap(into)) {
    conflicts.push(`${path}: Noli's is a ${into.constructor.name}, the overlay's is not`);
    return;
  }
  for (const [index, pair] of from.items.entries()) {
    const key = keyOf(pair);
    const existing = into.items.find((item) => keyOf(item) === key);
    if (existing === undefined) {
      const added = pair.clone();
      // The parser keeps the comment above a map's first entry on the map itself; it belongs to
      // that entry, unless Noli's map opens with the same comment.
      if (
        index === 0 &&
        from.commentBefore !== undefined &&
        from.commentBefore !== into.commentBefore &&
        YAML.isNode(added.key)
      ) {
        added.key.commentBefore = from.commentBefore;
      }
      into.items.push(added);
    } else if (
      (YAML.isMap(existing.value) && YAML.isMap(pair.value)) ||
      (YAML.isSeq(existing.value) && YAML.isSeq(pair.value))
    ) {
      merge(existing.value, pair.value, `${path}.${key}`, conflicts);
    } else if (plain(existing.value) !== plain(pair.value)) {
      conflicts.push(
        `${path}.${key}: Noli has ${plain(existing.value)}, the overlay ${plain(pair.value)}`,
      );
    }
  }
};

const parse = (file: string): YAML.Document.Parsed => {
  const doc = YAML.parseDocument(NodeFS.readFileSync(file, "utf8"), { uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new Error(`sync-workspace: ${file} does not parse:\n  ${doc.errors.join("\n  ")}`);
  }
  return doc;
};

export const buildWorkspace = (): string => {
  const doc = parse(NodePath.join(NOLI, "pnpm-workspace.yaml"));
  const overlay = parse(NodePath.join(ROOT, "pnpm-workspace.mobile.yaml"));
  const conflicts: Array<string> = [];

  doc.set("packages", doc.createNode(["apps/mobile", ...closure()]));

  const patched = doc.get("patchedDependencies");
  if (!YAML.isMap(patched)) throw new Error("sync-workspace: Noli has no patchedDependencies");
  for (const key of NOLI_PATCHES_OUTSIDE_CLOSURE) {
    if (!patched.delete(key)) conflicts.push(`patchedDependencies.${key}: Noli has no such patch`);
  }
  for (const pair of patched.items) {
    if (YAML.isScalar(pair.value)) pair.value.value = `noli/${String(pair.value.value)}`;
  }

  const sections = overlay.contents;
  if (!YAML.isMap(sections)) throw new Error("sync-workspace: the overlay is not a map");
  for (const pair of sections.items) {
    const key = keyOf(pair);
    const ours = doc.get(key, true);
    if (ours === undefined) {
      doc.set(key, pair.value);
    } else if (
      (YAML.isMap(ours) || YAML.isSeq(ours)) &&
      (YAML.isMap(pair.value) || YAML.isSeq(pair.value))
    ) {
      merge(ours, pair.value, key, conflicts);
    } else if (plain(ours) !== plain(pair.value)) {
      conflicts.push(`${key}: Noli has ${plain(ours)}, the overlay ${plain(pair.value)}`);
    }
  }

  for (const pair of patched.items) {
    const file = YAML.isScalar(pair.value) ? String(pair.value.value) : "";
    if (!NodeFS.existsSync(NodePath.join(ROOT, file))) {
      conflicts.push(`patchedDependencies.${keyOf(pair)}: ${file} does not exist`);
    }
  }
  if (conflicts.length > 0) {
    throw new Error(
      `sync-workspace: the overlay conflicts with Noli's file:\n  ${conflicts.join("\n  ")}`,
    );
  }

  doc.commentBefore =
    " GENERATED by scripts/sync-workspace.ts from noli/pnpm-workspace.yaml and\n" +
    " pnpm-workspace.mobile.yaml. Do not edit by hand: change the overlay and run it again.";
  return doc.toString({ lineWidth: 0 });
};

if (import.meta.main) {
  const output = buildWorkspace();
  if (process.argv.includes("--check")) {
    const current = NodeFS.existsSync(TARGET) ? NodeFS.readFileSync(TARGET, "utf8") : "";
    if (current !== output) {
      console.error(
        "pnpm-workspace.yaml is out of date: run node scripts/sync-workspace.ts and commit it",
      );
      process.exit(1);
    }
    console.log("pnpm-workspace.yaml is up to date");
  } else {
    NodeFS.writeFileSync(TARGET, output);
    console.log("wrote pnpm-workspace.yaml");
  }
}
