import type { AssistantBlock, TimelineItem } from "@melonsmasher/noli-contracts";
import type { StreamDraft } from "@melonsmasher/noli-presentation/timeline";

/**
 * A synthetic conversation for the timeline stress screen (development and
 * preview builds only, never production): `count` items cycling through
 * prompts, tool-heavy turns with edits and diffs, Markdown answers with code,
 * and the occasional bash run or compaction. Each turn ends as a real one
 * does (a completed `turn_ended`), so a finished turn folds down to its
 * answer as in a thread. It is labelled as synthetic on
 * screen and never mixes with any machine's data.
 */
export function syntheticItems(count: number, start = Date.UTC(2026, 9, 18, 12)): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (let index = 0; index < count; index++) {
    const turn = Math.floor(index / 5);
    const at = start + index * 2000;
    const base = {
      binding_id: "stress",
      on_path: true,
      entry_id: `e${index}`,
      turn_id: `t${turn}`,
      created_ms: at,
    };
    switch (index % 5) {
      case 0:
        items.push({
          ...base,
          id: `p${index}`,
          body: {
            kind: "prompt",
            delivery: "prompt",
            state: "sent",
            text: `Turn ${turn}: refactor module ${turn % 17} and add tests.`,
          },
        });
        break;
      case 1: {
        const blocks: AssistantBlock[] = [
          { type: "thinking", text: `Planning turn ${turn}: read, edit, test.` },
          {
            type: "tool_call",
            call_id: `r${index}`,
            name: "read",
            intent: "Reading the module",
            arguments: { path: `src/module${turn % 17}.ts` },
            result: { is_error: false, text: "export const value = 1;\n".repeat(20) },
          },
          {
            type: "tool_call",
            call_id: `g${index}`,
            name: "grep",
            intent: "Finding callers",
            arguments: { pattern: "value", path: "src" },
            result: { is_error: false, text: "src/a.ts:1\nsrc/b.ts:4" },
          },
          {
            type: "tool_call",
            call_id: `ed${index}`,
            name: "edit",
            intent: "Editing the module",
            arguments: {
              perFileDiffPreview: [
                {
                  path: `src/module${turn % 17}.ts`,
                  diff: "@@ -1,3 +1,3 @@\n-export const value = 1;\n+export const value = 2;\n context line",
                },
              ],
            },
            result: { is_error: false, text: "Applied" },
          },
        ];
        items.push({
          ...base,
          id: `a${index}`,
          body: { kind: "assistant", aborted: false, blocks, model: "synthetic" },
        });
        break;
      }
      case 2:
        items.push(
          turn % 6 === 0
            ? {
                ...base,
                id: `b${index}`,
                body: {
                  kind: "bash",
                  command: "bun test",
                  exit_code: 0,
                  output: "12 pass\n0 fail",
                },
              }
            : { ...base, id: `x${index}`, body: { kind: "marker", text: `Checkpoint ${turn}` } },
        );
        break;
      case 3:
        items.push({
          ...base,
          id: `m${index}`,
          body: {
            kind: "assistant",
            aborted: false,
            model: "synthetic",
            blocks: [
              {
                type: "text",
                text: `### Turn ${turn}\n\nChanged **module ${turn % 17}**; \`value\` is now \`2\`.\n\n- callers updated\n- tests added\n\n\`\`\`ts\nexport const value = 2;\nexport function double(n: number) {\n  return n * value;\n}\n\`\`\``,
              },
            ],
          },
        });
        break;
      default:
        items.push({
          ...base,
          id: `end${index}`,
          body: { kind: "turn_ended", end: "completed", error: null, retryable: false },
        });
    }
  }
  return items;
}

/** A long answer streaming in: `length` characters of Markdown, as a draft. */
export function syntheticDraft(length: number, ended = false): StreamDraft {
  const paragraph =
    "Streaming a long answer with **bold**, `code` and [a link](https://example.com). The feed stays on its live end while it grows. ";
  let text = "";
  while (text.length < length)
    text += text.length % 1200 < paragraph.length ? `\n\n${paragraph}` : paragraph;
  return {
    messageId: "stress-draft",
    role: "assistant",
    blocks: [{ kind: "text", text: text.slice(0, length) }],
    ended,
  };
}
