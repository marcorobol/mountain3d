<script>
  import { onMount } from 'svelte';
  import * as THREE from 'three';
  import { triangulate, convexHull, pointInPolygon, makeShellGeometry, makeSolidGeometry } from './lib/geometry.js';
  import { createViewer, makeAngleSprite } from './lib/viewer.js';
  import { limitsOf, readParams, shareUrl } from './lib/link.js';
  import { inventedSpec as spec } from './lib/specs.js';
  import { geometryForStl, encodeBinaryStl, downloadBlob, exportFileName } from './lib/export.js';

  let viewport;
  let viewer;
  let model = new THREE.Group();
  let mounted = false;
  let exportMesh = null;
  let printableStlMesh = null;
  let importedTop = null;
  let fileInput;
  // Slider ranges of every model setting: [min, max, step], derived from the
  // parameter spec so the sliders and the shareable link cannot drift apart.
  const limits = limitsOf(spec);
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
  // Every model setting is always written to the query string (see lib/link.js),
  // so a shared link reproduces the exact model even if the defaults change.
  let settings = { ...defaultSettings, ...readParams(spec, window.location.search) };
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
    // Keep existing links unchanged through 70. Above that, taper the old
    // point surplus so the top end stays close to the stated facet budget.
    const targetPoints = settings.facetCount <= 70
      ? pointCount + boundaryCount
      : Math.floor((settings.facetCount + 2 + hull.length) / 2
        + (boundaryCount + 0.5) * Math.max(0, 300 - settings.facetCount) / (300 - 70));
    while (points.length < targetPoints) {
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
    downloadBlob(exportFileName(spec, settings, 'json'), JSON.stringify(exportMesh, null, 2), 'application/json');
  }

  function exportPrintableStl() {
    if (!printableStlMesh) return;
    const { positions, indices } = printableStlMesh;
    downloadBlob(exportFileName(spec, settings, 'stl'), encodeBinaryStl(positions, indices), 'model/stl');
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

  function rebuild() {
    if (!mounted || !viewer) return;
    model = viewer.newModel();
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
        window.history.replaceState(null, '', importedTop ? window.location.pathname : shareUrl(spec, settings));
      } catch {
        // Sharing still works through Copy link, which builds the URL directly.
      }
    }, 300);
  }

  let linkCopied = false;
  let copiedTimer;
  async function copyLink() {
    const url = shareUrl(spec, settings);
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
    viewer = createViewer(viewport);
    mounted = true;
    rebuild();
    return () => {
      clearTimeout(shareTimer);
      clearTimeout(copiedTimer);
      viewer.dispose();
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
    <a class="page-link" href="./real.html">Real location →</a>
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
