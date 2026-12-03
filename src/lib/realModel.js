import Delaunator from 'delaunator';
import { pointInPolygon } from './geometry.js';

// Turn a patch of real terrain into the same kind of model as the invented
// page: a convex outline on the ground, a sparse set of points with heights
// sampled from the terrain, Delaunay facets, then the shared shell builder.
//
// Pure: the caller supplies a `sample(x, y)` of elevations in metres over
// local Mercator pixels, so this module can be verified headlessly.

const MIN_HEIGHT_MM = 1.5;

function seeded(seed) {
  let value = (seed >>> 0) || 1;
  return () => {
    value = (1664525 * value + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

// Regular hexagon with one corner pointing north, centred on the origin, in
// pixels (y grows southwards, like Mercator).
export function hexagonCorners(radius) {
  return Array.from({ length: 6 }, (_, i) => {
    const angle = Math.PI / 2 + (i * Math.PI) / 3;
    return [Math.cos(angle) * radius, -Math.sin(angle) * radius];
  });
}

// Match the spacing of an approximately equilateral mesh of the same area.
export function hexagonSegments(facetCount) {
  return Math.max(2, Math.round(Math.sqrt(facetCount / 6)));
}

export function hexagonOutline(radius, segments = 2) {
  const corners = hexagonCorners(radius);
  const outline = [];
  for (let i = 0; i < 6; i += 1) {
    const a = corners[i], b = corners[(i + 1) % 6];
    for (let j = 0; j < segments; j += 1) {
      const t = j / segments;
      outline.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return outline;
}

// Walk uphill from a coarse grid maximum to the exact local maximum of the
// sampled terrain, so the summit vertex stands on the real top.
function refinePeak(sample, peak, outline, radius) {
  let { x, y } = peak, e = sample(x, y);
  const step = radius / 50;
  for (let i = 0; i < 400; i += 1) {
    let best = null;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = x + dx * step, ny = y + dy * step;
        if (!pointInPolygon(nx, ny, outline, radius * PEAK_MARGIN)) continue;
        const ne = sample(nx, ny);
        if (ne > e && (!best || ne > best.e)) best = { x: nx, y: ny, e: ne };
      }
    }
    if (!best) break;
    ({ x, y, e } = best);
  }
  return { x, y, e };
}

// Local summits worth a vertex: maxima of a coarse grid, refined uphill,
// highest first and at least a third of the radius apart. The margin keeps
// vertices a few pixels inside the outline: closer than that the Delaunay
// step becomes numerically unreliable.
const PEAK_MARGIN = 0.03;
function findPeaks(sample, outline, radius) {
  const step = radius / 9;
  const candidates = [];
  for (let y = -radius; y <= radius; y += step) {
    for (let x = -radius; x <= radius; x += step) {
      if (!pointInPolygon(x, y, outline, radius * PEAK_MARGIN)) continue;
      const e = sample(x, y);
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if ((dx || dy) && sample(x + dx * step, y + dy * step) > e) { isMax = false; break; }
        }
      }
      if (isMax) candidates.push(refinePeak(sample, { x, y, e }, outline, radius));
    }
  }
  candidates.sort((p, q) => q.e - p.e);
  const peaks = [];
  for (const c of candidates) {
    if (peaks.every((p) => Math.hypot(p.x - c.x, p.y - c.y) >= radius / 3)) peaks.push(c);
  }
  return peaks;
}

// Lowest and highest ground inside the outline, on a dense grid: the model's
// base is the lowest point, so this must not depend on where the vertices are.
function elevationRange(sample, outline, radius) {
  const steps = 64;
  let min = Infinity, max = -Infinity;
  const take = (x, y) => {
    const e = sample(x, y);
    if (e < min) min = e;
    if (e > max) max = e;
  };
  for (let j = 0; j <= steps; j += 1) {
    for (let i = 0; i <= steps; i += 1) {
      const x = -radius + (2 * radius * i) / steps, y = -radius + (2 * radius * j) / steps;
      if (pointInPolygon(x, y, outline)) take(x, y);
    }
  }
  outline.forEach(([x, y]) => take(x, y));
  return { min, max };
}

// terrain: { sample(x, y), radiusPx, metersPerPixel }  (x, y relative to the
// patch centre). Returns the outer terrain mesh in millimetres, Z up, north up.
export function buildRealTerrain(terrain, { facetCount, baseSize, verticalScale, randomSeed }) {
  const { sample, radiusPx, metersPerPixel } = terrain;
  const random = seeded(randomSeed);
  const segments = hexagonSegments(facetCount);
  const outline = hexagonOutline(radiusPx, segments);
  const corners = hexagonCorners(radiusPx);
  const spacing = radiusPx / segments;
  const { min: minElev, max: maxElev } = elevationRange(sample, outline, radiusPx);
  const mmPerPx = baseSize / (2 * radiusPx);
  const mmPerMetre = mmPerPx / metersPerPixel;

  // Same density rule as the invented page.
  const pointCount = Math.max(outline.length + 2, Math.ceil((facetCount + 2 + outline.length) / 2));
  const interiorCount = pointCount - outline.length;

  const peaks = findPeaks(sample, corners, radiusPx).slice(0, Math.max(1, Math.floor(interiorCount / 3)));
  const accepted = peaks.map((p) => [p.x, p.y]);
  // Stagger a row of interior points behind the edge segments. At very low
  // detail there aren't enough vertices for a row and a usable interior.
  if (segments > 2 && 6 * (segments - 1) <= interiorCount * 0.8) {
    const insetScale = 1 - 0.8 / segments;
    for (let side = 0; side < 6; side += 1) {
      const a = corners[side], b = corners[(side + 1) % 6];
      for (let j = 0; j < segments - 1 && accepted.length < interiorCount; j += 1) {
        const t = (j + 0.85 + (random() - 0.5) * 0.2) / segments;
        const x = (a[0] + (b[0] - a[0]) * t) * insetScale;
        const y = (a[1] + (b[1] - a[1]) * t) * insetScale;
        if (accepted.every(([u, v]) => Math.hypot(u - x, v - y) > spacing * 0.4)) accepted.push([x, y]);
      }
    }
  }
  let need = interiorCount - accepted.length;
  const cell = Math.sqrt(((3 * Math.sqrt(3)) / 2) * radiusPx ** 2 / Math.max(1, interiorCount));
  const relaxations = [0.75, 0.55, 0.4, 0.28, 0.18, 0];
  for (const factor of relaxations) {
    if (need <= 0) break;
    const minDist = cell * factor;
    const candidates = [];
    for (let y = -radiusPx; y <= radiusPx; y += cell) {
      for (let x = -radiusPx; x <= radiusPx; x += cell) {
        candidates.push([x + (random() - 0.5) * cell * 0.8, y + (random() - 0.5) * cell * 0.8]);
      }
    }
    for (let i = candidates.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    for (const [x, y] of candidates) {
      if (need <= 0) break;
      if (!pointInPolygon(x, y, corners, Math.min(radiusPx * 0.06, spacing * 0.5))) continue;
      if (accepted.some(([ax, ay]) => Math.hypot(ax - x, ay - y) < minDist)) continue;
      accepted.push([x, y]);
      need -= 1;
    }
  }

  const points = [...outline, ...accepted];
  const positions = [];
  let topMm = 0;
  points.forEach(([x, y]) => {
    const z = Math.max(MIN_HEIGHT_MM, (sample(x, y) - minElev) * mmPerMetre * verticalScale);
    topMm = Math.max(topMm, z);
    // Pixel y grows southwards; the model has north up.
    positions.push(x * mmPerPx, -y * mmPerPx, z);
  });
  // A tiny convex bow in the triangulation input makes each straight-side
  // sample a hull vertex. Elevations and exported XY use the exact outline.
  const mesh = Delaunator.from(points.map(([x, y], i) => {
    const t = (i % segments) / segments;
    const scale = i < outline.length ? 1 + 1e-5 * t * (1 - t) : 1;
    return [x * scale, y * scale];
  }));
  if (mesh.hull.length !== outline.length || mesh.hull.some((i, j, hull) => {
    const step = Math.abs(i - hull[(j + 1) % hull.length]);
    return i >= outline.length || (step !== 1 && step !== outline.length - 1);
  })) throw new Error('Could not triangulate the hexagon boundary.');
  const indices = Array.from(mesh.triangles);
  // reliefMm is the full climb of the patch; heightMm is what the model really
  // reaches. They differ when the top of the terrain lies on the outline, where
  // the vertical wall cuts it off.
  return {
    positions,
    indices,
    footprint: { x: Math.sqrt(3) * radiusPx * mmPerPx, y: 2 * radiusPx * mmPerPx },
    reliefMm: (maxElev - minElev) * mmPerMetre * verticalScale,
    heightMm: topMm,
    minElev,
    maxElev,
    pointCount: points.length,
  };
}
