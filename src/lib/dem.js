// Real elevation for a patch of the world: AWS Open Data "Terrain Tiles"
// (Terrarium-encoded PNG, a global mosaic of SRTM, GMTED, ETOPO1 and NED).
// Free, no key, and served with CORS for any origin, so GitHub Pages can read
// it straight from the browser.
//
// Everything except fetching and decoding the PNGs is pure and tested headlessly.
// Coordinates are global Mercator pixels; y grows southwards.

export const TERRAIN_CREDIT = 'Terrain tiles: AWS Open Data (SRTM, GMTED, ETOPO1, NED)';
const tileUrl = (zoom, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${x}/${y}.png`;
const worldSize = (zoom) => 256 * 2 ** zoom;

export const lonToX = (lon, zoom) => ((lon + 180) / 360) * worldSize(zoom);
export const latToY = (lat, zoom) => {
  const radians = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * worldSize(zoom);
};
export const xToLon = (x, zoom) => (x / worldSize(zoom)) * 360 - 180;
export const yToLat = (y, zoom) => {
  const n = Math.PI - (2 * Math.PI * y) / worldSize(zoom);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};
export const metersPerPixel = (lat, zoom) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;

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

// Pick the zoom at which the patch spans at most ~600 px, and no finer than
// zoom 14 (the source is ~30 m, so anything finer is only upsampled).
export function chooseZoom(lat, sizeKm) {
  for (let zoom = 14; zoom >= 10; zoom -= 1) {
    if ((sizeKm * 1000) / metersPerPixel(lat, zoom) <= 600) return zoom;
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
export function fillVoids(mosaic, width, height) {
  const isVoid = (i) => !Number.isFinite(mosaic[i]) || mosaic[i] <= -32767.5;
  const filled = { count: 0 };
  for (let pass = 0; pass < 256; pass += 1) {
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
export function terrainFromTiles(zoom, mpp, cx, cy, radiusPx, tileAt) {
  const bounds = mosaicBounds(cx, cy, radiusPx);
  const { mosaic, width, height } = assembleMosaic(bounds, tileAt);
  const voidsFilled = fillVoids(mosaic, width, height);
  const global = makeSampler(mosaic, bounds, width, height);
  return { zoom, metersPerPixel: mpp, radiusPx, voidsFilled, sample: (x, y) => global(cx + x, cy + y) };
}

// Terrarium tiles, cached per zoom/x/y for the life of the page.
const tileCache = new Map();
const tileSize = 256;

async function fetchTile(zoom, x, y) {
  const response = await fetch(tileUrl(zoom, x, y));
  if (!response.ok) throw new Error(`Terrain tile ${zoom}/${x}/${y} could not be loaded (${response.status}).`);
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

function loadTile(zoom, x, y) {
  const key = `${zoom}/${x}/${y}`;
  if (!tileCache.has(key)) {
    const pending = fetchTile(zoom, x, y).catch((error) => {
      if (tileCache.get(key) === pending) tileCache.delete(key);
      throw error;
    });
    tileCache.set(key, pending);
    if (tileCache.size > 96) tileCache.delete(tileCache.keys().next().value);
  }
  return tileCache.get(key);
}

// Elevation patch for a hexagon of `sizeKm` corner-to-corner centred on a point.
export async function loadTerrain(lat, lon, sizeKm) {
  const zoom = chooseZoom(lat, sizeKm);
  const mpp = metersPerPixel(lat, zoom);
  const cx = lonToX(lon, zoom), cy = latToY(lat, zoom);
  const radiusPx = (sizeKm * 1000) / 2 / mpp;
  const bounds = mosaicBounds(cx, cy, radiusPx);
  const tiles = new Map();
  const pending = [];
  const wrap = (value, size) => ((value % size) + size) % size;
  const tileCount = 2 ** zoom;
  for (let ty = Math.floor(bounds.y0 / tileSize); ty <= Math.floor(bounds.y1 / tileSize); ty += 1) {
    for (let tx = Math.floor(bounds.x0 / tileSize); tx <= Math.floor(bounds.x1 / tileSize); tx += 1) {
      pending.push(loadTile(zoom, wrap(tx, tileCount), Math.max(0, Math.min(tileCount - 1, ty)))
        .then((tile) => tiles.set(`${tx}/${ty}`, tile)));
    }
  }
  await Promise.all(pending);
  const tileAt = (x, y) => tiles.get(`${Math.floor(x / tileSize)}/${Math.floor(y / tileSize)}`)[wrap(y, tileSize) * tileSize + wrap(x, tileSize)];
  return terrainFromTiles(zoom, mpp, cx, cy, radiusPx, tileAt);
}
