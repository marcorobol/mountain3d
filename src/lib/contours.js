import * as THREE from 'three';
import { addPlaque, placePlaques } from './contourPlaques.js';

const RIDGE_HEIGHT = .2;
const RIDGE_HALF_WIDTH = .1;
const edgeKey = (a, b) => a < b ? `${a}/${b}` : `${b}/${a}`;

// Subdivide only the outside skin of the already closed model. Shared edge
// cuts are also inserted in the adjoining side walls; the rim and inner
// ceiling retain their original mesh and thickness.
export function addTerrainContours(geometry, terrainPositions, elevations, interval) {
  const faces = geometry.userData.outerFaces;
  const positions = Array.from(geometry.getAttribute('position').array);
  const source = geometry.getIndex().array;
  const regions = [], cuts = new Map(), levels = new Set();
  const grades = new Float64Array(elevations.length), weights = new Float64Array(elevations.length);
  const planes = faces.map(([a, b, c]) => {
    const [x, y, z] = terrainPositions.slice(a * 3, a * 3 + 3);
    const dx = terrainPositions[b * 3] - x, dy = terrainPositions[b * 3 + 1] - y;
    const ex = terrainPositions[c * 3] - x, ey = terrainPositions[c * 3 + 1] - y;
    const det = dx * ey - dy * ex;
    const gradient = (u, v) => [(u * ey - dy * v) / det, (dx * v - u * ex) / det];
    const elevGradient = gradient(elevations[b] - elevations[a], elevations[c] - elevations[a]);
    const grade = Math.hypot(...elevGradient);
    for (const i of [a, b, c]) {
      grades[i] += grade * det;
      weights[i] += det;
    }
    const [gx, gy] = gradient(terrainPositions[b * 3 + 2] - z, terrainPositions[c * 3 + 2] - z);
    return { gradient: elevGradient, slope: Math.hypot(gx, gy), heightAt: (u, v) => z + gx * (u - x) + gy * (v - y) };
  });
  const min = Math.min(...elevations), max = Math.max(...elevations);
  const knots = [];
  let crowded = false;
  for (let level = Math.ceil(min / interval) * interval; level < max; level += interval) {
    if (level <= min) continue;
    const major = level % (interval * 5) === 0;
    for (const [offset, lift] of [[-1, 0], [-.65, RIDGE_HEIGHT], [.65, RIDGE_HEIGHT], [1, 0]]) {
      const signed = elevations.map((elevation, i) => {
        const width = Math.max(.001, grades[i] / (weights[i] || 1) * RIDGE_HALF_WIDTH);
        if (width > interval * .44) crowded = true;
        const value = elevation - level - offset * Math.min(interval * .44, width);
        return Math.abs(value) < 1e-8 ? 0 : value;
      });
      knots.push({ level, major, lift, signed, vertices: new Set(), cuts: new Map() });
    }
  }
  if (!knots.length) {
    geometry.userData.contours = { levels: [], labels: [], crowded: false };
    return geometry;
  }

  const addPoint = (...xyz) => { positions.push(...xyz); return positions.length / 3 - 1; };
  const top = [];
  const addFan = (poly, target) => {
    if (poly.length === 3) { target.push(poly); return; }
    const center = addPoint(...[0, 1, 2].map((j) => poly.reduce((sum, i) => sum + positions[i * 3 + j], 0) / poly.length));
    poly.forEach((v, i) => target.push([v, poly[(i + 1) % poly.length], center]));
  };
  const originalLift = (i) => {
    const idx = knots.findIndex((knot) => knot.signed[i] <= 0);
    if (idx === -1) return 0;
    const a = knots[idx - 1], b = knots[idx];
    if (!a) return b.lift;
    const d = a.signed[i], e = b.signed[i];
    return a.lift + (b.lift - a.lift) * d / (d - e);
  };
  // Snap edge crossings very close to a terrain vertex before subdivision to
  // avoid publishing triangles that collapse at STL float32 precision.
  for (const face of faces) for (let j = 0; j < 3; j += 1) {
    let a = face[j], b = face[(j + 1) % 3];
    if (a > b) [a, b] = [b, a];
    const key = edgeKey(a, b);
    if (cuts.has(key)) continue;
    const list = [];
    cuts.set(key, list);
    const length = Math.hypot(positions[b * 3] - positions[a * 3], positions[b * 3 + 1] - positions[a * 3 + 1]);
    for (const knot of knots) {
      const u = knot.signed[a], v = knot.signed[b];
      if (u * v >= 0) continue;
      const t = u / (u - v);
      if (t * length < .00008) knot.signed[a] = 0;
      else if ((1 - t) * length < .00008) knot.signed[b] = 0;
    }
  }
  for (let i = 0; i < elevations.length; i += 1) positions[i * 3 + 2] += originalLift(i);
  for (const knot of knots) for (let i = 0; i < elevations.length; i += 1) {
    if (knot.signed[i] === 0) knot.vertices.add(i);
  }
  for (const [key, list] of cuts) {
    const [a, b] = key.split('/').map(Number);
    for (const knot of knots) {
      const u = knot.signed[a], v = knot.signed[b];
      if (u * v >= 0) continue;
      const t = u / (u - v);
      const xyz = [0, 1, 2].map((j) => terrainPositions[a * 3 + j] + t * (terrainPositions[b * 3 + j] - terrainPositions[a * 3 + j]));
      xyz[2] += knot.lift;
      const id = addPoint(...xyz);
      knot.cuts.set(key, { t, id });
      knot.vertices.add(id);
      list.push({ t, id });
    }
    list.sort((a, b) => a.t - b.t);
  }

  for (const [i, face] of faces.entries()) {
    for (let k = 0; k <= knots.length; k += 1) {
      const low = knots[k - 1], high = knots[k];
      if ((low && face.every((v) => low.signed[v] <= 0)) || (high && face.every((v) => high.signed[v] > 0))) continue;
      const poly = [];
      for (let j = 0; j < 3; j += 1) {
        const a = face[j], b = face[(j + 1) % 3], key = edgeKey(a, b);
        if ((!low || low.signed[a] >= 0) && (!high || high.signed[a] <= 0)) poly.push(a);
        const crossings = [low?.cuts.get(key), high?.cuts.get(key)].filter(Boolean);
        crossings.sort((u, v) => (a < b ? 1 : -1) * (u.t - v.t));
        poly.push(...crossings.map(({ id }) => id));
      }
      if (poly.length < 3) continue;
      if (low?.lift || high?.lift) {
        levels.add((low?.lift ? low : high).level);
        addFan(poly, top);
      } else {
        regions.push({ poly, low, high, ...planes[i] });
      }
    }
  }

  const plaques = placePlaques(regions, positions);
  const labels = [];
  for (const { poly, heightAt } of regions) {
    const plaque = plaques.get(poly);
    if (plaque && addPlaque(positions, top, plaque, heightAt)) labels.push(plaque.level);
    else addFan(poly, top);
  }

  // Side triangles are still planar, even when their top edges gain points.
  // Replace only those triangles that share a subdivided outer edge.
  for (let i = faces.length * 3; i < source.length; i += 3) {
    const poly = [];
    for (let j = 0; j < 3; j += 1) {
      const a = source[i + j], b = source[i + (j + 1) % 3];
      poly.push(a);
      const edge = cuts.get(edgeKey(a, b));
      if (edge?.length) poly.push(...(a < b ? edge : edge.slice().reverse()).map(({ id }) => id));
    }
    addFan(poly, top);
  }

  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(top.flat());
  geometry.deleteAttribute('normal'); // Subdivision increased the vertex count.
  geometry.computeVertexNormals();
  geometry.userData.contours = { levels: [...levels].sort((a, b) => a - b), labels: labels.sort((a, b) => a - b), crowded };
  return geometry;
}
