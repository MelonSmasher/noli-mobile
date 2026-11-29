import { chartRuns, chartSlots, describeSlot, plotPeaks, type ChartBox } from "./chart";
import { DAY, HOUR, NOW, point, tok, usd } from "./__fixtures__/usage";

const BOX: ChartBox = { width: 640, height: 100, pad: 4 };
const FROM = NOW - 6 * HOUR;
const label = (ms: number) => new Date(ms).toISOString().slice(11, 16);

describe("usage chart slots", () => {
  it("fills every bucket of the interval and keeps unrecorded buckets at zero", () => {
    const slots = chartSlots([point(FROM + 2 * HOUR, 3)], HOUR, FROM, NOW, "usage");
    expect(slots).toHaveLength(6);
    expect(slots.map((slot) => slot.point !== null)).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
    expect(slots[0]!.primary.value).toBe(0);
    expect(slots[2]!.secondary.value).toBe(3);
  });

  it("treats unknown money and an incomplete zero as unavailable, never free", () => {
    const slots = chartSlots(
      [
        point(FROM, 1, { api_charges_usd: usd(null, "unknown", "unknown") }),
        point(FROM + HOUR, 1, { api_charges_usd: usd(0, "reported", "partial") }),
        point(FROM + 2 * HOUR, 1, { api_charges_usd: usd(0) }),
      ],
      HOUR,
      FROM,
      FROM + 3 * HOUR,
      "costs",
    );
    expect(slots.map((slot) => slot.primary.value)).toEqual([null, null, 0]);
    expect(slots.map((slot) => slot.primary.text)).toEqual(["—", "—", "$0.00"]);
  });

  it("aligns weekly buckets to the ledger's UTC Monday", () => {
    const monday = Date.UTC(2026, 9, 12);
    const slots = chartSlots([], 7 * DAY, monday + 2 * DAY, monday + 9 * DAY, "usage");
    expect(new Date(slots[0]!.at).getUTCDay()).toBe(1);
    expect(slots[0]!.at).toBe(monday);
  });

  it("shares one dollar scale between API charges and plan usage", () => {
    const slots = chartSlots([point(FROM, 100)], HOUR, FROM, FROM + HOUR, "costs");
    expect(plotPeaks(slots, "costs")).toEqual({ primary: 2, secondary: 2 });
  });
});

describe("usage chart lines", () => {
  it("breaks the line at an unavailable recorded bucket", () => {
    const slots = chartSlots(
      [
        point(FROM, 2),
        point(FROM + HOUR, 2, {
          input: tok(null, "unknown", "unknown"),
          output: tok(null, "unknown", "unknown"),
          cache_read: tok(null, "unknown", "unknown"),
          cache_write: tok(null, "unknown", "unknown"),
        }),
        point(FROM + 2 * HOUR, 4),
      ],
      HOUR,
      FROM,
      FROM + 3 * HOUR,
      "usage",
    );
    expect(slots[1]!.primary.value).toBeNull();
    const runs = chartRuns(slots, "primary", plotPeaks(slots, "usage").primary, BOX);
    expect(runs).toHaveLength(2);
    // A lone point has no area and draws its marker.
    expect(runs[0]!.area).toBe("");
    expect(runs[0]!.markers).toHaveLength(1);
  });

  it("draws estimated and partial values dashed with hollow markers", () => {
    const slots = chartSlots(
      [
        point(FROM, 2),
        point(FROM + HOUR, 3, { api_charges_usd: usd(0.5, "estimated") }),
        point(FROM + 2 * HOUR, 4),
      ],
      HOUR,
      FROM,
      FROM + 3 * HOUR,
      "costs",
    );
    const [run] = chartRuns(slots, "primary", plotPeaks(slots, "costs").primary, BOX);
    expect(run!.line).toBe("");
    expect(run!.estimated.match(/M/g)).toHaveLength(2);
    expect(run!.markers).toEqual([expect.objectContaining({ approximate: true })]);
  });

  it("continues empty edges at zero to the plot edges and never dips below the baseline", () => {
    const slots = chartSlots(
      [point(FROM + 2 * HOUR, 9), point(FROM + 3 * HOUR, 1)],
      HOUR,
      FROM,
      NOW,
      "usage",
    );
    const runs = chartRuns(slots, "primary", plotPeaks(slots, "usage").primary, BOX);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.area.startsWith(`M${BOX.pad},${BOX.height - BOX.pad}`)).toBe(true);
    expect(runs[0]!.area).toContain(`L${BOX.width - BOX.pad},${BOX.height - BOX.pad}Z`);
    const ys = [...runs[0]!.line.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((match) =>
      Number(match[2]),
    );
    expect(Math.max(...ys)).toBeLessThanOrEqual(BOX.height - BOX.pad + 1e-9);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(BOX.pad - 1e-9);
  });
});

describe("bucket readouts", () => {
  it("distinguishes nothing recorded from an unavailable amount", () => {
    const slots = chartSlots(
      [point(FROM + HOUR, 2, { api_charges_usd: usd(null, "unknown", "unknown") })],
      HOUR,
      FROM,
      FROM + 2 * HOUR,
      "costs",
    );
    expect(describeSlot(slots[0]!, "costs", label)).toBe("06:00: nothing recorded");
    expect(describeSlot(slots[1]!, "costs", label)).toBe(
      "07:00: API charges unavailable, $0.04 plan usage at API prices",
    );
  });

  it("says when a bucket's amounts leave some costs out", () => {
    const slots = chartSlots(
      [point(FROM, 2, { api_charges_usd: usd(0.5, "partial") })],
      HOUR,
      FROM,
      FROM + HOUR,
      "costs",
    );
    expect(describeSlot(slots[0]!, "costs", label)).toBe(
      "06:00: $0.50 API charges, $0.04 plan usage at API prices. Some costs aren't known yet",
    );
  });

  it("reads tokens, requests, attempts and failures in usage mode", () => {
    const slots = chartSlots([point(FROM, 3, { failures: 1 })], HOUR, FROM, FROM + HOUR, "usage");
    expect(describeSlot(slots[0]!, "usage", label)).toBe(
      "06:00: 11k tokens, 3 requests, 3 attempts, 1 failed attempts",
    );
  });
});
