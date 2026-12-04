import triangulate from 'cdt2d';

const DEPTH = 0.6;
const BASE = 1.2;
const HEIGHT = 4;
const TOP_CLEARANCE = 0.8;
const TIP_OFFSET = 8;

// Simple, single-outline block glyphs in millimetres, seen from outside.
const glyphs = {
  N: [[0, 0], [.8, 0], [.8, 2.58], [2.28, 0], [3.1, 0], [3.1, 4], [2.3, 4], [2.3, 1.42], [.82, 4], [0, 4]],
  S: [[0, 0], [3.1, 0], [3.1, 2.4], [.8, 2.4], [.8, 3.2], [3.1, 3.2], [3.1, 4], [0, 4], [0, 1.6], [2.3, 1.6], [2.3, .8], [0, .8]],
  W: [[0, 4], [.84, 4], [1.32, 1.44], [1.95, 3.2], [2.75, 3.2], [3.38, 1.44], [3.86, 4], [4.7, 4], [3.91, 0], [3.04, 0], [2.35, 1.92], [1.66, 0], [.79, 0]],
  E: [[0, 0], [3, 0], [3, .8], [.8, .8], [.8, 1.6], [2.55, 1.6], [2.55, 2.4], [.8, 2.4], [.8, 3.2], [3, 3.2], [3, 4], [0, 4]],
};

const loopEdges = (size, offset = 0) => Array.from({ length: size }, (_, i) => [offset + i, offset + (i + 1) % size]);
const signedArea2 = (loop) => loop.reduce((sum, [x, y], i) => {
  const [u, v] = loop[(i + 1) % loop.length];
  return sum + x * v - y * u;
}, 0);

// Trace the exposed edges of a five-row block font. Cancelling shared cell
// edges leaves CCW stroke outlines and clockwise counters (e.g. inside 0).
const digits = {
  0: ['111', '101', '101', '101', '111'],
  1: ['110', '010', '010', '010', '111'],
  2: ['111', '001', '111', '100', '111'],
  3: ['111', '001', '111', '001', '111'],
  4: ['101', '101', '111', '001', '001'],
  5: ['111', '100', '111', '001', '111'],
  6: ['111', '100', '111', '101', '111'],
  7: ['111', '001', '001', '001', '001'],
  8: ['111', '101', '111', '101', '111'],
  9: ['111', '101', '111', '001', '111'],
  ':': ['0', '1', '0', '1', '0'],
  ',': ['00', '00', '00', '11', '10'],
  '.': ['0', '0', '0', '0', '1'],
  '-': ['000', '000', '111', '000', '000'],
};

function cellOutlines(rows) {
  const edges = new Map();
  rows.forEach((row, i) => [...row].forEach((filled, x) => {
    if (filled !== '1') return;
    const y = rows.length - 1 - i;
    const square = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
    for (const [a, b] of loopEdges(4)) {
      const start = square[a].join(','), end = square[b].join(',');
      if (!edges.delete(`${end}/${start}`)) edges.set(`${start}/${end}`, [start, end]);
    }
  }));
  const next = new Map(edges.values());
  const outlines = [];
  while (next.size) {
    const start = next.keys().next().value;
    let node = start;
    const loop = [];
    do {
      loop.push(node.split(',').map(Number));
      const end = next.get(node);
      next.delete(node);
      node = end;
    } while (node !== start);
    outlines.push(loop.filter(([x, y], i) => {
      const [ax, ay] = loop[(i + loop.length - 1) % loop.length], [bx, by] = loop[(i + 1) % loop.length];
      return (x - ax) * (by - y) !== (y - ay) * (bx - x);
    }));
  }
  return outlines;
}

const scaleFont = Object.fromEntries(Object.entries(digits).map(([char, rows]) =>
  [char, { width: rows[0].length, outlines: cellOutlines(rows) }]));
const scaleFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });

export function blockTextOutlines(text, height) {
  const cell = height / 5;
  let offset = 0;
  return [...text].flatMap((char) => {
    const { width, outlines } = scaleFont[char];
    const placed = outlines.map((loop) => loop.map(([x, y]) => [(x + offset) * cell, y * cell]));
    offset += width + 1;
    return placed;
  });
}

function clip(poly, axis, bound, sign) {
  const out = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[(i + poly.length - 1) % poly.length], b = poly[i];
    const da = sign * (a[axis] - bound), db = sign * (b[axis] - bound);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      out.push(a.map((value, j) => value + t * (b[j] - value)));
    }
    if (db >= 0) out.push(b);
  }
  return out;
}

// Check the actual terrain triangles over the entire cut, not just the
// heights at its opening. A steep slope just inside the wall could expose it.
function hasRoom(faces, project, left, right) {
  const clearance = BASE + HEIGHT + TOP_CLEARANCE;
  for (const face of faces) {
    const triangle = face.map(project);
    if (triangle.every((p) => p[2] >= clearance)) continue;
    const strip = clip(clip(triangle, 0, left, 1), 0, right, -1);
    if (clip(clip(strip, 1, -1e-8, 1), 1, DEPTH, -1).some((p) => p[2] < clearance)) return false;
  }
  return true;
}

// Real terrain starts with six equal-length sides in counterclockwise order,
// beginning at the north tip. The wall is triangulated around a glyph hole,
// then connected to its recessed floor; no terrain or underside edges move.
export function compassWallDetails(segments, horizontalScale) {
  const scale = Number.isFinite(horizontalScale) && horizontalScale > 0 ? blockTextOutlines(`1:${scaleFormat.format(horizontalScale)}`, HEIGHT) : null;
  return (positions, tris, boundary, groundIndex, faces) => {
    const next = new Map(boundary);
    const replaced = new Set(), marks = [];
    const cut = (mark, outlines, side, at) => {
      const path = Array.from({ length: segments + 1 }, (_, i) => (side * segments + i) % (6 * segments));
      if (replaced.has(path[0])) return false;
      if (path.slice(0, -1).some((v, i) => next.get(v) !== path[i + 1]) || path.some((v) => groundIndex(v) === v)) return false;
      const start = path[0] * 3, end = path.at(-1) * 3;
      const x = positions[start], y = positions[start + 1];
      const dx = positions[end] - x, dy = positions[end + 1] - y;
      const length = Math.hypot(dx, dy), ux = dx / length, uy = dy / length;
      const project = (i) => {
        const px = positions[i * 3] - x, py = positions[i * 3 + 1] - y;
        return [px * ux + py * uy, -px * uy + py * ux, positions[i * 3 + 2]];
      };
      const width = Math.max(...outlines.flat().map(([u]) => u));
      const left = at(length) - width / 2;
      if (left < 2 || left + width > length - 2 || !hasRoom(faces, project, left, left + width)) return false;
      const glyph = [], hole = [];
      for (const loop of outlines) {
        hole.push(...loopEdges(loop.length, glyph.length));
        glyph.push(...loop.map(([u, z]) => [u + left, z + BASE]));
      }
      const rim = [...path.map(groundIndex), ...path.slice().reverse()];
      const profile = rim.map((v) => {
        const [u, , z] = project(v);
        return [u, z];
      });
      const wallProfile = [...profile, ...glyph];
      const wall = triangulate(wallProfile, [...loopEdges(rim.length), ...hole.map(([i, j]) => [i + rim.length, j + rim.length])], { exterior: false });
      const floor = triangulate(glyph, hole, { exterior: false });
      if (wall.length + floor.length !== rim.length + 2 * glyph.length - 2) return false;
      const addGlyph = (depth) => glyph.map(([u, z]) => {
        positions.push(x + ux * u - uy * depth, y + uy * u + ux * depth, z);
        return positions.length / 3 - 1;
      });
      const opening = addGlyph(0), inset = addGlyph(DEPTH);
      const wallIndices = [...rim, ...opening];
      const area = (points, [a, b, c]) => (points[b][0] - points[a][0]) * (points[c][1] - points[a][1])
        - (points[b][1] - points[a][1]) * (points[c][0] - points[a][0]);
      const emit = (triangles, points, indices) => triangles.forEach(([a, b, c]) => {
        tris.push((area(points, [a, b, c]) > 0 ? [a, b, c] : [a, c, b]).map((i) => indices[i]));
      });
      emit(wall, wallProfile, wallIndices);
      emit(floor, glyph, inset);
      for (const [i, j] of hole) {
        tris.push([opening[i], opening[j], inset[j]], [opening[i], inset[j], inset[i]]);
      }
      path.slice(0, -1).forEach((v) => replaced.add(v));
      marks.push(mark);
      return true;
    };
    const nearStart = () => TIP_OFFSET, nearEnd = (length) => length - TIP_OFFSET;
    const middle = (length) => length / 2;
    const letter = (char, side, at) => {
      const glyph = glyphs[char];
      return cut(char, [signedArea2(glyph) > 0 ? glyph : glyph.slice().reverse()], side, at);
    };
    letter('N', 0, nearStart) || letter('N', 5, nearEnd);
    letter('S', 3, nearStart) || letter('S', 2, nearEnd);
    letter('W', 1, middle);
    letter('E', 4, middle);
    if (scale) [2, 5, 0, 3, 1, 4].some((side) => cut('horizontal scale', scale, side, middle));
    return { replaced, marks };
  };
}
