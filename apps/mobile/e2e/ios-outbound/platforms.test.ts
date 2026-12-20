import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { forPlatform, readAllowlist } from "../../../../scripts/lib/outbound-allowlist.ts";

const { allowlist } = readAllowlist(
  NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../../../../.noli-port/outbound-allowed.json"),
    "utf8",
  ),
);

describe("one allowlist for Android and iOS", () => {
  it("is read cleanly", () => {
    expect(allowlist).not.toBeNull();
  });

  it("gives both platforms every host, the browser's page, the port mapping and the phases", () => {
    const android = forPlatform(allowlist!, "android");
    const ios = forPlatform(allowlist!, "ios");
    expect(ios.hosts).toEqual(android.hosts);
    expect(ios.browser).toEqual(android.browser);
    expect(ios.gateway).toEqual(android.gateway);
    const shape = ({ phase, appTraffic, minSeconds }: (typeof android.phases)[number]) => ({
      phase,
      appTraffic,
      minSeconds,
    });
    expect(ios.phases.map(shape)).toEqual(android.phases.map(shape));
  });

  it("differs only in the pinned minimums: iOS's low floors, and an exchange on both", () => {
    const minimums = (platform: "android" | "ios") =>
      Object.fromEntries(
        forPlatform(allowlist!, platform).phases.map((phase) => [
          phase.phase,
          [phase.minAppBytesIn, phase.exchange ?? null],
        ]),
      );
    const android = minimums("android");
    const ios = minimums("ios");
    expect(ios.firstrun).toEqual([500, "controlplane.tailscale.com"]);
    expect(ios.mesh).toEqual([500, "controlplane.tailscale.com"]);
    expect(android.firstrun![1]).toBe("controlplane.tailscale.com");
    expect(android.mesh![1]).toBe("controlplane.tailscale.com");
    for (const phase of ["launch", "radio", "openvsx", "browse"]) {
      expect(ios[phase]).toEqual(android[phase]);
    }
  });
});
