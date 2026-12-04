import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terrainFromTiles } from '../src/lib/dem.js';
import { encodeBinaryStl, exportFileName, geometryForStl } from '../src/lib/export.js';
import { makeShellGeometry, makeSolidGeometry } from '../src/lib/geometry.js';
import { readParams, writeParams } from '../src/lib/link.js';
import { buildRealTerrain, hexagonOutline, hexagonSegments, simplifyRealTerrain } from '../src/lib/realModel.js';
import { inventedSpec, realDefaults, realSpec } from '../src/lib/specs.js';

function verifyClosed(geometry) {
  const { positions, indices } = geometryForStl(geometry);
  const vertices = Array.from({ length: positions.length / 3 }, (_, i) => positions.slice(i * 3, i * 3 + 3));
  const edges = new Map();
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3).map((j) => vertices[j]);
    const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
    const minus = (p, q) => p.map((v, j) => v - q[j]);
    assert(Math.hypot(...cross(minus(b, a), minus(c, a))) > 0);
    volume += cross(b, c).reduce((sum, component, j) => sum + a[j] * component, 0) / 6;
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const p = u.join(','), q = v.join(',');
      const key = p < q ? `${p}/${q}` : `${q}/${p}`;
      const uses = edges.get(key) ?? [0, 0];
      uses[p < q ? 0 : 1] += 1;
      edges.set(key, uses);
    }
  }
  for (const uses of edges.values()) assert.deepEqual(uses, [1, 1]);
  assert(volume > 0);
  const stl = encodeBinaryStl(positions, indices);
  assert.equal(new DataView(stl).getUint32(80, true), indices.length / 3);
  assert.equal(stl.byteLength, 84 + 50 * indices.length / 3);
  return volume;
}

test('real terrain preserves straight subdivided sides and has a closed hollow or solid STL', () => {
  for (const baseSize of [200, 300, 500]) {
    for (const facetCount of [14, 30, 70, 150, 300, 600, 1200]) {
      const sample = (x, y) => 2000 + 1000 * Math.exp(-(x * x + y * y) / 5500) + 2 * x + y;
      const terrain = { sample, radiusPx: 100, metersPerPixel: 10 };
      const { positions, indices, heightMm } = buildRealTerrain(terrain, { ...realDefaults, baseSize, facetCount });
      assert.equal(indices.length / 3, facetCount);
      const outline = hexagonOutline(100, hexagonSegments(facetCount));
      assert.deepEqual(positions.slice(0, 3 * outline.length).filter((_, i) => i % 3 < 2),
        outline.flatMap(([x, y]) => [x * (baseSize / 200), -y * (baseSize / 200)]));
      assert(heightMm > 5);
      const solid = verifyClosed(makeSolidGeometry(positions, indices));
      let previous = 0;
      for (const thickness of [5, 10, 30, 150]) {
        const mesh = makeShellGeometry(positions, indices, thickness);
        const volume = verifyClosed(mesh);
        assert(volume >= previous - 0.1 && volume <= solid + 0.1);
        if (thickness === 5) assert(volume < solid);
        previous = volume;
      }
    }
  }
});

test('flat elevations produce a printable solid without holes', () => {
  const model = buildRealTerrain({ sample: () => 100, radiusPx: 55, metersPerPixel: 12 }, realDefaults);
  const mesh = makeShellGeometry(model.positions, model.indices, 5);
  assert.equal(model.heightMm, 1.5);
  assert(mesh.userData.filled);
  verifyClosed(mesh);
});

test('ridge crests and valley bottoms become actual edges, with no random seed', () => {
  for (const sign of [-1, 1]) {
    const terrain = { radiusPx: 100, sample: (x, y) => 1000 + sign * 350 * Math.exp(-((x - 13) ** 2) / 35) + y };
    const surface = simplifyRealTerrain(terrain, 150);
    assert.deepEqual(simplifyRealTerrain(terrain, 150), surface);
    assert(surface.featureEdges.length >= 4);
    const meshEdges = new Set();
    for (let i = 0; i < surface.indices.length; i += 3) {
      const face = surface.indices.slice(i, i + 3);
      for (let j = 0; j < 3; j += 1) meshEdges.add([face[j], face[(j + 1) % 3]].sort((a, b) => a - b).join('/'));
    }
    for (const [a, b] of surface.featureEdges) {
      assert(meshEdges.has(`${a}/${b}`));
      assert(Math.abs(surface.points[a][0] - 13) < 1);
      assert(Math.abs(surface.points[b][0] - 13) < 1);
    }
  }
});

test('a prominent off-centre summit is anchored even at low detail', () => {
  const terrain = { radiusPx: 100, sample: (x, y) => 500 + 1600 * Math.exp(-((x - 19.3) ** 2 + (y + 27.1) ** 2) / 130) };
  const { points, heights } = simplifyRealTerrain(terrain, 14);
  const peak = points[heights.indexOf(Math.max(...heights))];
  assert(Math.hypot(peak[0] - 19.3, peak[1] + 27.1) < 0.3);
});

test('high detail reduces whole edge triangles, not just their edges on the hexagon', () => {
  const terrain = { sample: (x, y) => 500 + x - y, radiusPx: 100, metersPerPixel: 10 };
  const config = { ...realDefaults, facetCount: 1200 };
  const { positions, indices } = buildRealTerrain(terrain, config);
  const segments = hexagonSegments(config.facetCount);
  assert.equal(segments, 14);
  const boundaryCount = 6 * segments;
  const sideLength = config.baseSize / 2;
  for (let i = 0; i < indices.length; i += 3) {
    const face = indices.slice(i, i + 3);
    if (!face.some((v) => v < boundaryCount)) continue;
    for (let j = 0; j < 3; j += 1) {
      const a = face[j] * 3, b = face[(j + 1) % 3] * 3;
      const length = Math.hypot(positions[a] - positions[b], positions[a + 1] - positions[b + 1]);
      assert(length < 2 * sideLength / segments, `Long edge on border triangle: ${length} mm`);
    }
  }
});

test('DEM interpolation is centred on the patch and rejects entirely missing data', () => {
  const patch = terrainFromTiles(12, 25, 1000.5, 500.25, 5, (x, y) => x + 2 * y);
  assert.equal(patch.sample(0, 0), 2001);
  assert.equal(patch.sample(1.25, -2.5), 1997.25);
  assert.throws(() => terrainFromTiles(12, 25, 1000, 500, 5, () => -32768), /Elevation data is missing/);
});

test('both page specs round-trip all valid settings, including the invented default of d72', () => {
  const invented = readParams(inventedSpec, 's=300&h=108&f=30&v=17&r=0.35&w=10&p=1&d=72&solid=0');
  assert.equal(invented.summitSeparation, 72);
  assert.deepEqual(readParams(realSpec, 'f=300&v=123'), { facetCount: 300 });
  for (const [spec, defaults] of [[inventedSpec, invented], [realSpec, realDefaults]]) {
    for (let i = 0; i <= 100; i += 1) {
      const config = { ...defaults };
      for (const def of Object.values(spec)) {
        if (def.flag) config[def.name] = i % 2 === 0;
        else config[def.name] = Number((def.min + Math.round(i / 100 * (def.max - def.min) / def.step) * def.step).toFixed(def.decimals ?? 0));
      }
      const query = writeParams(spec, config);
      assert.deepEqual(readParams(spec, query), config);
    }
  }
  assert.match(exportFileName(realSpec, { ...realDefaults, lon: -112.1121 }, 'stl'),
    /^m3d_\d{4}-\d{2}-\d{2}_45\.9763N_112\.1121W_km4\.0_x1\.0_s300_f30_w10_solid0\.stl$/);
});
