// Rows show local wall-clock times; baselines format them in UTC and en-US on
// every host (Jest's process.env does not reach the host's ICU time zone).
import type { SubagentInfo } from "@melonsmasher/noli-contracts";
import { turnFiles, workLog } from "@melonsmasher/noli-presentation/timeline";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import type { JsonElement } from "test-renderer";

import { contrastFailures, DEVICE, setDevice, stable } from "../../../__render__/render-checks";
import { BUNDLED_THEME, mobileColorsFor, variantFor } from "../../../ui/theme";
import { ENVIRONMENT, Providers } from "../__fixtures__/render";
import { AGENTS, draft, fixtureInput, RUNNING_EDIT, T0 } from "../__fixtures__/timeline";
import { ConversationProjector, feedEntries, type FeedEntry } from "../feed/projector";
import { FeedRow } from "./FeedRow";
import { ProviderErrorCard } from "./ProviderErrorCard";
import { SubagentGroupCard } from "./SubagentCards";
import { TurnFiles } from "./TurnFiles";

const toLocaleTimeString = jest
  .spyOn(Date.prototype, "toLocaleTimeString")
  .mockImplementation(function (this: Date, _locales, options) {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(this);
  });
afterAll(() => toLocaleTimeString.mockRestore());

process.env.TZ = "UTC";

/**
 * Render ("screenshot") baselines for every row the fixture conversation
 * produces, closed and with its first disclosure open, in Evergruv light and
 * dark on each platform's reference phone. Every visible text must reach
 * 4.5:1 on what it sits on.
 */
function entries() {
  const projector = new ConversationProjector();
  const input = fixtureInput({
    runningTools: [RUNNING_EDIT],
    drafts: [draft("Streaming **now** with `code`")],
  });
  projector.advance(input, Number.POSITIVE_INFINITY);
  const turns = projector.turns;
  const rows = projector.rows(input);
  const all = feedEntries(rows, turns, new Set([...turns.folds.keys()]));
  // One closed fold header as well, as the feed shows finished turns.
  const closed = feedEntries(rows, turns, new Set()).find((entry) => entry.kind === "fold");
  // The active turn's live entries (spec 3.6): the Working-for header, the
  // fixture's last work log as the live row under a thought, and Thinking.
  const log = rows.findLast((row) => row.kind === "worklog");
  const live: FeedEntry[] = [
    { kind: "working", id: "live:working", startedMs: T0, compacting: false },
    { kind: "thinking", id: "live:thinking", thought: "Reading the login test." },
  ];
  if (log)
    live.push({
      kind: "row",
      id: log.id,
      row: log,
      live: {
        liveItemId: workLog(log)[0]!.id,
        label: "Running bun",
        thought: "Reading the login test.",
        fallback: null,
      },
    });
  return {
    entries: closed ? [closed, ...all.filter((entry) => entry.kind === "row")] : all,
    live,
    files: turns.files,
    // Each finished turn's final answer carries its meta row, as in the feed.
    terminal: turns.terminal,
    // Every recorded edit in the fixture, for the changed-files card.
    edits: turnFiles(rows.flatMap((row) => (row.kind === "worklog" ? row.parts.flat() : []))),
  };
}

const { entries: ENTRIES, live: LIVE, files: FILES, terminal: TERMINAL, edits: EDITS } = entries();

const APPEARANCES: Appearance[] = ["light", "dark"];
const screenColour = (appearance: Appearance) =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
const MEMBERS: SubagentInfo[] = [
  AGENTS[1]!,
  { ...AGENTS[1]!, id: "agent-reviewer", agent: "reviewer", task: "Review the rows" },
];
/**
 * The brand avatar's initial is tinted by name hash and is
 * not contrast-checked here; the name it stands for is always shown beside it.
 */
const INITIALS = new Set(
  [...AGENTS, ...MEMBERS].map((agent) => agent.agent.trim().charAt(0).toUpperCase()),
);
const failures = (tree: JsonElement | JsonElement[] | null, appearance: Appearance) =>
  contrastFailures(tree, screenColour(appearance)).filter((failure) => !INITIALS.has(failure.text));
beforeEach(() => setDevice());

describe.each(APPEARANCES)(`timeline rows on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(ENTRIES.map((entry) => [entry.id, entry] as const))("%s", async (_, entry) => {
    await render(
      <Providers appearance={appearance}>
        <FeedRow
          entry={entry}
          files={FILES.get(entry.id)}
          terminal={TERMINAL.has(entry.id)}
          onToggleFold={() => undefined}
          onOpenFiles={() => undefined}
        />
      </Providers>,
    );
    const closed = screen.toJSON();
    expect(failures(closed, appearance)).toEqual([]);
    expect(Array.isArray(closed) || !closed ? closed : stable(closed)).toMatchSnapshot("closed");
    const disclosure = screen
      .queryAllByRole("button")
      .find((button) => button.props.accessibilityState?.expanded === false);
    if (!disclosure) return;
    await fireEvent.press(disclosure);
    const open = screen.toJSON();
    expect(failures(open, appearance)).toEqual([]);
    expect(Array.isArray(open) || !open ? open : stable(open)).toMatchSnapshot("open");
  });
});

describe.each(APPEARANCES)(`live rows on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  // The Working-for header counts from its turn's start: 1m 3s in.
  let now: jest.SpyInstance;
  beforeEach(() => {
    now = jest.spyOn(Date, "now").mockReturnValue(T0 + 63_000);
  });
  afterEach(() => now.mockRestore());
  it.each(LIVE.map((entry) => [entry.kind, entry] as const))("%s", async (_, entry) => {
    await render(
      <Providers appearance={appearance}>
        <FeedRow entry={entry} onToggleFold={() => undefined} />
      </Providers>,
    );
    const view = screen.toJSON();
    expect(failures(view, appearance)).toEqual([]);
    expect(Array.isArray(view) || !view ? view : stable(view)).toMatchSnapshot();
  });
});

/**
 * Cards the fixture's rows don't reach on this presentation release: the
 * changed-files card with its totals, a settled (dimmed) sub-agent group with
 * its stacked avatars, and an error whose message is its headline.
 */
const CARDS: readonly (readonly [string, ReactElement])[] = [
  ["changed files", <TurnFiles key="files" id="a2" files={EDITS} />],
  ["settled sub-agent group", <SubagentGroupCard key="group" id="g1" agents={MEMBERS} />],
  [
    "rate limit",
    <ProviderErrorCard
      key="error"
      id="x"
      error="429 rate_limit_error retry-after-ms=30000"
      retryable
    />,
  ],
];

describe.each(APPEARANCES)(`timeline cards on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(CARDS)("%s", async (_, card) => {
    await render(
      <Providers appearance={appearance} environment={{ ...ENVIRONMENT, agents: MEMBERS }}>
        {card}
      </Providers>,
    );
    const view = screen.toJSON();
    expect(failures(view, appearance)).toEqual([]);
    expect(Array.isArray(view) || !view ? view : stable(view)).toMatchSnapshot();
  });
});
