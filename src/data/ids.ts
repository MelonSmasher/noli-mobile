/**
 * A UUID v7 (RFC 9562): 48 bits of Unix milliseconds, then random bits, so
 * ids sort by creation time. The contract recommends v7 for command ids;
 * turns and queued messages use them too.
 */
export function uuidV7(now: number, random: Uint8Array): string {
  if (random.byteLength < 10) throw new RangeError("uuidV7 needs 10 random bytes.");
  const bytes = new Uint8Array(16);
  let time = Math.floor(now);
  for (let index = 5; index >= 0; index--) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes.set(random.subarray(0, 10), 6);
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
