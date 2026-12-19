import { EnvironmentId } from "@noli/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  machineRegistration,
  readDescriptor,
  readSessionAnswer,
  retiredConnectionId,
  retiredRegistration,
  sessionRequestBody,
} from "./session";

const grant = (fields: Record<string, unknown>) => ({
  status: 200,
  body: JSON.stringify({ bearerToken: "token", ...fields }),
});

const machine = {
  instanceId: "a".repeat(64),
  environmentId: EnvironmentId.make("environment-a"),
  label: "Studio",
  enabled: true,
};

describe("readSessionAnswer", () => {
  it("grants only with a stated, shared protocol version and the forwarded guard", () => {
    expect(readSessionAnswer(grant({ protocolVersions: [2], forwardedGuard: true }))).toEqual({
      _tag: "granted",
      token: "token",
    });
    // A grant that states no versions shares none that is known: the server must update.
    expect(readSessionAnswer(grant({ forwardedGuard: true }))).toEqual({
      _tag: "skew",
      code: "server_update_required",
      serverVersion: "",
    });
  });

  it("reads a grant without the guard as a server that must update", () => {
    expect(readSessionAnswer(grant({ protocolVersions: [2], serverVersion: "0.1.9" }))).toEqual({
      _tag: "skew",
      code: "server_update_required",
      serverVersion: "0.1.9",
    });
  });

  it("reads a grant with no shared version, and a 409, as a version skew", () => {
    expect(
      readSessionAnswer(grant({ protocolVersions: [9], forwardedGuard: true, serverVersion: "9" })),
    ).toEqual({ _tag: "skew", code: "client_update_required", serverVersion: "9" });
    expect(
      readSessionAnswer({
        status: 409,
        body: JSON.stringify({
          code: "server_update_required",
          protocolVersions: [1],
          serverVersion: "0.1.0",
        }),
      }),
    ).toEqual({ _tag: "skew", code: "server_update_required", serverVersion: "0.1.0" });
  });

  it("reads a 403 as no session, not a verdict, and an unreadable answer as malformed", () => {
    expect(readSessionAnswer({ status: 403, body: "" })).toEqual({ _tag: "refused" });
    expect(readSessionAnswer({ status: 200, body: "{" })).toEqual({ _tag: "malformed" });
    expect(readSessionAnswer({ status: 409, body: "{}" })).toEqual({ _tag: "malformed" });
    expect(
      readSessionAnswer(grant({ bearerToken: "", protocolVersions: [2], forwardedGuard: true })),
    ).toEqual({ _tag: "malformed" });
    // Only the literal true is a guard.
    expect(readSessionAnswer(grant({ forwardedGuard: "true" }))._tag).toBe("malformed");
  });

  it("asks for a session as a phone, in the protocol range this build speaks", () => {
    expect(JSON.parse(sessionRequestBody("0.2.0"))).toEqual({
      protocol: { min: 2, max: 2 },
      clientVersion: "0.2.0",
      clientKind: "mobile",
    });
  });
});

describe("readDescriptor", () => {
  it("reads a descriptor from a 200 only", () => {
    const body = JSON.stringify({
      environmentId: "environment-a",
      label: "Studio",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.2.0",
      capabilities: { repositoryIdentity: true },
    });
    expect(Option.isSome(readDescriptor({ status: 200, body }))).toBe(true);
    expect(Option.isNone(readDescriptor({ status: 404, body }))).toBe(true);
  });

  it("reads the environment of a descriptor this build could not read whole", () => {
    const body = JSON.stringify({
      environmentId: "environment-a",
      label: "Studio",
      platform: { os: "plan9", arch: "riscv" },
    });
    expect(readDescriptor({ status: 200, body })).toEqual(
      Option.some({ environmentId: "environment-a", label: "Studio" }),
    );
  });
});

describe("registrations", () => {
  it("points a machine at its listener, starts it suspended, and carries a verdict", () => {
    const live = machineRegistration(machine, { port: 50_001, token: "t", verdict: null });
    expect(live.target.connectionId).toBe(`mesh:${machine.instanceId}`);
    expect(live.profile.httpBaseUrl).toBe("http://127.0.0.1:50001");
    expect(live.profile.wsBaseUrl).toBe("ws://127.0.0.1:50001");
    expect(live.credential.token).toBe("t");
    expect(live.suspended).toBe(true);
    expect(live.unsupported).toBeUndefined();

    const skewed = machineRegistration(machine, {
      port: 50_001,
      token: "",
      verdict: { _tag: "skew", code: "server_update_required", serverVersion: "0.1.0" },
    });
    expect(skewed.unsupported?.versionSkew).toMatchObject({ behind: "server" });

    const unbound = machineRegistration(machine, {
      port: 0,
      token: "t",
      verdict: { _tag: "noForwardedDial" },
    });
    expect(unbound.profile.httpBaseUrl).toBe("http://127.0.0.1:9");
    expect(unbound.credential.token).toBe("");
    expect(unbound.unsupported?.reason).toMatch(/cannot reach paired machines/);
  });

  it("keeps a retired binding apart from the machine's Mesh connection", () => {
    const binding = {
      instanceId: machine.instanceId,
      environmentId: machine.environmentId,
      label: "Old",
    };
    const retired = retiredRegistration(binding);
    expect(retiredConnectionId(binding).startsWith("mesh:")).toBe(false);
    expect(retired.target.connectionId).toBe(retiredConnectionId(binding));
    expect(retired.suspended).toBe(true);
  });
});
