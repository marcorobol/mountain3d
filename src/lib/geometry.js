import * as THREE from 'three';

// Pure mesh geometry shared by both pages (the invented mountain and the real
// terrain page). Everything here is deterministic and free of DOM access, so it
// is verified headlessly; see the test harness notes in the README.

export function faceCircumcircle(a, b, c, points) {
  const ax = points[a].x, ay = points[a].y;
  const bx = points[b].x, by = points[b].y;
  const cx = points[c].x, cy = points[c].y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-8) return { x: 0, y: 0, r2: -1 };
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  return { x: ux, y: uy, r2: (ux - ax) ** 2 + (uy - ay) ** 2 };
}

export function triangulate(points) {
  const work = points.concat([{ x: -1000, y: -1000 }, { x: 1000, y: -1000 }, { x: 0, y: 1000 }]);
  const superA = points.length, superB = points.length + 1, superC = points.length + 2;
  let triangles = [[superA, superB, superC]];
  points.forEach((point, index) => {
    const bad = triangles.filter((tri) => {
      const circle = faceCircumcircle(tri[0], tri[1], tri[2], work);
      return circle.r2 >= 0 && (point.x - circle.x) ** 2 + (point.y - circle.y) ** 2 <= circle.r2 + 0.001;
    });
    const edgeMap = new Map();
    bad.forEach(([a, b, c]) => [[a, b], [b, c], [c, a]].forEach(([u, v]) => {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeMap.set(key, edgeMap.has(key) ? null : [u, v]);
    }));
    triangles = triangles.filter((tri) => !bad.includes(tri));
    edgeMap.forEach((edge) => { if (edge) triangles.push([edge[0], edge[1], index]); });
  });
  return triangles.filter(([a, b, c]) => a < points.length && b < points.length && c < points.length);
}

export function convexHull(pts) {
  // Andrew's monotone chain. Returns indices into pts in CCW order.
  const order = pts.map((_, i) => i).sort((i, j) => pts[i].x - pts[j].x || pts[i].y - pts[j].y);
  const cross = (o, a, b) => (pts[a].x - pts[o].x) * (pts[b].y - pts[o].y) - (pts[a].y - pts[o].y) * (pts[b].x - pts[o].x);
  const lower = [], upper = [];
  for (const i of order) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop(); lower.push(i); }
  for (let k = order.length - 1; k >= 0; k -= 1) { const i = order[k]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop(); upper.push(i); }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

export function pointInPolygon(x, y, poly, margin = 0) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (!inside || margin <= 0) return inside;
  return poly.every(([ax, ay], i) => {
    const [bx, by] = poly[(i + 1) % poly.length];
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
    return Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay))) >= margin;
  });
}

// Re-wind a heightfield so every face points up; drop zero-area faces.
export function orientFaces(topPositions, topFaces) {
  const faces = [];
  for (let t = 0; t < topFaces.length; t += 3) {
    const tri = [topFaces[t], topFaces[t + 1], topFaces[t + 2]];
    const [A, B, C] = tri.map((i) => [topPositions[i * 3], topPositions[i * 3 + 1]]);
    const area = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
    if (Math.abs(area) < 1e-6) continue;
    faces.push(area > 0 ? tri : [tri[0], tri[2], tri[1]]);
  }
  return faces;
}

// Closed solid with a flat bottom: the outer facets plus a level underside.
// Used for "Fully filled" and whenever no clean hollow shell can be built.
export function makeSolidGeometry(topPositions, topFaces) {
  const count = topPositions.length / 3;
  const P = (i) => [topPositions[i * 3], topPositions[i * 3 + 1], topPositions[i * 3 + 2]];
  const onGround = (i) => P(i)[2] <= 1e-6;
  const faces = orientFaces(topPositions, topFaces);
  // Boundary = mesh topology (edges used by exactly one face).
  const edgeCount = new Map();
  const directed = new Map();
  faces.forEach(([a, b, c]) => [[a, b], [b, c], [c, a]].forEach(([u, v]) => {
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
    if (!directed.has(key)) directed.set(key, [u, v]);
  }));
  const boundary = [...edgeCount.entries()].filter(([, n]) => n === 1).map(([key]) => directed.get(key));
  const boundaryVerts = new Set(boundary.flat());

  // Outer skin, then a bottom copy at Z=0. Boundary vertices that already
  // sit on the ground are shared by both skins, so they meet along the same
  // edge instead of through zero-height walls.
  const positions = topPositions.slice(0, count * 3);
  for (let i = 0; i < count; i += 1) positions.push(P(i)[0], P(i)[1], 0);
  const slot = (i) => (boundaryVerts.has(i) && onGround(i) ? i : i + count);
  const tris = [];
  const pushFace = (ids, facing) => {
    const A = [positions[ids[0] * 3], positions[ids[0] * 3 + 1]];
    const B = [positions[ids[1] * 3], positions[ids[1] * 3 + 1]];
    const C = [positions[ids[2] * 3], positions[ids[2] * 3 + 1]];
    const area = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
    if (Math.abs(area) < 1e-9) return;
    tris.push((area > 0 ? 1 : -1) === facing ? ids : [ids[0], ids[2], ids[1]]);
  };
  faces.forEach((tri) => pushFace(tri, 1));
  // Flat underside. A facet lying entirely on the ground has no thickness
  // and is already closed by its own top face.
  faces.filter((tri) => !tri.every(onGround)).forEach(([a, b, c]) => pushFace([slot(a), slot(b), slot(c)], -1));
  // Side walls only where the outline rises above the ground (imported
  // meshes). They must face away from the model: use the 3D normal, since a
  // wall can be vertical and has no signed XY area.
  const V = (i) => new THREE.Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  const pushWall = (ids) => {
    const [p, q, r] = [V(ids[0]), V(ids[1]), V(ids[2])];
    const normal = new THREE.Vector3().subVectors(q, p).cross(new THREE.Vector3().subVectors(r, p));
    const outward = new THREE.Vector3(q.y - p.y, -(q.x - p.x), 0);
    if (normal.lengthSq() < 1e-12) return;
    tris.push(normal.dot(outward) >= 0 ? ids : [ids[0], ids[2], ids[1]]);
  };
  boundary.forEach(([a, b]) => {
    const aGround = onGround(a), bGround = onGround(b);
    if (aGround && bGround) return;
    if (aGround) pushWall([a, b, b + count]);
    else if (bGround) pushWall([a, b, a + count]);
    else { pushWall([a, b, b + count]); pushWall([a, b + count, a + count]); }
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(tris.flat());
  geometry.computeVertexNormals();
  geometry.userData.outerFaces = faces;
  geometry.userData.filled = true;
  return geometry;
}

// Build a printable hollow shell from the outer terrain mesh.
//
// Every piece is a piece of a heightfield over XY, so nothing can fold or
// self-intersect, and the ceiling is provably below the outer surface:
//   * outer facets   : unchanged, re-wound consistently upward
//   * inner ceiling  : the SAME triangles lowered vertically by
//                      wallThickness / cos(slope)  (~true normal thickness),
//                      clipped to the inside of the mitre-inset polygon B'
//   * ground rim     : flat trapezoids between the ground boundary B and B',
//                      split at the clip crossings so the mesh is watertight
// Ground vertices are shared by both skins, so the result is a closed solid.
//
// If the outline rises above the ground (a real-terrain block), vertical side
// walls join it down to a level ground loop first, and everything else is built
// on that loop exactly as before.
export function makeShellGeometry(topPositions, topFaces, wallThickness) {
  const count = topPositions.length / 3;
  const P = (i) => [topPositions[i * 3], topPositions[i * 3 + 1], topPositions[i * 3 + 2]];
  const area2 = (A, B, C) => (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
  let faces = orientFaces(topPositions, topFaces);

  // 1. Boundary = mesh topology (edges used by exactly one face), never
  //    vertex height: interior vertices may legitimately sit at Z=0.
  const boundaryOf = (fs) => {
    const edgeCount = new Map(), directed = new Map();
    fs.forEach(([a, b, c]) => [[a, b], [b, c], [c, a]].forEach(([u, v]) => {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
      if (!directed.has(key)) directed.set(key, [u, v]);
    }));
    return [...edgeCount.entries()].filter(([, n]) => n === 1).map(([key]) => directed.get(key));
  };
  let boundary = boundaryOf(faces);
  let boundaryVerts = new Set(boundary.flat());
  const onGround = (i) => P(i)[2] <= 1e-6;
  // Flat ears (three boundary vertices, all on the ground) carry no thickness;
  // remove them (their chord simply becomes the new boundary edge). An ear of
  // an outline that rises above the ground is real terrain and stays.
  const kept = faces.filter((tri) => !(tri.every((v) => boundaryVerts.has(v)) && tri.every(onGround)));
  if (kept.length !== faces.length) {
    faces = kept;
    boundary = boundaryOf(faces);
    boundaryVerts = new Set(boundary.flat());
  }
  const next = new Map(boundary);
  const loop = [];
  let cursor = boundary[0]?.[0];
  while (cursor !== undefined && loop.length <= boundary.length) {
    loop.push(cursor);
    cursor = next.get(cursor);
    if (cursor === loop[0]) break;
  }
  if (loop.length !== boundary.length || loop.length < 3) {
    throw new Error('Mountain shell needs a single, closed ground boundary.');
  }
  // The mitre construction below requires a convex loop. Vertices may lie
  // flat on an edge (180 degrees, e.g. the midpoints of a hexagonal outline):
  // only a turn towards the inside is rejected.
  for (let i = 0; i < loop.length; i += 1) {
    const a = P(loop[i]), b = P(loop[(i + 1) % loop.length]), c = P(loop[(i + 2) % loop.length]);
    if (area2(a, b, c) < -1e-9) throw new Error('Mountain shell needs a convex ground boundary.');
  }

  // 2. Mitre-inset the ground loop by exactly wallThickness -> polygon B'.
  // Clip against distinct sides only. Straight-side samples still belong to
  // the outer rim and walls, but don't introduce extra clipping planes.
  const cornerOffsets = loop.map((_, i) => i).filter((i) => area2(
    P(loop[(i - 1 + loop.length) % loop.length]), P(loop[i]), P(loop[(i + 1) % loop.length]),
  ) > 1e-9);
  const corners = cornerOffsets.map((i) => loop[i]);
  const n = corners.length;
  if (n < 3) return makeSolidGeometry(topPositions, topFaces);
  const inner = corners.map((v, i) => {
    const p0 = P(corners[(i - 1 + n) % n]), p1 = P(v), p2 = P(corners[(i + 1) % n]);
    const e1 = [p1[0] - p0[0], p1[1] - p0[1]], e2 = [p2[0] - p1[0], p2[1] - p1[1]];
    const l1 = Math.hypot(e1[0], e1[1]) || 1, l2 = Math.hypot(e2[0], e2[1]) || 1;
    const n1 = [-e1[1] / l1, e1[0] / l1], n2 = [-e2[1] / l2, e2[0] / l2]; // left of travel = interior
    const denom = 1 + n1[0] * n2[0] + n1[1] * n2[1];
    const [ox, oy] = denom < 0.25
      ? [n1[0] * wallThickness, n1[1] * wallThickness]
      : [(n1[0] + n2[0]) * wallThickness / denom, (n1[1] + n2[1]) * wallThickness / denom];
    return [p1[0] + ox, p1[1] + oy];
  });

  // A true inset vertex lies at least wallThickness from every outline edge
  // (that is what "inset" means), and this holds exactly while the outline
  // can still hold a wall that thick. Past that point the vertex-wise mitre
  // polygon turns inside out; it later even looks convex and positive-area
  // again, so only this distance test is reliable. The model is simply solid
  // then.
  const distToEdge = (p, i) => {
    const a = P(corners[i]), b = P(corners[(i + 1) % n]);
    return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
  };
  const insetExists = inner.every((p) => corners.every((_, i) => distToEdge(p, i) >= wallThickness - 1e-6))
    && inner.every((p, i) => Math.hypot(p[0] - inner[(i + 1) % n][0], p[1] - inner[(i + 1) % n][1]) > 1e-4);
  if (!insetExists) return makeSolidGeometry(topPositions, topFaces);

  // 3. Vertical ceiling offset that keeps ~wallThickness of normal material.
  const topGeometry = new THREE.BufferGeometry();
  topGeometry.setAttribute('position', new THREE.Float32BufferAttribute(topPositions, 3));
  topGeometry.setIndex(faces.flat());
  topGeometry.computeVertexNormals();
  const normals = topGeometry.getAttribute('normal');
  const ceilingZ = (i) => {
    if (boundaryVerts.has(i)) return 0;
    const nz = Math.max(0.3, Math.abs(normals.getZ(i)));
    return Math.max(0, P(i)[2] - wallThickness / nz);
  };

  // 4. Vertices: outer skin, inner skin, then rim-boundary vertices (mitre
  //    corners and clip crossings). A boundary vertex that already sits on the
  //    ground is shared by both skins; one that rises above it gets a ground
  //    copy in the inner skin, which is what the rim and the walls are built on.
  const positions = topPositions.slice(0, count * 3);
  for (let i = 0; i < count; i += 1) positions.push(P(i)[0], P(i)[1], ceilingZ(i));
  const slot = (i) => (boundaryVerts.has(i) && onGround(i) ? i : i + count);
  const tris = [];
  const pushFace = (ids, facing) => {
    const A = [positions[ids[0] * 3], positions[ids[0] * 3 + 1]];
    const B = [positions[ids[1] * 3], positions[ids[1] * 3 + 1]];
    const C = [positions[ids[2] * 3], positions[ids[2] * 3 + 1]];
    const area = area2(A, B, C);
    if (Math.abs(area) < 1e-9) return;
    tris.push((area > 0 ? 1 : -1) === facing ? ids : [ids[0], ids[2], ids[1]]);
  };
  faces.forEach((tri) => pushFace(tri, 1));

  // Vertical side walls where the outline rises above the ground (a terrain
  // block): from each boundary edge down to its ground copy. The outer face
  // already walks the edge a -> b, so the wall is the other side of it. A wall
  // can be vertical, so orient it with its 3D normal, not a signed XY area.
  const V = (i) => new THREE.Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  const pushWall = (ids) => {
    const [p, q, r] = [V(ids[0]), V(ids[1]), V(ids[2])];
    const normal = new THREE.Vector3().subVectors(q, p).cross(new THREE.Vector3().subVectors(r, p));
    const outward = new THREE.Vector3(q.y - p.y, -(q.x - p.x), 0);
    if (normal.lengthSq() < 1e-12) return;
    tris.push(normal.dot(outward) >= 0 ? ids : [ids[0], ids[2], ids[1]]);
  };
  boundary.forEach(([a, b]) => {
    if (onGround(a) && onGround(b)) return;
    const ga = slot(a), gb = slot(b);
    pushWall([a, b, gb]);
    pushWall([a, gb, ga]);
  });

  // Every vertex on the rim's inner boundary B' comes from ONE registry keyed
  // by position, so a mitre corner and a clip crossing that lands on it are
  // the same vertex everywhere (otherwise seams open up or faces duplicate).
  const boundaryIndex = new Map();
  const boundaryVertex = (x, y) => {
    let cx = x, cy = y;
    for (const [mx, my] of inner) {
      if (Math.hypot(mx - x, my - y) < 0.01) { cx = mx; cy = my; break; }
    }
    const key = `${Math.round(cx * 1e4)}:${Math.round(cy * 1e4)}`;
    if (!boundaryIndex.has(key)) {
      positions.push(cx, cy, 0);
      boundaryIndex.set(key, positions.length / 3 - 1);
    }
    return { idx: boundaryIndex.get(key), x: cx, y: cy };
  };
  const insetIndex = inner.map(([x, y]) => boundaryVertex(x, y).idx);
  const cornerSet = new Set(insetIndex);
  const edgeCrossings = inner.map(() => []);
  const crossing = (x, y, edge) => {
    const v = boundaryVertex(x, y);
    // Corners are the ends of the rim strips already; never split there.
    if (!cornerSet.has(v.idx) && !edgeCrossings[edge].some((c) => c.idx === v.idx)) {
      const [ax, ay] = inner[edge], [bx, by] = inner[(edge + 1) % n];
      const t = ((v.x - ax) * (bx - ax) + (v.y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1);
      edgeCrossings[edge].push({ idx: v.idx, t });
    }
    return v.idx;
  };

  // 5. Ceiling: clip each lowered triangle to the inside of B' (Sutherland-
  //    Hodgman; both inputs are convex so the result is a convex polygon).
  faces.forEach((tri) => {
    let poly = tri.map((v) => ({ x: P(v)[0], y: P(v)[1], idx: slot(v), line: -1 }));
    for (let i = 0; i < n && poly.length; i += 1) {
      const [ax, ay] = inner[i], [bx, by] = inner[(i + 1) % n];
      const side = (p) => (bx - ax) * (p.y - ay) - (by - ay) * (p.x - ax);
      const input = poly;
      poly = [];
      for (let j = 0; j < input.length; j += 1) {
        const cur = input[j], prev = input[(j - 1 + input.length) % input.length];
        const sc = side(cur), sp = side(prev);
        const cut = () => {
          const t = sp / (sp - sc);
          return { x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t, idx: -1, line: i };
        };
        if (sc >= 0) {
          if (sp < 0) poly.push(cut());
          poly.push(cur);
        } else if (sp >= 0) {
          poly.push(cut());
        }
      }
    }
    // Drop collinear spike vertices (e.g. a corner that Sutherland-Hodgman
    // emits where a triangle edge passes just beside it). They carry no area
    // and would otherwise make fan triangles degenerate.
    let removed = true;
    while (removed && poly.length > 3) {
      removed = false;
      for (let k = 0; k < poly.length; k += 1) {
        const A = poly[(k - 1 + poly.length) % poly.length], B = poly[k], C = poly[(k + 1) % poly.length];
        const abx = B.x - A.x, aby = B.y - A.y, bcx = C.x - B.x, bcy = C.y - B.y;
        const cross = abx * bcy - aby * bcx;
        const len = Math.hypot(abx, aby) * Math.hypot(bcx, bcy) || 1;
        if (Math.abs(cross) / len < 1e-9) { poly.splice(k, 1); removed = true; break; }
      }
    }
    let area = 0;
    for (let k = 0; k < poly.length; k += 1) {
      const q = poly[(k + 1) % poly.length];
      area += poly[k].x * q.y - q.x * poly[k].y;
    }
    if (poly.length < 3 || Math.abs(area) < 1e-9) return;
    // Only now register the crossings that actually survived the clip.
    poly = poly.map((p) => (p.idx >= 0 ? p : { ...p, idx: crossing(p.x, p.y, p.line) }));
    // Fan from the vertex with the sharpest turn: never collinear, so no
    // degenerate fan triangles can be produced.
    let start = 0, best = -1;
    for (let k = 0; k < poly.length; k += 1) {
      const A = poly[(k - 1 + poly.length) % poly.length], B = poly[k], C = poly[(k + 1) % poly.length];
      const c = Math.abs((B.x - A.x) * (C.y - B.y) - (B.y - A.y) * (C.x - B.x));
      if (c > best) { best = c; start = k; }
    }
    for (let k = 1; k + 1 < poly.length; k += 1) pushFace([poly[start].idx, poly[(start + k) % poly.length].idx, poly[(start + k + 1) % poly.length].idx], -1);
  });

  // 6. Ground rim: one flat trapezoid per boundary edge, inner edge split
  //    at the crossings recorded above so it matches the ceiling exactly.
  for (let i = 0; i < n; i += 1) {
    const start = cornerOffsets[i];
    const end = i + 1 < n ? cornerOffsets[i + 1] : cornerOffsets[0] + loop.length;
    const ground = Array.from({ length: end - start + 1 }, (_, j) => slot(loop[(start + j) % loop.length]));
    const cuts = [insetIndex[(i + 1) % n], ...edgeCrossings[i].sort((a, b) => b.t - a.t).map((c) => c.idx), insetIndex[i]];
    for (let j = 0; j + 1 < ground.length; j += 1) pushFace([ground[j], ground[j + 1], cuts[0]], -1);
    for (let j = 0; j + 1 < cuts.length; j += 1) pushFace([ground[0], cuts[j], cuts[j + 1]], -1);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(tris.flat());
  geometry.computeVertexNormals();
  // Exposed for the UI: a shell whose ceiling has reached the ground
  // everywhere is a solid in all but name.
  geometry.userData.filled = faces.length > 0 && faces.every((tri) => tri.every((v) => ceilingZ(v) <= 1e-6));
  geometry.userData.outerFaces = faces;
  return geometry;
}
