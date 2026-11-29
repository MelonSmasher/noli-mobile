import type { TimelineItem } from "@melonsmasher/noli-contracts";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { StyleSheet } from "react-native";

import { Providers } from "../__fixtures__/render";
import { assistant, item } from "../__fixtures__/timeline";
import { ProviderErrorCard } from "./ProviderErrorCard";
import { TimelineItemView } from "./TimelineItemView";
import { TurnFiles } from "./TurnFiles";

// Rows show local wall-clock times; format them in UTC and en-US here.
const toLocaleTimeString = jest
  .spyOn(Date.prototype, "toLocaleTimeString")
  .mockImplementation(function (this: Date, _locales, options) {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(this);
  });
afterAll(() => toLocaleTimeString.mockRestore());

async function draw(element: ReactElement) {
  await render(<Providers appearance="light">{element}</Providers>);
}

/** Whether `node` sits anywhere under `ancestor`. */
function inside(node: { parent: unknown }, ancestor: unknown): boolean {
  for (let at = node.parent as { parent: unknown } | null; at; at = at.parent as typeof at)
    if (at === ancestor) return true;
  return false;
}

describe("the user's messages (T3 mobile bubble)", () => {
  const prompt = item("p1", { kind: "prompt", delivery: "prompt", state: "sent", text: "Do it." });
  const native = item("u1", { kind: "user_message", text: "Injected." } as TimelineItem["body"]);

  it("draws prompts and native messages in one 20 px bubble, padded 10/14", async () => {
    await draw(
      <>
        <TimelineItemView item={prompt} />
        <TimelineItemView item={native} />
      </>,
    );
    const styles = [screen.getByTestId("prompt.p1"), screen.getByTestId("message.u1")].map(
      (bubble) => StyleSheet.flatten(bubble.props.style),
    );
    for (const style of styles)
      expect(style).toMatchObject({ borderRadius: 20, paddingVertical: 10, paddingHorizontal: 14 });
    expect(styles[0]!.backgroundColor).toBe(styles[1]!.backgroundColor);
    expect(styles[1]!.borderStyle).toBeUndefined();
  });

  it("keeps the time, Copy and Branch outside and below the bubble", async () => {
    await render(
      <Providers
        appearance="light"
        environment={{
          machineId: "machine",
          threadId: "thread-1",
          live: null,
          agents: [],
          readOnly: false,
          openBranch: () => undefined,
        }}
      >
        <TimelineItemView item={prompt} />
      </Providers>,
    );
    const bubble = screen.getByTestId("prompt.p1");
    const meta = screen.getByTestId("prompt.p1.meta");
    expect(inside(meta, bubble)).toBe(false);
    expect(within(meta).getByText("2:00 PM")).toBeOnTheScreen();
    expect(within(meta).getByLabelText("Copy full message")).toBeOnTheScreen();
    expect(within(meta).getByLabelText("Branch thread from here")).toBeOnTheScreen();
    expect(within(bubble).queryByLabelText("Copy full message")).toBeNull();
  });

  it("marks a follow-up above the bubble", async () => {
    await draw(
      <TimelineItemView
        item={item("p2", { kind: "prompt", delivery: "follow_up", state: "sent", text: "Next." })}
      />,
    );
    const marker = screen.getByLabelText("Queued as a follow-up");
    expect(marker).toHaveTextContent("Follow-up");
    expect(inside(marker, screen.getByTestId("prompt.p2"))).toBe(false);
  });
});

describe("assistant answers", () => {
  const answer = item("a1", assistant([{ type: "text", text: "All done." }]));

  it("gives a turn's final answer Copy and its time, and other prose none", async () => {
    await draw(<TimelineItemView item={answer} terminal />);
    const meta = screen.getByTestId("answer.a1.meta");
    expect(within(meta).getByLabelText("Copy reply")).toBeOnTheScreen();
    expect(within(meta).getByText(/\d:\d\d [AP]M/)).toBeOnTheScreen();
    await screen.rerender(
      <Providers appearance="light">
        <TimelineItemView item={answer} />
      </Providers>,
    );
    expect(screen.queryByTestId("answer.a1.meta")).toBeNull();
    expect(screen.queryByLabelText("Show message details")).toBeNull();
  });

  it("gives an image-only final answer its time but no Copy", async () => {
    await draw(
      <TimelineItemView
        item={item("a2", assistant([{ type: "image", data: "AAAA", mime_type: "image/png" }]))}
        terminal
      />,
    );
    const meta = screen.getByTestId("answer.a2.meta");
    expect(within(meta).getByText(/\d:\d\d [AP]M/)).toBeOnTheScreen();
    expect(within(meta).queryByLabelText("Copy reply")).toBeNull();
  });
});

describe("dividers", () => {
  it("words a compaction in sentence case and opens its summary from the divider", async () => {
    await draw(
      <TimelineItemView
        item={item("k1", {
          kind: "compaction",
          summary: "Planned the feed.",
          tokens_before: 182_000,
        })}
      />,
    );
    expect(screen.getByText("Context compacted from 182k tokens")).toBeOnTheScreen();
    expect(screen.queryByText(/COMPACTED/)).toBeNull();
    expect(screen.queryByText("Planned the feed.")).toBeNull();
    await fireEvent.press(screen.getByTestId("compaction.k1"));
    expect(screen.getByText("Planned the feed.")).toBeOnTheScreen();
  });

  it.each([
    ["Interrupted by user", "Run interrupted"],
    ["Provider stream reset\nat frame 3", "Run interrupted · Provider stream reset"],
  ])("draws an interrupted run as one danger divider (%s)", async (error, label) => {
    await draw(
      <TimelineItemView
        item={item("e1", { kind: "turn_ended", end: "interrupted", retryable: false, error })}
      />,
    );
    expect(screen.getByTestId("interrupted.e1")).toHaveTextContent(label);
    expect(screen.queryByText("You stopped the agent")).toBeNull();
  });
});

describe("errors lead with their message", () => {
  it("puts the message, not the word Error, in the headline", async () => {
    await draw(<ProviderErrorCard id="x" error={"overloaded_error: Overloaded\n  at retry()"} />);
    expect(screen.getByText("overloaded_error: Overloaded")).toBeOnTheScreen();
    expect(screen.queryByText("Error")).toBeNull();
    expect(screen.queryByText("Original diagnostic")).toBeNull();
  });

  it("says a rate limit in its own words, with what to do next beneath", async () => {
    await draw(
      <ProviderErrorCard id="y" error="429 rate_limit_error retry-after-ms=30000" retryable />,
    );
    expect(screen.getByText("The provider's rate limit was reached.")).toBeOnTheScreen();
    expect(screen.getByText("Provider retry delay: 30s.")).toBeOnTheScreen();
    expect(screen.getByText("You can send again to retry.")).toBeOnTheScreen();
  });
});

describe("changed files", () => {
  it("heads the card with the count and the turn's totals", async () => {
    await draw(
      <TurnFiles
        id="a1"
        files={{
          limited: false,
          files: [
            { path: "src/a.ts", additions: 2, removals: 1, diff: "-a\n+b\n+c" },
            { path: "src/b.ts", additions: 1, removals: 1, diff: "-d\n+e" },
          ],
        }}
      />,
    );
    expect(screen.getByRole("header")).toHaveAccessibleName(
      "2 changed files, 3 added, 2 removed. Recorded from this turn's edits",
    );
    expect(screen.getByText("2 changed files")).toBeOnTheScreen();
    expect(screen.getByText("+3", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByText("−2", { includeHiddenElements: true })).toBeTruthy();
  });
});
