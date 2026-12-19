import type { ModelSelection, PrewalkPolicy } from "@noli/contracts";

export type PrewalkSide = "from" | "into";

/** Sets one side of Plan first and keeps the other side and `auto`; a cleared side is omitted. */
export function withPrewalkSide(
  prewalk: PrewalkPolicy,
  side: PrewalkSide,
  selection: ModelSelection | null,
): PrewalkPolicy {
  const other: PrewalkSide = side === "from" ? "into" : "from";
  return {
    auto: prewalk.auto,
    ...(prewalk[other] === undefined ? {} : { [other]: prewalk[other] }),
    ...(selection === null ? {} : { [side]: selection }),
  };
}
