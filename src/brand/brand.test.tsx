import {
  EFFORT_FILL,
  EFFORT_RAINBOW_COLORS,
  effortRank,
  ICON_NAMES,
  ICONS,
  LOGO_BODY_PATH,
  LOGO_OLI_PATH,
  PROVIDER_MARKS,
  type SvgNode,
} from "@melonsmasher/noli-presentation/brand";
import { paletteFor } from "@melonsmasher/noli-presentation/themes";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { processColor } from "react-native";

import { BUNDLED_THEME, mobileColorsFor, ThemeProvider, variantFor } from "../ui/theme";
import { BrailleSpinner, OmpProgress, StreamingCursor } from "./Braille";
import { BrandClockProvider, MotionVisibility } from "./clock/BrandClock";
import { EffortBrain, effortFillRect, effortLabel } from "./EffortBrain";
import { Glow, TimelineSweep } from "./Glow";
import { NoliIcon, ProviderMark } from "./NoliIcon";
import { logoAccentFill, NoliMark, NoliWordmark } from "./NoliLogo";
import { colorMix, fade } from "./paint";
import { avatarHue, SubagentAvatar } from "./SubagentAvatar";
import { TASK_ABANDONED_MASK, TASK_BLOCKED_MASK, TaskGlyph } from "./TaskGlyph";
import { STATUS_KINDS, STATUS_TEXT, StatusGlyph } from "./StatusGlyph";
import { ThreadStatusGlyph, threadStatusLook } from "./ThreadStatusGlyph";

const DARK = mobileColorsFor(variantFor(BUNDLED_THEME, "dark"));
const LIGHT = mobileColorsFor(variantFor(BUNDLED_THEME, "light"));

function draw(element: ReactElement, { reducedMotion = false } = {}) {
  return render(
    <ThemeProvider appearance="dark">
      <BrandClockProvider reducedMotion={reducedMotion}>{element}</BrandClockProvider>
    </ThemeProvider>,
  );
}

/** Host SVG elements of a type, e.g. "RNSVGPath", in the rendered tree. */
function hosts(type: string) {
  return screen.container.queryAll((node) => node.type === type);
}

/** react-native-svg's processed form of a colour prop. */
function paint(color: string) {
  return { type: 0, payload: (processColor(color) as number) >>> 0 };
}

describe("πn mark and wordmark", () => {
  it("draws the package geometry: viewBoxes, the πn body and the oli letters", async () => {
    await draw(<NoliMark working={false} height={48} testID="mark" />);
    const mark = screen.getByTestId("mark");
    expect(mark.props.vbWidth).toBe(101.83);
    expect([mark.props.minX, mark.props.minY, mark.props.vbHeight]).toEqual([
      -11.75, 11.09, 101.83,
    ]);
    // The brand's body path, verbatim.
    expect(LOGO_BODY_PATH).toBe(
      "M34 36H55A21 21 0 0 1 76 57V72A4 4 0 0 0 80 76A6 6 0 0 1 80 88A16 16 0 0 1 64 72V57A9 9 0 0 0 55 48H40V82A6 6 0 0 1 28 82V42A6 6 0 0 1 34 36Z",
    );
    expect(hosts("RNSVGPath").map((p) => p.props.d)).toEqual([LOGO_BODY_PATH]);
    const dots = hosts("RNSVGCircle").map((c) => [c.props.cx, c.props.cy, c.props.r]);
    expect(dots).toEqual([
      [15.5, 42, 6.48],
      [-2.5, 42, 5.18],
    ]);

    await screen.unmount();
    await draw(<NoliWordmark working={false} height={32} testID="wordmark" />);
    const wordmark = screen.getByTestId("wordmark");
    expect([
      wordmark.props.minX,
      wordmark.props.minY,
      wordmark.props.vbWidth,
      wordmark.props.vbHeight,
    ]).toEqual([-10, 13, 226, 78]);
    expect(hosts("RNSVGPath").map((p) => p.props.d)).toEqual([LOGO_BODY_PATH + LOGO_OLI_PATH]);
    expect(hosts("RNSVGCircle").map((c) => [c.props.cx, c.props.cy, c.props.r])).toContainEqual([
      208, 22, 6.48,
    ]);
  });

  it("paints the accent in the body colour when accent-on-background contrast drops below 2:1", () => {
    // Evergruv dark and light accents are readable on their own screens.
    expect(logoAccentFill(DARK.logoBody, DARK.logoAccent, DARK.screen)).toBe(DARK.logoAccent);
    expect(logoAccentFill(LIGHT.logoBody, LIGHT.logoAccent, LIGHT.screen)).toBe(LIGHT.logoAccent);
    // Grey accents on white: #959595 is ~2.9:1, #bdbdbd ~1.9:1.
    expect(logoAccentFill("#111111", "#959595", "#ffffff")).toBe("#959595");
    expect(logoAccentFill("#111111", "#bdbdbd", "#ffffff")).toBe("#111111");
    // The guard is the 2:1 threshold itself: the same pair flips with the minimum.
    expect(logoAccentFill("#111111", "#959595", "#ffffff", 3)).toBe("#111111");
    // On a surface the accent's own colour, it always falls back.
    expect(logoAccentFill(DARK.logoBody, DARK.logoAccent, DARK.logoAccent)).toBe(DARK.logoBody);
  });

  it("keeps the working trail dots still under reduced motion", async () => {
    await draw(<NoliMark working height={24} />, { reducedMotion: true });
    for (const dot of hosts("RNSVGCircle")) expect(dot.props.opacity ?? 1).toBe(1);
  });
});

describe("braille motifs under reduced motion", () => {
  /** Lit dot centres in the rendered tree. */
  const litDots = () =>
    hosts("RNSVGCircle")
      .map((c) => `${c.props.cx},${c.props.cy}`)
      .sort();

  it("shows the spinner's first frame ⠋", async () => {
    await draw(<BrailleSpinner />, { reducedMotion: true });
    expect(litDots()).toEqual(["2.5,3", "2.5,7", "7.5,3"]);
  });

  it("shows OmpProgress's first frame while active and π while idle", async () => {
    await draw(<OmpProgress active />, { reducedMotion: true });
    expect(litDots()).toEqual(["2.5,3", "2.5,7", "7.5,3"]);
    await screen.unmount();
    await draw(<OmpProgress active={false} />, { reducedMotion: true });
    const pi = ICONS.pi.filter((node) => node.attrs.d).map((node) => node.attrs.d);
    expect(hosts("RNSVGPath").map((p) => p.props.d)).toEqual(pi);
  });

  it("shows the streaming cursor ⠇ steadily, at .85 once the draft ended", async () => {
    await draw(<StreamingCursor testID="cursor" />, { reducedMotion: true });
    expect(litDots()).toEqual(["2.5,11", "2.5,3", "2.5,7"]);
    expect(screen.getByTestId("cursor")).toHaveStyle({ opacity: 1 });
    await screen.unmount();
    await draw(<StreamingCursor ended testID="cursor" />);
    expect(screen.getByTestId("cursor")).toHaveStyle({ opacity: 0.85 });
  });
});

describe("TaskGlyph", () => {
  it("lights the documented dots per state at the documented opacity", async () => {
    const cases = [
      ["pending", 8, 0.4],
      ["completed", 8, 1],
      ["blocked", 4, 1],
      ["abandoned", 2, 0.55],
    ] as const;
    for (const [status, lit, opacity] of cases) {
      await draw(<TaskGlyph status={status} testID="task" />, { reducedMotion: true });
      expect(hosts("RNSVGCircle")).toHaveLength(lit);
      // The glyph is decorative unless labelled, so it is hidden from accessibility.
      expect(screen.getByTestId("task.cell", { includeHiddenElements: true })).toHaveStyle({
        opacity,
      });
      await screen.unmount();
    }
    // Blocked: dots 2, 3, 5, 6; abandoned: dots 2 and 5 (slot order 1,2,3,7,4,5,6,8).
    expect(TASK_BLOCKED_MASK).toBe(0b01100110);
    expect(TASK_ABANDONED_MASK).toBe(0b00100010);
  });

  it("stops the equalizer on its first frame ⣰ under reduced motion, with the glow halo", async () => {
    await draw(<TaskGlyph status="in_progress" />, { reducedMotion: true });
    const dots = hosts("RNSVGCircle");
    // Four halo circles under four dots.
    expect(dots).toHaveLength(8);
    expect(
      dots
        .filter((c) => c.props.r === 1.35)
        .map((c) => `${c.props.cx},${c.props.cy}`)
        .sort(),
    ).toEqual(["2.5,15", "7.5,11", "7.5,15", "7.5,7"]);
  });
});

describe("thinking-effort brain", () => {
  it("maps levels to ranks, fills and labels", () => {
    const ranks = {
      off: 0,
      minimal: 1,
      low: 2,
      medium: 3,
      high: 4,
      xhigh: 5,
      extra: 5,
      "extra-high": 5,
      max: 6,
      ultra: 6,
      UNKNOWN: 0,
    };
    for (const [level, rank] of Object.entries(ranks)) expect(effortRank(level)).toBe(rank);
    expect(EFFORT_FILL).toEqual([0, 0.15, 0.3, 0.55, 0.8, 1, 1]);
    expect(effortFillRect(3)).toEqual({ y: 15 - 14 * 0.55, height: 14 * 0.55 });
    expect(effortFillRect(0)).toEqual({ y: 15, height: 0 });
    expect(effortLabel("xhigh")).toBe("extra");
    expect(effortLabel("Extra-High")).toBe("extra");
    expect(effortLabel("High")).toBe("high");
  });

  it("draws rank 5 sparkles still and full size in the accent under reduced motion", async () => {
    await draw(<EffortBrain level="xhigh" compact />, { reducedMotion: true });
    const sparkles = ["first", "second", "third"].map((name) =>
      screen.getByTestId(`effort.sparkle.${name}`),
    );
    for (const sparkle of sparkles) {
      expect(sparkle.props.fill).toEqual(paint(DARK.accent));
      expect(sparkle.props.opacity ?? 1).toBe(1);
    }
  });

  it("fixes rank 6 sparkles at #ef81aa / #65d5c1 / #af99ff under reduced motion", async () => {
    await draw(<EffortBrain level="max" compact />, { reducedMotion: true });
    expect(
      ["first", "second", "third"].map(
        (name) => screen.getByTestId(`effort.sparkle.${name}`).props.fill,
      ),
    ).toEqual(["#ef81aa", "#65d5c1", "#af99ff"].map(paint));
    expect(EFFORT_RAINBOW_COLORS).toEqual(["#ef81aa", "#edb85e", "#65d5c1", "#af99ff"]);
    // The still gradient: stops 0/.35/.65/1 in the four colours at .7 over the brain's base.
    const [still] = hosts("RNSVGLinearGradient");
    expect(still!.props.gradient).toEqual(
      [0, 0.35, 0.65, 1].flatMap((offset, i) => [
        offset,
        // react-native-svg stores gradient colours as signed 32-bit ARGB.
        (processColor(colorMix(EFFORT_RAINBOW_COLORS[i]!, 0.7, DARK.codeBackground)) as number) | 0,
      ]),
    );
    expect(screen.getByTestId("effort.fill").props.fill).toEqual({
      type: 1,
      brushRef: still!.props.name,
    });
  });

  // Desktop ThinkingEffort fills the outline with var(--panel-raised); the
  // light groupedSection role is --panel, one step lighter.
  it.each(["light", "dark"] as const)(
    "fills the brain and bakes the rainbow over --panel-raised in %s",
    async (appearance) => {
      const panelRaised = paletteFor(variantFor(BUNDLED_THEME, appearance))["--panel-raised"]!;
      await render(
        <ThemeProvider appearance={appearance}>
          <BrandClockProvider reducedMotion>
            <EffortBrain level="max" compact />
          </BrandClockProvider>
        </ThemeProvider>,
      );
      expect(screen.getByTestId("effort.base").props.fill).toEqual(paint(panelRaised));
      const [still] = hosts("RNSVGLinearGradient");
      expect(still!.props.gradient[1]).toBe(
        (processColor(colorMix(EFFORT_RAINBOW_COLORS[0]!, 0.7, panelRaised)) as number) | 0,
      );
    },
  );
});

describe("icons and provider marks", () => {
  /** Every `d` in a node list, depth first. */
  const paths = (nodes: readonly SvgNode[]): string[] =>
    nodes.flatMap((n) => [...(n.attrs.d ? [n.attrs.d] : []), ...paths(n.children ?? [])]);

  it("has the 69-name icon set and draws each with the package's path data", async () => {
    expect(ICON_NAMES).toHaveLength(69);
    expect(ICON_NAMES).toEqual(
      expect.arrayContaining([
        "tasks",
        "wand",
        "pencil",
        "grip",
        "list-plus",
        "expand",
        "radio",
        "phone",
      ]),
    );
    for (const name of ICON_NAMES) {
      await draw(<NoliIcon name={name} color={DARK.text} />);
      expect(hosts("RNSVGPath").map((p) => p.props.d)).toEqual(paths(ICONS[name]));
      await screen.unmount();
    }
  });

  it("rejects unknown icon names at compile time", () => {
    // @ts-expect-error "finder" is an editor mark, not a Noli icon (R5).
    const element = <NoliIcon name="finder" color={DARK.text} />;
    expect(element).toBeTruthy();
  });

  it("paints provider marks in one colour and keeps Kimi's mask cut-out", async () => {
    expect(Object.keys(PROVIDER_MARKS).sort()).toEqual([
      "anthropic",
      "antigravity",
      "cursor",
      "devin",
      "gemini",
      "grok",
      "kimi",
      "meta",
      "openai",
      "opencode",
    ]);
    await draw(<ProviderMark name="anthropic" color={DARK.accent} />);
    // Anthropic's own #D97757 only shapes the alpha: it paints in the given colour.
    expect(hosts("RNSVGPath")[0]!.props.fill).toEqual(paint(DARK.accent));
    await screen.unmount();

    await draw(<ProviderMark name="kimi" color={DARK.accent} />);
    const [mask] = hosts("RNSVGMask");
    const [rect] = hosts("RNSVGRect").filter((r) => r.props.mask);
    expect(mask!.props.name).toMatch(/^n.+-kimi-cut$/);
    expect(rect!.props.mask).toBe(mask!.props.name);
  });
});

describe("sub-agent avatars", () => {
  it("derives the hue as desktop does", () => {
    // Values computed with desktop SubagentAvatar's hue() on the same names.
    expect(avatarHue("explore")).toBe(11);
    expect(avatarHue("reviewer")).toBe(197);
    expect(avatarHue("task")).toBe(165);
    expect(avatarHue("designer")).toBe(307);
    expect(avatarHue("general-purpose")).toBe(89);
    expect(avatarHue("Ωmega")).toBe(267);
  });

  it("is identity only: the initial, and no status drawing on it", async () => {
    await draw(<SubagentAvatar name=" Reviewer " id="r1" testID="avatar" />);
    expect(screen.getByText("R", { includeHiddenElements: true })).toBeOnTheScreen();
    // Decorative: the name beside the avatar is what screen readers say.
    expect(screen.queryByText("R")).toBeNull();
    expect(hosts("RNSVGSvgView")).toHaveLength(0);
  });
});

describe("status glyph decisions and glows", () => {
  const base = { unread: false, attention: false, settled: false } as const;

  it("follows desktop's precedence and tones", () => {
    expect(threadStatusLook({ ...base, activity: "running", offline: "mac" }).kind).toBe("offline");
    expect(threadStatusLook({ ...base, activity: "idle", activeAgentCount: 2 })).toMatchObject({
      kind: "agents",
      count: 2,
    });
    expect(threadStatusLook({ ...base, activity: "running" })).toMatchObject({
      kind: "progress",
      working: true,
      glow: false,
    });
    expect(threadStatusLook({ ...base, activity: "idle", unread: true })).toMatchObject({
      tone: "ok",
      glow: true,
    });
    expect(
      threadStatusLook({ ...base, activity: "idle", unread: true, settled: true }),
    ).toMatchObject({
      tone: "faint",
      glow: false,
    });
    expect(threadStatusLook({ ...base, activity: "failed", unread: true })).toMatchObject({
      tone: "bad",
    });
    expect(threadStatusLook({ ...base, activity: "needs_input" })).toMatchObject({ tone: "warn" });
    expect(threadStatusLook({ ...base, activity: "settling", attention: true })).toMatchObject({
      kind: "settling",
      attention: true,
    });
  });

  it("holds the glow at 5 px / 35 % and centres the sweep at .5 under reduced motion", async () => {
    await draw(
      <>
        <Glow color={DARK.warn} radius={8} testID="glow">
          <></>
        </Glow>
        <TimelineSweep testID="sweep">
          <></>
        </TimelineSweep>
      </>,
      { reducedMotion: true },
    );
    expect(screen.getByTestId("glow.halo")).toHaveStyle({
      boxShadow: [{ offsetX: 0, offsetY: 0, blurRadius: 5, color: fade(DARK.warn, 0.35) }],
    });
    await fireEvent(screen.getByTestId("sweep"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 48 } },
    });
    expect(screen.getByTestId("sweep.band")).toHaveStyle({ opacity: 0.5 });
  });

  it("rests the glow at 3 px / 25 % and parks the sweep off-row while paused", async () => {
    // No reduced motion, but the subtree is off screen: the static rest frame.
    await draw(
      <MotionVisibility visible={false}>
        <Glow color={DARK.ok} radius={8} testID="glow">
          <></>
        </Glow>
        <TimelineSweep testID="sweep">
          <></>
        </TimelineSweep>
      </MotionVisibility>,
    );
    expect(screen.getByTestId("glow.halo")).toHaveStyle({
      boxShadow: [
        expect.objectContaining({ blurRadius: 3, color: fade(DARK.ok, 0.25) }),
        expect.objectContaining({ blurRadius: 0 }),
      ],
    });
    await fireEvent(screen.getByTestId("sweep"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 48 } },
    });
    expect(screen.getByTestId("sweep.band")).toHaveStyle({ transform: [{ translateX: -300 }] });
  });
});

describe("accessibility", () => {
  // React Native views are not accessibility elements unless `accessible` is
  // set; a role and label alone leave VoiceOver/TalkBack skipping the glyph.
  it("exposes each labelled glyph as one labelled image", async () => {
    await draw(
      <>
        <NoliMark working height={20} />
        <EffortBrain level="max" compact />
        <TaskGlyph status="completed" label="Done" />
        <ThreadStatusGlyph
          activity="running"
          unread={false}
          attention={false}
          settled={false}
          testID="running"
        />
        <ThreadStatusGlyph
          activity="idle"
          unread={false}
          attention={false}
          settled
          activeAgentCount={3}
        />
        <ThreadStatusGlyph activity="idle" unread={false} attention={false} settled offline="mac" />
      </>,
    );
    for (const name of [
      "Noli, agents working",
      "Thinking effort: max",
      "Done",
      "Running",
      "3 active agents",
      "mac is offline",
    ]) {
      expect(screen.getAllByRole("image", { name })).toHaveLength(1);
    }
    // The agent count is part of the image's label, not a separate element.
    expect(screen.queryByRole("text", { name: "3" })).toBeNull();
  });

  it("keeps an unlabelled TaskGlyph out of the accessibility tree", async () => {
    await draw(<TaskGlyph status="completed" testID="task" />);
    expect(screen.queryAllByRole("image")).toEqual([]);
    expect(screen.getByTestId("task", { includeHiddenElements: true }).props.accessible).toBe(
      false,
    );
  });
});

describe("StatusGlyph", () => {
  it("draws a different shape for every kind, so none relies on colour", async () => {
    const shapes = new Set<string>();
    for (const kind of STATUS_KINDS) {
      await draw(<StatusGlyph kind={kind} />, { reducedMotion: true });
      shapes.add(
        JSON.stringify([
          hosts("RNSVGPath").map((p) => p.props.d),
          hosts("RNSVGCircle").map((c) => `${c.props.cx},${c.props.cy}`),
        ]),
      );
      await screen.unmount();
    }
    expect(shapes.size).toBe(STATUS_KINDS.length);
  });

  it("paints running and stopped muted, waiting and unknown amber, done green, failed red", async () => {
    const tone = [
      ["waiting", DARK.warn],
      ["done", DARK.ok],
      ["failed", DARK.bad],
      ["stopped", DARK.muted],
      ["unknown", DARK.warn],
    ] as const;
    for (const [kind, color] of tone) {
      await draw(<StatusGlyph kind={kind} />);
      expect(hosts("RNSVGSvgView")[0]!.props.stroke).toBe(color);
      await screen.unmount();
    }
    await draw(<StatusGlyph kind="running" />, { reducedMotion: true });
    expect(hosts("RNSVGGroup").map((group) => group.props.fill)).toContainEqual(paint(DARK.muted));
  });

  it("runs the braille spinner and holds its first frame under reduced motion", async () => {
    await draw(<StatusGlyph kind="running" />, { reducedMotion: true });
    expect(
      hosts("RNSVGCircle")
        .map((c) => `${c.props.cx},${c.props.cy}`)
        .sort(),
    ).toEqual(["2.5,3", "2.5,7", "7.5,3"]);
  });

  it("draws every kind, the spinner too, at the size asked for: below, at and above 16", async () => {
    for (const size of [12, 16, 24]) {
      for (const kind of STATUS_KINDS) {
        await draw(<StatusGlyph kind={kind} size={size} testID="glyph" />, { reducedMotion: true });
        expect(screen.getByTestId("glyph")).toHaveStyle({ width: size, height: size });
        const svg = hosts("RNSVGSvgView")[0]!;
        const [width, height] = [Number(svg.props.bbWidth), Number(svg.props.bbHeight)];
        // Icons fill the box; the braille cell is one em tall and narrower than it is high.
        expect(height).toBe(size);
        expect(width).toBeLessThanOrEqual(size);
        await screen.unmount();
      }
    }
  });

  it("is one labelled image: the kind's label, or the row's own sentence", async () => {
    await draw(
      <>
        {STATUS_KINDS.map((kind) => (
          <StatusGlyph key={kind} kind={kind} />
        ))}
        <StatusGlyph kind="running" label="Merging MR !15" />
      </>,
    );
    for (const kind of STATUS_KINDS)
      expect(screen.getAllByRole("image", { name: STATUS_TEXT[kind] })).toHaveLength(1);
    expect(screen.getAllByRole("image", { name: "Merging MR !15" })).toHaveLength(1);
  });
});

describe("StatusGlyph as an action", () => {
  it("is one labelled button when the row gives it an action", async () => {
    const onPress = jest.fn();
    await draw(
      <StatusGlyph
        kind="waiting"
        label="Merge MR !15. Review it in the message dock"
        onPress={onPress}
      />,
    );
    expect(screen.queryByRole("image")).toBeNull();
    await fireEvent.press(
      screen.getByRole("button", { name: "Merge MR !15. Review it in the message dock" }),
    );
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
