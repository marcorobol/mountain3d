import triangulate from 'cdt2d';
import { pointInPolygon } from './geometry.js';
import { addBreaklines, distanceToSegment, refinementCandidates, saddleCandidates } from './terrainFeatures.js';

// Turn a patch of real terrain into the same kind of model as the invented
// page: a convex outline on the ground, a sparse set of points with heights
// sampled from the terrain, Delaunay facets, then the shared shell builder.
//
// Pure: the caller supplies a `sample(x, y)` of elevations in metres over
// local Mercator pixels, so this module can be verified headlessly.

const MIN_HEIGHT_MM = 1.5;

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
  let step = radius / 50;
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
    if (best) ({ x, y, e } = best);
    else if (step > 0.25) step /= 2;
    else break;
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
function sampleGrid(sample, outline, corners, radius, spacing) {
  const size = 97, start = -radius;
  const step = 2 * radius / (size - 1);
  const samples = new Float64Array(size * size).fill(NaN);
  let min = Infinity, max = -Infinity;
  const take = (x, y) => {
    const e = sample(x, y);
    if (e < min) min = e;
    if (e > max) max = e;
  };
  for (let j = 0; j < size; j += 1) {
    for (let i = 0; i < size; i += 1) {
      const x = start + step * i, y = start + step * j;
      if (!pointInPolygon(x, y, corners)) continue;
      take(x, y);
      if (pointInPolygon(x, y, corners, spacing * 0.3)) samples[j * size + i] = sample(x, y);
    }
  }
  outline.forEach(([x, y]) => take(x, y));
  return { min, max, step, start, size, samples };
}

// Select terrain vertices in DEM coordinates independently of print scaling.
export function simplifyRealTerrain({ sample, radiusPx }, facetCount) {
  const segments = hexagonSegments(facetCount);
  const outline = hexagonOutline(radiusPx, segments);
  const corners = hexagonCorners(radiusPx);
  const spacing = radiusPx / segments;
  const grid = sampleGrid(sample, outline, corners, radiusPx, spacing);
  const minElev = grid.min;

  // Same density rule as the invented page.
  const pointCount = Math.max(outline.length + 2, Math.ceil((facetCount + 2 + outline.length) / 2));
  const interiorCount = pointCount - outline.length;

  const relief = grid.max - grid.min;
  const peaks = relief > 1e-8 ? findPeaks(sample, corners, radiusPx).slice(0, Math.max(1, Math.floor(interiorCount / 5))) : [];
  const accepted = peaks.map((p) => [p.x, p.y]);
  if (relief > 1e-8 && interiorCount >= 12) {
    const peakCount = accepted.length;
    for (const { point: p } of saddleCandidates(sample, corners, radiusPx, spacing, relief)) {
      if (accepted.some(([x, y]) => Math.hypot(p[0] - x, p[1] - y) < spacing)) continue;
      accepted.push(p);
      if (accepted.length - peakCount >= Math.ceil(interiorCount * 0.035)) break;
    }
  }
  // Stagger a row of interior points behind the edge segments. At very low
  // detail there aren't enough vertices for a row and a usable interior.
  if (segments > 2 && 6 * (segments - 1) <= interiorCount * 0.8) {
    const insetScale = 1 - 0.8 / segments;
    for (let side = 0; side < 6; side += 1) {
      const a = corners[side], b = corners[(side + 1) % 6];
      for (let j = 0; j < segments - 1 && accepted.length < interiorCount; j += 1) {
        const t = (j + 0.85) / segments;
        const x = (a[0] + (b[0] - a[0]) * t) * insetScale;
        const y = (a[1] + (b[1] - a[1]) * t) * insetScale;
        if (accepted.every(([u, v]) => Math.hypot(u - x, v - y) > spacing * 0.4)) accepted.push([x, y]);
      }
    }
  }
  const points = [...outline, ...accepted];
  const edges = addBreaklines(points, sample, corners, radiusPx, spacing,
    Math.min(pointCount - points.length, Math.floor(interiorCount * 0.3)), relief);
  // Give the triangulator a tiny convex bow along each side so every edge
  // sample survives triangulation. Exported geometry uses the straight sides.
  const triangulationPoints = points.map(([x, y], i) => {
    const t = (i % segments) / segments;
    const scale = i < outline.length ? 1 + 1e-5 * t * (1 - t) : 1;
    return [x * scale, y * scale];
  });
  const heights = points.map(([x, y]) => sample(x, y));
  let faces = triangulate(triangulationPoints, edges);
  function addPoint(p) {
    points.push(p);
    triangulationPoints.push(p);
    heights.push(sample(...p));
  }
  while (points.length < pointCount) {
    const ranked = refinementCandidates(points, heights, faces, grid, spacing, relief);
    const batch = [];
    const batchSize = Math.min(pointCount - points.length, Math.max(1, Math.round(faces.length / 8)), 48);
    for (const { point: p } of ranked) {
      if (points.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < spacing * 0.17)) continue;
      if (batch.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < spacing * 0.5)) continue;
      if (edges.some(([a, b]) => distanceToSegment(p, points[a], points[b]) < spacing * 0.10)) continue;
      batch.push(p);
      if (batch.length === batchSize) break;
    }
    if (batch.length === 0) {
      // Grid exhausted: subdivide the broadest triangle at its centroid.
      let widestArea = 0, center;
      for (const face of faces) {
        const [a, b, c] = face.map((i) => points[i]);
        const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        if (area > widestArea) {
          widestArea = area;
          center = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
        }
      }
      if (!center) throw new Error('Could not refine the terrain mesh.');
      batch.push(center);
    }
    batch.forEach(addPoint);
    faces = triangulate(triangulationPoints, edges);
  }

  if (faces.length !== 2 * points.length - outline.length - 2) throw new Error('Could not triangulate the hexagon boundary.');
  return { points, heights, minElev, maxElev: Math.max(grid.max, ...heights), indices: faces.flat(), featureEdges: edges };
}

export function buildRealTerrain(terrain, { facetCount, baseSize, verticalScale }, surface = simplifyRealTerrain(terrain, facetCount)) {
  const { radiusPx, metersPerPixel } = terrain;
  const { points, heights, minElev, maxElev, indices, featureEdges } = surface;
  const mmPerPx = baseSize / (2 * radiusPx);
  const mmPerMetre = mmPerPx / metersPerPixel;
  const positions = [];
  let topMm = 0;
  points.forEach(([x, y], i) => {
    const z = Math.max(MIN_HEIGHT_MM, (heights[i] - minElev) * mmPerMetre * verticalScale);
    topMm = Math.max(topMm, z);
    // Pixel y grows southwards; the model has north up.
    positions.push(x * mmPerPx, -y * mmPerPx, z);
  });
  // reliefMm is the full climb of the patch; heightMm is what the model really
  // reaches. They differ when the top of the terrain lies on the outline, where
  // the vertical wall cuts it off.
  return {
    positions,
    indices,
    featureEdges,
    footprint: { x: Math.sqrt(3) * radiusPx * mmPerPx, y: 2 * radiusPx * mmPerPx },
    reliefMm: (maxElev - minElev) * mmPerMetre * verticalScale,
    heightMm: topMm,
    minElev,
    maxElev,
    pointCount: points.length,
  };
}
