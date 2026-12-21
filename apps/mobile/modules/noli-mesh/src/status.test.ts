import { describe, expect, it } from "vite-plus/test";

import { compareU64, parseStatus, parseU64 } from "./status";

const BASE = {
  enabled: true,
  state: "needs_login",
  auth_url: "https://login.tailscale.com/a/0123456789ab",
  error: null,
  instance_id: "a".repeat(64),
  name: "Noli",
  peers: [
    { peer_id: "n1", instance_id: "b".repeat(64), name: "studio", online: true, paired: true },
  ],
  servers: [{ instance_id: "b".repeat(64), peer_id: "n1", name: "studio" }],
  controllers: [],
  pairings: [
    {
      request_id: "c".repeat(64),
      peer_id: "n1",
      instance_id: "b".repeat(64),
      name: "studio",
      direction: "outgoing",
      code: "123-456",
      state: "pending",
      expires_ms: 1_800_000_000_000,
      error: null,
    },
  ],
  context_api: 0,
};

const json = (overrides: Record<string, unknown>) => JSON.stringify({ ...BASE, ...overrides });

describe("parseStatus", () => {
  it("accepts the C ABI's status document", () => {
    const status = parseStatus(json({}));
    expect(status.state).toBe("needs_login");
    expect(status.auth_url).toBe(BASE.auth_url);
    expect(status.servers[0]?.name).toBe("studio");
    expect(status.pairings[0]?.code).toBe("123-456");
    expect(status.state_reset).toBeUndefined();
  });

  it("keeps a state reset reason and drops nothing it knows", () => {
    expect(parseStatus(json({ state_reset: "protected_key_missing" })).state_reset).toBe(
      "protected_key_missing",
    );
  });

  it("refuses states and reset reasons the ABI does not define", () => {
    expect(() => parseStatus(json({ state: "running" }))).toThrow(/status.state/);
    expect(() => parseStatus(json({ state_reset: "wiped" }))).toThrow(/state_reset/);
  });

  it("only passes sign-in links on the documented Tailscale hosts over https", () => {
    expect(parseStatus(json({ auth_url: "https://controlplane.tailscale.com/a/x" })).auth_url).toBe(
      "https://controlplane.tailscale.com/a/x",
    );
    expect(() => parseStatus(json({ auth_url: "http://login.tailscale.com/a/x" }))).toThrow(
      /auth_url/,
    );
    expect(() =>
      parseStatus(json({ auth_url: "https://login.tailscale.com.evil.example/a" })),
    ).toThrow(/auth_url/);
    expect(() => parseStatus(json({ auth_url: "javascript:alert(1)" }))).toThrow(/auth_url/);
  });

  it("treats an incoming controller as a broken controller-only boundary", () => {
    expect(() =>
      parseStatus(json({ controllers: [{ controller_id: "x", name: "y", created_ms: 1 }] })),
    ).toThrow(/controller-only/);
  });

  it("rejects malformed documents instead of guessing", () => {
    expect(() => parseStatus("not json")).toThrow(/not JSON/);
    expect(() => parseStatus(json({ peers: {} }))).toThrow(/peers/);
    expect(() => parseStatus(json({ enabled: "yes" }))).toThrow(/enabled/);
  });
});

describe("u64 strings", () => {
  const big = "18446744073709551615"; // 2^64 - 1
  const aboveDouble = "9007199254740993"; // 2^53 + 1: not representable as a double

  it("round-trip exactly beyond 2^53", () => {
    expect(parseU64(aboveDouble, "seq")).toBe(aboveDouble);
    expect(parseU64(big, "seq")).toBe(big);
    expect(Number(aboveDouble).toString()).not.toBe(aboveDouble); // the loss a number would cause
  });

  it("compare without IEEE-754 rounding", () => {
    expect(compareU64("9007199254740993", "9007199254740992")).toBe(1);
    expect(compareU64(big, big)).toBe(0);
    expect(compareU64("1", "10")).toBe(-1);
  });

  it("refuse non-canonical or out-of-range values", () => {
    for (const bad of ["", "-1", "01", "1.0", "18446744073709551616", 5, null]) {
      expect(() => parseU64(bad, "seq")).toThrow(TypeError);
    }
  });
});
