// Terrarium-encoded elevation tiles, read directly from the browser.
// Coordinates are global Mercator pixels; y grows southwards.

const mapterhorn = {
  name: 'Mapterhorn', attributionUrl: 'https://mapterhorn.com/attribution',
  tileSize: 512, maxZoom: 15, pixelBudget: 2560,
  url: (z, x, y) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`,
};
const aws = {
  name: 'AWS Terrain Tiles', attributionUrl: 'https://registry.opendata.aws/terrain-tiles/',
  tileSize: 256, maxZoom: 14, pixelBudget: 600,
  url: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
};
const worldSize = (zoom, tileSize) => tileSize * 2 ** zoom;

export const lonToX = (lon, zoom, tileSize = 256) => ((lon + 180) / 360) * worldSize(zoom, tileSize);
export const latToY = (lat, zoom, tileSize = 256) => {
  const radians = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * worldSize(zoom, tileSize);
};
export const xToLon = (x, zoom) => (x / worldSize(zoom, 256)) * 360 - 180;
export const yToLat = (y, zoom) => {
  const n = Math.PI - (2 * Math.PI * y) / worldSize(zoom, 256);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};
export const metersPerPixel = (lat, zoom, tileSize = 256) => (156543.03392 * 256 * Math.cos((lat * Math.PI) / 180)) / worldSize(zoom, tileSize);

// The model's footprint as map coordinates: the same regular hexagon the model
// builder uses (one corner north, corner-to-corner = sizeKm).
export function hexagonLatLng(lat, lon, sizeKm, zoom = 12) {
  const radius = (sizeKm * 1000) / 2 / metersPerPixel(lat, zoom);
  const cx = lonToX(lon, zoom), cy = latToY(lat, zoom);
  return Array.from({ length: 6 }, (_, i) => {
    const angle = Math.PI / 2 + (i * Math.PI) / 3;
    return [yToLat(cy - Math.sin(angle) * radius, zoom), xToLon(cx + Math.cos(angle) * radius, zoom)];
  });
}

// Bound download and mosaic size without conflating tile spacing with the
// native resolution of either provider's underlying elevation datasets.
export function chooseZoom(lat, sizeKm, { tileSize, maxZoom, pixelBudget } = aws) {
  for (let zoom = maxZoom; zoom >= 10; zoom -= 1) {
    if ((sizeKm * 1000) / metersPerPixel(lat, zoom, tileSize) <= pixelBudget) return zoom;
  }
  return 10;
}

// Pixels to load around a patch: its bounding box plus a one-pixel border so
// bilinear sampling never has to look outside the mosaic.
export function mosaicBounds(cx, cy, radiusPx) {
  return { x0: Math.floor(cx - radiusPx) - 1, x1: Math.ceil(cx + radiusPx) + 1, y0: Math.floor(cy - radiusPx) - 1, y1: Math.ceil(cy + radiusPx) + 1 };
}

export function assembleMosaic(bounds, tileAt) {
  const width = bounds.x1 - bounds.x0 + 1, height = bounds.y1 - bounds.y0 + 1;
  const mosaic = new Float32Array(width * height);
  for (let y = bounds.y0; y <= bounds.y1; y += 1) {
    for (let x = bounds.x0; x <= bounds.x1; x += 1) {
      mosaic[(y - bounds.y0) * width + (x - bounds.x0)] = tileAt(x, y);
    }
  }
  return { mosaic, width, height };
}

// Bilinear elevation sampler over global pixel coordinates.
export function makeSampler(mosaic, bounds, width, height) {
  return (x, y) => {
    const fx = x - bounds.x0, fy = y - bounds.y0;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const at = (i, j) => mosaic[Math.min(height - 1, Math.max(0, j)) * width + Math.min(width - 1, Math.max(0, i))];
    return (at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx) * (1 - ty) + (at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx) * ty;
  };
}

// Terrarium tiles encode missing ground (voids) as -32768. Fill each void
// from its known neighbours so a model never grows a spike into the basement.
export function fillVoids(mosaic, width, height, maxPasses = 256) {
  const isVoid = (i) => !Number.isFinite(mosaic[i]) || mosaic[i] <= -32767.5;
  const filled = { count: 0 };
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let voids = 0, changed = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        if (!isVoid(i)) continue;
        voids += 1;
        let sum = 0, known = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (!isVoid(j)) { sum += mosaic[j]; known += 1; }
        }
        if (known) { mosaic[i] = sum / known; changed += 1; filled.count += 1; }
      }
    }
    if (!voids || !changed) break;
  }
  for (let i = 0; i < mosaic.length; i += 1) {
    if (isVoid(i)) throw new Error('Elevation data is missing for this area. Try a nearby location.');
  }
  return filled.count;
}

// The patch itself, from a tile accessor: mosaic of the bounding box, voids
// filled, and an elevation sampler in LOCAL pixels (origin at the patch
// centre, y southwards), which is what the model builder expects.
export function terrainFromTiles(zoom, mpp, cx, cy, radiusPx, tileAt, maxVoidPasses) {
  const bounds = mosaicBounds(cx, cy, radiusPx);
  const { mosaic, width, height } = assembleMosaic(bounds, tileAt);
  const voidsFilled = fillVoids(mosaic, width, height, maxVoidPasses);
  const global = makeSampler(mosaic, bounds, width, height);
  return { zoom, metersPerPixel: mpp, radiusPx, voidsFilled, sample: (x, y) => global(cx + x, cy + y) };
}

// Cache decoded tiles by provider and coordinates, with a bounded footprint.
const tileCache = new Map();
const isMissingTile = (error) => error.status === 404 || error.status === 410;

async function fetchTile(source, zoom, x, y) {
  const { tileSize } = source;
  const response = await fetch(source.url(zoom, x, y), { signal: AbortSignal.timeout(10000) });
  if (!response.ok) {
    const error = new Error(`${source.name} tile ${zoom}/${x}/${y} could not be loaded (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
  try {
    if (bitmap.width !== tileSize || bitmap.height !== tileSize) throw new Error('Unexpected elevation tile size.');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = tileSize;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, tileSize, tileSize);
    const elevations = new Float32Array(tileSize * tileSize);
    for (let i = 0; i < elevations.length; i += 1) elevations[i] = data[i * 4 + 3] === 255
      ? data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768 : NaN;
    return elevations;
  } finally {
    bitmap.close();
  }
}

function loadTile(source, zoom, x, y) {
  const key = `${source.name}/${zoom}/${x}/${y}`;
  if (!tileCache.has(key)) {
    const pending = fetchTile(source, zoom, x, y).catch((error) => {
      if (tileCache.get(key) === pending) tileCache.delete(key);
      throw error;
    });
    tileCache.set(key, pending);
    if (tileCache.size > 48) tileCache.delete(tileCache.keys().next().value);
  }
  return tileCache.get(key);
}

async function loadPatch(source, lat, lon, sizeKm, zoom) {
  const { tileSize } = source;
  const mpp = metersPerPixel(lat, zoom, tileSize);
  const cx = lonToX(lon, zoom, tileSize), cy = latToY(lat, zoom, tileSize);
  const radiusPx = (sizeKm * 1000) / 2 / mpp;
  const bounds = mosaicBounds(cx, cy, radiusPx);
  const tiles = new Map();
  const pending = [];
  const wrap = (value, size) => ((value % size) + size) % size;
  const tileCount = 2 ** zoom;
  for (let ty = Math.floor(bounds.y0 / tileSize); ty <= Math.floor(bounds.y1 / tileSize); ty += 1) {
    for (let tx = Math.floor(bounds.x0 / tileSize); tx <= Math.floor(bounds.x1 / tileSize); tx += 1) {
      pending.push(loadTile(source, zoom, wrap(tx, tileCount), Math.max(0, Math.min(tileCount - 1, ty)))
        .then((tile) => tiles.set(`${tx}/${ty}`, tile)));
    }
  }
  await Promise.all(pending);
  const tileAt = (x, y) => {
    const clampedY = Math.max(0, Math.min(tileCount * tileSize - 1, y));
    return tiles.get(`${Math.floor(x / tileSize)}/${Math.floor(y / tileSize)}`)[(clampedY % tileSize) * tileSize + wrap(x, tileSize)];
  };
  const terrain = terrainFromTiles(zoom, mpp, cx, cy, radiusPx, tileAt, source === mapterhorn ? 8 : undefined);
  return { ...terrain, source: source.name, attributionUrl: source.attributionUrl, fallback: source === aws };
}

// Try the whole area at one resolution and source so no seams are introduced
// by mixing the datasets (or switching zoom levels inside the hexagon).
export async function loadTerrain(lat, lon, sizeKm) {
  const zoom = chooseZoom(lat, sizeKm, mapterhorn);
  try {
    return await loadPatch(mapterhorn, lat, lon, sizeKm, zoom);
  } catch (error) {
    // Mapterhorn only guarantees worldwide coverage through zoom 12.
    if (zoom > 12 && isMissingTile(error)) {
      try {
        return await loadPatch(mapterhorn, lat, lon, sizeKm, 12);
      } catch {
        // Continue to AWS if the global Mapterhorn patch is also unusable.
      }
    }
  }
  return loadPatch(aws, lat, lon, sizeKm, chooseZoom(lat, sizeKm));
}
