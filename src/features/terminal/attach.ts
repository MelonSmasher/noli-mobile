import type { ContextReference } from "@melonsmasher/noli-presentation/composer";

/**
 * "Attach selected output to message" (desktop README): the selection
 * becomes a captured terminal context reference,
 * attributed to its terminal, machine and thread. The terminal adds it to the
 * thread's draft through the composer's insert (`useComposerInsert`, desktop
 * `insertContext`), and the composer shows it as a chip. Nothing is sent or run.
 */
export function terminalReference(options: {
  readonly text: string;
  readonly terminalId: string;
  readonly machineId: string;
  readonly machineLabel: string;
  readonly threadId: string;
  readonly now: number;
}): ContextReference {
  return {
    version: 1,
    kind: "terminal",
    label: "Terminal output",
    mode: "captured",
    capturedAt: options.now,
    source: {
      machineId: options.machineId,
      threadId: options.threadId,
      itemId: options.terminalId,
    },
    text: `Terminal: ${options.terminalId}\nMachine: ${options.machineLabel} (${options.machineId})\nThread: ${options.threadId}\n\n${options.text}`,
  };
}
