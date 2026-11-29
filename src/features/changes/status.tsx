import type { ChangeRequest } from "@melonsmasher/noli-contracts";

import { StatusGlyph, type StatusKind } from "../../brand";
import { reviewReference } from "./model";

/**
 * Every Changes row's trailing status: one glyph
 * per state, the same across operation kinds, with the row's tensed sentence
 * as its label. The single call site of the shared glyph for this feature.
 */
export function RowStatus({
  kind,
  label,
  testID,
}: {
  readonly kind: StatusKind;
  readonly label: string;
  readonly testID?: string;
}) {
  return <StatusGlyph kind={kind} label={label} {...(testID ? { testID } : {})} />;
}

/** A linked review's state as a status and its sentence: "Merged MR !15", "Running checks on PR #3". */
export function reviewStatus(change: ChangeRequest): {
  readonly kind: StatusKind;
  readonly label: string;
} {
  const reference = reviewReference(change);
  if (change.state === "merged") return { kind: "done", label: `Merged ${reference}` };
  if (change.state === "closed") return { kind: "stopped", label: `Closed ${reference}` };
  if (change.checks === "failing")
    return { kind: "failed", label: `Checks failed on ${reference}` };
  if (change.checks === "pending")
    return { kind: "running", label: `Running checks on ${reference}` };
  if (change.checks === "passing") return { kind: "done", label: `Checks passed on ${reference}` };
  return { kind: "waiting", label: `${reference} is open` };
}
