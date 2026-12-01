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

  function boundaryEdgesFromFaces(indices) {
    const counts = new Map();
    for (let i = 0; i < indices.length; i += 3) {
      const face = [indices[i], indices[i + 1], indices[i + 2]];
      [[face[0], face[1]], [face[1], face[2]], [face[2], face[0]]].forEach(([a, b]) => {
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        counts.set(key, counts.has(key) ? null : [a, b]);
      });
    }
    return [...counts.values()].filter(Boolean);
  }

  function insetGroundBoundary(outerPositions, boundaryEdges, thickness) {
    const count = outerPositions.length / 3;
    const inner = [];
    for (let i = 0; i < count; i += 1) {
      inner.push(outerPositions[i * 3], outerPositions[i * 3 + 1], Math.max(0, outerPositions[i * 3 + 2] - thickness));
    }
    // Build closed boundary loops from edges. Only loops lying on Z=0 are
    // offset; this gives the model a real, level ground rim around the cavity.
    const adjacency = new Map();
    boundaryEdges.forEach(([a, b]) => {
      if (outerPositions[a * 3 + 2] > 0.01 || outerPositions[b * 3 + 2] > 0.01) return;
      adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
      adjacency.set(b, [...(adjacency.get(b) ?? []), a]);
    });
    const seen = new Set();
    adjacency.forEach((neighbors, start) => {
      if (seen.has(start) || neighbors.length !== 2) return;
      const loop = [start];
      let previous = -1;
      let current = start;
      while (true) {
        seen.add(current);
        const next = (adjacency.get(current) ?? []).find((value) => value !== previous);
        if (next === undefined || next === start) break;
        loop.push(next);
        previous = current;
        current = next;
        if (loop.length > count) return;
      }
      if (loop.length < 3) return;
      let area = 0;
      loop.forEach((index, i) => {
        const next = loop[(i + 1) % loop.length];
        area += outerPositions[index * 3] * outerPositions[next * 3 + 1] - outerPositions[next * 3] * outerPositions[index * 3 + 1];
      });
      const direction = area >= 0 ? 1 : -1;
      loop.forEach((index, i) => {
        const previousIndex = loop[(i - 1 + loop.length) % loop.length];
        const nextIndex = loop[(i + 1) % loop.length];
        const px = outerPositions[previousIndex * 3], py = outerPositions[previousIndex * 3 + 1];
        const x = outerPositions[index * 3], y = outerPositions[index * 3 + 1];
        const nx = outerPositions[nextIndex * 3], ny = outerPositions[nextIndex * 3 + 1];
        const ax = x - px, ay = y - py, bx = nx - x, by = ny - y;
        const al = Math.hypot(ax, ay) || 1, bl = Math.hypot(bx, by) || 1;
        // For a CCW boundary, the interior lies to the left of each edge.
        let ix = direction * (-ay / al - by / bl);
        let iy = direction * (ax / al + bx / bl);
        const length = Math.hypot(ix, iy) || 1;
        ix = (ix / length) * thickness;
        iy = (iy / length) * thickness;
        inner[index * 3] = x + ix;
        inner[index * 3 + 1] = y + iy;
        inner[index * 3 + 2] = 0;
      });
    });
    return inner;
  }

  function makeBooleanHollowGeometry(topPositions, topFaces, wallThickness) {
    const count = topPositions.length / 3;
    const boundaryEdges = boundaryEdgesFromFaces(topFaces);
    // Calculate normal directions from the external faceted terrain. Moving
    // inner vertices along these normals creates matching, parallel facets.
    const topGeometry = new THREE.BufferGeometry();
    topGeometry.setAttribute('position', new THREE.Float32BufferAttribute(topPositions, 3));
    topGeometry.setIndex(topFaces);
    topGeometry.computeVertexNormals();
    const normals = topGeometry.getAttribute('normal');
    const rimPositions = insetGroundBoundary(topPositions, boundaryEdges, wallThickness);
    const boundaryVertices = new Set(boundaryEdges.flat());
    const innerPositions = [];
    for (let i = 0; i < count; i += 1) {
      const x = topPositions[i * 3], y = topPositions[i * 3 + 1], z = topPositions[i * 3 + 2];
      if (boundaryVertices.has(i) && z <= 0.01) {
        innerPositions.push(rimPositions[i * 3], rimPositions[i * 3 + 1], 0);
        continue;
      }
      let nx = normals.getX(i), ny = normals.getY(i), nz = normals.getZ(i);
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      innerPositions.push(x - nx * wallThickness, y - ny * wallThickness, Math.max(0, z - nz * wallThickness));
    }
    const positions = topPositions.concat(innerPositions);
    const indices = topFaces.slice();
    for (let i = 0; i < topFaces.length; i += 3) indices.push(topFaces[i + 2] + count, topFaces[i + 1] + count, topFaces[i] + count);
    boundaryEdges.forEach(([a, b]) => indices.push(a, b, b + count, a + count));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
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
    for (let i = 0; i < boundaryCount; i += 1) {
      const angle = (i / boundaryCount) * Math.PI * 2;
      const radius = 0.94 + (random() - 0.5) * 0.08;
      points.push({ x: Math.cos(angle) * 122 * radius, y: Math.sin(angle) * 108 * radius, ground: true });
    }
    const secondarySummits = generateSecondarySummits(random);
    const landmarkPool = [[-38, 48], [28, 4], [-62, 15], [-72, -52], [4, -58]];
    const permittedLandmarks = Math.max(2, pointCount - boundaryCount);
    const landmarks = [...landmarkPool.slice(0, permittedLandmarks), ...secondarySummits.map(({ x, y }) => [x, y])].slice(0, permittedLandmarks);
    landmarks.forEach(([x, y]) => points.push({ x, y }));
    while (points.length < pointCount + boundaryCount) {
      const x = (random() * 2 - 1) * 112;
      const y = (random() * 2 - 1) * 98;
      if ((x / 122) ** 2 + (y / 108) ** 2 < 0.82) points.push({ x, y });
    }
    const triangles = triangulate(points);
    const positions = [];
    const colorsArray = [];
    const indices = [];
    const facetTriangles = [];
    points.forEach((point) => {
      const minorPeakHeight = secondarySummits.reduce((total, summit) => total + 0.48 * settings.mountainHeight * Math.exp(-(((point.x - summit.x) / 31) ** 2 + ((point.y - summit.y) / 28) ** 2)), 0);
      const h = point.ground ? 0 : (terrainHeight(point.x, point.y, settings.mountainHeight) + minorPeakHeight) * (1 + settings.roughness * (random() - 0.5));
      // Every margin vertex is exactly Z=0, independent of random variation.
      positions.push(point.x, point.y, point.ground ? 0 : settings.baseThickness + Math.max(0, h));
      const t = Math.min(1, h / settings.mountainHeight);
      colorsArray.push(colors.terrain.r * (1 - t) + colors.terrainHigh.r * t, colors.terrain.g * (1 - t) + colors.terrainHigh.g * t, colors.terrain.b * (1 - t) + colors.terrainHigh.b * t);
    });
    triangles.forEach(([a, b, c]) => {
      const centroidX = (points[a].x + points[b].x + points[c].x) / 3;
      const centroidY = (points[a].y + points[b].y + points[c].y) / 3;
      const inside = (centroidX / 125) ** 2 + (centroidY / 110) ** 2 < 1.02;
      if (inside && positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2] > settings.baseThickness * 3 + 2) {
        indices.push(a, b, c);
        facetTriangles.push([a, b, c]);
      }
    });
    const geometry = makeBooleanHollowGeometry(positions, indices, settings.shellThickness);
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
    const geometry = makeBooleanHollowGeometry(positions, indices, settings.shellThickness);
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
