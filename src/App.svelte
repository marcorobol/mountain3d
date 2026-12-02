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
  let settings = {
    baseSize: 300,
    baseThickness: 0,
    mountainHeight: 108,
    sliceThickness: 6,
    facetCount: 30,
    randomSeed: 17,
    roughness: 0.35,
    shellThickness: 10,
    secondarySummits: 1,
    summitSeparation: 72,
    printerBed: 220,
    showSlices: false,
    showTerrain: true,
  };

  const colors = {
    terrain: new THREE.Color('#a9c8b7'),
    terrainHigh: new THREE.Color('#f0d7a1'),
    base: new THREE.Color('#243536'),
    ring: new THREE.Color('#d86f46'),
    compass: new THREE.Color('#f3b64b'),
    contour: new THREE.Color('#ec9b67'),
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

  // Closed solid with a flat bottom. Fallback when no clean shell can be built.
  function makeSolidGeometry(topPositions, topFaces) {
    const count = topPositions.length / 3;
    const faces = orientFaces(topPositions, topFaces);
    const positions = topPositions.slice(0, count * 3);
    for (let i = 0; i < count; i += 1) positions.push(topPositions[i * 3], topPositions[i * 3 + 1], 0);
    const edgeCount = new Map();
    faces.forEach(([a, b, c]) => [[a, b], [b, c], [c, a]].forEach(([u, v]) => { const k = u < v ? `${u}:${v}` : `${v}:${u}`; edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1); }));
    const directed = new Map();
    faces.forEach(([a, b, c]) => [[a, b], [b, c], [c, a]].forEach(([u, v]) => { const k = u < v ? `${u}:${v}` : `${v}:${u}`; if (!directed.has(k)) directed.set(k, [u, v]); }));
    const tris = faces.slice();
    faces.forEach(([a, b, c]) => tris.push([c + count, b + count, a + count]));
    [...edgeCount.entries()].filter(([, n]) => n === 1).forEach(([k]) => { const [a, b] = directed.get(k); tris.push([a, b + count, a + count], [a, b, b + count]); });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(tris.flat());
    geometry.computeVertexNormals();
    geometry.userData.outerFaces = faces;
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

  function addBox(parent, x, y, z, width, depth, height, material, name = '') {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, depth, height), material);
    mesh.position.set(x, y, z + height / 2);
    mesh.name = name;
    parent.add(mesh);
    return mesh;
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
    const size = settings.baseSize;
    const half = size / 2;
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
      positions.push(point.x, point.y, point.ground ? 0 : settings.baseThickness + Math.max(1.5, h));
      const t = Math.min(1, h / settings.mountainHeight);
      colorsArray.push(colors.terrain.r * (1 - t) + colors.terrainHigh.r * t, colors.terrain.g * (1 - t) + colors.terrainHigh.g * t, colors.terrain.b * (1 - t) + colors.terrainHigh.b * t);
    });
    // Delaunay covers exactly the convex hull, so every triangle belongs.
    // (The former centroid / z-sum filters created elevated boundary vertices
    // and broke the rim.)
    triangles.forEach(([a, b, c]) => indices.push(a, b, c));
    let geometry;
    try {
      geometry = makeShellGeometry(positions, indices, settings.shellThickness);
    } catch (error) {
      console.warn('Mountain shell fallback to solid:', error.message);
      geometry = makeSolidGeometry(positions, indices);
    }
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
    const facets = [];
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
      facets.push([a, b, c]);
    }
    let geometry;
    try {
      geometry = makeShellGeometry(positions, indices, settings.shellThickness);
    } catch (error) {
      console.warn('Imported mountain shell fallback to solid:', error.message);
      geometry = makeSolidGeometry(positions, indices);
    }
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
    terrain.visible = settings.showTerrain;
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
    link.download = `mountain3d-seed-${settings.randomSeed}.json`;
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
    link.download = `mountain3d-printable-shell-${settings.baseSize}mm.stl`;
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
        settings = { ...settings, ...(data.settings ?? {}) };
        rebuild();
      } catch (error) {
        window.alert(`Import failed: ${error.message}`);
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  }

  function makeContours(grid) {
    const group = new THREE.Group();
    group.name = 'Stackable contour slices';
    const size = settings.baseSize;
    const half = size / 2;
    const segments = grid.segments;
    const step = size / segments;
    const levels = Math.floor(settings.mountainHeight / settings.sliceThickness);
    for (let layer = 1; layer <= levels; layer += 1) {
      const level = layer * settings.sliceThickness;
      const points = [];
      const pointAt = (x, y, h1, h2) => {
        const t = (level - h1) / (h2 - h1 || 1);
        return new THREE.Vector3(x + (x === x ? 0 : 0), y, settings.baseThickness + level + 0.25);
      };
      for (let j = 0; j < segments; j += 1) {
        for (let i = 0; i < segments; i += 1) {
          const x = -half + i * step;
          const y = -half + j * step;
          const h00 = terrainHeight(x, y, settings.mountainHeight);
          const h10 = terrainHeight(x + step, y, settings.mountainHeight);
          const h11 = terrainHeight(x + step, y + step, settings.mountainHeight);
          const h01 = terrainHeight(x, y + step, settings.mountainHeight);
          const edges = [];
          const edge = (ax, ay, ah, bx, by, bh) => {
            if ((ah < level) !== (bh < level)) {
              const t = (level - ah) / (bh - ah);
              edges.push(new THREE.Vector3(ax + (bx - ax) * t, ay + (by - ay) * t, settings.baseThickness + level + 0.35));
            }
          };
          edge(x, y, h00, x + step, y, h10);
          edge(x + step, y, h10, x + step, y + step, h11);
          edge(x + step, y + step, h11, x, y + step, h01);
          edge(x, y + step, h01, x, y, h00);
          if (edges.length === 2) points.push(edges[0], edges[1]);
          if (edges.length === 4) points.push(edges[0], edges[1], edges[2], edges[3]);
        }
      }
      if (points.length) {
        const geo = new THREE.BufferGeometry().setFromPoints(points);
        const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: colors.contour, transparent: true, opacity: 0.72 }));
        line.name = `Contour slice ${layer}`;
        group.add(line);
      }
    }
    model.add(group);
    return group;
  }

  function makeBase() {
    const size = settings.baseSize;
    const half = size / 2;
    const tile = size / 2;
    const gap = 0.7;
    const baseMaterial = new THREE.MeshStandardMaterial({ color: colors.base, roughness: 0.75 });
    const base = new THREE.Group();
    base.name = 'Base tiles';
    for (let ix = 0; ix < 2; ix += 1) {
      for (let iy = 0; iy < 2; iy += 1) {
        const x = -half + tile / 2 + ix * tile;
        const y = -half + tile / 2 + iy * tile;
        addBox(base, x, y, 0, tile - gap, tile - gap, settings.baseThickness, baseMaterial, `Base tile ${ix}-${iy}`);
      }
    }
    model.add(base);
    const baseEdges = new THREE.Group();
    base.children.forEach((tile) => {
      const line = new THREE.LineSegments(new THREE.EdgesGeometry(tile.geometry), new THREE.LineBasicMaterial({ color: '#526963', transparent: true, opacity: 0.65 }));
      line.position.copy(tile.position);
      line.rotation.copy(tile.rotation);
      line.scale.copy(tile.scale);
      baseEdges.add(line);
    });
    base.add(baseEdges);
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
    const grid = makeTerrain();
    const contours = makeContours(grid);
    model.children.find((child) => child.name === 'Mountain terrain').visible = settings.showTerrain;
    contours.visible = settings.showSlices;
  }

  function reset() {
    settings = { baseSize: 300, baseThickness: 0, mountainHeight: 108, sliceThickness: 6, facetCount: 30, randomSeed: 17, roughness: 0.35, shellThickness: 10, secondarySummits: 1, summitSeparation: 72, printerBed: 220, showSlices: false, showTerrain: true };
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
    <div class="status-pill"><span></span> LIVE PREVIEW</div>
  </header>

  <section class="workspace">
    <aside class="controls">
      <div class="panel-intro">
        <p class="eyebrow">PARAMETRIC BUILD</p>
        <h2>Shape the terrain</h2>
        <p>Explore an invented training mountain before sending its slices to Blender and your printer.</p>
      </div>
      <input class="file-input" type="file" accept="application/json,.json" bind:this={fileInput} on:change={importFromJson} />

      <div class="control-group">
        <div class="section-title">Mountain</div>
        <label>Model footprint <strong>{settings.baseSize} × {settings.baseSize} mm</strong><input type="range" min="200" max="500" step="10" bind:value={settings.baseSize} on:input={rebuild} /></label>
        <label>Mountain height <strong>{settings.mountainHeight} mm</strong><input type="range" min="50" max="220" step="2" bind:value={settings.mountainHeight} on:input={rebuild} /></label>
        <label>Target facets <strong>~{settings.facetCount}</strong><input type="range" min="6" max="70" step="1" bind:value={settings.facetCount} on:input={rebuild} /></label>
        <label>Random seed <strong>{settings.randomSeed}</strong><input type="range" min="1" max="99" step="1" bind:value={settings.randomSeed} on:input={rebuild} /></label>
        <label>Terrain variation <strong>{Math.round(settings.roughness * 100)}%</strong><input type="range" min="0" max="0.8" step="0.05" bind:value={settings.roughness} on:input={rebuild} /></label>
        <label>Shell thickness <strong>{settings.shellThickness} mm</strong><input type="range" min="10" max="30" step="1" bind:value={settings.shellThickness} on:input={rebuild} /></label>
        <label>Secondary summits <strong>{settings.secondarySummits}</strong><input type="range" min="0" max="3" step="1" bind:value={settings.secondarySummits} on:input={rebuild} /></label>
        <label>Summit separation <strong>{settings.summitSeparation} mm</strong><input type="range" min="45" max="110" step="5" bind:value={settings.summitSeparation} on:input={rebuild} /></label>
        <label>Slice thickness <strong>{settings.sliceThickness} mm</strong><input type="range" min="3" max="15" step="1" bind:value={settings.sliceThickness} on:input={rebuild} /></label>
      </div>

      <div class="control-group toggles">
        <div class="section-title">Layers</div>
        <label class="toggle"><input type="checkbox" bind:checked={settings.showTerrain} on:change={rebuild} /><span></span> Terrain surface</label>
        <label class="toggle"><input type="checkbox" bind:checked={settings.showSlices} on:change={rebuild} /><span></span> Contour guides</label>
      </div>

      <div class="print-card">
        <div class="section-title">Print planning</div>
        <label>Printer bed <strong>{settings.printerBed} mm</strong><input type="range" min="160" max="400" step="10" bind:value={settings.printerBed} on:input={rebuild} /></label>
        <div class="print-stat"><span>Target surface facets</span><b>~{settings.facetCount}</b></div>
        <div class="print-stat"><span>Model height</span><b>{settings.mountainHeight} mm</b></div>
      </div>

      <button class="reset" on:click={reset}>Reset to prototype defaults</button>
      <button class="export" on:click={exportForBlender}>Export JSON for Blender</button>
      <button class="export" on:click={triggerImport}>Import Mountain JSON</button>
      <button class="export" on:click={exportPrintableStl}>Export Printable STL</button>
    </aside>

    <section class="viewport-panel">
      <div class="viewport" bind:this={viewport}></div>
      <div class="viewport-hud top-left"><span class="dot orange"></span> INVENTED TERRAIN / PROTOTYPE 01</div>
      <div class="dimensions"><span>MODEL</span><b>{settings.baseSize} × {settings.baseSize} × {settings.mountainHeight} mm</b><span>BED</span><b>{settings.printerBed} × {settings.printerBed} mm</b><strong class:fits={settings.baseSize <= settings.printerBed}>{settings.baseSize <= settings.printerBed ? 'FITS ONE PIECE' : 'SPLIT REQUIRED'}</strong></div>
      <div class="viewport-hud bottom-left">Drag to rotate · Scroll or pinch to zoom</div>
      <div class="legend"><span class="legend-swatch terrain"></span> terrain <span class="legend-swatch contour"></span> contour guides</div>
    </section>
  </section>
</main>
