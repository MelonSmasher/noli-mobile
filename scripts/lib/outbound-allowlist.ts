/**
 * The dynamic outbound gate's allowlist (.noli-port/outbound-allowed.json): read by the gate
 * (apps/mobile/e2e/android-outbound), and checked on every pull request by the static gate.
 */
import { OPEN_VSX_HOSTS, RADIO_HOSTS } from "./outbound-hosts.ts";

export type Transport = "tcp" | "udp";

export interface AllowedPhase {
  readonly phase: string;
  /** Whether the app must reach out in this phase: a capture where it doesn't proves nothing. */
  readonly appTraffic: boolean;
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

/** A host the system browser must load in a phase (the sign-in page); its other traffic is not judged. */
export interface BrowserHost {
  readonly phase: string;
  readonly name: string;
  readonly why: string;
}

export interface OutboundAllowlist {
  readonly phases: ReadonlyArray<AllowedPhase>;
  readonly hosts: ReadonlyArray<AllowedHost>;
  readonly browser: ReadonlyArray<BrowserHost>;
}

// The phases whose hosts are the code's own lists, so a preset or API change can't drift past them.
const CODE_LISTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  radio: RADIO_HOSTS,
  openvsx: OPEN_VSX_HOSTS,
};

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Parses the allowlist and lists everything wrong with it; the allowlist is null when unusable. */
export function readAllowlist(text: string): {
  readonly allowlist: OutboundAllowlist | null;
  readonly problems: ReadonlyArray<string>;
} {
  const problems: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { allowlist: null, problems: [`not JSON: ${String(cause)}`] };
  }
  if (!isRecord(parsed)) return { allowlist: null, problems: ["not an object"] };
  const { phases, hosts, browser } = parsed;
  if (!Array.isArray(phases) || phases.length === 0) problems.push("no phases");
  if (!Array.isArray(hosts)) problems.push("no hosts list");
  if (!Array.isArray(browser)) problems.push("no browser list");
  if (problems.length > 0) return { allowlist: null, problems };

  const names = new Set<string>();
  for (const [index, phase] of (phases as unknown[]).entries()) {
    if (
      !isRecord(phase) ||
      !isText(phase.phase) ||
      typeof phase.appTraffic !== "boolean" ||
      !isText(phase.steps) ||
      !isText(phase.why)
    ) {
      problems.push(`phase ${index}: needs phase, appTraffic, steps and why`);
      continue;
    }
    if (names.has(phase.phase)) problems.push(`phase ${phase.phase} is listed twice`);
    names.add(phase.phase);
  }
  const seen = new Set<string>();
  for (const [index, host] of (hosts as unknown[]).entries()) {
    if (
      !isRecord(host) ||
      !isText(host.phase) ||
      !isText(host.name) ||
      !isText(host.why) ||
      !Array.isArray(host.transport) ||
      host.transport.length === 0 ||
      !host.transport.every((transport) => transport === "tcp" || transport === "udp")
    ) {
      problems.push(`host ${index}: needs phase, name, transport (tcp, udp) and why`);
      continue;
    }
    if (!names.has(host.phase)) problems.push(`host ${host.name}: no phase ${host.phase}`);
    if (host.name !== host.name.toLowerCase()) problems.push(`host ${host.name}: not lower case`);
    const key = `${host.phase} ${host.name}`;
    if (seen.has(key)) problems.push(`host ${host.name} is listed twice for ${host.phase}`);
    seen.add(key);
  }
  for (const [index, host] of (browser as unknown[]).entries()) {
    if (!isRecord(host) || !isText(host.phase) || !isText(host.name) || !isText(host.why)) {
      problems.push(`browser host ${index}: needs phase, name and why`);
    } else if (!names.has(host.phase)) {
      problems.push(`browser host ${host.name}: no phase ${host.phase}`);
    }
  }
  const allowlist = parsed as unknown as OutboundAllowlist;
  for (const [phase, list] of Object.entries(CODE_LISTS)) {
    const listed = new Set(
      allowlist.hosts.filter((host) => host.phase === phase).map((host) => host.name),
    );
    const missing = list.filter((name) => !listed.has(name));
    const extra = [...listed].filter((name) => !list.includes(name));
    if (missing.length > 0)
      problems.push(`${phase} lacks ${missing.join(", ")} from the code's list`);
    if (extra.length > 0)
      problems.push(`${phase} lists ${extra.join(", ")}, not in the code's list`);
  }
  return { allowlist: problems.length === 0 ? allowlist : null, problems };
}
