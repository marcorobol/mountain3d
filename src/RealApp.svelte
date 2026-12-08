<script>
  import { onMount } from 'svelte';
  import L from 'leaflet';
  import 'leaflet/dist/leaflet.css';
  import { makeShellGeometry, makeSolidGeometry } from './lib/geometry.js';
  import { compassWallDetails } from './lib/compass.js';
  import { addTerrainContours } from './lib/contours.js';
  import { createViewer, makeTerrainMesh, setSlopeAnglesVisible } from './lib/viewer.js';
  import { limitsOf, readParams, shareUrl } from './lib/link.js';
  import { realSpec as spec } from './lib/specs.js';
  import { contourIntervals, scalePresets, coverageLimits, groundCoverageKm, supportsCoverage, readRealSettings } from './lib/realScale.js';
  import { geometryForStl, encodeBinaryStl, downloadBlob, exportFileName } from './lib/export.js';
  import { loadTerrain, hexagonLatLng } from './lib/dem.js';
  import { buildRealTerrain, hexagonSegments, simplifyRealTerrain } from './lib/realModel.js';

  const limits = limitsOf(spec);
  // Every setting is always in the query string, so a link reproduces the model.
  let settings = readRealSettings(window.location.search);
  $: coverageKm = groundCoverageKm(settings);
  let viewport;
  let mapElement;
  let viewer;
  let map;
  let hexagon;
  let centerMark;
  let resizingMap = false;
  let model;
  let terrainMesh;
  let showSlopeAngles = !settings.showContours;
  $: setSlopeAnglesVisible(terrainMesh, showSlopeAngles);
  let mounted = false;
  let buildId = 0;
  let patchKey;
  let patchPromise;
  let surfaceCache;
  let status = 'loading';
  let statusMessage = 'Loading terrain…';
  let terrainInfo = null;
  let footprint = { x: 0, y: 0 };
  let modelHeight = 0;
  let solidModel = false;
  let compassMarks = [];
  let contourInfo;
  $: missingCompassMarks = ['N', 'S', 'W', 'E', 'horizontal scale'].filter((mark) => !compassMarks.includes(mark));
  let printableStlMesh = null;
  let mapExpanded = false;
  // True while the map is maximized and the location has moved since the last
  // build. The preview is out of sight then, so no terrain is loaded for every
  // pan or zoom: one rebuild catches up when the map is restored.
  let deferredRebuild = false;
  let framed = '';

  const fmtCoord = (value, positive, negative) => `${Math.abs(value).toFixed(4)}° ${value >= 0 ? positive : negative}`;
  const fmtNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
  const coverageWarning = `Supported ground coverage is ${coverageLimits.min}–${coverageLimits.max} km. Adjust the footprint or horizontal scale.`;

  // --- Map: the area always sits at the centre of the map ---
  function selectionOutline(lat, lon) {
    const km = groundCoverageKm(settings);
    return supportsCoverage(km) ? hexagonLatLng(lat, lon, km) : [];
  }

  function updateCoverage() {
    if (hexagon) {
      const { lat, lon } = settings;
      const outline = selectionOutline(lat, lon);
      hexagon.setLatLngs(outline);
      if (outline.length) {
        const zoom = map.getBoundsZoom(L.latLngBounds(outline), false, L.point(48, 48));
        if (zoom < map.getZoom()) map.setView([lat, lon], zoom, { animate: false });
      }
    }
    scheduleRebuild();
  }

  function setHorizontalScale(value) {
    if (!scalePresets.includes(value) || value === settings.horizontalScale) return;
    settings.horizontalScale = value;
    updateCoverage();
  }

  function initMap() {
    const outline = selectionOutline(settings.lat, settings.lon);
    map = L.map(mapElement, { worldCopyJump: true, trackResize: false });
    const zoom = outline.length ? map.getBoundsZoom(L.latLngBounds(outline), false, L.point(48, 48)) : 12;
    map.setView([settings.lat, settings.lon], Math.min(14, zoom));
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    }).addTo(map);
    hexagon = L.polygon(outline, { color: '#e99a61', weight: 2, fillOpacity: 0.14, interactive: false }).addTo(map);
    centerMark = L.marker([settings.lat, settings.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'center-mark', html: '', iconSize: [14, 14] }) }).addTo(map);
    // While dragging, only the overlay follows; the (network) rebuild waits for the end.
    map.on('move', () => {
      const center = map.getCenter();
      hexagon.setLatLngs(selectionOutline(center.lat, center.lng));
      centerMark.setLatLng(center);
    });
    map.on('moveend', () => {
      if (resizingMap) return;
      const center = map.getCenter();
      const { lat, lon } = readParams(spec, new URLSearchParams({ lat: center.lat, lon: center.wrap().lng }));
      if (lat === settings.lat && lon === settings.lon) return;
      settings = { ...settings, lat, lon };
      if (mapExpanded) {
        deferredRebuild = true;
        syncShareUrl();
      } else {
        scheduleRebuild();
      }
    });
    map.on('click', (event) => map.panTo(event.latlng));
  }

  function toggleMapSize() {
    mapExpanded = !mapExpanded;
    if (!mapExpanded && deferredRebuild) {
      deferredRebuild = false;
      scheduleRebuild();
    }
  }

  // --- Model ---
  let rebuildTimer;
  function scheduleRebuild() {
    clearTimeout(rebuildTimer);
    buildId += 1;
    status = 'loading';
    statusMessage = 'Loading terrain…';
    rebuildTimer = setTimeout(rebuild, 250);
  }

  async function rebuild() {
    if (!mounted || !viewer) return;
    clearTimeout(rebuildTimer);
    // Whatever is built now catches up with the current location.
    deferredRebuild = false;
    const id = ++buildId;
    const config = { ...settings };
    const sizeKm = groundCoverageKm(config);
    if (!supportsCoverage(sizeKm)) {
      status = 'error';
      statusMessage = coverageWarning;
      printableStlMesh = null;
      terrainInfo = null;
      footprint = { x: 0, y: 0 };
      modelHeight = 0;
      framed = '';
      solidModel = false;
      terrainMesh = null;
      viewer.newModel();
      syncShareUrl();
      return;
    }
    status = 'loading';
    statusMessage = 'Loading terrain…';
    try {
      const key = `${config.lat}/${config.lon}/${sizeKm}`;
      if (patchKey !== key) {
        patchKey = key;
        const pending = loadTerrain(config.lat, config.lon, sizeKm);
        patchPromise = pending;
        pending.catch(() => { if (patchPromise === pending) patchKey = undefined; });
      }
      const terrain = await patchPromise;
      if (id !== buildId) return; // superseded by a newer request
      if (surfaceCache?.terrain !== terrain || surfaceCache.facetCount !== config.facetCount) {
        surfaceCache = { terrain, facetCount: config.facetCount, surface: simplifyRealTerrain(terrain, config.facetCount) };
      }
      const built = buildRealTerrain(terrain, config, surfaceCache.surface);
      const wallDetails = config.compassEngraving ? compassWallDetails(hexagonSegments(config.facetCount), config.horizontalScale) : undefined;
      let geometry;
      if (config.fullyFilled) {
        geometry = makeSolidGeometry(built.positions, built.indices, wallDetails);
      } else {
        try {
          geometry = makeShellGeometry(built.positions, built.indices, config.shellThickness, wallDetails);
        } catch (error) {
          console.warn('Real terrain shell fallback to solid:', error.message);
          geometry = makeSolidGeometry(built.positions, built.indices, wallDetails);
        }
      }
      const slopePositions = geometry.getAttribute('position');
      if (config.showContours) addTerrainContours(geometry, built.positions, surfaceCache.surface.heights, config.contourInterval);
      contourInfo = geometry.userData.contours;
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
      model = viewer.newModel();
      terrainMesh = makeTerrainMesh(geometry, 'Real terrain', slopePositions);
      model.add(terrainMesh);
      footprint = built.footprint;
      modelHeight = geometry.boundingBox.max.z;
      terrainInfo = {
        minElev: built.minElev, maxElev: built.maxElev, mpp: terrain.metersPerPixel,
        source: terrain.source, attributionUrl: terrain.attributionUrl, fallback: terrain.fallback,
      };
      solidModel = geometry.userData.filled;
      compassMarks = geometry.userData.wallMarks;
      printableStlMesh = geometryForStl(geometry);
      status = 'ready';
      frame();
    } catch (error) {
      if (id !== buildId) return;
      status = 'error';
      statusMessage = error.message || 'The terrain could not be loaded.';
      console.error(error);
    }
    syncShareUrl();
  }

  // Fit the block to its own viewport, including narrow windows, without
  // resetting the orbit when the user changes thickness or detail.
  function frame() {
    if (!modelHeight || !viewport.clientHeight || !viewport.clientWidth) return;
    const aspect = viewport.clientWidth / viewport.clientHeight;
    const key = `${footprint.y}/${Math.round(modelHeight / 10)}/${aspect}`;
    if (key === framed) return;
    framed = key;
    const controls = viewer.controls;
    const offset = viewer.camera.position.clone().sub(controls.target);
    controls.target.set(0, 0, modelHeight / 2);
    const halfFov = Math.atan(Math.tan(viewer.camera.fov * Math.PI / 360) * Math.min(aspect, 1));
    const radius = Math.hypot(footprint.y / 2, modelHeight / 2);
    const needed = radius * 1.08 / Math.sin(halfFov);
    viewer.camera.position.copy(controls.target).add(offset.setLength(Math.max(offset.length(), needed)));
  }

  // --- Share and export ---
  let shareTimer;
  function syncShareUrl() {
    clearTimeout(shareTimer);
    shareTimer = setTimeout(() => {
      try {
        window.history.replaceState(null, '', shareUrl(spec, settings));
      } catch {
        // Copy link builds the URL directly, so sharing still works.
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
      window.prompt('Copy this link:', url);
      return;
    }
    linkCopied = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { linkCopied = false; }, 1800);
  }

  function exportStl() {
    if (!printableStlMesh || status !== 'ready' || deferredRebuild) return;
    downloadBlob(exportFileName(spec, settings, 'stl'), encodeBinaryStl(printableStlMesh.positions, printableStlMesh.indices), 'model/stl');
  }

  // --- Place search (Nominatim public service: at most one request a second) ---
  let query = '';
  let results = [];
  let searching = false;
  let searchMessage = '';
  let lastSearchAt = 0;
  const searchCache = new Map();
  const searchEndpoint = import.meta.env.VITE_GEOCODER_URL || 'https://nominatim.openstreetmap.org/search';
  const ZOOM_FOR = { country: 5, state: 7, county: 9, city: 11, town: 12, village: 12, hamlet: 13 };

  async function runSearch(event) {
    event.preventDefault();
    const term = query.trim();
    if (!term || searching) return;
    const key = term.toLowerCase();
    if (searchCache.has(key)) {
      results = searchCache.get(key);
      searchMessage = results.length ? '' : 'No places found.';
      return;
    }
    if (Date.now() - lastSearchAt < 1100) {
      searchMessage = 'Please wait a second before searching again.';
      return;
    }
    lastSearchAt = Date.now();
    searching = true;
    searchMessage = '';
    results = [];
    try {
      const url = new URL(searchEndpoint);
      url.search = new URLSearchParams({ format: 'jsonv2', limit: '6', q: term });
      const response = await fetch(url, { referrerPolicy: 'strict-origin-when-cross-origin' });
      if (!response.ok) throw new Error(`Search failed (${response.status})`);
      const matches = await response.json();
      searchCache.set(key, matches);
      if (query.trim().toLowerCase() !== key) return;
      results = matches;
      searchMessage = results.length ? '' : 'No places found.';
    } catch (error) {
      console.warn(error.message);
      searchMessage = 'Search unavailable. You can still pick a spot on the map.';
    } finally {
      searching = false;
    }
  }

  function goTo(result) {
    results = [];
    map.setView([Math.max(-85, Math.min(85, Number(result.lat))), Number(result.lon)], ZOOM_FOR[result.type] ?? 13);
  }

  onMount(() => {
    viewer = createViewer(viewport);
    initMap();
    const layoutObserver = new ResizeObserver((entries) => {
      if (entries.some(({ target }) => target === mapElement)) {
        // Leaflet rounds pixel offsets when resizing. Don't turn that into a new location.
        resizingMap = true;
        map.invalidateSize({ animate: false });
        map.setView([settings.lat, settings.lon], map.getZoom(), { reset: true });
        resizingMap = false;
      }
      if (entries.some(({ target }) => target === viewport)) frame();
    });
    layoutObserver.observe(mapElement);
    layoutObserver.observe(viewport);
    mounted = true;
    rebuild();
    return () => {
      mounted = false;
      buildId += 1;
      [rebuildTimer, shareTimer, copiedTimer].forEach(clearTimeout);
      layoutObserver.disconnect();
      map?.remove();
      viewer.dispose();
    };
  });
</script>

<svelte:head>
  <title>Mountain 3D Studio — Real location</title>
</svelte:head>

<main class="app-shell real-shell">
  <header class="topbar">
    <div class="brand-mark">M3</div>
    <div>
      <p class="eyebrow">REAL TERRAIN MODEL</p>
      <h1>Mountain 3D Studio</h1>
    </div>
    <div class="topbar-spacer"></div>
    <a class="credit" href="https://github.com/marcorobol" target="_blank" rel="noopener"><span>by</span>Marco Robol</a>
    <a class="page-link" href="./">← Invented</a>
    <div class="status-pill"><span></span> LIVE PREVIEW</div>
  </header>

  <section class="workspace real-workspace" class:map-expanded={mapExpanded}>
    <aside class="controls">
      <div class="variant-bar"><span class="coords">{fmtCoord(settings.lat, 'N', 'S')} · {fmtCoord(settings.lon, 'E', 'W')}</span></div>
      <div class="panel-intro">
        <p class="eyebrow">REAL LOCATION</p>
        <h2>Pick a place on the map</h2>
        <p>Pan the map or search for a place: the hexagon marks the area, and the model is the real terrain inside it, as a printable block with vertical sides.</p>
      </div>

      <div class="control-group">
        <div class="section-title">Location</div>
        <label>Footprint <strong>{settings.baseSize} mm corner to corner</strong><input type="range" min={limits.baseSize[0]} max={limits.baseSize[1]} step={limits.baseSize[2]} bind:value={settings.baseSize} on:input={updateCoverage} /></label>
        <label>Horizontal scale
          <select class="scale-field" value={settings.horizontalScale} on:change={(event) => setHorizontalScale(Number(event.currentTarget.value))}>
            {#if !scalePresets.includes(settings.horizontalScale)}
              <option value={settings.horizontalScale} disabled>1:{fmtNumber.format(settings.horizontalScale)}</option>
            {/if}
            {#each scalePresets as scale}<option value={scale}>1:{fmtNumber.format(scale)}</option>{/each}
          </select>
        </label>
        <p class="coverage-summary">Ground coverage <strong>{fmtNumber.format(coverageKm)} km corner to corner</strong></p>
        {#if !supportsCoverage(coverageKm)}<p class="hint" role="status">{coverageWarning}</p>{/if}
        <label>Vertical scale <strong>{settings.verticalScale.toFixed(1)}×</strong><input type="range" min={limits.verticalScale[0]} max={limits.verticalScale[1]} step={limits.verticalScale[2]} bind:value={settings.verticalScale} on:input={rebuild} /></label>
        {#if terrainInfo}
          <div class="terrain-info">
            <div><span>Elevation</span><b>{Math.round(terrainInfo.minElev)} – {Math.round(terrainInfo.maxElev)} m</b></div>
            <div><span>Relief</span><b>{Math.round(terrainInfo.maxElev - terrainInfo.minElev)} m</b></div>
            <div><span>Tile spacing</span><b>{terrainInfo.mpp < 10 ? terrainInfo.mpp.toFixed(1) : Math.round(terrainInfo.mpp)} m/px</b></div>
            <div><span>Source</span><b><a href={terrainInfo.attributionUrl}>{terrainInfo.source}</a>{terrainInfo.fallback ? ' (fallback)' : ''}</b></div>
          </div>
        {/if}
      </div>

      <div class="control-group">
        <div class="section-title">Shape</div>
        <label>Detail <strong>~{settings.facetCount} facets</strong><input type="range" min={limits.facetCount[0]} max={limits.facetCount[1]} step={limits.facetCount[2]} bind:value={settings.facetCount} on:input={scheduleRebuild} /></label>
        <p class="hint">More facets preserve smaller terrain features.</p>
        <label>Shell thickness <strong>{settings.shellThickness} mm{solidModel ? ' · solid' : ''}</strong><input type="range" min={limits.shellThickness[0]} max={limits.shellThickness[1]} step={limits.shellThickness[2]} bind:value={settings.shellThickness} on:input={rebuild} disabled={settings.fullyFilled} /></label>
        <label class="switch"><input type="checkbox" bind:checked={settings.fullyFilled} on:change={rebuild} /><span></span>Fully filled</label>
        {#if settings.fullyFilled}<p class="hint">Prints a solid model at any size, ignoring the shell thickness.</p>{/if}
        <label class="switch"><input type="checkbox" bind:checked={settings.compassEngraving} on:change={rebuild} /><span></span>Compass and scale engraving</label>
        {#if settings.compassEngraving}
          <p class="hint">Recesses N, S, W, E and the horizontal scale into the side walls.</p>
          {#if status === 'ready' && missingCompassMarks.length}
            <p class="hint" role="status">Not enough room to engrave: {missingCompassMarks.join(', ')}.</p>
          {/if}
        {/if}
        <label class="switch"><input type="checkbox" bind:checked={showSlopeAngles} /><span></span>Show slope angles</label>
        <label class="switch"><input type="checkbox" bind:checked={settings.showContours} on:change={rebuild} /><span></span>Raised contours</label>
        {#if settings.showContours}
          <label>Contour interval
            <select class="scale-field" bind:value={settings.contourInterval} on:change={scheduleRebuild}>
              {#each contourIntervals as interval}<option value={interval}>{interval} m</option>{/each}
            </select>
          </label>
          <p class="hint">Lines are about 0.2 mm wide and 0.2 mm high. Index elevations (every {settings.contourInterval * 5} m) are engraved where there is room.</p>
          {#if status === 'ready' && contourInfo}
            <p class="hint" role="status">{contourInfo.levels.length} contour levels · {contourInfo.labels.length} engraved elevations.{contourInfo.crowded ? ' Lines narrow on steep slopes; try a wider interval.' : ''}</p>
          {/if}
        {/if}
      </div>

      <div class="actions">
        <button class="ghost share" on:click={copyLink} disabled={status !== 'ready'}>{linkCopied ? 'Link copied' : 'Copy link to this model'}</button>
        {#if deferredRebuild}<p class="hint" role="status">Map maximized: the model is rebuilt, and can be exported, once you minimize the map.</p>{/if}
        <button class="primary" on:click={exportStl} disabled={status !== 'ready' || deferredRebuild}>Export printable STL</button>
      </div>

      <p class="attribution">Map and search © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a></p>
    </aside>

    <section class="viewport-panel">
      <div class="viewport" bind:this={viewport}></div>
      <div class="viewport-hud top-left"><span class="dot orange"></span> REAL TERRAIN / {fmtCoord(settings.lat, 'N', 'S')} {fmtCoord(settings.lon, 'E', 'W')}</div>
      <div class="dimensions"><span>MODEL</span><b>{Math.round(footprint.x)} × {Math.round(footprint.y)} × {Math.round(modelHeight)} mm</b></div>
      <div class="viewport-hud bottom-left">Drag to rotate · Scroll or pinch to zoom</div>
      {#if status !== 'ready'}
        <div class="viewer-status" class:error={status === 'error'} role="status">{statusMessage}</div>
      {:else if deferredRebuild}
        <div class="viewer-status" role="status">Map maximized: minimize it to update this preview.</div>
      {/if}
    </section>

    <section id="location-map" class="map-panel" aria-label="Location map">
      <div class="map-search">
        <div class="map-toolbar">
          <form on:submit={runSearch}>
            <input type="search" aria-label="Place name" placeholder="Search a place…" bind:value={query} on:input={() => { results = []; searchMessage = ''; }} />
            <button type="submit" disabled={searching || !query.trim()}>{searching ? 'Searching…' : 'Search'}</button>
          </form>
          <button type="button" class="map-resize" aria-controls="location-map" aria-expanded={mapExpanded} aria-label={mapExpanded ? 'Restore map size' : 'Expand map'} on:click={toggleMapSize}>{mapExpanded ? 'Minimize' : 'Maximize'}</button>
        </div>
        {#if searchMessage}<div class="search-note" role="status">{searchMessage}</div>{/if}
        {#if results.length}
          <ul class="search-results">
            {#each results as result (result.place_id)}
              <li><button class="result" on:click={() => goTo(result)}><b>{result.name ?? result.display_name.split(',')[0]}</b><span>{result.display_name}</span></button></li>
            {/each}
          </ul>
        {/if}
      </div>
      <div class="map" bind:this={mapElement}></div>
    </section>
  </section>
</main>
