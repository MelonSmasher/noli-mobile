/**
 * Compiles the mobile client schema (`noli-mobile-client.schema.json` in
 * `@melonsmasher/noli-contracts`) into the small table `dialect.ts` decodes
 * with: where the facade's dialect carries 64-bit integers as decimal
 * strings, and how to tell union branches apart on the way there. It mirrors
 * the facade's own codec (noli `crates/noli-client-mobile/src/js.rs`): the
 * same walk through `$ref`, `allOf`, `oneOf`/`anyOf` (first matching
 * branch), properties, `additionalProperties`, `items` and `prefixItems`, and
 * the same branch discriminators (constants, enums, JSON types, required
 * keys, closed objects, property tags).
 *
 * The rewritten schema marks every 64-bit integer as a string with the
 * pattern `^(0|[1-9][0-9]*)$` (unsigned) or `^(0|-?[1-9][0-9]*)$` (signed);
 * the desktop schema it is derived from has no patterns at all, so no other
 * string carries them.
 *
 * Only parts that lead to a wide integer are kept. Run by
 * `scripts/mobile-dialect.ts` (generate / check) and by its conformance test.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = { [key: string]: Json };

const UNSIGNED = "^(0|[1-9][0-9]*)$";
const SIGNED = "^(0|-?[1-9][0-9]*)$";

/** A walk node: what to convert below a value of this schema. */
export interface WalkNode {
  /** A wide integer here: "u" unsigned, "i" signed. */
  w?: "u" | "i";
  /** `$ref` to a definition with a walk entry. */
  r?: string;
  all?: WalkNode[];
  /** Union branches in order: the first whose matcher accepts the value is walked (0: nothing below it). */
  u?: [Matcher, WalkNode | 0][];
  /** Properties with something to convert. */
  o?: Record<string, WalkNode>;
  /** `additionalProperties`. */
  x?: WalkNode;
  /** `items`. */
  a?: WalkNode;
  /** `prefixItems`. */
  t?: (WalkNode | 0)[];
}

/** A branch discriminator (js.rs `matches`). */
export interface Matcher {
  r?: string;
  all?: Matcher[];
  /** Nested unions: each needs one matching branch. */
  any?: Matcher[][];
  c?: Json;
  e?: Json[];
  ty?: string[];
  tags?: Record<string, Json>;
  req?: string[];
  closed?: string[];
  /** A wide integer: its decimal string, or (being encoded) the number, both match. */
  w?: true;
}

export interface DialectTable {
  /** The SHA-256 of the schema text the table was compiled from (set by the caller). */
  schemaSha256: string;
  walk: Record<string, WalkNode>;
  match: Record<string, Matcher>;
}

function object(value: Json | undefined): Schema | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}

function refName(node: Schema): string | null {
  const ref = node.$ref;
  return typeof ref === "string" && ref.startsWith("#/$defs/")
    ? ref.slice("#/$defs/".length)
    : null;
}

function wide(node: Schema): "u" | "i" | null {
  const types = node.type;
  const string = types === "string" || (Array.isArray(types) && types.includes("string"));
  if (!string) return null;
  if (node.pattern === UNSIGNED) return "u";
  if (node.pattern === SIGNED) return "i";
  return null;
}

export function compileDialect(schema: Schema, schemaSha256: string): DialectTable {
  const defs = object(schema.$defs) ?? {};
  const walk: Record<string, WalkNode> = {};
  const match: Record<string, Matcher> = {};

  // Definitions that lead to a wide integer, to a fixed point (schemas recurse).
  const leads = new Set<string>();
  const reaches = (value: Json | undefined): boolean => {
    if (Array.isArray(value)) return value.some(reaches);
    const node = object(value);
    if (!node) return false;
    if (wide(node)) return true;
    const ref = refName(node);
    if (ref !== null && leads.has(ref)) return true;
    for (const [key, child] of Object.entries(node)) {
      if (key === "const" || key === "enum" || key === "default" || key === "examples") continue;
      if (key === "$defs") continue;
      if (reaches(child)) return true;
    }
    return false;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, def] of Object.entries(defs)) {
      if (!leads.has(name) && reaches(def)) {
        leads.add(name);
        changed = true;
      }
    }
  }

  const matcherOf = (value: Json | undefined): Matcher => {
    const node = object(value);
    if (!node) return value === false ? { ty: [] } : {};
    const matcher: Matcher = {};
    const ref = refName(node);
    if (ref !== null) {
      matcher.r = ref;
      if (!(ref in match)) {
        match[ref] = {};
        match[ref] = matcherOf(defs[ref]);
      }
    }
    if (Array.isArray(node.allOf)) matcher.all = node.allOf.map(matcherOf);
    for (const key of ["oneOf", "anyOf"]) {
      const branches = node[key];
      if (Array.isArray(branches)) (matcher.any ??= []).push(branches.map(matcherOf));
    }
    if ("const" in node) matcher.c = node.const!;
    if (Array.isArray(node.enum)) matcher.e = node.enum;
    if (typeof node.type === "string") matcher.ty = [node.type];
    else if (Array.isArray(node.type)) matcher.ty = node.type.filter((t) => typeof t === "string");
    const properties = object(node.properties);
    if (properties) {
      for (const [key, property] of Object.entries(properties)) {
        const prop = object(property);
        if (!prop) continue;
        const tag =
          "const" in prop
            ? prop.const
            : Array.isArray(prop.enum) && prop.enum.length === 1
              ? prop.enum[0]
              : undefined;
        if (tag !== undefined) (matcher.tags ??= {})[key] = tag;
      }
    }
    if (Array.isArray(node.required)) {
      matcher.req = node.required.filter((key): key is string => typeof key === "string");
    }
    if (node.additionalProperties === false) matcher.closed = Object.keys(properties ?? {});
    if (wide(node)) matcher.w = true;
    return matcher;
  };

  const walkOf = (value: Json | undefined): WalkNode | null => {
    const node = object(value);
    if (!node || !reaches(node)) return null;
    const out: WalkNode = {};
    const ref = refName(node);
    if (ref !== null && leads.has(ref)) {
      out.r = ref;
      if (!(ref in walk)) {
        walk[ref] = {};
        walk[ref] = walkOf(defs[ref]) ?? {};
      }
    }
    if (Array.isArray(node.allOf)) {
      const parts = node.allOf.map(walkOf).filter((part): part is WalkNode => part !== null);
      if (parts.length > 0) out.all = parts;
    }
    for (const key of ["oneOf", "anyOf"]) {
      const branches = node[key];
      if (!Array.isArray(branches)) continue;
      const compiled = branches.map((branch) => [matcherOf(branch), walkOf(branch) ?? 0] as const);
      if (compiled.some(([, child]) => child !== 0)) {
        (out.u ??= []).push(...compiled.map(([m, child]) => [m, child] as [Matcher, WalkNode | 0]));
      }
    }
    const kind = wide(node);
    if (kind) {
      out.w = kind;
      return out;
    }
    const properties = object(node.properties);
    if (properties) {
      for (const [key, property] of Object.entries(properties)) {
        const child = walkOf(property);
        if (child) (out.o ??= {})[key] = child;
      }
    }
    const additional = walkOf(node.additionalProperties);
    if (additional) out.x = additional;
    const items = walkOf(node.items);
    if (items) out.a = items;
    if (Array.isArray(node.prefixItems)) {
      const prefix = node.prefixItems.map((item) => walkOf(item) ?? 0);
      if (prefix.some((item) => item !== 0)) out.t = prefix;
    }
    return Object.keys(out).length > 0 ? out : null;
  };

  for (const name of [...leads].sort()) {
    if (!(name in walk)) {
      walk[name] = {};
      walk[name] = walkOf(defs[name]) ?? {};
    }
  }
  // Stable output: definitions sorted by name.
  const sorted = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { schemaSha256, walk: sorted(walk), match: sorted(match) };
}
