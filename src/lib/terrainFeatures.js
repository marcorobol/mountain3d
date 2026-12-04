import { pointInPolygon } from './geometry.js';

const axes = [[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]];
const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

export function distanceToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
}

// Approximate local passes by fitting a quadratic around a grid point. A
// saddle has opposite principal curvatures and a nearby stationary point.
export function saddleCandidates(sample, corners, radius, spacing, relief) {
  const step = spacing * 0.3;
  const candidates = [];
  for (let y = -radius + step; y < radius; y += step) for (let x = -radius + step; x < radius; x += step) {
    if (!pointInPolygon(x, y, corners, spacing * 0.5)) continue;
    const z = sample(x, y);
    const l = sample(x - step, y), r = sample(x + step, y);
    const b = sample(x, y - step), t = sample(x, y + step);
    const dx = (r - l) / 2, dy = (t - b) / 2;
    const xx = l + r - 2 * z, yy = b + t - 2 * z;
    const xy = (sample(x + step, y + step) - sample(x - step, y + step)
      - sample(x + step, y - step) + sample(x - step, y - step)) / 4;
    const det = xx * yy - xy * xy;
    if (det >= 0) continue;
    const u = (xy * dy - yy * dx) / det, v = (xy * dx - xx * dy) / det;
    if (Math.hypot(u, v) > 0.72) continue;
    const strength = (Math.hypot(xx - yy, 2 * xy) - Math.abs(xx + yy)) / 2;
    if (strength > relief * 0.002) candidates.push({ point: [x + step * u, y + step * v], strength });
  }
  return candidates.sort((a, b) => b.strength - a.strength);
}

// Trace short breaklines through three agreeing cross-sections. A narrow
// crest or trough dominates across the line, but not along its length.
export function addBreaklines(points, sample, corners, radius, spacing, budget, relief) {
  if (budget < 3 || relief <= 0) return [];
  const candidates = [];
  const step = spacing * 0.44, width = spacing * 0.19;
  const trace = (x, y, nx, ny, sign) => {
    const z = [-2, -1, 0, 1, 2].map((k) => sign * sample(x + k * width * nx, y + k * width * ny));
    let best = 1;
    for (let k = 2; k <= 3; k += 1) if (z[k] > z[best]) best = k;
    const left = z[best] - z[best - 1], right = z[best] - z[best + 1];
    if (left < 0 || right < 0 || left + right < relief * 0.001) return null;
    const shift = (best - 2 + (left - right) / (2 * (left + right))) * width;
    return { point: [x + shift * nx, y + shift * ny], strength: left + right };
  };
  for (let y = -radius + step; y < radius; y += step) {
    for (let x = -radius + step; x < radius; x += step) {
      if (!pointInPolygon(x, y, corners, spacing * 0.55)) continue;
      for (const [nx, ny] of axes) for (const sign of [1, -1]) {
        const tracePoints = [-0.62, 0, 0.62].map((k) => trace(x - ny * spacing * k, y + nx * spacing * k, nx, ny, sign));
        if (tracePoints.some((p) => !p)) continue;
        const line = tracePoints.map(({ point }) => point);
        if (line.some(([px, py]) => !pointInPolygon(px, py, corners, spacing * 0.35))) continue;
        if (distanceToSegment(line[1], line[0], line[2]) > width * 0.8) continue;
        const [a, b, c] = line.map(([px, py]) => sample(px, py));
        const strength = Math.min(...tracePoints.map((p) => p.strength)) - Math.abs(a + c - 2 * b) * 0.15;
        if (strength > relief * 0.001) candidates.push({ line, strength });
      }
    }
  }
  candidates.sort((a, b) => b.strength - a.strength);
  const edges = [];
  const gap = spacing * 0.24;
  for (const { line } of candidates) {
    if (budget < line.length) break;
    const segments = [[line[0], line[1]], [line[1], line[2]]];
    if (segments.some(([a, b]) => points.some((p) => distanceToSegment(p, a, b) < gap))) continue;
    if (segments.some(([a, b]) => edges.some(([i, j]) => {
      const u = points[i], v = points[j];
      return (cross(a, b, u) * cross(a, b, v) < 0 && cross(u, v, a) * cross(u, v, b) < 0)
        || distanceToSegment(a, u, v) < gap || distanceToSegment(b, u, v) < gap;
    }))) continue;
    const start = points.length;
    points.push(...line);
    edges.push([start, start + 1], [start + 1, start + 2]);
    budget -= line.length;
  }
  return edges;
}

// Rank the strongest elevation error in each face on a common sample grid.
// A small spacing term distributes points on otherwise planar terrain.
export function refinementCandidates(points, heights, faces, grid, spacing, relief) {
  const { step, start, size, samples } = grid;
  const ranked = [];
  for (const [ia, ib, ic] of faces) {
    const [a, b, c] = [points[ia], points[ib], points[ic]];
    const area = cross(a, b, c);
    if (area === 0) continue;
    const range = (axis) => {
      const values = [a[axis], b[axis], c[axis]];
      return [Math.max(0, Math.ceil((Math.min(...values) - start) / step)), Math.min(size - 1, Math.floor((Math.max(...values) - start) / step))];
    };
    const [x0, x1] = range(0), [y0, y1] = range(1);
    let best, score = 0;
    const distance = (x, y, p) => (x - p[0]) ** 2 + (y - p[1]) ** 2;
    for (let j = y0; j <= y1; j += 1) for (let i = x0; i <= x1; i += 1) {
      const height = samples[j * size + i];
      if (!Number.isFinite(height)) continue;
      const x = start + i * step, y = start + j * step;
      const u = ((b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x)) / area;
      const v = ((c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x)) / area;
      const w = 1 - u - v;
      if (Math.min(u, v, w) <= 1e-8) continue;
      const d = Math.sqrt(Math.min(distance(x, y, a), distance(x, y, b), distance(x, y, c)));
      if (d < spacing * 0.11) continue;
      const error = Math.abs(height - (u * heights[ia] + v * heights[ib] + w * heights[ic]));
      const value = error * Math.min(1, d / (spacing * 0.4)) + Math.max(1, relief * 0.015) * d / spacing;
      if (value > score) { best = [x, y]; score = value; }
    }
    if (best) ranked.push({ point: best, score });
  }
  return ranked.sort((a, b) => b.score - a.score);
}
