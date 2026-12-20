import { encodeMeshPairingHint } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { MeshPeer, NodeStatus } from "../../../modules/noli-mesh";
import { matchPairingCode, readPairingCode, refusalCopy, scanPairTarget } from "./pairing-code";

const A = "a".repeat(64);
const B = "b".repeat(64);
const NOW = 1_800_000_000_000;

const peer = (overrides: Partial<MeshPeer>): MeshPeer => ({
  peer_id: "p-a",
  instance_id: A,
  name: "studio",
  online: true,
  paired: false,
  ...overrides,
});

const status = (overrides: Partial<NodeStatus> = {}): NodeStatus =>
  ({
    enabled: true,
    state: "online",
    auth_url: null,
    error: null,
    name: "phone",
    peers: [],
    servers: [],
    controllers: [],
    pairings: [],
    ...overrides,
  }) as NodeStatus;

describe("a scanned pairing code", () => {
  it("names the machine the desktop's code names, and refuses anything else with a reason", () => {
    const code = encodeMeshPairingHint(A, NOW)!;
    expect(readPairingCode(code.text, NOW)).toEqual({
      kind: "hint",
      instanceId: A,
      expiresMs: code.expiresMs,
    });
    expect(readPairingCode("https://example.com", NOW)).toEqual({
      kind: "refused",
      problem: "not_noli",
    });
    expect(readPairingCode(code.text, code.expiresMs)).toEqual({
      kind: "refused",
      problem: "expired",
    });
    expect(refusalCopy("expired")).toContain("date and time on this device and on the machine");
    expect(refusalCopy("future")).toContain("date and time on this device and on the machine");
    expect(refusalCopy("outdated")).toContain("Noli 0.1");
    expect(refusalCopy("unknown_version")).toContain("newer Noli");
    for (const problem of ["not_noli", "malformed", "oversized"] as const) {
      expect(refusalCopy(problem)).toContain("isn't a Noli pairing code");
      // The desktop's page is Environments; Connections is only its sidebar group.
      expect(refusalCopy(problem)).toContain("Settings › Environments › Noli Mesh");
    }
  });

  it("matches only the online, unpaired peer with that exact instance id, never a name", () => {
    const named = status({ peers: [peer({ peer_id: "p-b", instance_id: B, name: "studio" })] });
    expect(matchPairingCode(A, named, true)).toEqual({ kind: "looking" });
    expect(matchPairingCode(A, named, false)).toEqual({ kind: "notFound" });
    const found = status({ peers: [peer({})] });
    // Already listed while a discovery runs: found, and the flow waits for it to settle.
    expect(matchPairingCode(A, found, true)).toEqual({
      kind: "found",
      peerId: "p-a",
      name: "studio",
    });
    expect(matchPairingCode(A, found, false)).toEqual({
      kind: "found",
      peerId: "p-a",
      name: "studio",
    });
    expect(matchPairingCode(A, status({ peers: [peer({ online: false })] }), false)).toEqual({
      kind: "notFound",
    });
  });

  it("says the machine is already paired rather than pairing it again", () => {
    const paired = status({
      peers: [peer({ paired: true })],
      servers: [{ instance_id: A, peer_id: "p-a", name: "studio" }],
    });
    expect(matchPairingCode(A, paired, true)).toEqual({ kind: "paired", name: "studio" });
    // Discovery may report it paired before the servers list has it.
    expect(matchPairingCode(A, status({ peers: [peer({ paired: true })] }), false)).toEqual({
      kind: "paired",
      name: "studio",
    });
  });
});

describe("when a scan pairs", () => {
  it("waits for a discovery under way, which would refuse the pairing as busy", () => {
    const found = { kind: "found", peerId: "p-a", name: "studio" } as const;
    expect(scanPairTarget(found, true)).toBeNull();
    expect(scanPairTarget(found, false)).toBe("p-a");
    expect(scanPairTarget({ kind: "looking" }, false)).toBeNull();
    expect(scanPairTarget(null, false)).toBeNull();
  });
});
