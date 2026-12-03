<script>
  import { onMount } from 'svelte';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

  let viewport;
  let renderer;
  let scene;
  let camera;
  let controls;
  let model = new THREE.Group();
  let animationFrame;
  let mounted = false;
  let exportMesh = null;
  let printableStlMesh = null;
  let importedTop = null;
  let fileInput;
  // Slider ranges of every model setting: [min, max, step]. Shared by the
  // sliders in the markup and by the shareable-link validation.
  const limits = {
    baseSize: [200, 500, 10],
    mountainHeight: [50, 220, 2],
    facetCount: [6, 70, 1],
    randomSeed: [1, 9999, 1],
    roughness: [0, 0.8, 0.05],
    shellThickness: [5, 150, 1],
    secondarySummits: [0, 3, 1],
    summitSeparation: [45, 110, 5],
  };
  const defaultSettings = {
    baseSize: 300,
    mountainHeight: 108,
    facetCount: 30,
    randomSeed: 17,
    roughness: 0.35,
    shellThickness: 10,
    secondarySummits: 1,
    summitSeparation: 72,
    fullyFilled: false,
  };
  // Every model setting is always written to the query string, so a shared
  // link reproduces the exact model even if the defaults change later on.
  // (The printer bed is a personal preference and stays out of the link.)
  const shareParams = { s: 'baseSize', h: 'mountainHeight', f: 'facetCount', v: 'randomSeed', r: 'roughness', w: 'shellThickness', p: 'secondarySummits', d: 'summitSeparation', solid: 'fullyFilled' };

  function clampToStep(value, [min, max, step]) {
    return Math.min(max, Math.max(min, min + Math.round((value - min) / step) * step));
  }

  // Unknown, missing or out-of-range parameters fall back to the defaults,
  // so a hand-edited link can never break the page.
  function settingsFromUrl() {
    const query = new URLSearchParams(window.location.search);
    const parsed = {};
    Object.entries(shareParams).forEach(([key, name]) => {
      const raw = query.get(key);
      if (raw === null || raw.trim() === '') return;
      if (name === 'fullyFilled') {
        const flag = raw.trim().toLowerCase();
        parsed[name] = flag === '1' || flag === 'true';
        return;
      }
      if (!Number.isFinite(Number(raw))) return;
      parsed[name] = clampToStep(Number(raw), limits[name]);
    });
    if ('roughness' in parsed) parsed.roughness = Math.round(parsed.roughness * 100) / 100;
    return parsed;
  }

  function shareUrl() {
    const query = new URLSearchParams();
    Object.entries(shareParams).forEach(([key, name]) => {
      const value = name === 'roughness' ? settings[name].toFixed(2) : name === 'fullyFilled' ? (settings[name] ? '1' : '0') : String(settings[name]);
      query.set(key, value);
    });
    return `${window.location.origin}${window.location.pathname}?${query}`;
  }

  // Export file names carry the same values as the share link, in the same
  // order, prefixed with the local date, so a downloaded file always maps back
  // to the exact model. Only filename-safe characters: "&" and "=" become "_",
  // and the variation is written as a percent to avoid a second dot.
  function exportBaseName() {
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const tokens = Object.entries(shareParams).map(([key, name]) => {
      const value = name === 'roughness' ? String(Math.round(settings[name] * 100)) : name === 'fullyFilled' ? (settings[name] ? '1' : '0') : String(settings[name]);
      return `${key}${value}`;
    });
    return `m3d_${date}_${tokens.join('_')}`;
  }

  let settings = { ...defaultSettings, ...settingsFromUrl() };
  // Real footprint of the built model in mm (the terrain is elliptical, so
  // baseSize refers to its longest side).
  let footprint = { x: 0, y: 0 };
  // Seeds of the variants left behind by "New variant", newest last.
  let seedHistory = [];
  // True when the built model has no cavity: "Fully filled" is on, or the
  // shell thickness has grown past what the model can hold.
  let solidModel = false;

  // Hollow shell by default; a guaranteed solid when "Fully filled" is on, and
  // as a fallback whenever no clean shell can be built.
  function buildPrintGeometry(positions, indices, label) {
    let geometry;
    if (settings.fullyFilled) {
      geometry = makeSolidGeometry(positions, indices);
    } else {
      try {
        geometry = makeShellGeometry(positions, indices, settings.shellThickness);
      } catch (error) {
        console.warn(`${label} shell fallback to solid:`, error.message);
        geometry = makeSolidGeometry(positions, indices);
      }
    }
    solidModel = geometry.userData.filled;
    return geometry;
  }

  const colors = {
    terrain: new THREE.Color('#a9c8b7'),
    terrainHigh: new THREE.Color('#f0d7a1'),
  };

  function terrainHeight(x, y, maxHeight) {
    const footprint = Math.max(0, 1 - (x / 116) ** 2 - (y / 106) ** 2) ** 0.72;
    const summit = 0.9 * Math.exp(-(((x + 35) / 58) ** 2) - (((y - 30) / 52) ** 2));
    const secondary = 0.42 * Math.exp(-(((x - 70) / 68) ** 2) - (((y + 60) / 42) ** 2));
    const ridge = 0.25 * Math.exp(-(((y - 0.52 * x - 8) / 18) ** 2)) * Math.exp(-(((x + 5) / 145) ** 2));
    const bowl = 0.23 * Math.exp(-(((x - 55) / 45) ** 2) - (((y + 8) / 34) ** 2));
    const gully = 0.3 * Math.exp(-(((x - 5) / 20) ** 2)) * Math.exp(-(((y + 55) / 75) ** 2));
    const shoulder = 0.12 * Math.sin((x + y) / 24) * footprint;
    return maxHeight * Math.min(1, Math.max(0, summit + secondary + ridge - bowl - gully + shoulder)) * footprint;
  }

  function seededRandom(seed) {
    let value = seed >>> 0;
    return () => {
      value = (1664525 * value + 1013904223) >>> 0;
      return value / 4294967296;
    };
  }

  function faceCircumcircle(a, b, c, points) {
    const ax = points[a].x, ay = points[a].y;
    const bx = points[b].x, by = points[b].y;
    const cx = points[c].x, cy = points[c].y;
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-8) return { x: 0, y: 0, r2: -1 };
    const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
    const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
    return { x: ux, y: uy, r2: (ux - ax) ** 2 + (uy - ay) ** 2 };
  }

  function triangulate(points) {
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

  function convexHull(pts) {
    // Andrew's monotone chain. Returns indices into pts in CCW order.
    const order = pts.map((_, i) => i).sort((i, j) => pts[i].x - pts[j].x || pts[i].y - pts[j].y);
    const cross = (o, a, b) => (pts[a].x - pts[o].x) * (pts[b].y - pts[o].y) - (pts[a].y - pts[o].y) * (pts[b].x - pts[o].x);
    const lower = [], upper = [];
    for (const i of order) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop(); lower.push(i); }
    for (let k = order.length - 1; k >= 0; k -= 1) { const i = order[k]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop(); upper.push(i); }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function pointInPolygon(x, y, poly, margin = 0) {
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
  function orientFaces(topPositions, topFaces) {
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
  function makeSolidGeometry(topPositions, topFaces) {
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

  function makeShellGeometry(topPositions, topFaces, wallThickness) {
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
    // Flat ears made of three boundary vertices carry no thickness; remove
    // them (their chord simply becomes the new boundary edge).
    const kept = faces.filter((tri) => !tri.every((v) => boundaryVerts.has(v)));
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
    if (loop.length !== boundary.length || loop.length < 3 || !loop.every((v) => P(v)[2] <= 1e-6)) {
      throw new Error('Mountain shell needs a single, level ground boundary.');
    }
    // The mitre construction below requires a convex ground loop.
    for (let i = 0; i < loop.length; i += 1) {
      const a = P(loop[i]), b = P(loop[(i + 1) % loop.length]), c = P(loop[(i + 2) % loop.length]);
      if (area2(a, b, c) <= 1e-9) throw new Error('Mountain shell needs a convex ground boundary.');
    }

    // 2. Mitre-inset the ground loop by exactly wallThickness -> polygon B'.
    const n = loop.length;
    const inner = loop.map((v, i) => {
      const p0 = P(loop[(i - 1 + n) % n]), p1 = P(v), p2 = P(loop[(i + 1) % n]);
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
      const a = P(loop[i]), b = P(loop[(i + 1) % n]);
      return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    };
    const insetExists = inner.every((p) => loop.every((_, i) => distToEdge(p, i) >= wallThickness - 1e-6));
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

    // 4. Vertices: outer skin, inner skin (boundary vertices are shared), then
    //    rim-boundary vertices (mitre corners and clip crossings).
    const positions = topPositions.slice(0, count * 3);
    for (let i = 0; i < count; i += 1) positions.push(P(i)[0], P(i)[1], ceilingZ(i));
    const slot = (i) => (boundaryVerts.has(i) ? i : i + count);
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
      const poly = [loop[i], loop[(i + 1) % n], insetIndex[(i + 1) % n], ...edgeCrossings[i].sort((a, b) => b.t - a.t).map((c) => c.idx), insetIndex[i]];
      for (let k = 1; k + 1 < poly.length; k += 1) pushFace([poly[0], poly[k], poly[k + 1]], -1);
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

  function geometryForStl(geometry) {
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex();
    return {
      positions: Array.from(position.array),
      indices: index ? Array.from(index.array) : Array.from({ length: position.count }, (_, value) => value),
    };
  }

  function generateSecondarySummits(random) {
    const summits = [];
    const main = { x: -35, y: 30 };
    let attempts = 0;
    while (summits.length < settings.secondarySummits && attempts < 300) {
      attempts += 1;
      const candidate = { x: (random() * 2 - 1) * 78, y: (random() * 2 - 1) * 68 };
      if ((candidate.x / 104) ** 2 + (candidate.y / 90) ** 2 > 0.78) continue;
      if (Math.hypot(candidate.x - main.x, candidate.y - main.y) < settings.summitSeparation) continue;
      if (summits.some((summit) => Math.hypot(candidate.x - summit.x, candidate.y - summit.y) < settings.summitSeparation)) continue;
      summits.push(candidate);
    }
    return summits;
  }

  function makeAngleSprite(angle) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#17221f';
    context.font = '700 32px Manrope, Arial, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(`${angle}°`, canvas.width / 2, canvas.height / 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    // Depth testing prevents labels on far/hidden facets from being visible
    // through the mountain.
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: true, depthWrite: false }));
    sprite.scale.set(13, 6.5, 1);
    sprite.renderOrder = 5;
    return sprite;
  }

  function makeTerrain() {
    if (importedTop) return makeImportedTerrain();
    const random = seededRandom(settings.randomSeed);
    // The boundary is a level ground line. It uses fewer points for very
    // sparse models, allowing a genuinely low facet count.
    const boundaryCount = Math.max(5, Math.min(9, Math.ceil(settings.facetCount / 3)));
    const pointCount = Math.max(boundaryCount + 2, Math.ceil((settings.facetCount + 2 + boundaryCount) / 2));
    const points = [];
    // Ground boundary: candidates on an ellipse, reduced to their convex hull
    // so the margin is a clean convex polygon and every other point lies
    // strictly inside it. This is what makes a level, closed rim possible.
    const candidates = [];
    for (let i = 0; i < boundaryCount; i += 1) {
      const angle = (i / boundaryCount) * Math.PI * 2;
      const radius = 0.94 + (random() - 0.5) * 0.08;
      candidates.push({ x: Math.cos(angle) * 122 * radius, y: Math.sin(angle) * 108 * radius });
    }
    const hull = convexHull(candidates);
    hull.forEach((i) => points.push({ ...candidates[i], ground: true }));
    const polygon = hull.map((i) => [candidates[i].x, candidates[i].y]);
    // baseSize is the longest side of the footprint: scale the plan view so the
    // real extent matches it exactly, whatever the random margin jitter.
    const hullX = hull.map((i) => candidates[i].x), hullY = hull.map((i) => candidates[i].y);
    const nominalW = Math.max(...hullX) - Math.min(...hullX), nominalH = Math.max(...hullY) - Math.min(...hullY);
    const scale = settings.baseSize / Math.max(nominalW, nominalH);
    footprint = { x: nominalW * scale, y: nominalH * scale };
    const fits = (p, margin = 4) => pointInPolygon(p.x, p.y, polygon, margin);
    const ensureInside = (p) => { let s = 1; while (!fits({ x: p.x * s, y: p.y * s }) && s > 0.3) s *= 0.92; p.x *= s; p.y *= s; return p; };
    const secondarySummits = generateSecondarySummits(random).map(ensureInside);
    const landmarkPool = [[-38, 48], [28, 4], [-62, 15], [-72, -52], [4, -58]];
    const permittedLandmarks = Math.max(2, pointCount - boundaryCount);
    const landmarks = [...landmarkPool.slice(0, permittedLandmarks), ...secondarySummits.map(({ x, y }) => [x, y])].slice(0, permittedLandmarks);
    landmarks.forEach(([x, y]) => points.push(ensureInside({ x, y })));
    while (points.length < pointCount + boundaryCount) {
      const x = (random() * 2 - 1) * 112;
      const y = (random() * 2 - 1) * 98;
      if (fits({ x, y })) points.push({ x, y });
    }
    const triangles = triangulate(points);
    const positions = [];
    const colorsArray = [];
    const indices = [];
    points.forEach((point) => {
      const minorPeakHeight = secondarySummits.reduce((total, summit) => total + 0.48 * settings.mountainHeight * Math.exp(-(((point.x - summit.x) / 31) ** 2 + ((point.y - summit.y) / 28) ** 2)), 0);
      const h = point.ground ? 0 : (terrainHeight(point.x, point.y, settings.mountainHeight) + minorPeakHeight) * (1 + settings.roughness * (random() - 0.5));
      // Every margin vertex is exactly Z=0, independent of random variation.
      // Interior vertices keep a small minimum height so no facet can become a
      // zero-thickness sheet where the terrain meets the ground.
      positions.push(point.x * scale, point.y * scale, point.ground ? 0 : Math.max(1.5, h));
      const t = Math.min(1, h / settings.mountainHeight);
      colorsArray.push(colors.terrain.r * (1 - t) + colors.terrainHigh.r * t, colors.terrain.g * (1 - t) + colors.terrainHigh.g * t, colors.terrain.b * (1 - t) + colors.terrainHigh.b * t);
    });
    // Delaunay covers exactly the convex hull, so every triangle belongs.
    // (The former centroid / z-sum filters created elevated boundary vertices
    // and broke the rim.)
    triangles.forEach(([a, b, c]) => indices.push(a, b, c));
    const geometry = buildPrintGeometry(positions, indices, 'Mountain');
    const facetTriangles = geometry.userData.outerFaces;
    geometry.computeBoundingSphere();
    // Keep an explicit base color as a reliable fallback across WebGL color
    // management settings; the vertex colors still provide subtle elevation
    // variation when supported by the renderer.
    const terrainMaterial = new THREE.MeshStandardMaterial({
      color: '#b7d0bc',
      vertexColors: false,
      flatShading: true,
      roughness: 0.8,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const terrain = new THREE.Mesh(geometry, terrainMaterial);
    terrain.name = 'Mountain terrain';
    terrain.renderOrder = 1;
    terrain.frustumCulled = false;
    const edgeMaterial = new THREE.LineBasicMaterial({ color: '#30463f', transparent: true, opacity: 0.82 });
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 1), edgeMaterial);
    edges.name = 'Low-poly facet edges';
    edges.renderOrder = 3;
    terrain.add(edges);
    const positionAttribute = geometry.getAttribute('position');
    facetTriangles.forEach(([ia, ib, ic]) => {
      const a = new THREE.Vector3().fromBufferAttribute(positionAttribute, ia);
      const b = new THREE.Vector3().fromBufferAttribute(positionAttribute, ib);
      const c = new THREE.Vector3().fromBufferAttribute(positionAttribute, ic);
      const normal = new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3());
      if (normal.z < 0) normal.negate();
      const angle = Math.round(THREE.MathUtils.radToDeg(Math.atan2(Math.hypot(normal.x, normal.y), Math.abs(normal.z))));
      const center = a.clone().add(b).add(c).multiplyScalar(1 / 3).addScaledVector(normal, 2.0);
      const label = makeAngleSprite(angle);
      label.position.copy(center);
      terrain.add(label);
    });
    model.add(terrain);
    exportMesh = {
      format: 'mountain3d-json',
      version: 2,
      units: 'mm',
      settings: { ...settings },
      secondarySummits,
      vertices: positions.slice(),
      faces: indices.slice(),
    };
    printableStlMesh = geometryForStl(geometry);
    return { segments: 0, heights: [] };
  }

  function makeImportedTerrain() {
    const positions = importedTop.vertices.slice();
    const indices = importedTop.faces.slice();
    const xs = [], ys = [];
    for (let i = 0; i < positions.length; i += 3) { xs.push(positions[i]); ys.push(positions[i + 1]); }
    footprint = { x: Math.max(...xs) - Math.min(...xs), y: Math.max(...ys) - Math.min(...ys) };
    const facets = [];
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
      facets.push([a, b, c]);
    }
    const geometry = buildPrintGeometry(positions, indices, 'Imported mountain');
    geometry.computeBoundingSphere();
    const terrain = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#b7d0bc', flatShading: true, roughness: 0.8, metalness: 0, side: THREE.DoubleSide }));
    terrain.name = 'Imported mountain terrain';
    terrain.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 1), new THREE.LineBasicMaterial({ color: '#30463f', transparent: true, opacity: 0.82 })));
    const attribute = geometry.getAttribute('position');
    facets.forEach(([ia, ib, ic]) => {
      const a = new THREE.Vector3().fromBufferAttribute(attribute, ia);
      const b = new THREE.Vector3().fromBufferAttribute(attribute, ib);
      const c = new THREE.Vector3().fromBufferAttribute(attribute, ic);
      const normal = new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3());
      if (normal.z < 0) normal.negate();
      const angle = Math.round(THREE.MathUtils.radToDeg(Math.atan2(Math.hypot(normal.x, normal.y), Math.abs(normal.z))));
      const label = makeAngleSprite(angle);
      label.position.copy(a.add(b).add(c).multiplyScalar(1 / 3).addScaledVector(normal, 2));
      terrain.add(label);
    });
    model.add(terrain);
    exportMesh = { format: 'mountain3d-json', version: 2, units: 'mm', settings: { ...settings }, vertices: positions, faces: indices };
    printableStlMesh = geometryForStl(geometry);
    return { segments: 0, heights: [] };
  }

  function exportForBlender() {
    if (!exportMesh) return;
    const blob = new Blob([JSON.stringify(exportMesh, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${exportBaseName()}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function exportPrintableStl() {
    if (!printableStlMesh) return;
    const { positions, indices } = printableStlMesh;
    const faceCount = indices.length / 3;
    const buffer = new ArrayBuffer(84 + faceCount * 50);
    const bytes = new Uint8Array(buffer);
    const header = new TextEncoder().encode('Mountain 3D printable hollow shell - millimetres');
    bytes.set(header.slice(0, 80));
    const view = new DataView(buffer);
    view.setUint32(80, faceCount, true);
    let offset = 84;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
      const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
      const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const length = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) || 1;
      [
        (uy * vz - uz * vy) / length, (uz * vx - ux * vz) / length, (ux * vy - uy * vx) / length,
        ax, ay, az, bx, by, bz, cx, cy, cz,
      ].forEach((value) => { view.setFloat32(offset, value, true); offset += 4; });
      view.setUint16(offset, 0, true);
      offset += 2;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buffer], { type: 'model/stl' }));
    link.download = `${exportBaseName()}.stl`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function triggerImport() {
    fileInput?.click();
  }

  function importFromJson(event) {
    const [file] = event.target.files;
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (data.format !== 'mountain3d-json' || ![1, 2].includes(data.version) || !Array.isArray(data.vertices) || !Array.isArray(data.faces)) throw new Error('Unsupported Mountain 3D JSON file.');
        if (data.vertices.length % 3 || data.faces.length % 3) throw new Error('Malformed mesh data.');
        importedTop = { vertices: data.vertices, faces: data.faces };
        // Only known settings are taken from the file, so a key that was
        // retired (or never existed) cannot sneak back in.
        const imported = Object.fromEntries(Object.entries(data.settings ?? {}).filter(([key]) => key in defaultSettings));
        settings = { ...settings, ...imported };
        seedHistory = [];
        rebuild();
      } catch (error) {
        window.alert(`Import failed: ${error.message}`);
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  }


  function clearModel() {
    while (model.children.length) {
      const child = model.children.pop();
      child.traverse((object) => {
        if (object.geometry) object.geometry.dispose();
        if (object.material) {
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((material) => material.dispose());
        }
      });
    }
    if (model.parent) model.parent.remove(model);
  }

  function rebuild() {
    if (!mounted || !scene) return;
    clearModel();
    model = new THREE.Group();
    scene.add(model);
    makeTerrain();
    syncShareUrl();
  }

  let shareTimer;
  // Keep the address bar in step with the model. Debounced because browsers
  // limit history calls; replaceState keeps the browser history clean. An
  // imported JSON model cannot travel in a link, so the query is cleared
  // instead of leaving a misleading one behind.
  function syncShareUrl() {
    clearTimeout(shareTimer);
    shareTimer = setTimeout(() => {
      try {
        window.history.replaceState(null, '', importedTop ? window.location.pathname : shareUrl());
      } catch {
        // Sharing still works through Copy link, which builds the URL directly.
      }
    }, 300);
  }

  let linkCopied = false;
  let copiedTimer;
  async function copyLink() {
    const url = shareUrl();
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // The clipboard needs a secure context (HTTPS); fall back to a prompt.
      window.prompt('Copy this link:', url);
      return;
    }
    linkCopied = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { linkCopied = false; }, 1800);
  }

  function shuffleSeed() {
    settings = { ...settings, randomSeed: Math.round(limits.randomSeed[0] + Math.random() * (limits.randomSeed[1] - limits.randomSeed[0] + 1)) };
    rebuild();
  }

  function previousVariant() {
    if (!seedHistory.length) return;
    settings = { ...settings, randomSeed: seedHistory[seedHistory.length - 1] };
    seedHistory = seedHistory.slice(0, -1);
    rebuild();
  }

  function reset() {
    settings = { ...defaultSettings };
    seedHistory = [];
    importedTop = null;
    rebuild();
  }

  onMount(() => {
    scene = new THREE.Scene();
    scene.background = new THREE.Color('#0d1516');
    camera = new THREE.PerspectiveCamera(42, viewport.clientWidth / viewport.clientHeight, 0.1, 1500);
    // The generated mesh uses Z as height, matching Blender and STL. Three.js
    // defaults to Y-up, so explicitly align OrbitControls to the model axes.
    camera.up.set(0, 0, 1);
    camera.position.set(340, -380, 300);
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(viewport.clientWidth, viewport.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    viewport.appendChild(renderer.domElement);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, 40);
    controls.enableDamping = true;
    // The model always remains centered: drag rotates only, scroll zooms.
    controls.enablePan = false;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI;
    controls.rotateSpeed = 0.8;
    controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = null;
    scene.add(new THREE.HemisphereLight('#cfe7db', '#152325', 0.75));
    const key = new THREE.DirectionalLight('#fff2d3', 3.8);
    key.position.set(-180, -220, 420);
    key.castShadow = true;
    scene.add(key);
    const fill = new THREE.DirectionalLight('#8ebec5', 1.15);
    fill.position.set(260, -80, 180);
    scene.add(fill);
    const rim = new THREE.DirectionalLight('#f0a66f', 2.1);
    rim.position.set(80, 260, 320);
    scene.add(rim);
    mounted = true;
    rebuild();
    const resize = () => {
      camera.aspect = viewport.clientWidth / viewport.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(viewport.clientWidth, viewport.clientHeight);
    };
    window.addEventListener('resize', resize);
    const animate = () => {
      controls.update();
      renderer.render(scene, camera);
      animationFrame = requestAnimationFrame(animate);
    };
    animate();
    return () => {
      cancelAnimationFrame(animationFrame);
      clearTimeout(shareTimer);
      clearTimeout(copiedTimer);
      window.removeEventListener('resize', resize);
      renderer.dispose();
    };
  });
</script>

<svelte:head>
  <title>Mountain 3D Studio</title>
</svelte:head>

<main class="app-shell">
  <header class="topbar">
    <div class="brand-mark">M3</div>
    <div>
      <p class="eyebrow">AVALANCHE TRAINING MODEL</p>
      <h1>Mountain 3D Studio</h1>
    </div>
    <div class="topbar-spacer"></div>
    <a class="credit" href="https://github.com/marcorobol" target="_blank" rel="noopener"><span>by</span>Marco Robol</a>
    <div class="status-pill"><span></span> LIVE PREVIEW</div>
  </header>

  <section class="workspace">
    <aside class="controls">
      <div class="variant-bar"><button class="ghost" on:click={previousVariant} disabled={seedHistory.length === 0}>← Back</button><span>Variant <b>#{settings.randomSeed}</b></span><button class="ghost" on:click={shuffleSeed}>New variant</button></div>
      <div class="panel-intro">
        <p class="eyebrow">PARAMETRIC BUILD</p>
        <h2>Shape the terrain</h2>
        <p>Design an invented avalanche-training mountain and export it as a printable hollow shell.</p>
      </div>
      <input class="file-input" type="file" accept="application/json,.json" bind:this={fileInput} on:change={importFromJson} />

      <div class="control-group">
        <div class="section-title">Shape</div>
        <label>Footprint <strong>{Math.round(footprint.x)} × {Math.round(footprint.y)} mm</strong><input type="range" min={limits.baseSize[0]} max={limits.baseSize[1]} step={limits.baseSize[2]} bind:value={settings.baseSize} on:input={rebuild} /></label>
        <label>Height <strong>{settings.mountainHeight} mm</strong><input type="range" min={limits.mountainHeight[0]} max={limits.mountainHeight[1]} step={limits.mountainHeight[2]} bind:value={settings.mountainHeight} on:input={rebuild} /></label>
        <label>Detail <strong>~{settings.facetCount} facets</strong><input type="range" min={limits.facetCount[0]} max={limits.facetCount[1]} step={limits.facetCount[2]} bind:value={settings.facetCount} on:input={rebuild} /></label>
        <label>Terrain variation <strong>{Math.round(settings.roughness * 100)}%</strong><input type="range" min={limits.roughness[0]} max={limits.roughness[1]} step={limits.roughness[2]} bind:value={settings.roughness} on:input={rebuild} /></label>
        <label>Shell thickness <strong>{settings.shellThickness} mm{solidModel ? ' · solid' : ''}</strong><input type="range" min={limits.shellThickness[0]} max={limits.shellThickness[1]} step={limits.shellThickness[2]} bind:value={settings.shellThickness} on:input={rebuild} disabled={settings.fullyFilled} /></label>
        <label class="switch"><input type="checkbox" bind:checked={settings.fullyFilled} on:change={rebuild} /><span></span>Fully filled</label>
        {#if settings.fullyFilled}<p class="hint">Prints a solid model at any size, ignoring the shell thickness.</p>{/if}
      </div>

      <details class="advanced">
        <summary>Advanced shape</summary>
        <label>Extra peaks <strong>{settings.secondarySummits}</strong><input type="range" min={limits.secondarySummits[0]} max={limits.secondarySummits[1]} step={limits.secondarySummits[2]} bind:value={settings.secondarySummits} on:input={rebuild} /></label>
        <label>Peak separation <strong>{settings.summitSeparation} mm</strong><input type="range" min={limits.summitSeparation[0]} max={limits.summitSeparation[1]} step={limits.summitSeparation[2]} bind:value={settings.summitSeparation} on:input={rebuild} /></label>
      </details>

      <div class="actions">
        <button class="ghost share" on:click={copyLink} disabled={!!importedTop}>{linkCopied ? 'Link copied' : 'Copy link to this model'}</button>
        {#if importedTop}<p class="hint">An imported model can't travel in a link. Share it with Export JSON instead.</p>{/if}
        <button class="primary" on:click={exportPrintableStl}>Export printable STL</button>
      </div>

      <details class="advanced">
        <summary>Import / export</summary>
        <button class="export" on:click={exportForBlender}>Export Mountain JSON</button>
        <button class="export" on:click={triggerImport}>Import Mountain JSON</button>
        <button class="reset" on:click={reset}>Reset to defaults</button>
      </details>
    </aside>

    <section class="viewport-panel">
      <div class="viewport" bind:this={viewport}></div>
      <div class="viewport-hud top-left"><span class="dot orange"></span> INVENTED TERRAIN / PROTOTYPE 01</div>
      <div class="dimensions"><span>MODEL</span><b>{Math.round(footprint.x)} × {Math.round(footprint.y)} × {settings.mountainHeight} mm</b></div>
      <div class="viewport-hud bottom-left">Drag to rotate · Scroll or pinch to zoom</div>
    </section>
  </section>
</main>
