import type {
  AgentOutput,
  AgentsListResult,
  BackgroundJob,
  BridgeCapability,
  SubagentInfo,
} from "@melonsmasher/noli-contracts";

/** Test fixtures only: roster rows, bridge capabilities, jobs and output pages as a server reports them. */

export function agentFixture(overrides: Partial<SubagentInfo> & { id: string }): SubagentInfo {
  return {
    agent: overrides.id,
    cost: 0,
    duration_ms: 0,
    status: "running",
    tokens: 0,
    tool_count: 0,
    kind: "sub",
    state: "running",
    live: true,
    parent_id: "main",
    ...overrides,
  };
}

export const MAIN = agentFixture({
  id: "main",
  agent: "main",
  kind: "main",
  parent_id: null,
  task: null,
});

/** Every control the bridge offers, available. */
export function capabilities(
  unavailable: readonly string[] = [],
): AgentsListResult["capabilities"] {
  const names = [
    "agents.steer",
    "agents.followUp",
    "agents.turn",
    "agents.kill.live",
    "agents.kill.parked",
    "work.cancel",
  ];
  return Object.fromEntries(
    names.map((name): [string, BridgeCapability] => [
      name,
      {
        api: "public",
        available: !unavailable.includes(name),
        detail: unavailable.includes(name) ? `${name} isn't offered by this bridge` : "",
      },
    ]),
  );
}

export function listResult(
  agents: readonly SubagentInfo[],
  unavailable: readonly string[] = [],
): AgentsListResult {
  return {
    agents: [...agents],
    capabilities: capabilities(unavailable),
    definitions: [],
    discovery: { detail: "", pending: [], restored: [], status: "complete" },
  };
}

export function jobFixture(id: string, label = `job ${id}`): BackgroundJob {
  return { id, kind: "bash", label, started_ms: 1_760_000_000_000 };
}

/** One `agents.output` page: `spans` of [role, text, created_ms]. */
export function outputPage(
  agentId: string,
  spans: readonly (readonly [role: string, text: string, createdMs: number, id?: string])[],
  nextOffset: number | null = null,
): AgentOutput {
  let text = "";
  const out = spans.map(([role, body, created_ms, id], index) => {
    const start = text.length;
    text += body;
    return { id: id ?? `${agentId}-m${index}`, role, start, end: text.length, created_ms };
  });
  return { agent_id: agentId, spans: out, text, next_offset: nextOffset };
}
