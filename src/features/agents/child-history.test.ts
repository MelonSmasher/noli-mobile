import { agentFixture, MAIN, outputPage } from "./__fixtures__/agents";
import {
  childContext,
  childItems,
  hasEarlierPages,
  readPages,
  submissionFor,
} from "./child-history";

describe("readPages", () => {
  it("reads newest first back to the requested count and returns them oldest first", async () => {
    const offsets: (number | null)[] = [];
    const pages = await readPages(
      "c1",
      2,
      async (offset) => {
        offsets.push(offset);
        return outputPage(
          "c1",
          [["assistant", `page ${offset ?? "latest"}`, 1]],
          offset === null ? 400 : 200,
        );
      },
      () => true,
    );
    expect(offsets).toEqual([null, 400]);
    expect(pages?.map((page) => page.text)).toEqual(["page 400", "page latest"]);
    expect(hasEarlierPages(pages!)).toBe(true);
  });

  it("stops at the beginning, and on offsets that stop moving or a foreign page", async () => {
    const first = await readPages(
      "c1",
      5,
      async () => outputPage("c1", [], null),
      () => true,
    );
    expect(first).toHaveLength(1);
    expect(hasEarlierPages(first!)).toBe(false);
    await expect(
      readPages(
        "c1",
        5,
        async () => outputPage("c1", [], 7),
        () => true,
      ),
    ).rejects.toThrow(/stopped advancing/);
    await expect(
      readPages(
        "c1",
        1,
        async () => outputPage("other", [], null),
        () => true,
      ),
    ).rejects.toThrow(/structured child output/);
  });

  it("returns null once the reader is no longer current", async () => {
    let current = true;
    const pages = await readPages(
      "c1",
      3,
      async () => {
        current = false;
        return outputPage("c1", [], 10);
      },
      () => current,
    );
    expect(pages).toBeNull();
  });
});

describe("childItems", () => {
  const child = agentFixture({ id: "c1", agent: "reviewer", task: "Review the diff" });
  const all = [MAIN, child];

  it("opens with the Brief, lifts the final prose into a Report, and drops the brief echo", () => {
    const pages = [
      outputPage("c1", [
        ["user", "Review the diff", 10],
        ["assistant", "Looking now.", 11],
        ["assistant", "All good: no issues found.", 12],
      ]),
    ];
    const context = childContext(child, all, []);
    const items = childItems(
      pages,
      { ...child, status: "completed", state: "idle" },
      context,
      [],
      null,
    );
    expect(items[0]).toMatchObject({ presentation: "brief" });
    expect(items.at(-1)).toMatchObject({ presentation: "report" });
    expect(
      items.filter(
        (item) => item.body.kind === "user_message" && item.body.text === "Review the diff",
      ),
    ).toHaveLength(0);
  });

  it("attributes the phone's send to You once the bridge records it, and shows it queued before", () => {
    const before = [outputPage("c1", [["assistant", "Working.", 10, "a1"]])];
    const sent = submissionFor("s1", "check tests too", "steer", before, 20);
    const context = childContext(child, all, [sent]);
    const queued = childItems(before, child, context, [sent], null);
    expect(queued.at(-1)).toMatchObject({
      body: { kind: "user_message", text: "check tests too" },
      annotation: { label: "You → reviewer · Steer", receipt: "queued" },
    });

    const after = [
      outputPage("c1", [
        ["assistant", "Working.", 10, "a1"],
        ["user", "check tests too", 21, "u1"],
      ]),
    ];
    const recorded = childItems(after, child, childContext(child, all, [sent]), [sent], null);
    const mine = recorded.filter(
      (item) => item.body.kind === "user_message" && item.body.text === "check tests too",
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      annotation: { label: "You → reviewer", receipt: "delivered" },
    });
  });

  it("never claims a user span recorded before the send", () => {
    const pages = [outputPage("c1", [["user", "same text", 5, "u0"]])];
    const sent = submissionFor("s1", "same text", "follow_up", pages, 20);
    const items = childItems(pages, child, childContext(child, all, [sent]), [sent], null);
    const labels = items
      .filter((item) => item.body.kind === "user_message")
      .map((item) => item.annotation?.label);
    expect(labels).toEqual([
      "Task or user message · origin unavailable",
      "You → reviewer · Follow-up",
    ]);
  });
});
