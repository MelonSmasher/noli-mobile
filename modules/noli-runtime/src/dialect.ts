import type { Matcher, WalkNode } from "./dialect-compile";
import table from "./dialect-table.json";

/**
 * Decodes the facade's mobile dialect into the `@melonsmasher/noli-contracts`
 * (desktop dialect) types: every 64-bit integer the facade sent as a decimal
 * string becomes a number when it is a safe integer. A larger value stays
 * the canonical string, so nothing is ever rounded (journal cursors are the
 * only values that could get there; `storage/position.ts` takes both).
 *
 * The table is compiled from the pinned contracts package's
 * `noli-mobile-client.schema.json` (`scripts/mobile-dialect.ts`); a test
 * fails when it no longer matches the installed schema.
 *
 * Values are decoded in place: pass freshly parsed JSON only.
 */

/** Definitions of the mobile schema this decodes. */
export type DialectPart =
  | "StreamEvent"
  | "StreamItem"
  | "UiCommandResult"
  | "OperationStatus"
  | "UiError"
  | "ConnectionState"
  | "MachinesSnapshot"
  | (string & {});

const WALK = table.walk as unknown as Record<string, WalkNode>;
const MATCH = table.match as unknown as Record<string, Matcher>;

const UNSIGNED = /^(?:0|[1-9][0-9]*)$/;
const SIGNED = /^(?:0|-?[1-9][0-9]*)$/;

function typeAllows(types: readonly string[], value: unknown): boolean {
  for (const kind of types) {
    switch (kind) {
      case "null":
        if (value === null) return true;
        break;
      case "boolean":
        if (typeof value === "boolean") return true;
        break;
      case "object":
        if (typeof value === "object" && value !== null && !Array.isArray(value)) return true;
        break;
      case "array":
        if (Array.isArray(value)) return true;
        break;
      case "string":
        if (typeof value === "string") return true;
        break;
      case "number":
        if (typeof value === "number") return true;
        break;
      case "integer":
        if (Number.isInteger(value)) return true;
        break;
    }
  }
  return false;
}

/** JSON equality for schema constants (small values). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function matches(value: unknown, matcher: Matcher): boolean {
  if (matcher.r !== undefined) {
    const target = MATCH[matcher.r];
    if (target === undefined || !matches(value, target)) return false;
  }
  if (matcher.all && !matcher.all.every((part) => matches(value, part))) return false;
  if (matcher.any && !matcher.any.every((union) => union.some((b) => matches(value, b)))) {
    return false;
  }
  if ("c" in matcher && !same(matcher.c, value)) return false;
  if (matcher.e && !matcher.e.some((option) => same(option, value))) return false;
  const wideNumber = matcher.w === true && Number.isInteger(value);
  if (matcher.ty && !wideNumber && !typeAllows(matcher.ty, value)) return false;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const map = value as Record<string, unknown>;
    if (matcher.tags) {
      for (const [key, tag] of Object.entries(matcher.tags)) if (!same(map[key], tag)) return false;
    }
    if (matcher.req && !matcher.req.every((key) => key in map)) return false;
    if (matcher.closed && !Object.keys(map).every((key) => matcher.closed!.includes(key))) {
      return false;
    }
  }
  return true;
}

function convert(value: unknown, kind: "u" | "i"): unknown {
  if (typeof value !== "string" || !(kind === "u" ? UNSIGNED : SIGNED).test(value)) return value;
  if (value === "-0") return value;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}

function walk(value: unknown, node: WalkNode): unknown {
  if (node.r !== undefined) {
    const target = WALK[node.r];
    if (target !== undefined) value = walk(value, target);
  }
  if (node.all) for (const part of node.all) value = walk(value, part);
  if (node.u) {
    for (const [matcher, child] of node.u) {
      if (!matches(value, matcher)) continue;
      if (child !== 0) value = walk(value, child);
      break;
    }
  }
  if (node.w) return convert(value, node.w);
  if (Array.isArray(value)) {
    if (node.t) {
      const prefix = node.t;
      for (let index = 0; index < value.length; index++) {
        const child = index < prefix.length ? prefix[index] : node.a;
        if (child) value[index] = walk(value[index], child);
      }
    } else if (node.a) {
      for (let index = 0; index < value.length; index++) value[index] = walk(value[index], node.a);
    }
  } else if (typeof value === "object" && value !== null && (node.o || node.x)) {
    const map = value as Record<string, unknown>;
    for (const key of Object.keys(map)) {
      const child = node.o?.[key] ?? node.x;
      if (child) map[key] = walk(map[key], child);
    }
  }
  return value;
}

/**
 * Decodes `value`, a freshly parsed facade value of mobile schema
 * definition `part`, into the desktop dialect (in place; also returned).
 */
export function decodeMobile<T = unknown>(part: DialectPart, value: unknown): T {
  const node = WALK[part];
  return (node === undefined ? value : walk(value, node)) as T;
}

/** The SHA-256 of the mobile schema the decoder was compiled from. */
export const DIALECT_SCHEMA_SHA256: string = table.schemaSha256;
