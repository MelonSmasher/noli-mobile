import { installLogHygiene } from "./log-hygiene";

const AUTH_URL = "https://login.tailscale.com/a/0a1b2c3d4e5f";
const PAIRING_CODE = "0f1e-2d3c-4b5a-6978";
const KEY = "5a".repeat(32);

function recordingConsole() {
  const lines: string[] = [];
  const write = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  return {
    lines,
    target: { log: write, info: write, warn: write, error: write, debug: write },
  };
}

function logCanaries(target: Pick<Console, "log" | "info" | "warn" | "error" | "debug">) {
  target.warn("Mesh runtime did not start", new Error(`sign in at ${AUTH_URL}`));
  target.error({ pairing: { code: PAIRING_CODE } });
  target.info(`key ${KEY}`);
  target.log("status", { auth_url: AUTH_URL });
  target.debug(PAIRING_CODE);
}

describe("installLogHygiene", () => {
  it("keeps synthetic secrets out of every console level", () => {
    const { lines, target } = recordingConsole();
    const restore = installLogHygiene(target);
    logCanaries(target);
    restore();
    expect(lines).toHaveLength(5);
    for (const line of lines) {
      expect(line).not.toContain(AUTH_URL);
      expect(line).not.toContain(PAIRING_CODE);
      expect(line).not.toContain(KEY);
    }
    expect(lines[0]).toBe("Mesh runtime did not start Error: sign in at [redacted sign-in url]");
  });

  it("finds the canaries when it is not installed (negative control)", () => {
    const { lines, target } = recordingConsole();
    logCanaries(target);
    const all = lines.join("\n");
    expect(all).toContain(AUTH_URL);
    expect(all).toContain(KEY);
    expect(all).toContain(PAIRING_CODE);
  });

  it("restores the original writers", () => {
    const { lines, target } = recordingConsole();
    const original = target.warn;
    const restore = installLogHygiene(target);
    expect(target.warn).not.toBe(original);
    restore();
    expect(target.warn).toBe(original);
    target.warn(KEY);
    expect(lines).toEqual([KEY]);
  });
});
