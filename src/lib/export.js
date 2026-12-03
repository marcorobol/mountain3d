import { paramTokens } from './link.js';

export function geometryForStl(geometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  return {
    positions: Array.from(position.array),
    indices: index ? Array.from(index.array) : Array.from({ length: position.count }, (_, value) => value),
  };
}

// Binary STL in millimetres: 80-byte header, triangle count, then 50 bytes per
// triangle (normal, three vertices, attribute count).
export function encodeBinaryStl(positions, indices, header = 'Mountain 3D printable model - millimetres') {
  const faceCount = indices.length / 3;
  const buffer = new ArrayBuffer(84 + faceCount * 50);
  const bytes = new Uint8Array(buffer);
  bytes.set(new TextEncoder().encode(header).slice(0, 80));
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
  return buffer;
}

export function downloadBlob(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// m3d_<local date>_<one token per link parameter>
export function exportFileName(spec, values, extension) {
  return `m3d_${localDate()}_${paramTokens(spec, values).join('_')}.${extension}`;
}
