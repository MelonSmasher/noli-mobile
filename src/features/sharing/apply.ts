import type { AppData } from "../../data";
import type { DraftKey } from "../../storage/drafts";
import { mergeShare, planImages, type PreparedShare, type Rejection } from "./prepare";

export type ShareTarget =
  | { readonly kind: "new_thread"; readonly machineId: string; readonly projectId: string | null }
  | {
      readonly kind: "thread";
      readonly machineId: string;
      readonly threadId: string;
      readonly bindingId: string | null;
    };

export interface ApplyResult {
  /** `false`: this share was already in a draft, so nothing changed. */
  readonly applied: boolean;
  readonly images: number;
  readonly files: number;
  readonly text: boolean;
  /** Left out when applying (the draft was full, a file didn't fit). */
  readonly rejected: readonly Rejection[];
}

export function targetKey(target: ShareTarget): DraftKey {
  return target.kind === "new_thread"
    ? { kind: "new_thread", projectId: target.projectId }
    : { kind: "thread", threadId: target.threadId, bindingId: target.bindingId, childId: null };
}

/**
 * Adds a prepared share to the chosen draft. Nothing is
 * sent: the user finishes and sends the draft from its composer. `shareId`
 * defaults to the share's own id; "Add again" passes a fresh one.
 */
export async function applyShare(
  data: AppData,
  target: ShareTarget,
  share: PreparedShare,
  shareId: string = share.id,
): Promise<ApplyResult> {
  const rejected: Rejection[] = [];
  let images = 0;
  let refusedFiles = 0;
  const applied = await data.applyShare(target.machineId, targetKey(target), {
    id: shareId,
    images: (current) => {
      const plan = planImages(share, current.attachments.length);
      rejected.push(...plan.rejected);
      images = plan.images.length;
      return plan.images.map((image) => ({
        name: image.name,
        mimeType: image.mimeType,
        bytes: image.bytes,
      }));
    },
    merge: (current, ids) =>
      mergeShare(current, share, ids, (rejection) => {
        refusedFiles++;
        rejected.push(rejection);
      }),
  });
  if (!applied) return { applied, images: 0, files: 0, text: false, rejected: [] };
  return {
    applied,
    images,
    files: share.references.length - refusedFiles,
    text: share.text !== "",
    rejected,
  };
}
