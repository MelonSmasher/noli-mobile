/**
 * Whether two JSON values are equal regardless of object key order.
 *
 * The client facade re-encodes every answer through `serde_json::Value`
 * without `preserve_order`, so the server's objects arrive with their keys
 * sorted (`{"id":…,"origin":…}`), while objects the phone builds keep source
 * order (`{origin, id}`). Comparing their `JSON.stringify` text calls equal
 * identities different.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  const left = Object.entries(a).filter(([, value]) => value !== undefined);
  const right = new Map(Object.entries(b).filter(([, value]) => value !== undefined));
  return (
    left.length === right.size &&
    left.every(([key, value]) => right.has(key) && sameValue(value, right.get(key)))
  );
}
