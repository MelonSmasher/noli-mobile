/**
 * `value` with every object's keys in sorted order, as the client facade
 * delivers it: it re-encodes answers and stream items through
 * `serde_json::Value`, whose maps (no `preserve_order`) sort their keys. Test-only.
 */
export function facadeOrder<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item: unknown) => facadeOrder(item)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, facadeOrder((value as Record<string, unknown>)[key])]),
  ) as T;
}
