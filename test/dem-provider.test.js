import assert from 'node:assert/strict';
import { test } from 'node:test';

test('elevation loading prefers Mapterhorn and falls back for the whole patch', async (t) => {
  for (const [scenario, primaryStatus, expectedSource, expectedZoom] of [
    ['regional coverage', () => 200, 'Mapterhorn', 15],
    ['only global coverage', (zoom) => zoom > 12 ? 404 : 200, 'Mapterhorn', 12],
    ['primary unavailable', () => 503, 'AWS Terrain Tiles', 13],
    ['primary has only voids', () => 200, 'AWS Terrain Tiles', 13],
  ]) {
    await t.test(scenario, async (t) => {
      const { loadTerrain } = await import(`../src/lib/dem.js?case=${encodeURIComponent(scenario)}`);
      const requests = [];
      t.mock.method(globalThis, 'fetch', async (url) => {
        const primary = new URL(url).hostname === 'tiles.mapterhorn.com';
        const [z, x, y] = new URL(url).pathname.split('/').slice(-3);
        const zoom = Number(z);
        assert(Number(x) >= 0 && Number(x) < 2 ** zoom);
        assert(parseInt(y, 10) >= 0 && parseInt(y, 10) < 2 ** zoom);
        requests.push({ primary, zoom });
        const status = primary ? primaryStatus(zoom) : 200;
        return { status, ok: status === 200, blob: async () => ({ primary }) };
      });
      globalThis.createImageBitmap = async ({ primary }) => ({
        width: primary ? 512 : 256, height: primary ? 512 : 256, close() {},
      });
      globalThis.document = {
        createElement: () => ({
          getContext: () => ({
            drawImage() {},
            getImageData: (_, __, width) => {
              const isPrimary = width === 512;
              const data = new Uint8ClampedArray(width * width * 4);
              for (let i = 0; i < data.length; i += 4) {
                data[i] = 128;
                data[i + 1] = isPrimary ? 123 : 45;
                data[i + 3] = isPrimary && scenario === 'primary has only voids' ? 0 : 255;
              }
              return { data };
            },
          }),
        }),
      };
      t.after(() => { delete globalThis.createImageBitmap; delete globalThis.document; });

      const patch = await loadTerrain(45.9763, 7.6586, 4);
      const fallback = expectedSource === 'AWS Terrain Tiles';
      assert.equal(patch.source, expectedSource);
      assert.equal(patch.fallback, fallback);
      assert.equal(patch.zoom, expectedZoom);
      assert.equal(patch.sample(0, 0), fallback ? 45 : 123);
      assert.equal(requests[0].primary, true);
      assert.equal(requests.some(({ primary }) => !primary), fallback);
      if (expectedZoom === 15) assert(Math.abs(patch.metersPerPixel - 1.66) < 0.01);
      if (expectedZoom === 12) assert(requests.some(({ primary, zoom }) => primary && zoom === 12));
    });
  }
});
