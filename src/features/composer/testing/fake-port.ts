import type {
  LiveState,
  MessageQueue,
  ThreadSummary,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";

import type {
  ComposerAttachment,
  ComposerDraft,
  ComposerPort,
  MutationOutcome,
  PickedFile,
  SendInput,
} from "../port";
import { JobCancelStore } from "../../agents/useJobCancels";

/*
 * Test double of the composer port: records every send, mutation and call,
 * and answers them from scripted outcomes. Fixture data only — production
 * binds the port to `src/data` (useComposerPort).
 */

export const THREAD_ID = "t1";
export const MACHINE_ID = "m1";

export function threadFixture(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: THREAD_ID,
    title: "Port the composer",
    activity: "idle",
    binding_id: "b1",
    changes: [],
    created_ms: 1_700_000_000_000,
    last_activity_ms: 1_700_000_000_000,
    needs_attention: false,
    revision: 10,
    settings: { approval: "agent_default", model: null, thinking: null, profile: "default" },
    settlement: { settled: false } as ThreadSummary["settlement"],
    state: "active",
    unread: false,
    workspace: { path: "/work/noli" } as ThreadSummary["workspace"],
    ...overrides,
  };
}

export function liveFixture(overrides: Partial<LiveState> = {}): LiveState {
  return {
    process: "live",
    capabilities: [
      "steer",
      "follow_up",
      "interrupt",
      "answer_input",
      "model_switch",
      "thinking_levels",
    ],
    running_tools: [],
    subagents: [],
    session: null,
    ...overrides,
  } as unknown as LiveState;
}

export function queueFixture(overrides: Partial<MessageQueue> = {}): MessageQueue {
  return { revision: 4, items: [], held: null, ...overrides };
}

export interface FakePort extends ComposerPort {
  readonly sends: SendInput[];
  readonly mutations: UiCommand[];
  readonly calls: { machineId: string; command: UiCommand }[];
  readonly texts: string[];
  readonly added: PickedFile[];
  readonly removed: number[];
  readonly restored: number[];
  readonly discarded: number[];
  /** Next outcomes of send / mutate, consumed in order; default succeeded. */
  readonly sendOutcomes: MutationOutcome[];
  readonly mutateOutcomes: MutationOutcome[];
  /** Answers `call` by command name. */
  callResults: Partial<Record<UiCommand["command"], UiCommandResult | Error>>;
  reconnects: number;
}

const ok = (command: string): MutationOutcome => ({
  state: "succeeded",
  result: { command, result: null } as unknown as UiCommandResult,
});

export function fakePort(overrides: Partial<ComposerPort> = {}): FakePort {
  const attachments = new Map<number, ComposerAttachment>(overrides.attachments ?? []);
  const bytes = new Map<number, Uint8Array>();
  let nextId = 100;
  // What the data layer's draft handle holds now; setText updates it synchronously.
  let current: ComposerDraft | null =
    overrides.draft === undefined ? { text: "", attachments: [], recoveries: [] } : overrides.draft;
  const port: FakePort = {
    machineId: MACHINE_ID,
    machineLabel: "workstation",
    online: true,
    threadId: THREAD_ID,
    childId: null,
    thread: threadFixture(),
    live: liveFixture(),
    sessionLive: true,
    jobCancels: new JobCancelStore(THREAD_ID, "b1"),
    queued: queueFixture(),
    items: [],
    serverInfo: null,
    features: [],
    connectionGeneration: 1,
    policy: null,
    commandsRevision: 0,
    draft: { text: "", attachments: [], recoveries: [] } satisfies ComposerDraft,
    sends: [],
    mutations: [],
    calls: [],
    texts: [],
    added: [],
    removed: [],
    restored: [],
    discarded: [],
    sendOutcomes: [],
    mutateOutcomes: [],
    callResults: {},
    reconnects: 0,
    ThreadSources: () => null,
    setText(text) {
      port.texts.push(text);
      if (current) current = { ...current, text };
    },
    peekDraft: () => current,
    async addAttachment(file) {
      const record = {
        id: nextId++,
        name: file.name,
        mimeType: file.mimeType,
        bytes: file.bytes.byteLength,
      };
      port.added.push(file);
      attachments.set(record.id, record);
      bytes.set(record.id, file.bytes);
      return record;
    },
    removeAttachment(id) {
      port.removed.push(id);
      attachments.delete(id);
    },
    async readAttachment(id) {
      return bytes.get(id) ?? null;
    },
    async restoreRecovery(id) {
      port.restored.push(id);
    },
    async discardRecovery(id) {
      port.discarded.push(id);
    },
    async send(input) {
      port.sends.push(input);
      return (
        port.sendOutcomes.shift() ?? ok(input.delivery === "queue" ? "queued.add" : "turns.send")
      );
    },
    async mutate(command) {
      port.mutations.push(command);
      return port.mutateOutcomes.shift() ?? ok(command.command);
    },
    async call(machineId, command) {
      port.calls.push({ machineId, command });
      const answer = port.callResults[command.command];
      if (answer instanceof Error) throw answer;
      if (!answer) throw new Error(`No scripted result for ${command.command}`);
      return answer;
    },
    reconnect() {
      port.reconnects++;
    },
    // Overrides win over the recording defaults (a scripted `send`, say).
    ...overrides,
    attachments,
  };
  return port;
}
