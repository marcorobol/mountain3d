import triangulate from 'cdt2d';
import { blockTextOutlines } from './compass.js';

const HEIGHT = .65, DEPTH = .35, TEXT_HEIGHT = 3.5;
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const loopEdges = (n, offset) => Array.from({ length: n }, (_, i) => [offset + i, offset + (i + 1) % n]);

// Select one plaque per index elevation, only where its whole footprint fits
// on one planar facet in the clear band immediately beside that contour.
export function placePlaques(regions, positions) {
  const best = new Map(), outlines = new Map();
  for (const { poly, gradient, low, high, slope } of regions) {
    if (slope > 1.5) continue;
    const [gx, gy] = gradient;
    const mag = Math.hypot(gx, gy);
    if (mag < 1e-8) continue;
    const p = poly.map((i) => positions.slice(i * 3, i * 3 + 2));
    if (p.length < 3) continue;
    for (const [knot, sign] of [[low, 1], [high, -1]]) {
      if (!knot?.major) continue;
      const { level } = knot;
      if (!outlines.has(level)) outlines.set(level, blockTextOutlines(String(level), TEXT_HEIGHT));
      const letters = outlines.get(level);
      const width = Math.max(...letters.flat().map(([x]) => x)) + 2;
      const height = TEXT_HEIGHT + 1.4;
      const endpoints = poly.flatMap((id, i) => knot.vertices.has(id) ? [p[i]] : []);
      if (endpoints.length !== 2) continue;
      const [a, b] = endpoints;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < width * .8) continue;
      let ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
      if (ux < -1e-8 || (Math.abs(ux) <= 1e-8 && uy < 0)) { ux = -ux; uy = -uy; }
      const vx = -uy, vy = ux;
      const side = Math.sign(vx * gx + vy * gy) * sign;
      if (!side) continue;
      for (const t of [.5, .4, .6, .3, .7, .2, .8]) {
        const x = a[0] + (b[0] - a[0]) * t + side * vx * (height / 2 + .5);
        const y = a[1] + (b[1] - a[1]) * t + side * vy * (height / 2 + .5);
        const point = (u, v) => [x + ux * u + vx * v, y + uy * u + vy * v];
        const box = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => point(u * width / 2, v * height / 2));
        const clearance = Math.min(...p.map((from, i) => {
          const to = p[(i + 1) % p.length];
          return Math.min(...box.map((c) => cross(from, to, c))) / Math.hypot(to[0] - from[0], to[1] - from[1]);
        }));
        if (clearance < .3) continue;
        const score = clearance - 4 * slope;
        if (score <= (best.get(level)?.score ?? -Infinity)) continue;
        const text = letters.map((loop) => loop.map(([u, v]) => point(u + 1 - width / 2, v + .7 - height / 2)));
        best.set(level, { level, score, poly, box, text });
      }
    }
  }
  const plaques = new Map();
  // Two neighbouring index contours can nominate the same clear polygon.
  for (const plaque of [...best.values()].sort((a, b) => b.score - a.score)) {
    if (!plaques.has(plaque.poly)) plaques.set(plaque.poly, plaque);
  }
  return plaques;
}

export function addPlaque(positions, triangles, { poly, box, text }, heightAt) {
  const base = poly.map((i) => positions.slice(i * 3, i * 3 + 2));
  const cut = [], inkEdges = [];
  for (const loop of text) {
    inkEdges.push(...loopEdges(loop.length, cut.length));
    cut.push(...loop);
  }
  const panelEdges = loopEdges(4, 0), shifted = (edges, by) => edges.map(([a, b]) => [a + by, b + by]);
  const terrainXY = [...base, ...box], panelXY = [...box, ...cut];
  const surround = triangulate(terrainXY, [...loopEdges(base.length, 0), ...shifted(panelEdges, base.length)], { exterior: false });
  const panel = triangulate(panelXY, [...panelEdges, ...shifted(inkEdges, 4)], { exterior: false });
  const floor = triangulate(cut, inkEdges, { exterior: false });
  if (surround.length !== base.length + 4 || panel.length + floor.length !== 2 * cut.length + 2) return false;
  const add = (points, dz) => points.map(([x, y]) => {
    positions.push(x, y, heightAt(x, y) + dz);
    return positions.length / 3 - 1;
  });
  const baseIds = add(box, 0), panelIds = add(box, HEIGHT);
  const opening = add(cut, HEIGHT), inset = add(cut, HEIGHT - DEPTH);
  const emit = (faces, xy, ids) => faces.forEach(([a, b, c]) => {
    triangles.push((cross(xy[a], xy[b], xy[c]) > 0 ? [a, b, c] : [a, c, b]).map((i) => ids[i]));
  });
  const join = (edges, from, to) => edges.forEach(([a, b]) => triangles.push([from[a], from[b], to[b]], [from[a], to[b], to[a]]));
  emit(surround, terrainXY, [...poly, ...baseIds]);
  join(panelEdges, baseIds, panelIds);
  emit(panel, panelXY, [...panelIds, ...opening]);
  join(inkEdges, opening, inset);
  emit(floor, cut, inset);
  return true;
}
