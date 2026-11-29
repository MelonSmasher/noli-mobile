import { PAIRING_HINT_LIFETIME_MS } from "@melonsmasher/noli-contracts";

import type { MachineList } from "./machines";
import { hintNotice, matchPairingHint, readPairingCode } from "./pairing-code";

const A = "a".repeat(64);
const B = "b".repeat(64);
const NOW = 1_800_000_000_000;

const hintText = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    noli_pairing_hint: 1,
    instance_id: A,
    name: "studio",
    expires_ms: NOW + 60_000,
    ...overrides,
  });

const list = (discovered: [string, string][], paired: [string, string][] = []): MachineList => ({
  discovered: discovered.map(([instanceId, name]) => ({
    instanceId,
    name,
    peerId: `node-${name}`,
    replaces: null,
  })),
  paired: paired.map(([instanceId, name]) => ({
    instanceId,
    name,
    status: { kind: "connected" },
    note: null,
  })),
});

describe("readPairingCode", () => {
  it("reads a valid code as exactly what it names", () => {
    expect(readPairingCode(hintText(), NOW)).toEqual({
      kind: "hint",
      hint: { noli_pairing_hint: 1, instance_id: A, name: "studio", expires_ms: NOW + 60_000 },
    });
  });

  it.each([
    [
      "an oversized payload",
      JSON.stringify({ noli_pairing_hint: 1, name: "x".repeat(600) }),
      "That isn't a Noli pairing code",
    ],
    ["a web address", "https://example.com/pair?key=abc", "That isn't a Noli pairing code"],
    [
      "a malformed fingerprint",
      hintText({ instance_id: A.toUpperCase() }),
      "That isn't a Noli pairing code",
    ],
    [
      "an extra field carrying a key",
      hintText({ auth_key: "tskey-auth-abc" }),
      "That isn't a Noli pairing code",
    ],
    [
      "an unknown version",
      hintText({ noli_pairing_hint: 2 }),
      "This pairing code is from a newer Noli",
    ],
    ["an expired code", hintText({ expires_ms: NOW }), "This pairing code has expired"],
    [
      "a code from the future",
      hintText({ expires_ms: NOW + PAIRING_HINT_LIFETIME_MS * 3 }),
      "This pairing code isn't valid yet",
    ],
  ])("refuses %s with a plain reason", (_label, text, title) => {
    const read = readPairingCode(text, NOW);
    expect(read).toMatchObject({ kind: "refused", title });
    expect(read.kind === "refused" && read.detail.length).toBeGreaterThan(20);
  });
});

describe("matchPairingHint", () => {
  const hint = {
    noli_pairing_hint: 1 as const,
    instance_id: A,
    name: "studio",
    expires_ms: NOW + 60_000,
  };

  it("selects the discovered machine with the code's key, and only that one", () => {
    const match = matchPairingHint(
      hint,
      list([
        [B, "rack"],
        [A, "studio"],
      ]),
      false,
    );
    expect(match).toMatchObject({
      kind: "selected",
      machine: { instanceId: A, peerId: "node-studio" },
    });
    expect(hintNotice(match)).toBeNull();
  });

  it("never selects a machine by name: the same name with another key is a mismatch", () => {
    const match = matchPairingHint(hint, list([[B, "studio"]]), false);
    expect(match).toEqual({ kind: "mismatch", name: "studio" });
    expect(hintNotice(match)).toMatchObject({
      tone: "bad",
      title: "This code doesn't match the studio on your mesh",
    });
  });

  it("says a machine discovery didn't find isn't on the mesh, and that nothing was paired", () => {
    const match = matchPairingHint(hint, list([[B, "rack"]]), false);
    expect(match).toEqual({ kind: "notFound", name: "studio" });
    expect(hintNotice(match)).toMatchObject({
      tone: "bad",
      title: "studio wasn't found on your mesh",
    });
    expect(hintNotice(match)?.detail).toMatch(/^Nothing was paired\./);
  });

  it("waits while discovery runs, and reports an already paired machine", () => {
    expect(matchPairingHint(hint, list([]), true)).toEqual({ kind: "looking", name: "studio" });
    expect(matchPairingHint(hint, list([], [[A, "Studio Mac"]]), false)).toEqual({
      kind: "paired",
      name: "Studio Mac",
    });
  });
});
