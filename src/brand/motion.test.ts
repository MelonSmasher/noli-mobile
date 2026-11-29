import {
  BRAILLE_DOTS,
  EFFORT_RAINBOW_COLORS,
  EFFORT_RAINBOW_CYCLE,
  EFFORT_RAINBOW_STOPS,
  SPINNER_FRAMES,
  TASK_GLYPH_FRAMES,
} from "@melonsmasher/noli-presentation/brand";
import { CYCLE_MS, MOTION_MS } from "@melonsmasher/noli-presentation/motion";
import { Easing } from "react-native-reanimated";

import { requireColor } from "../ui/theme/color";
import { rainbowLayerOpacity } from "./EffortBrain";
import {
  clockFrame,
  CURSOR_MASK,
  easeInOut,
  glowStrength,
  LOCKED_FRAME_MS,
  rainbowColor,
  SPINNER_MASKS,
  sweepPosition,
  TASK_GLYPH_MASKS,
  trailOpacity,
  twinkle,
} from "./motion";

/** The (cx, cy) centres a slot mask lights, sorted for comparison. */
function centres(mask: number): string[] {
  return BRAILLE_DOTS.filter((_, slot) => mask & (1 << slot))
    .map(({ cx, cy }) => `${cx},${cy}`)
    .sort();
}

describe("braille frame tables", () => {
  it("draws each spinner frame from its codepoint: bits 0–2 left column, 3–5 right, top to bottom", () => {
    expect(SPINNER_FRAMES).toEqual(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]);
    SPINNER_FRAMES.forEach((frame, i) => {
      const bits = frame.codePointAt(0)! - 0x2800;
      const expected: string[] = [];
      for (let bit = 0; bit < 6; bit++) {
        if (bits & (1 << bit)) expected.push(`${bit < 3 ? 2.5 : 7.5},${[3, 7, 11][bit % 3]}`);
      }
      expect(centres(SPINNER_MASKS[i]!)).toEqual(expected.sort());
    });
  });

  it("draws the TaskGlyph equalizer as the desktop dot lists", () => {
    const table = [
      [3, 5, 6, 7],
      [2, 3, 4, 5, 6, 7],
      [1, 2, 3, 5, 6, 7],
      [0, 1, 2, 3, 6, 7],
      [1, 2, 3, 7],
      [2, 3, 6, 7],
    ];
    expect(TASK_GLYPH_FRAMES).toEqual(["⣰", "⣼", "⣶", "⣧", "⣆", "⣤"]);
    table.forEach((dots, i) => {
      const expected = dots.map((d) => `${d < 4 ? 2.5 : 7.5},${3 + (d % 4) * 4}`).sort();
      expect(centres(TASK_GLYPH_MASKS[i]!)).toEqual(expected);
    });
  });

  it("draws the streaming cursor as ⠇: the left column's top three dots", () => {
    expect(centres(CURSOR_MASK)).toEqual(["2.5,11", "2.5,3", "2.5,7"]);
  });
});

describe("shared clock frames", () => {
  it("steps the spinner every 80 ms, OmpProgress every 100 ms and TaskGlyph every 120 ms", () => {
    expect(clockFrame(79).spinner).toBe(0);
    expect(clockFrame(80).spinner).toBe(1);
    expect(clockFrame(799).spinner).toBe(9);
    expect(clockFrame(800).spinner).toBe(0);
    expect(clockFrame(99).omp).toBe(0);
    expect(clockFrame(100).omp).toBe(1);
    expect(clockFrame(999).omp).toBe(9);
    expect(clockFrame(1000).omp).toBe(0);
    expect(clockFrame(119).task).toBe(0);
    expect(clockFrame(120).task).toBe(1);
    expect(clockFrame(719).task).toBe(5);
    expect(clockFrame(720).task).toBe(0);
  });

  it("blinks the cursor step-end over 1 s: visible for the first half", () => {
    expect(clockFrame(0).cursorVisible).toBe(true);
    expect(clockFrame(499).cursorVisible).toBe(true);
    expect(clockFrame(500).cursorVisible).toBe(false);
    expect(clockFrame(999).cursorVisible).toBe(false);
    expect(clockFrame(1000).cursorVisible).toBe(true);
  });

  it("moves phase-locked motifs at 24 fps for 2.8 s of every 7.8 s, then holds", () => {
    expect(LOCKED_FRAME_MS).toBeCloseTo(1000 / 24);
    expect(clockFrame(41).locked).toBe(0);
    expect(clockFrame(42).locked).toBeCloseTo(1000 / 24);
    const moving = new Set<number>();
    for (let t = 0; t < CYCLE_MS; t += 5) {
      const { locked } = clockFrame(t);
      if (t >= MOTION_MS) expect(locked).toBe(MOTION_MS);
      else moving.add(locked);
    }
    // 2800 ms at 24 fps: 68 distinct frames, then one held frame for 5 s.
    expect(moving.size).toBe(Math.ceil(MOTION_MS / LOCKED_FRAME_MS));
    expect(clockFrame(CYCLE_MS).locked).toBe(0);
  });
});

describe("motion curves", () => {
  it("matches CSS ease-in-out (cubic-bezier(.42, 0, .58, 1))", () => {
    const reference = Easing.bezierFn(0.42, 0, 0.58, 1);
    for (let x = 0; x <= 1; x += 0.05) expect(easeInOut(x)).toBeCloseTo(reference(x), 4);
  });

  it("peaks the glows at 17.95 % and rests from 35.9 % of the cycle", () => {
    expect(glowStrength(0)).toBe(0);
    expect(glowStrength(CYCLE_MS * 0.17948718)).toBeCloseTo(1, 4);
    expect(glowStrength(MOTION_MS)).toBe(0);
    expect(glowStrength(CYCLE_MS - 1)).toBe(0);
    expect(glowStrength(700)).toBeGreaterThan(0);
    expect(glowStrength(700)).toBeLessThan(1);
  });

  it("sweeps from one width left to one width right during the motion window", () => {
    expect(sweepPosition(0)).toBe(-1);
    expect(sweepPosition(MOTION_MS / 2)).toBeCloseTo(0, 6);
    expect(sweepPosition(MOTION_MS)).toBe(1);
    expect(sweepPosition(CYCLE_MS - 1)).toBe(1);
  });

  it("fades each logo trail dot 1 → .25 by 35 % and holds, the far dot a quarter cycle ahead", () => {
    const cycle = 800;
    expect(trailOpacity(0, cycle, -1)).toBe(1);
    expect(trailOpacity(cycle * 0.35, cycle, -1)).toBeCloseTo(0.25, 6);
    expect(trailOpacity(cycle * 0.175, cycle, -1)).toBeCloseTo(0.625, 6);
    expect(trailOpacity(cycle * 0.9, cycle, -1)).toBe(0.25);
    expect(trailOpacity(0, cycle, -0.75)).toBe(0.25);
    expect(trailOpacity(cycle * 0.25, cycle, -0.75)).toBe(1);
  });

  it("twinkles sparkles .4/.7 → 1/1 → .4/.7 over 2.4 s with negative delays", () => {
    expect(twinkle(0, 0)).toEqual([0.4, 0.7]);
    const [opacity, scale] = twinkle(1200, 0);
    expect(opacity).toBeCloseTo(1, 6);
    expect(scale).toBeCloseTo(1, 6);
    // -1.2 s starts half-way through: at peak.
    expect(twinkle(0, -1200)[0]).toBeCloseTo(1, 6);
  });

  it("cycles the rainbow through the four colours a quarter at a time", () => {
    const rgb = (hex: string) => {
      const { r, g, b } = requireColor(hex, "test");
      return `rgba(${r}, ${g}, ${b}, 1)`;
    };
    const quarter = EFFORT_RAINBOW_CYCLE.durationMs / 4;
    EFFORT_RAINBOW_COLORS.forEach((color, i) => {
      expect(rainbowColor(i * quarter, EFFORT_RAINBOW_CYCLE.durationMs, 0)).toBe(rgb(color));
    });
    expect(rainbowColor(EFFORT_RAINBOW_CYCLE.durationMs, EFFORT_RAINBOW_CYCLE.durationMs, 0)).toBe(
      rgb(EFFORT_RAINBOW_COLORS[0]),
    );
  });
});

describe("rainbow gradient layers", () => {
  /**
   * The CSS animation gives stop i the rainbow colour at its own delay. The
   * four static layers, stacked in order with the computed opacities, must
   * reproduce every stop's colour at every moment.
   */
  it("compose to the animated stop colours at any time", () => {
    const { durationMs, stopDelaysMs } = EFFORT_RAINBOW_CYCLE;
    const parse = (text: string) => {
      const [r, g, b] = text.match(/[\d.]+/g)!.map(Number);
      return [r!, g!, b!];
    };
    for (let t = 0; t < durationMs; t += 137) {
      const quarters = (t / durationMs) * 4;
      const index = Math.floor(quarters) % 4;
      const fraction = quarters - Math.floor(quarters);
      EFFORT_RAINBOW_STOPS.forEach((_, stop) => {
        let composite = [0, 0, 0];
        for (let layer = 0; layer < 4; layer++) {
          const alpha = rainbowLayerOpacity(layer, index, fraction);
          const { r, g, b } = requireColor(EFFORT_RAINBOW_COLORS[(layer + stop) % 4]!, "stop");
          composite = composite.map((c, k) => c * (1 - alpha) + [r, g, b][k]! * alpha);
        }
        const expected = parse(rainbowColor(t, durationMs, stopDelaysMs[stop]!));
        composite.forEach((c, k) => expect(Math.abs(c - expected[k]!)).toBeLessThanOrEqual(1));
      });
    }
  });
});
