import { deflateSync, inflateSync } from "node:zlib";

/**
 * Screenshot comparison for the brand gallery regression.
 * Maestro's assertScreenshot ignores any pixel within 10 % of the full RGB
 * distance (ScreenshotMatch.DEFAULT_PIXEL_TOLERANCE, not configurable), so a
 * surface one palette step off (the EffortBrain base, #ebebe4 vs #f5f5f2)
 * passes it at 100 %. This compares every channel exactly by default.
 */

export interface Image {
  readonly width: number;
  readonly height: number;
  /** RGBA, 8 bits per channel, row-major. */
  readonly rgba: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG (what Maestro and simctl write). */
export function decodePng(file: Buffer): Image {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let offset = 8; offset < file.length;) {
    const length = file.readUInt32BE(offset);
    const type = file.toString("latin1", offset + 4, offset + 8);
    const data = file.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [depth, colour, , , interlace] = data.subarray(8, 13);
      channels = colour === 2 ? 3 : colour === 6 ? 4 : 0;
      if (depth !== 8 || channels === 0 || interlace !== 0) {
        throw new Error(
          `unsupported PNG: bit depth ${depth}, colour type ${colour}, interlace ${interlace}`,
        );
      }
    } else if (type === "IDAT") {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) throw new Error("PNG image data has the wrong size");
  const rgba = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? line[x - channels]! : 0;
      const up = previous[x]!;
      const upLeft = x >= channels ? previous[x - channels]! : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const [a, b, c] = [estimate - left, estimate - up, estimate - upLeft].map(Math.abs);
        predictor = a! <= b! && a! <= c! ? left : b! <= c! ? up : upLeft;
      } else if (filter !== 0) throw new Error(`unknown PNG filter ${filter}`);
      line[x] = (line[x]! + predictor) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      rgba[target] = line[x * channels]!;
      rgba[target + 1] = line[x * channels + 1]!;
      rgba[target + 2] = line[x * channels + 2]!;
      rgba[target + 3] = channels === 4 ? line[x * channels + 3]! : 0xff;
    }
    previous = line;
  }
  return { width, height, rgba };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** Encodes RGBA as a PNG (for the diff images CI attaches). */
export function encodePng({ width, height, rgba }: Image): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export interface Comparison {
  /** Pixels whose R, G, B or A differs by more than the tolerance. */
  readonly differing: number;
  readonly total: number;
  /** The actual image dimmed, with the differing pixels in red. */
  readonly diff: Image;
}

/**
 * Compares two screenshots pixel by pixel. A pixel differs when any channel
 * differs by more than `channelTolerance` (default 0: exact). Throws when the
 * sizes differ, since a resized section is a visual change of its own.
 */
export function compareImages(
  expected: Image,
  actual: Image,
  { channelTolerance = 0 } = {},
): Comparison {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    throw new Error(
      `size changed from ${expected.width}x${expected.height} to ${actual.width}x${actual.height}`,
    );
  }
  const diff = new Uint8Array(actual.rgba.length);
  let differing = 0;
  for (let i = 0; i < actual.rgba.length; i += 4) {
    let changed = false;
    for (let c = 0; c < 4; c++) {
      if (Math.abs(actual.rgba[i + c]! - expected.rgba[i + c]!) > channelTolerance) changed = true;
    }
    if (changed) {
      differing++;
      diff.set([255, 0, 0, 255], i);
    } else {
      for (let c = 0; c < 3; c++) diff[i + c] = 128 + (actual.rgba[i + c]! >> 2);
      diff[i + 3] = 255;
    }
  }
  return {
    differing,
    total: actual.width * actual.height,
    diff: { width: actual.width, height: actual.height, rgba: diff },
  };
}
