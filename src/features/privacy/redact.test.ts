import { redactLogValue, redactSecrets } from "./redact";

// Synthetic canaries shaped like the real secrets.
const HEX_KEY = "9f".repeat(32);
const CANARIES = {
  authUrl: "https://login.tailscale.com/a/1f2e3d4c5b6a",
  controlUrl: "https://controlplane.tailscale.com/register/abcdef0123456789",
  pairingCode: "a1b2-c3d4-e5f6-0789",
  nodeKey: `nodekey:${"ab".repeat(32)}`,
  privKey: `privkey:${"cd".repeat(32)}`,
  authKey: "tskey-auth-kAbCdEf1CNTRL-0123456789abcdef",
  bearer: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJub2xpIn0.c2lnbmF0dXJl",
  hexKey: HEX_KEY,
  base64Key: Buffer.from(HEX_KEY, "hex").toString("base64"),
  pem: "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIPq3\n-----END PRIVATE KEY-----",
} as const;

describe("redactSecrets", () => {
  it.each(Object.entries(CANARIES))("removes a %s", (_kind, secret) => {
    const line = `mesh: something happened (${secret}) after 3 tries`;
    const redacted = redactSecrets(line);
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain("[redacted ");
    expect(redacted).toContain("after 3 tries");
  });

  it("removes secret-named JSON fields whatever their value looks like", () => {
    const json = JSON.stringify({ state: "needs_login", auth_url: "short", token: "x", peers: 2 });
    const redacted = redactSecrets(json);
    expect(redacted).not.toMatch(/"short"|"x"/);
    expect(redacted).toContain('"auth_url": "[redacted]"');
    expect(redacted).toContain('"state":"needs_login"');
    expect(redacted).toContain('"peers":2');
  });

  it("keeps ordinary diagnostics readable (negative control for over-redaction)", () => {
    const line =
      'Mesh runtime did not start: MeshError [key_locked] at 1729260000000 for machine 123e4567-e89b-12d3-a456-426614174000 ("code":"machine.unknown")';
    expect(redactSecrets(line)).toBe(line);
  });
});

describe("redactLogValue", () => {
  it("keeps an error's name, code and message and redacts the message", () => {
    const error = Object.assign(new Error(`enrol at ${CANARIES.authUrl}`), { code: "state" });
    error.name = "MeshError";
    const text = redactLogValue(error);
    expect(text).toBe("MeshError [state]: enrol at [redacted sign-in url]");
    expect(text).not.toContain("at Object."); // no stack
  });

  it("serialises and redacts objects as a whole", () => {
    const text = redactLogValue({
      status: { auth_url: CANARIES.authUrl, code: CANARIES.pairingCode },
    });
    expect(text).not.toContain(CANARIES.authUrl);
    expect(text).not.toContain(CANARIES.pairingCode);
  });

  it("does not throw on values JSON cannot encode", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(redactLogValue(cyclic)).toBe("[unserialisable value]");
    expect(redactLogValue(undefined)).toBe("undefined");
  });
});
