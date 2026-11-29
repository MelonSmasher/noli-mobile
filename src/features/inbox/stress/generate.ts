import type { Project, ThreadActivity, ThreadSummary } from "@melonsmasher/noli-contracts";

import type { MachineInbox } from "../model/inbox";

const ACTIVITIES: readonly ThreadActivity[] = [
  "idle",
  "idle",
  "idle",
  "running",
  "needs_input",
  "waiting",
  "settling",
  "failed",
];
const WORDS = ["pairing", "inbox", "terminal", "timeline", "composer", "mesh", "radio", "vault"];

/**
 * A large inbox for the development stress route (the perf check):
 * `count` threads spread over `machines` machines and eight projects, with
 * every status, chips, snoozed and settled rows, and reviews. Deterministic,
 * so frame-time runs compare like with like. Never used outside the
 * development-only route and tests.
 */
export function stressInbox(count: number, machines: number, now: number): MachineInbox[] {
  const projects: Project[] = WORDS.map((word, index) => ({
    id: `p${index}`,
    name: `noli-${word}`,
    is_git: true,
    path: `/src/noli-${word}`,
    revision: 1,
  }));
  return Array.from({ length: machines }, (_, m) => {
    const threads: ThreadSummary[] = [];
    for (let i = m; i < count; i += machines) {
      const activity = ACTIVITIES[i % ACTIVITIES.length]!;
      threads.push({
        id: `t${i}`,
        title: `${WORDS[i % WORDS.length]} change ${i}: tidy the ${WORDS[(i * 3) % WORDS.length]} edge cases`,
        activity,
        changes:
          i % 5 === 0
            ? [
                {
                  base_branch: "main",
                  draft: false,
                  forge: i % 10 === 0 ? "gitlab" : "github",
                  head_branch: `noli/t${i}`,
                  host: "git.example",
                  link: "branch",
                  number: 100 + i,
                  repository: "team/noli",
                  state: "open",
                  synced_ms: now,
                  title: `t${i}`,
                  url: `https://git.example/team/noli/${100 + i}`,
                  checks: i % 15 === 0 ? "failing" : "passing",
                },
              ]
            : [],
        created_ms: now - (i + 1) * 3_600_000,
        last_activity_ms: now - i * 97_000,
        needs_attention: i % 23 === 0,
        project_id: `p${i % projects.length}`,
        revision: 1_000 + i,
        settings: { approval: "agent_default" },
        settlement: {
          auto_settle_disabled: false,
          kept_active: false,
          settled: i % 4 === 3,
        },
        snoozed_until_ms: i % 17 === 0 ? now + (i + 1) * 60_000 : null,
        state: "active",
        unread: i % 3 === 0,
        active_agent_count: activity === "running" ? (i % 4) + 1 : 0,
        waiting_agent_count: activity === "needs_input" ? 1 : 0,
        workspace: {
          kind: "worktree",
          path: `/work/t${i}`,
          branch: `noli/${WORDS[i % WORDS.length]}-${i}`,
        },
      });
    }
    return {
      machineId: `stress-${m}`,
      serverId: `stress-server-${m}`,
      label: ["Workstation", "Laptop", "Build box"][m % 3]!,
      online: true,
      connecting: null,
      source: "live" as const,
      savedMs: null,
      projects,
      threads,
      draftThreadIds: new Set(threads.filter((_, k) => k % 11 === 0).map((thread) => thread.id)),
    };
  });
}
