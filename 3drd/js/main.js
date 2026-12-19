/* Pointe-Noire 3D – MapLibre GL JS */
(() => {
  const STYLES = {
    day: 'https://tiles.openfreemap.org/styles/liberty',
    night: 'https://tiles.openfreemap.org/styles/dark',
  };
  const HOME = { center: [11.8505, -4.8030], zoom: 15.2, pitch: 60, bearing: -35 };

  // Palettes de hauteur des bâtiments ordinaires
  const RAMP = {
    day:   [[3, '#efe6d8'], [8, '#e3cfb2'], [15, '#c9a77f'], [30, '#9c7655']],
    night: [[3, '#1c2436'], [8, '#2c3550'], [15, '#5a4a3a'], [30, '#b8864a']],
  };

  const state = { mode: 'day', data: null, markers: [], tour: null, selected: null };
  const $ = (id) => document.getElementById(id);

  const map = new maplibregl.Map({
    container: 'map',
    style: STYLES.day,
    ...HOME,
    maxPitch: 80,
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new maplibregl.FullscreenControl(), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');

  // ---------- Données ----------
  async function loadData() {
    // 'no-cache' : le navigateur revalide auprès du serveur, une donnée modifiée est donc prise en compte
    const get = (url) => fetch(url, { cache: 'no-cache' }).then((r) => r.json());
    const [buildings, landmarks, zones, meta] = await Promise.all([
      get('data/buildings.geojson'),
      get('data/landmarks.geojson'),
      get('data/zones.geojson'),
      get('data/landmarks.json'),
    ]);
    const byId = {};
    for (const f of landmarks.features) {
      const m = meta.landmarks.find((l) => l.id === f.properties.lid);
      // landmarks.json fait foi pour la couleur et la hauteur (pas besoin de relancer le script)
      f.properties.color = m.color;
      f.properties.h = m.height;
      byId[m.id] ={ ...m, kind: 'landmark', lon: f.properties.cx, lat: f.properties.cy };
    }
    for (const p of meta.pois) byId[p.id] = { ...p, kind: 'poi' };

    // Limiter la caméra autour des zones modélisées
    const pts = zones.features.flatMap((f) => f.geometry.coordinates[0]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const pad = 0.025;
    map.setMaxBounds([[Math.min(...xs) - pad, Math.min(...ys) - pad], [Math.max(...xs) + pad, Math.max(...ys) + pad]]);

    return { buildings, landmarks, zones, meta, byId };
  }

  // ---------- Couches ----------
  function rampExpr(mode) {
    const e = ['interpolate', ['linear'], ['get', 'h']];
    for (const [h, c] of RAMP[mode]) e.push(h, c);
    return e;
  }

  function styleBasemap(mode) {
    const night = mode === 'night';
    for (const layer of map.getStyle().layers) {
      // Nos bâtiments remplacent les volumes du fond de carte
      if (layer.type === 'fill-extrusion') map.setLayoutProperty(layer.id, 'visibility', 'none');
      if (layer['source-layer'] === 'water' && layer.type === 'fill') {
        map.setPaintProperty(layer.id, 'fill-color', night ? '#0a2342' : '#5fa8dd');
      }
    }
  }

  function addLayers() {
    const d = state.data;
    const night = state.mode === 'night';
    styleBasemap(state.mode);

    map.addSource('zones', { type: 'geojson', data: d.zones });
    map.addSource('buildings', { type: 'geojson', data: d.buildings });
    map.addSource('landmarks', { type: 'geojson', data: d.landmarks });

    map.addLayer({
      id: 'zones-fill', type: 'fill', source: 'zones',
      paint: { 'fill-color': night ? '#3b5bdb' : '#ffffff', 'fill-opacity': night ? 0.05 : 0.18 },
    });
    map.addLayer({
      id: 'zones-line', type: 'line', source: 'zones',
      paint: { 'line-color': night ? '#7aa2ff' : '#2f8fe0', 'line-width': 2, 'line-dasharray': [3, 2], 'line-opacity': 0.7 },
    });
    map.addLayer({
      id: 'buildings-3d', type: 'fill-extrusion', source: 'buildings',
      paint: {
        'fill-extrusion-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ffd166', rampExpr(state.mode)],
        'fill-extrusion-height': ['get', 'h'],
        'fill-extrusion-base': ['coalesce', ['get', 'mh'], 0],
        'fill-extrusion-opacity': night ? 0.95 : 0.92,
        'fill-extrusion-vertical-gradient': true,
      },
    });
    map.addLayer({
      id: 'landmarks-3d', type: 'fill-extrusion', source: 'landmarks',
      paint: {
        'fill-extrusion-color': ['get', 'color'],
        'fill-extrusion-height': ['get', 'h'],
        'fill-extrusion-base': 0,
        'fill-extrusion-opacity': 1,
        'fill-extrusion-vertical-gradient': true,
      },
    });
    map.addLayer({
      id: 'landmarks-glow', type: 'line', source: 'landmarks',
      paint: { 'line-color': ['get', 'color'], 'line-width': night ? 6 : 3, 'line-blur': night ? 6 : 2, 'line-opacity': 0.9 },
    });

    map.setLight(night
      ? { anchor: 'map', position: [1.2, 200, 50], color: '#9fb4ff', intensity: 0.35 }
      : { anchor: 'map', position: [1.5, 230, 35], color: '#ffffff', intensity: 0.45 });

    if (map.setSky) {
      try {
        map.setSky(night
          ? { 'sky-color': '#05070f', 'horizon-color': '#1b2440', 'fog-color': '#0b1020', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.6 }
          : { 'sky-color': '#7cc0f2', 'horizon-color': '#e8f3fb', 'fog-color': '#ffffff', 'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0.5, 'fog-ground-blend': 0.9 });
      } catch (e) { /* ciel optionnel */ }
    }
  }

  // ---------- Étiquettes (marqueurs HTML avec tige proportionnelle à la hauteur) ----------
  function buildMarkers() {
    const d = state.data;
    const items = [
      ...Object.values(d.byId),
    ];
    for (const it of items) {
      const el = document.createElement('div');
      el.className = 'lm-label' + (it.kind === 'poi' ? ' poi' : '') + (it.id === 'atlantique' ? ' ocean' : '');
      el.style.setProperty('--c', it.color || '#2f8fe0');
      el.innerHTML = `<div class="name">${it.name}</div><div class="stem"></div>`;
      if (it.camera) el.querySelector('.name').addEventListener('click', (ev) => { ev.stopPropagation(); stopTour(); focus(it.id); });
      const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([it.lon, it.lat]).addTo(map);
      state.markers.push({ it, el, stem: el.querySelector('.stem'), marker });
    }
    updateStems();
  }

  function updateStems() {
    const z = map.getZoom();
    const pitch = map.getPitch() * Math.PI / 180;
    for (const m of state.markers) {
      const h = m.it.height || 0;
      const metersPerPx = 40075016.7 * Math.cos(m.it.lat * Math.PI / 180) / (512 * Math.pow(2, z));
      const px = Math.max(h / metersPerPx * Math.sin(pitch) + (m.it.kind === 'poi' ? 18 : 8), 8);
      m.stem.style.height = `${Math.min(px, 600)}px`;
      // Masquer les étiquettes secondaires quand on est très loin
      m.el.style.display = z < 13.5 && m.it.kind === 'poi' && m.it.id !== 'atlantique' ? 'none' : '';
    }
    declutter();
  }

  // Masque les étiquettes qui en chevauchent une plus importante (plus haute ou sélectionnée)
  let declutterQueued = false;
  function declutter() {
    if (declutterQueued) return;
    declutterQueued = true;
    requestAnimationFrame(() => {
      declutterQueued = false;
      const ordered = [...state.markers].sort((a, b) =>
        (b.it.id === state.selected) - (a.it.id === state.selected) || (b.it.height || 0) - (a.it.height || 0));
      const kept = [];
      for (const m of ordered) {
        const name = m.el.querySelector('.name');
        name.style.visibility = '';
        if (m.el.style.display === 'none') continue;
        const r = name.getBoundingClientRect();
        const hit = kept.some((k) => r.left < k.right + 4 && r.right > k.left - 4 && r.top < k.bottom + 2 && r.bottom > k.top - 2);
        if (hit) { name.style.visibility = 'hidden'; m.stem.style.visibility = 'hidden'; } else { m.stem.style.visibility = ''; kept.push(r); }
      }
    });
  }

  // ---------- Fiche infos ----------
  function showCard(it) {
    state.selected = it.id;
    $('card').hidden = false;
    $('card-swatch').style.background = it.color || '#2f8fe0';
    $('card-title').textContent = it.name;
    const facts = [];
    if (it.height) {
      const tag = it.height_src === 'verifiee' ? '<span class="tag-ok">vérifiée</span>' : '<span class="tag-est">estimée</span>';
      facts.push(['Hauteur', `${String(it.height).replace('.', ',')} m ${tag}`]);
    }
    if (it.year) facts.push(['Année', it.year]);
    facts.push(['Coordonnées', `${it.lat.toFixed(4)}, ${it.lon.toFixed(4)}`]);
    $('card-facts').innerHTML = facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
    $('card-desc').textContent = it.description || '';
    document.querySelectorAll('#lm-list li').forEach((li) => li.classList.toggle('active', li.dataset.id === it.id));
  }

  function showBuildingCard(p) {
    const labels = { yes: 'Bâtiment', house: 'Maison', residential: 'Résidentiel', apartments: 'Immeuble d\'habitation',
      commercial: 'Commercial', retail: 'Commerce', office: 'Bureaux', industrial: 'Industriel', warehouse: 'Entrepôt',
      school: 'École', church: 'Église', hotel: 'Hôtel', construction: 'En construction', garage: 'Garage' };
    const src = { osm: '<span class="tag-ok">OSM</span>', niveaux: '<span class="tag-ok">d\'après les niveaux</span>', estimee: '<span class="tag-est">estimée</span>' };
    $('card').hidden = false;
    $('card-swatch').style.background = '#c9a77f';
    $('card-title').textContent = p.n || labels[p.t] || 'Bâtiment';
    $('card-facts').innerHTML = `<dt>Type</dt><dd>${labels[p.t] || p.t}</dd><dt>Hauteur</dt><dd>${String(p.h).replace('.', ',')} m ${src[p.s] || ''}</dd>`
      + `<dt>OSM</dt><dd><a href="https://www.openstreetmap.org/way/${p.id}" target="_blank" rel="noopener">way ${p.id}</a></dd>`;
    $('card-desc').textContent = '';
    document.querySelectorAll('#lm-list li').forEach((li) => li.classList.remove('active'));
  }

  function focus(id, duration = 3500) {
    const it = state.data.byId[id];
    if (!it || !it.camera) return Promise.resolve();
    showCard(it);
    // Marges pour que le monument ne soit pas caché par les panneaux
    const narrow = window.innerWidth < 700;
    const panelW = $('panel').classList.contains('collapsed') ? 0 : $('panel').offsetWidth + 14;
    const padding = narrow
      ? { top: $('panel').offsetHeight + 20, bottom: $('card').offsetHeight + 40, left: 0, right: 0 }
      : { top: 40, bottom: 40, left: panelW, right: $('card').offsetWidth + 60 };
    // Monter le centre de vue selon la hauteur, pour garder le sommet visible
    const offsetY = Math.min((it.height || 0) * 1.2, 160);
    return new Promise((resolve) => {
      map.once('moveend', resolve);
      map.flyTo({ center: [it.lon, it.lat], ...it.camera, padding, offset: [0, offsetY], duration, essential: true, curve: 1.3 });
    });
  }

  // ---------- Visite guidée ----------
  const sleep = (ms, token) => new Promise((res) => { token.timer = setTimeout(res, ms); token.wake = res; });

  async function runTour() {
    stopTour();
    const token = { cancelled: false, skip: false };
    state.tour = token;
    $('btn-tour').classList.add('active');
    $('btn-next').disabled = false;
    $('btn-stop').disabled = false;
    const ids = state.data.meta.tour;
    for (let i = 0; i < ids.length && !token.cancelled; i++) {
      $('status').textContent = `Visite : étape ${i + 1}/${ids.length}`;
      await focus(ids[i], 4500);
      if (token.cancelled) break;
      // Petite rotation autour du monument pendant la pause
      map.easeTo({ bearing: map.getBearing() + 40, duration: 6000, easing: (t) => t });
      await sleep(6000, token);
    }
    if (!token.cancelled) { map.flyTo({ ...HOME, duration: 4000 }); finishTour(); }
  }

  function nextStep() {
    if (!state.tour) return;
    clearTimeout(state.tour.timer);
    map.stop();
    state.tour.wake && state.tour.wake();
  }

  function stopTour() {
    if (!state.tour) return;
    state.tour.cancelled = true;
    clearTimeout(state.tour.timer);
    state.tour.wake && state.tour.wake();
    map.stop();
    finishTour();
  }

  function finishTour() {
    state.tour = null;
    $('btn-tour').classList.remove('active');
    $('btn-next').disabled = true;
    $('btn-stop').disabled = true;
    $('status').textContent = statusText();
  }

  // ---------- Jour / nuit ----------
  function toggleDayNight() {
    state.mode = state.mode === 'day' ? 'night' : 'day';
    document.body.classList.toggle('night', state.mode === 'night');
    $('btn-daynight').textContent = state.mode === 'night' ? '☀️ Jour' : '🌙 Nuit';
    setRampLegend();
    map.once('style.load', addLayers);
    map.setStyle(STYLES[state.mode], { diff: false });
  }

  function setRampLegend() {
    const stops = RAMP[state.mode].map(([, c], i, a) => `${c} ${(i / (a.length - 1)) * 100}%`).join(',');
    document.querySelector('.legend .ramp').style.setProperty('--ramp', `linear-gradient(90deg, ${stops})`);
  }

  const statusText = () => `${state.data.buildings.features.length.toLocaleString('fr-FR')} bâtiments modélisés`;

  // ---------- Interactions ----------
  let hoverId = null;
  function setHover(id) {
    if (hoverId !== null) map.setFeatureState({ source: 'buildings', id: hoverId }, { hover: false });
    hoverId = id;
    if (id !== null) map.setFeatureState({ source: 'buildings', id }, { hover: true });
  }

  function wireMapEvents() {
    map.on('mousemove', (e) => {
      const f = map.queryRenderedFeatures(e.point, { layers: ['landmarks-3d', 'buildings-3d'] })[0];
      map.getCanvas().style.cursor = f ? 'pointer' : '';
      setHover(f && f.layer.id === 'buildings-3d' ? f.id : null);
    });
    map.on('click', (e) => {
      const f = map.queryRenderedFeatures(e.point, { layers: ['landmarks-3d', 'buildings-3d'] })[0];
      if (!f) return;
      if (f.layer.id === 'landmarks-3d') { stopTour(); focus(f.properties.lid); } else showBuildingCard(f.properties);
    });
    map.on('move', updateStems);
  }

  function buildList() {
    const ul = $('lm-list');
    const items = state.data.meta.tour.map((id) => state.data.byId[id]).filter(Boolean);
    ul.innerHTML = items.map((it) => `<li data-id="${it.id}"><span class="dot" style="background:${it.color || '#888'}"></span>${it.name}`
      + `${it.height ? `<span class="h">${Math.round(it.height)} m</span>` : ''}</li>`).join('');
    ul.querySelectorAll('li').forEach((li) => li.addEventListener('click', () => { stopTour(); focus(li.dataset.id); }));
  }

  // ---------- Démarrage ----------
  const dataPromise = loadData();
  map.once('load', async () => {
    try {
      state.data = await dataPromise;
    } catch (err) {
      $('status').textContent = 'Erreur de chargement des données : lancez la page via serve.bat (http://localhost:8000).';
      console.error(err);
      return;
    }
    // Ids numériques pour feature-state (survol)
    state.data.buildings.features.forEach((f) => { f.id = f.properties.id; });
    addLayers();
    buildMarkers();
    buildList();
    setRampLegend();
    wireMapEvents();
    $('status').textContent = statusText();
  });

  $('btn-tour').addEventListener('click', runTour);
  $('btn-next').addEventListener('click', nextStep);
  $('btn-stop').addEventListener('click', stopTour);
  $('btn-daynight').addEventListener('click', toggleDayNight);
  $('btn-reset').addEventListener('click', () => { stopTour(); $('card').hidden = true; map.flyTo({ ...HOME, duration: 2500 }); });
  $('card-close').addEventListener('click', () => { $('card').hidden = true; state.selected = null; declutter(); });
  $('btn-collapse').addEventListener('click', () => {
    const c = $('panel').classList.toggle('collapsed');
    $('btn-collapse').textContent = c ? '☰' : '–';
  });
  if (window.innerWidth < 700) $('btn-collapse').click();

  window.__pn3d = { map, state }; // débogage
})();
