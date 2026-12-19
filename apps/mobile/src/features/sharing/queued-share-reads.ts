/**
 * The file reads a queued share's import makes, watched for failures: a read or save that throws,
 * and a file the extension copied with bytes in it, or a saved copy of one, that reads as empty
 * (expo-file-system reports a size it cannot read as 0). Any failure keeps the queued share for a
 * retry rather than letting the share model drop the file as empty.
 */
export interface ShareFileReads {
  readonly readBase64: (uri: string) => Promise<string>;
  readonly readSize: (uri: string) => Promise<number | null>;
  readonly persistFile: (uri: string, name: string) => Promise<string>;
  /** Renders an image as a JPEG; null when it cannot be decoded, which is not a failure. */
  readonly renderJpeg: (uri: string) => Promise<{ base64: string; uri: string } | null>;
}

export function trackShareFileReads(
  reads: ShareFileReads,
  /** Each queued file's size as the extension copied it, by URI; empty where unknown. */
  expectedBytes: Readonly<Record<string, number>>,
): { readonly reads: ShareFileReads; readonly failures: ReadonlyArray<unknown> } {
  const failures: unknown[] = [];
  // Saved copies of files known to hold bytes.
  const nonEmptyCopies = new Set<string>();
  const holdsBytes = (uri: string) => (expectedBytes[uri] ?? 0) > 0 || nonEmptyCopies.has(uri);
  const failIfEmpty = (uri: string, empty: boolean) => {
    if (empty && holdsBytes(uri)) {
      throw new Error(`A shared file read as empty: ${uri.split("/").pop() ?? ""}`);
    }
  };
  const sizeOrNull = async (uri: string) => {
    try {
      return (await reads.readSize(uri)) ?? 0;
    } catch {
      return 0;
    }
  };
  const tracked =
    <Args extends unknown[], Result>(read: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
      try {
        return await read(...args);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    };
  return {
    failures,
    reads: {
      readBase64: tracked(async (uri: string) => {
        const base64 = await reads.readBase64(uri);
        failIfEmpty(uri, base64 === "");
        return base64;
      }),
      readSize: tracked(async (uri: string) => {
        const size = await reads.readSize(uri);
        failIfEmpty(uri, (size ?? 0) === 0);
        return size;
      }),
      persistFile: tracked(async (uri: string, name: string) => {
        // A copy of a file with bytes in it (a queued file, or a resized photo) must have them too.
        // A source whose size cannot be read is left to the share model's own checks.
        const source = holdsBytes(uri) || (await sizeOrNull(uri)) > 0;
        const persisted = await reads.persistFile(uri, name);
        if (source) nonEmptyCopies.add(persisted);
        return persisted;
      }),
      // A JPEG rendered from an image with bytes holds bytes too.
      renderJpeg: tracked(async (uri: string) => {
        const rendered = await reads.renderJpeg(uri);
        if (rendered !== null) nonEmptyCopies.add(rendered.uri);
        return rendered;
      }),
    },
  };
}
