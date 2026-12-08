# AGENTS.md

Notes for coding agents working in this repository. `README.md` is the user manual for the app; this file is about how to change it safely.

## What the project is

Mountain 3D Studio turns an invented mountain or a real location into a printable low-poly terrain model (binary STL, in millimetres). It is one Vite project with two pages:

| Page | Entry points | Root component | Content |
| --- | --- | --- | --- |
| Invented terrain | `index.html` → `src/main.js` | `src/App.svelte` | Seeded procedural mountain, JSON import/export for Blender |
| Real location | `real.html` → `src/real/main.js` | `src/RealApp.svelte` | Leaflet map, place search, real elevations, contours, wall engraving |

Stack: Svelte 5 (classic `$:` / `on:event` syntax), Vite 6, three.js, Leaflet, `cdt2d`. Plain ESM JavaScript: no TypeScript, no linter, no formatter.

`mountain_builder.py` is a separate Blender add-on (3.6+ / 4.x, runs on `bpy`). It shares no code with the web app; it only reads the JSON that the invented page exports (`format: "mountain3d-json"`, versions 1 and 2). It is not covered by the tests.

## Commands

```bash
npm ci            # install exactly the locked dependencies (what CI runs)
npm run dev       # Vite dev server: http://localhost:5173/mountain3d/ and /mountain3d/real.html
npm test          # node --test: test/*.test.js, offline, about 4 s
npm run build     # production build of both pages into dist/
npm run preview   # serve dist/ locally
```

- CI uses Node 22; build and tests also pass on Node 24.
- **CI only builds; it never runs the tests.** Run `npm test` before pushing.
- Every push to `main` goes live immediately at `https://marcorobol.github.io/mountain3d/` (`.github/workflows/deploy.yml`). There is no staging environment.
- The build warns about a chunk larger than 500 kB (three.js). That warning is expected.

## Source map

Everything that decides the shape of a model lives in `src/lib/` as plain functions without DOM or network access, so `node --test` can run them headlessly.

| File | Role |
| --- | --- |
| `src/lib/specs.js` | `inventedSpec` and `realSpec`: the single source of truth that maps each URL key (`s`, `h`, `f`…) to a setting name, range, step and file-name token. Also `realDefaults`. |
| `src/lib/link.js` | `readParams`, `writeParams`, `shareUrl`, `limitsOf`, `paramTokens`: query-string parsing, validation and formatting. |
| `src/lib/export.js` | `geometryForStl`, `encodeBinaryStl`, `downloadBlob`, `exportFileName`. |
| `src/lib/geometry.js` | `makeShellGeometry` and `makeSolidGeometry`, the printable body. Also the invented page's own Delaunay `triangulate`, `convexHull`, `pointInPolygon`. |
| `src/lib/viewer.js` | The only three.js scene code: `createViewer`, `makeTerrainMesh`, `setSlopeAnglesVisible`. Needs WebGL and a DOM. |
| `src/lib/dem.js` | Elevation tiles (Terrarium encoding): Mapterhorn with AWS fallback, mosaic, void filling, bilinear sampler, and the Leaflet hexagon. |
| `src/lib/realModel.js` | `simplifyRealTerrain` (chooses the vertices), `buildRealTerrain` (converts to millimetres, Z up), hexagon helpers. |
| `src/lib/terrainFeatures.js` | Summit, saddle and breakline detection plus error-driven refinement, used by `realModel.js`. |
| `src/lib/realScale.js` | Real-page settings from the URL, scale presets, ground coverage, legacy `km` links. |
| `src/lib/compass.js` | `compassWallDetails` (recessed N/S/W/E letters and the scale text on the side walls) and the block font (`blockTextOutlines`). |
| `src/lib/contours.js`, `src/lib/contourPlaques.js` | `addTerrainContours`: raised contour ridges on the outer skin, and plaques with engraved elevations. |
| `src/app.css` | All styling for both pages. |

## How a model gets built

Both pages share the tail of the pipeline:

1. A **surface**: `positions` (flat x, y, z triplets in mm, Z up) and `indices` (triangles).
2. A **printable body**, from `geometry.js`: `makeShellGeometry(positions, indices, wallThickness, decorateWalls?)`, the default hollow shell, or `makeSolidGeometry(positions, indices, decorateWalls?)` for **Fully filled**. Both return a `THREE.BufferGeometry`; its `userData` carries what the UI needs: `filled`, `wallMarks`, `outerFaces` (and `contours`, once `addTerrainContours` has run).
3. **Preview** with `makeTerrainMesh` inside `createViewer`; **export** with `geometryForStl` → `encodeBinaryStl` → `downloadBlob`, named by `exportFileName`.

The optional `decorateWalls(positions, tris, boundary, groundIndex, faces)` hook may append vertices to `positions` and triangles to `tris`. It returns `{ replaced, marks }`: the boundary vertices whose default wall strip it has replaced, and the marks it engraved. `compassWallDetails` is its only implementation.

- **Invented page** (`App.svelte`): the terrain function, the seeded generator (`seededRandom`) and the JSON import/export all live in the component. Points go on an elliptical outline, at landmarks and at random interior positions, then through `geometry.js`'s `triangulate`.
- **Real page** (`RealApp.svelte`): `readRealSettings` → `loadTerrain(lat, lon, km)` → `simplifyRealTerrain(terrain, facetCount)` → `buildRealTerrain` → shell or solid with `compassWallDetails` → `addTerrainContours`. Here **Detail** is the exact facet count (a test asserts it); on the invented page it is approximate.

## Invariants

These are what the tests and the product promise. Keep them true.

### Printability

- Every exported STL is a closed, manifold mesh with positive volume and no degenerate triangles. `verifyClosed()` in `test/terrain.test.js` is the reference check; reuse it whenever you touch `geometry.js`, `contours.js`, `contourPlaques.js` or `compass.js`.
- Units are millimetres and Z is up, like Blender and the STL. three.js is Y-up by default, so `createViewer` sets `camera.up`. `buildRealTerrain` negates pixel y because Mercator y grows southwards.
- Slope-angle labels are three.js sprites for the preview only. Never let them, or any other preview geometry, reach `geometryForStl`.
- The hollow shell falls back to the solid build whenever a clean shell is impossible: `makeShellGeometry` either returns a solid itself or throws, and the caller catches and calls `makeSolidGeometry`. Keep both paths working.
- A shell's ground boundary must be a single convex loop on Z = 0; the mitred rim depends on it. Boundary vertices are exactly Z = 0 regardless of terrain variation.
- Physical sizes: contour ridges 0.2 mm wide and 0.2 mm high; compass letters 4 mm tall and 0.6 mm deep. Marks that do not fit are skipped and reported, never shrunk.

### Links, seeds and file names

- The query string always contains **every** key of the page's spec, even at its default value, so a link reproduces the same model if the defaults change later. A new setting goes into the spec, not just into the component.
- Reading is forgiving: unknown keys are ignored, out-of-range values are clamped, values snap to the step. A hand-edited link must never break the page.
- The invented mountain is a pure function of its seed and shape settings. Do not add, remove or reorder `random()` calls in `makeTerrain`: every existing share link would show a different mountain.
- The real page's layout is deterministic, with no random seed: the same terrain and detail always give the same surface.
- File names are `m3d_<local date>_<one token per spec key, in spec order>.<stl|json>`, for example `m3d_2026-12-03_s300_h108_f30_v17_r35_w10_p1_d72_solid0.stl`. Tokens come from the spec (`percent`, `file(value)`), so a new key gets one automatically.
- Old real-page links that carry `km=` instead of `scale=` keep their ground coverage.
- An imported JSON model cannot travel in a link: the invented page clears the query string rather than leaving a misleading one.

### Data

- One patch, one zoom level, one source. Never mix Mapterhorn and AWS tiles, or two zoom levels, inside a hexagon: it would introduce seams. The fallback is all-or-nothing.
- Terrarium voids (`-32768`) are filled from neighbouring pixels. If any remain, loading fails with the "Elevation data is missing" message instead of producing a spike.
- Nominatim's public service allows at most one request per second: search only on submit (no autocomplete), with results cached per term.

## Conventions

- Match the surrounding code: 2-space indentation, single quotes, semicolons, `camelCase` functions, `UPPER_SNAKE_CASE` module constants, imports with explicit `.js` extensions.
- Comments and UI copy are in English. Comments explain why a piece of geometry or arithmetic is the way it is, and often which bug it prevents. Keep that style, and keep the comments true when the code changes.
- Keep `src/lib` free of DOM and network access, apart from `viewer.js` and the tile-loading half of `dem.js`. New model logic belongs there, not in a component.
- The components use Svelte 5's classic syntax (`$:`, `on:click`, `bind:value`). A component is either classic or runes-mode, so do not mix `$state` / `$derived` into these files.
- Slider ranges come from `limitsOf(spec)`; never hard-code `min`, `max` or `step` in the markup. The invented page's defaults are `defaultSettings` in `App.svelte`; the real page's are `realDefaults`.
- Tests use `node:test` and `node:assert/strict`, and their names read as sentences. They never touch the network: `dem-provider.test.js` stubs `fetch`, `createImageBitmap` and `document`. `dem.js` keeps a module-level tile cache, so that file re-imports it with a distinct `?case=` query string per scenario; do the same when you need a fresh module.
- Commit messages follow Conventional Commits in English (`feat: …`, `fix: …`), with a subject that says what changed for the user.
- `README.md` documents every control, range, URL parameter and file-name pattern. Update it in the same change whenever you alter one of them.
- The site is served from the `/mountain3d/` sub-path (`base` in `vite.config.js`), so link between pages with relative URLs (`./real.html`, `./`). A new page needs an entry in `rollupOptions.input`.
- `VITE_GEOCODER_URL` is the only build-time environment variable; it swaps the Nominatim-compatible search endpoint.
- Never commit `dist/` or `node_modules/`; both are ignored.
