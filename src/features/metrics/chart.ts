import type { UsagePoint, UsageQuality } from "@melonsmasher/noli-contracts";
import {
  money,
  partialCostNote,
  tokens,
  totalTokens,
} from "@melonsmasher/noli-presentation/metrics";

import { count, knownTokens, knownUsd } from "./format";

/** One plotted amount in a bucket. `value: null` is a recorded bucket whose amount is unavailable. */
export interface Measure {
  readonly value: number | null;
  readonly quality: UsageQuality;
  readonly incomplete: boolean;
  readonly text: string;
}

export interface Slot {
  readonly at: number;
  /** Null when nothing was recorded in this bucket (drawn at zero). */
  readonly point: UsagePoint | null;
  readonly primary: Measure;
  readonly secondary: Measure;
}

export type ChartMode = "usage" | "costs";
export type PlotKey = "primary" | "secondary";

const NOTHING: Measure = { value: 0, quality: "reported", incomplete: false, text: "0" };
const WEEK = 604_800_000;
/** Weekly ledger buckets start on a UTC Monday; the epoch was a Thursday. */
const WEEK_OFFSET = -259_200_000;

export function plotLabels(mode: ChartMode): Record<PlotKey, string> {
  return mode === "usage"
    ? { primary: "Tokens", secondary: "Requests" }
    : { primary: "API charges", secondary: "Plan usage at API prices" };
}

/**
 * Every bucket of the answered interval, recorded or not (desktop
 * `UsageChart.svelte`). Unknown money and an incomplete zero are unavailable,
 * never free.
 */
export function chartSlots(
  points: readonly UsagePoint[],
  bucketMs: number,
  fromMs: number,
  toMs: number,
  mode: ChartMode,
): Slot[] {
  const recorded = new Map(points.map((point) => [point.start_ms, point]));
  const offset = bucketMs === WEEK ? WEEK_OFFSET : 0;
  const slots: Slot[] = [];
  if (!(bucketMs > 0)) return slots;
  for (
    let at = Math.floor((fromMs - offset) / bucketMs) * bucketMs + offset;
    at < toMs;
    at += bucketMs
  ) {
    const point = recorded.get(at) ?? null;
    if (!point) {
      slots.push({ at, point, primary: NOTHING, secondary: NOTHING });
      continue;
    }
    if (mode === "usage") {
      const total = totalTokens(point.totals);
      slots.push({
        at,
        point,
        primary: {
          value: total.quality === "unknown" ? null : (total.value ?? null),
          quality: total.quality,
          incomplete: total.completeness !== "complete",
          text: tokens(total),
        },
        secondary: {
          value: point.totals.requests,
          quality: "reported",
          incomplete: false,
          text: count(point.totals.requests),
        },
      });
    } else {
      const amount = (value: typeof point.totals.api_charges_usd): Measure => ({
        value:
          value.quality === "unknown" || (value.usd === 0 && value.completeness !== "complete")
            ? null
            : (value.usd ?? null),
        quality: value.quality,
        incomplete: value.completeness !== "complete",
        text: money(value),
      });
      slots.push({
        at,
        point,
        primary: amount(point.totals.api_charges_usd),
        secondary: amount(point.totals.subscription_value_usd),
      });
    }
  }
  return slots;
}

/** Peaks per plot. Costs share one dollar scale but are never stacked: plan value is not a bill. */
export function plotPeaks(slots: readonly Slot[], mode: ChartMode): Record<PlotKey, number> {
  const peak = (key: PlotKey) => Math.max(0, ...slots.map((slot) => slot[key].value ?? 0));
  const primary = peak("primary");
  const secondary = peak("secondary");
  if (mode === "costs") {
    const shared = Math.max(primary, secondary);
    return { primary: shared, secondary: shared };
  }
  return { primary, secondary };
}

export function peakText(mode: ChartMode, key: PlotKey, peak: number): string {
  if (mode === "costs") return money(knownUsd(peak));
  return key === "primary" ? tokens(knownTokens(peak)) : count(peak);
}

export interface Marker {
  readonly x: number;
  readonly y: number;
  readonly approximate: boolean;
}

/** One unbroken stretch of known values. */
export interface Run {
  /** Filled area under the curve; empty for a single point. */
  readonly area: string;
  /** Solid segments between reported values. */
  readonly line: string;
  /** Dashed segments touching an estimated, partial or incomplete value. */
  readonly estimated: string;
  /** Hollow markers for approximate values, or the lone point of a one-bucket run. */
  readonly markers: readonly Marker[];
}

export interface ChartBox {
  readonly width: number;
  readonly height: number;
  readonly pad: number;
}

const approximate = (measure: Measure) =>
  measure.incomplete || measure.quality === "partial" || measure.quality === "estimated";

/** Horizontal centre of a bucket. */
export function slotX(index: number, slots: number, box: ChartBox): number {
  const step = (box.width - box.pad * 2) / Math.max(1, slots);
  return box.pad + (index + 0.5) * step;
}

/**
 * Monotone cubic curves through each run of known values. Empty buckets
 * continue at zero (leading and trailing ones reach the plot edges); an
 * unavailable recorded bucket breaks the line rather than inventing a reading.
 */
export function chartRuns(
  slots: readonly Slot[],
  key: PlotKey,
  peak: number,
  box: ChartBox,
): Run[] {
  const { width, height, pad } = box;
  const scale = (value: number) =>
    peak > 0 ? (Math.max(0, value) / peak) * (height - pad * 2) : 0;
  const runs: Run[] = [];
  let start = 0;
  while (start < slots.length) {
    if (slots[start]![key].value === null) {
      start++;
      continue;
    }
    let end = start;
    while (end + 1 < slots.length && slots[end + 1]![key].value !== null) end++;
    const coords: Marker[] = [];
    for (let index = start; index <= end; index++) {
      const measure = slots[index]![key];
      coords.push({
        x: slotX(index, slots.length, box),
        y: height - pad - scale(measure.value!),
        approximate: approximate(measure),
      });
    }
    if (start === 0 && !slots[0]!.point)
      coords.unshift({ x: pad, y: height - pad, approximate: false });
    if (end === slots.length - 1 && !slots[end]!.point) {
      coords.push({ x: width - pad, y: height - pad, approximate: false });
    }
    const first = coords[0]!;
    const last = coords[coords.length - 1]!;
    // Monotone tangents flatten at turning points and cannot invent new extrema.
    const slopes = coords
      .slice(1)
      .map((point, index) => (point.y - coords[index]!.y) / (point.x - coords[index]!.x));
    const tangents = coords.map((_, index) => {
      if (index === 0) return slopes[0] ?? 0;
      if (index === coords.length - 1) return slopes[index - 1] ?? 0;
      const before = slopes[index - 1]!;
      const after = slopes[index]!;
      return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
    });
    let line = "";
    let estimated = "";
    let curve = "";
    for (let index = 1; index < coords.length; index++) {
      const before = coords[index - 1]!;
      const current = coords[index]!;
      const third = (current.x - before.x) / 3;
      const segment = `C${before.x + third},${before.y + tangents[index - 1]! * third} ${current.x - third},${current.y - tangents[index]! * third} ${current.x},${current.y}`;
      const edge = `M${before.x},${before.y}${segment}`;
      curve += segment;
      if (before.approximate || current.approximate) estimated += edge;
      else line += edge;
    }
    runs.push({
      area:
        coords.length > 1
          ? `M${first.x},${height - pad}L${first.x},${first.y}${curve}L${last.x},${height - pad}Z`
          : "",
      line,
      estimated,
      markers: coords.filter((point) => coords.length === 1 || point.approximate),
    });
    start = end + 1;
  }
  return runs;
}

/**
 * What touch and screen readers announce for one bucket: "nothing recorded"
 * and an unavailable amount ("—") read differently.
 */
export function describeSlot(slot: Slot, mode: ChartMode, label: (ms: number) => string): string {
  if (!slot.point) return `${label(slot.at)}: nothing recorded`;
  const spoken =
    mode === "usage"
      ? { primary: "tokens", secondary: "requests" }
      : { primary: "API charges", secondary: "plan usage at API prices" };
  const read = (key: PlotKey) =>
    slot[key].value === null ? `${spoken[key]} unavailable` : `${slot[key].text} ${spoken[key]}`;
  const primary = read("primary");
  const secondary = read("secondary");
  const measures = `${label(slot.at)}: ${primary}, ${secondary}`;
  if (mode === "usage")
    return `${measures}, ${count(slot.point.totals.attempts)} attempts, ${count(slot.point.totals.failures)} failed attempts`;
  const note = partialCostNote(
    slot.point.totals.api_charges_usd,
    slot.point.totals.subscription_value_usd,
  );
  return note ? `${measures}. ${note}` : measures;
}
