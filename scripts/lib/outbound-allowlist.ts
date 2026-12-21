/**
 * The dynamic outbound gate's allowlist (.noli-port/outbound-allowed.json): read by the gate on
 * Android and iOS (apps/mobile/e2e/android-outbound, ios-outbound), and checked on every pull
 * request by the static gate. One list for both platforms; only their minimums differ.
 */
import { OPEN_VSX_HOSTS, RADIO_CONTACTED_HOSTS } from "./outbound-hosts.ts";

export type Transport = "tcp" | "udp";

export interface AllowedPhase {
  readonly phase: string;
  /** Whether the app must reach out in this phase: a capture where it doesn't proves nothing. */
  readonly appTraffic: boolean;
  /** The shortest the phase may be, so a shortened capture can't pass. */
  readonly minSeconds: number;
  /** What the app must receive in the phase, proof that it did what the phase asks. */
  readonly minAppBytesIn: number;
  /** A host the app must complete an exchange with in the phase: a connection that got bytes back. */
  readonly exchange?: string;
  readonly steps: string;
  readonly why: string;
}

export interface AllowedHost {
  readonly phase: string;
  /** A host name, or `*.suffix` for any host below it. */
  readonly name: string;
  readonly transport: ReadonlyArray<Transport>;
  readonly why: string;
}

/** A host the system browser must load in a phase; it may open connections in no other phase. */
export interface BrowserHost {
  readonly phase: string;
  readonly name: string;
  readonly why: string;
}

/**
 * NAT-PMP requests the app may send its default gateway in a phase (Mesh Core's port mapping): only
 * these opcodes, to this port, and never past the local network. Always reported.
 */
export interface GatewayRequest {
  readonly phase: string;
  readonly port: number;
  readonly opcodes: ReadonlyArray<number>;
  readonly why: string;
}

/**
 * A lookup nothing reached that a person has reviewed and found to be Android's own, not the app's.
 * It reports as reviewed rather than pending. No phase lists it, so any app connection to it, or a
 * lookup of it the app marks (its own DNS client), still fails. A lookup through Android's resolver
 * can't be told apart, which is what the review settled.
 */
export interface ReviewedLookup {
  readonly name: string;
  readonly why: string;
  /** When it was reviewed (YYYY-MM-DD). */
  readonly reviewed: string;
}

export interface OutboundAllowlist {
  readonly phases: ReadonlyArray<AllowedPhase>;
  readonly hosts: ReadonlyArray<AllowedHost>;
  readonly browser: ReadonlyArray<BrowserHost>;
  readonly gateway: ReadonlyArray<GatewayRequest>;
  readonly reviewed: ReadonlyArray<ReviewedLookup>;
}

const CONTROL_PLANE = "controlplane.tailscale.com";

// The gate's policy, so the allowlist can document and tighten it but never weaken it unseen:
// each phase in order, whether the app must show traffic, the least it may last and receive, and
// the only hosts it may reach, all over TCP. Changing any of it is a code change.
const POLICY: ReadonlyArray<{
  readonly phase: string;
  readonly appTraffic: boolean;
  readonly minSeconds: number;
  readonly minAppBytesIn: number;
  readonly hosts: ReadonlyArray<string>;
}> = [
  { phase: "launch", appTraffic: false, minSeconds: 110, minAppBytesIn: 0, hosts: [] },
  {
    phase: "firstrun",
    appTraffic: true,
    minSeconds: 20,
    minAppBytesIn: 1_000,
    hosts: [CONTROL_PLANE],
  },
  {
    phase: "radio",
    appTraffic: true,
    minSeconds: 45,
    minAppBytesIn: 100_000,
    hosts: RADIO_CONTACTED_HOSTS,
  },
  {
    phase: "openvsx",
    appTraffic: true,
    minSeconds: 10,
    minAppBytesIn: 10_000,
    hosts: OPEN_VSX_HOSTS,
  },
  { phase: "browse", appTraffic: false, minSeconds: 30, minAppBytesIn: 0, hosts: [] },
  { phase: "mesh", appTraffic: true, minSeconds: 50, minAppBytesIn: 1_000, hosts: [CONTROL_PLANE] },
];
export type Platform = "android" | "ios";
// Each platform's minimums where they differ from the allowlist's own, which they replace: the JSON
// tightens Android's floors, and these pin iOS's. On iOS, Mesh Core can reuse what it fetched before
// and receive under a kilobyte, so its floor is low, and a completed exchange with the control
// plane, on either platform, keeps a SYN alone from passing.
const PLATFORM_MINIMUMS: Readonly<
  Record<Platform, Readonly<Record<string, { minAppBytesIn?: number; exchange?: string }>>>
> = {
  android: { firstrun: { exchange: CONTROL_PLANE }, mesh: { exchange: CONTROL_PLANE } },
  ios: {
    firstrun: { minAppBytesIn: 500, exchange: CONTROL_PLANE },
    mesh: { minAppBytesIn: 500, exchange: CONTROL_PLANE },
  },
};

/** The allowlist as a platform's gate judges it: the same hosts, its own pinned minimums. */
export function forPlatform(allowlist: OutboundAllowlist, platform: Platform): OutboundAllowlist {
  return {
    ...allowlist,
    phases: allowlist.phases.map((phase) => ({
      ...phase,
      ...PLATFORM_MINIMUMS[platform][phase.phase],
    })),
  };
}

const BROWSER_POLICY = [{ phase: "firstrun", name: "login.tailscale.com" }];
// NAT-PMP's External Address (0) and Map UDP (1) requests on its port, while Mesh is on. Mesh Core
// keeps Tailscale's standard port mapping, before sign-in too, by the owner's decision.
const GATEWAY_POLICY = ["firstrun", "mesh"].map((phase) => `${phase} 5351 0,1`);
// Lookups a person reviewed and found to be Android's own (the allowlist gives why and when).
const REVIEWED_POLICY = ["digitalassetlinks.googleapis.com", "geomobileservices-pa.googleapis.com"];

// A real calendar date (YYYY-MM-DD).
const isCalendarDate = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
};
const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && new Set(a).size === a.length && a.every((item) => b.includes(item));

/** Parses the allowlist and lists everything wrong with it; the allowlist is null when unusable. */
export function readAllowlist(text: string): {
  readonly allowlist: OutboundAllowlist | null;
  readonly problems: ReadonlyArray<string>;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { allowlist: null, problems: [`not JSON: ${String(cause)}`] };
  }
  if (!isRecord(parsed)) return { allowlist: null, problems: ["not an object"] };
  const problems: string[] = [];
  const list = (name: string) => {
    const value = parsed[name];
    if (!Array.isArray(value)) problems.push(`no ${name} list`);
    return Array.isArray(value) ? (value as unknown[]) : [];
  };

  // Only the known fields: anything else, an exchange say, is the pinned table's to set.
  const phases = list("phases")
    .filter((phase, index): phase is AllowedPhase => {
      const valid =
        isRecord(phase) &&
        isText(phase.phase) &&
        typeof phase.appTraffic === "boolean" &&
        isCount(phase.minSeconds) &&
        isCount(phase.minAppBytesIn) &&
        isText(phase.steps) &&
        isText(phase.why);
      if (!valid)
        problems.push(
          `phase ${index}: needs phase, appTraffic, minSeconds, minAppBytesIn, steps and why`,
        );
      return valid;
    })
    .map(({ phase, appTraffic, minSeconds, minAppBytesIn, steps, why }) => ({
      phase,
      appTraffic,
      minSeconds,
      minAppBytesIn,
      steps,
      why,
    }));
  const hosts = list("hosts").filter((host, index): host is AllowedHost => {
    const valid =
      isRecord(host) &&
      isText(host.phase) &&
      isText(host.name) &&
      isText(host.why) &&
      Array.isArray(host.transport) &&
      host.transport.length > 0 &&
      host.transport.every((transport) => transport === "tcp" || transport === "udp");
    if (!valid) problems.push(`host ${index}: needs phase, name, transport (tcp, udp) and why`);
    return valid;
  });
  const gateway = list("gateway").filter((request, index): request is GatewayRequest => {
    const valid =
      isRecord(request) &&
      isText(request.phase) &&
      isCount(request.port) &&
      Array.isArray(request.opcodes) &&
      request.opcodes.every(isCount) &&
      isText(request.why);
    if (!valid) problems.push(`gateway request ${index}: needs phase, port, opcodes and why`);
    return valid;
  });
  const reviewed = list("reviewed").filter((lookup, index): lookup is ReviewedLookup => {
    const valid =
      isRecord(lookup) &&
      isText(lookup.name) &&
      isText(lookup.why) &&
      typeof lookup.reviewed === "string" &&
      isCalendarDate(lookup.reviewed);
    if (!valid)
      problems.push(`reviewed lookup ${index}: needs name, why and reviewed (YYYY-MM-DD)`);
    return valid;
  });
  const browser = list("browser").filter((host, index): host is BrowserHost => {
    const valid = isRecord(host) && isText(host.phase) && isText(host.name) && isText(host.why);
    if (!valid) problems.push(`browser host ${index}: needs phase, name and why`);
    return valid;
  });

  const order = phases.map((phase) => phase.phase);
  const expected = POLICY.map((phase) => phase.phase);
  if (order.length !== expected.length || order.some((name, index) => name !== expected[index])) {
    problems.push(`its phases are [${order.join(", ")}], not the gate's [${expected.join(", ")}]`);
  }
  for (const policy of POLICY) {
    const phase = phases.find((candidate) => candidate.phase === policy.phase);
    if (phase === undefined) continue;
    if (phase.appTraffic !== policy.appTraffic) {
      problems.push(`${policy.phase}: appTraffic must be ${policy.appTraffic}`);
    }
    if (phase.minSeconds < policy.minSeconds) {
      problems.push(`${policy.phase}: minSeconds may not be below ${policy.minSeconds}`);
    }
    if (phase.minAppBytesIn < policy.minAppBytesIn) {
      problems.push(`${policy.phase}: minAppBytesIn may not be below ${policy.minAppBytesIn}`);
    }
    const listed = hosts.filter((host) => host.phase === policy.phase).map((host) => host.name);
    if (!sameSet(listed, policy.hosts)) {
      problems.push(
        `${policy.phase}: lists [${listed.join(", ")}], not the gate's [${policy.hosts.join(", ")}]`,
      );
    }
  }
  const policyPhases = new Set(POLICY.map((policy) => policy.phase));
  for (const entry of [...hosts, ...browser, ...gateway]) {
    if (!policyPhases.has(entry.phase))
      problems.push(`${entry.phase}: not one of the gate's phases`);
  }
  for (const host of hosts) {
    if (host.transport.join() !== "tcp")
      problems.push(`${host.phase} ${host.name}: only tcp is allowed`);
  }
  const browserKeys = browser.map((host) => `${host.phase} ${host.name}`);
  if (
    !sameSet(
      browserKeys,
      BROWSER_POLICY.map((host) => `${host.phase} ${host.name}`),
    )
  ) {
    problems.push(`its browser list is [${browserKeys.join(", ")}], not the gate's sign-in page`);
  }
  const gatewayKeys = gateway.map(
    (request) => `${request.phase} ${request.port} ${request.opcodes.join()}`,
  );
  if (!sameSet(gatewayKeys, GATEWAY_POLICY)) {
    problems.push(
      `its gateway list is [${gatewayKeys.join("; ")}], not the gate's NAT-PMP requests`,
    );
  }
  const reviewedNames = reviewed.map((lookup) => lookup.name);
  if (!sameSet(reviewedNames, REVIEWED_POLICY)) {
    problems.push(
      `its reviewed lookups are [${reviewedNames.join(", ")}], not the gate's [${REVIEWED_POLICY.join(", ")}]`,
    );
  }
  return {
    allowlist: problems.length === 0 ? { phases, hosts, browser, gateway, reviewed } : null,
    problems,
  };
}
