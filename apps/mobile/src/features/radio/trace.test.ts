import { describe, expect, it } from "vite-plus/test";
import { m } from "../../i18n/messages";
import { BRAILLE_CELL } from "@noli/shared/brand/braille";
import { brailleTrace } from "./core";

import { DUCK_RECOVERY_MS, GainFader, outputGain } from "./ducking";
import { freshnessLabel, traceCells, traceDotsPath, traceState } from "./trace";
import { flatTrace, FULL_TRACE, MINI_TRACE, waveform } from "./waveform";

const cell = (bits: number) => String.fromCharCode(0x2800 | bits);

describe("brailleTrace (desktop fixtures)", () => {
  it("draws silence on the top dot row of the bottom cell, top cells blank", () => {
    const flat = brailleTrace(Array(8).fill(0));
    expect(flat.slice(0, 4)).toEqual(Array(4).fill(cell(0)));
    expect(flat.slice(4)).toEqual(Array(4).fill(cell(1 | 8)));
  });

  it("fills the column between rail-to-rail points", () => {
    expect(brailleTrace([-1, 1], 1)).toEqual([cell(64 | 8 | 16 | 32 | 128)]);
    for (const out of brailleTrace([0.5, -2, 3, 0], 1)) {
      expect(out.charCodeAt(0) & 0xff00).toBe(0x2800);
    }
  });

  it("gives the full player 36 × 2 cells and Home's radio button 6 × 1", () => {
    expect(flatTrace(FULL_TRACE)).toEqual([...Array(36).fill(cell(0)), ...Array(36).fill(cell(9))]);
    // One row: silence rounds to dot row 3 (dots 3 and 6).
    expect(flatTrace(MINI_TRACE)).toEqual(Array(6).fill(cell(4 | 32)));
  });

  it("traces a full-scale square wave as top and bottom rails joined by verticals", () => {
    expect(brailleTrace([1, 1, -1, -1], 1)).toEqual([cell(1 | 8), cell(1 | 2 | 4 | 64 | 128)]);
  });
});

describe("waveform reduction (desktop `waveform`)", () => {
  it("starts at the first rising zero crossing and averages a 4 ms span per column", () => {
    const rate = 1000; // 4 samples per 4 ms span
    const samples = [0.2, 0.1, -0.3, -0.1, 0.25, 0.25, 0.1, 0.1, -0.2, -0.2];
    // Crossing at index 4: span [0.25, 0.25, 0.1, 0.1] in two columns, gain 2.
    expect(waveform(samples, rate, 2)).toEqual([0.5, 0.2]);
  });

  it("clamps to [-1, 1] and leaves silence flat", () => {
    expect(waveform([0.9, 0.9, 0.9, 0.9], 1000, 2)).toEqual([1, 1]);
    expect(waveform(new Array(400).fill(0), 48_000, 12)).toEqual(new Array(12).fill(0));
  });

  it("turns tapped samples into a trace of the right size", () => {
    const sine = Array.from({ length: 1024 }, (_, i) => Math.sin((2 * Math.PI * i) / 48));
    const cells = traceCells({ samples: sine, rate: 48_000, ageMs: 10 }, 72, 2);
    expect(cells).toHaveLength(72);
    expect(cells).not.toEqual(flatTrace(FULL_TRACE));
  });
});

describe("trace freshness", () => {
  const samples = (ageMs: number) => ({ samples: [0], rate: 48_000, ageMs });

  it("is fresh within the 750 ms jitter gate and LATE beyond it", () => {
    expect(traceState(samples(750), null, 1_000).freshness).toBe("fresh");
    expect(traceState(samples(751), null, 1_000).freshness).toBe("stale");
    expect(freshnessLabel(m, traceState(samples(800), null, 1_000))).toBe(
      "Visualizer is catching up",
    );
  });

  it("waits up to 15 s for the first samples, then reports the tap unavailable", () => {
    expect(traceState(null, null, 15_000).freshness).toBe("waiting");
    const late = traceState(null, null, 15_001);
    expect(late).toEqual({
      freshness: "unavailable",
      reason: "Radio visualization samples timed out.",
    });
    expect(traceState(samples(15_001), null, 60_000).freshness).toBe("unavailable");
  });

  it("is unavailable (LIVE) only when the tap reports why", () => {
    const failed = traceState(samples(0), "The tap was made to fail (development diagnostics).", 0);
    expect(failed.freshness).toBe("unavailable");
    expect(freshnessLabel(m, failed)).toBe("The visualizer can't follow this station");
  });

  it("says nothing developer-facing to listeners", () => {
    const labels = [
      freshnessLabel(m, traceState(null, null, 0)),
      freshnessLabel(m, traceState(samples(800), null, 1_000)),
      freshnessLabel(m, traceState(null, null, 60_000)),
      freshnessLabel(
        m,
        traceState(samples(0), "The stream has no audio track the tap can read.", 0),
      ),
    ];
    expect(labels).toEqual([
      "Visualizer starting",
      "Visualizer is catching up",
      "The visualizer can't follow this station",
      "The visualizer can't follow this station",
    ]);
    for (const label of labels) expect(label).not.toMatch(/tap|samples|stream|timed out|track/i);
  });
});

describe("trace dots", () => {
  it("places each raised dot of each cell on the brand's 10 × 18 grid", () => {
    // ⠁ (dot 1) in column 1 of row 0 and ⢀ (dot 8) in column 0 of row 1, 2 columns wide.
    const path = traceDotsPath([cell(0), cell(1), cell(128), cell(0)], 2);
    const r = BRAILLE_CELL.radius;
    expect(path).toBe(
      `M${10 + 2.5 - r} 3a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0` +
        `M${7.5 - r} ${18 + 15}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`,
    );
    expect(traceDotsPath([cell(0)], 1)).toBe("");
  });
});

describe("output gain", () => {
  it.each([
    [100, false, 1],
    [25, false, 0.25],
    [80, true, 0.1],
    [50, true, 0.1],
    [25, true, 0.05],
    [0, true, 0],
  ])("volume %p, recording %p → %p", (volume, recording, gain) => {
    expect(outputGain(volume, recording)).toBeCloseTo(gain);
  });

  it("fades linearly over 3 s in 25 ms steps and a new value cancels the fade", () => {
    let now = 0;
    const timers: { at: number; run: () => void }[] = [];
    const applied: number[] = [];
    const fader = new GainFader(0.1, (gain) => applied.push(gain), {
      now: () => now,
      setTimeout: (run, ms) => timers.push({ at: now + ms, run }),
      clearTimeout: () => timers.splice(0),
    });
    const advanceTo = (time: number) => {
      while (timers.length && timers[0]!.at <= time) {
        const next = timers.shift()!;
        now = next.at;
        next.run();
      }
      now = time;
    };
    fader.set(0.9, true);
    advanceTo(DUCK_RECOVERY_MS / 4);
    expect(fader.gain).toBeCloseTo(0.3);
    advanceTo(DUCK_RECOVERY_MS);
    expect(fader.gain).toBe(0.9);
    expect(applied.length).toBe(DUCK_RECOVERY_MS / 25 + 1);
    fader.set(0.2, true);
    advanceTo(DUCK_RECOVERY_MS + 1_500);
    fader.set(0.02);
    expect(fader.gain).toBe(0.02);
    expect(timers).toHaveLength(0);
  });
});
