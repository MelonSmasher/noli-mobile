/**
 * The effort sparkles are straight-edged polygons. To scale one about its
 * centre on the UI thread (CSS `transform-box: fill-box; transform-origin:
 * center`), the path is resolved once to absolute vertices and re-emitted with
 * the scale applied.
 */
export interface Polygon {
  /** Vertices in drawing order. */
  readonly points: readonly (readonly [number, number])[];
  /** Centre of the bounding box. */
  readonly cx: number;
  readonly cy: number;
}

const TOKEN = /[MmLlZz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g;

/** Parses a closed path made of M/m, L/l and Z/z commands (implicit repeats allowed). */
export function parsePolygon(d: string): Polygon {
  const tokens = d.match(TOKEN) ?? [];
  const points: [number, number][] = [];
  let command = "";
  let x = 0;
  let y = 0;
  for (let i = 0; i < tokens.length;) {
    const token = tokens[i]!;
    if (/[A-Za-z]/.test(token)) {
      if (token === "Z" || token === "z") break;
      command = token;
      i += 1;
      continue;
    }
    const dx = Number(token);
    const dy = Number(tokens[i + 1]);
    if (!Number.isFinite(dy)) throw new RangeError(`Odd coordinate count in ${JSON.stringify(d)}`);
    const relative = command === "m" || command === "l";
    if (!"MmLl".includes(command) || command === "") {
      throw new RangeError(`Unsupported path command in ${JSON.stringify(d)}`);
    }
    x = relative ? x + dx : dx;
    y = relative ? y + dy : dy;
    points.push([x, y]);
    // After a moveto, further pairs are linetos of the same relativity.
    if (command === "m") command = "l";
    if (command === "M") command = "L";
    i += 2;
  }
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  return {
    points,
    cx: (Math.min(...xs) + Math.max(...xs)) / 2,
    cy: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
}

/** Absolute path data for `polygon` scaled by `scale` about its centre. */
export function scaledPolygonPath(polygon: Polygon, scale: number): string {
  "worklet";
  let d = "";
  for (let i = 0; i < polygon.points.length; i++) {
    const [px, py] = polygon.points[i]!;
    const x = polygon.cx + (px - polygon.cx) * scale;
    const y = polygon.cy + (py - polygon.cy) * scale;
    d += `${i === 0 ? "M" : "L"}${Math.round(x * 1000) / 1000} ${Math.round(y * 1000) / 1000}`;
  }
  return `${d}Z`;
}
