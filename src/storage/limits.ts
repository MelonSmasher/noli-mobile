/** Bounds of everything kept on the device. */
export interface StorageLimits {
  /** First paint of a cached thread (T3 `performance-regressions.md`): about 75 rows ... */
  readonly coldOpenRows: number;
  /** ... and about 1 MiB of encoded items; at least one row is always returned. */
  readonly coldOpenBytes: number;
  /** Cached conversations (thread transcripts with their child agents), LRU-evicted. */
  readonly conversations: number;
  readonly conversationBytes: number;
  /** One attachment file: `attachments.read` serves at most 100 MiB. */
  readonly attachmentBytes: number;
  /** All attachment files together, and their count. Drafts' files are never evicted. */
  readonly attachmentTotalBytes: number;
  readonly attachmentFiles: number;
  /** One draft's text, in UTF-8 bytes. */
  readonly draftTextBytes: number;
  /** Resolved operation records kept for display; unresolved ones are never pruned. */
  readonly resolvedOperations: number;
  /** How long resolved operation records are kept (the server keeps results 7 days). */
  readonly resolvedOperationMs: number;
}

const MIB = 1024 * 1024;

export const DEFAULT_LIMITS: StorageLimits = {
  coldOpenRows: 75,
  coldOpenBytes: MIB,
  conversations: 200,
  conversationBytes: 64 * MIB,
  attachmentBytes: 100 * MIB,
  attachmentTotalBytes: 256 * MIB,
  attachmentFiles: 500,
  draftTextBytes: MIB,
  resolvedOperations: 500,
  resolvedOperationMs: 7 * 24 * 60 * 60 * 1000,
};

/** UTF-8 length of a string without allocating an encoded copy. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code < 0xdc00 && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next < 0xe000) {
        bytes += 4;
        index++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
