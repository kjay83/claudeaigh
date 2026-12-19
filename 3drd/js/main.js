/* Pointe-Noire 3D – MapLibre GL JS */
(() => {
  // ---------- Constantes ----------
  const STYLES = {
    day: 'https://tiles.openfreemap.org/styles/liberty',
    night: 'https://tiles.openfreemap.org/styles/dark',
  };
  const HOME = { center: [11.8505, -4.8030], zoom: 15.2, pitch: 60, bearing: -35 };

  // Palettes de hauteur des bâtiments ordinaires : [hauteur en m, couleur]
  const RAMP = {
    day:   [[3, '#efe6d8'], [8, '#e3cfb2'], [15, '#c9a77f'], [30, '#9c7655']],
    night: [[3, '#1c2436'], [8, '#2c3550'], [15, '#5a4a3a'], [30, '#b8864a']],
  };
  const ACCENT = '#2f8fe0';        // couleur par défaut des étiquettes
  const HOVER_COLOR = '#ffd166';   // bâtiment survolé

  // Tiges des étiquettes : conversion mètres → pixels à l'écran
  const EARTH_CIRCUMFERENCE_M = 40075016.7;
  const TILE_SIZE_PX = 512;        // taille de tuile utilisée par MapLibre
  const STEM_MARGIN_PX = { landmark: 8, poi: 18 };
  const STEM_MAX_PX = 600;
  const POI_MIN_ZOOM = 13.5;       // en dessous, on masque les étiquettes secondaires

  // Cadrage d'un monument : on remonte le centre de vue de HEIGHT_OFFSET px par mètre (plafonné)
  const HEIGHT_OFFSET_PX_PER_M = 1.2;
  const HEIGHT_OFFSET_MAX_PX = 160;

  // Même seuil que la media query de css/style.css
  const NARROW = window.matchMedia('(max-width: 700px)');

  const BUILDING_TYPES = {
    yes: 'Bâtiment', house: 'Maison', residential: 'Résidentiel', apartments: "Immeuble d'habitation",
    commercial: 'Commercial', retail: 'Commerce', office: 'Bureaux', industrial: 'Industriel', warehouse: 'Entrepôt',
    school: 'École', church: 'Église', hotel: 'Hôtel', construction: 'En construction', garage: 'Garage',
  };
  const HEIGHT_SOURCES = {
    osm: { ok: true, label: 'OSM' },
    niveaux: { ok: true, label: "d'après les niveaux" },
    estimee: { ok: false, label: 'estimée' },
  };

  const state = { mode: 'day', data: null, markers: [], tour: null, selected: null };
  const $ = (id) => document.getElementById(id);
  const fmtNum = (n) => String(n).replace('.', ',');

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
  async function getJson(url) {
    // 'no-cache' : le navigateur revalide auprès du serveur, une donnée modifiée est donc prise en compte
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${url} : HTTP ${r.status}`);
    return r.json();
  }

  async function loadData() {
    const [buildings, landmarks, zones, meta] = await Promise.all([
      getJson('data/buildings.geojson'),
      getJson('data/landmarks.geojson'),
      getJson('data/zones.geojson'),
      getJson('data/landmarks.json'),
    ]);

    // Identifiant unique pour feature-state : un way et une relation OSM peuvent avoir le même numéro
    for (const f of buildings.features) f.properties.fid = `${f.properties.o === 'r' ? 'r' : 'w'}${f.properties.id}`;

    const byId = {};
    landmarks.features = landmarks.features.filter((f) => {
      const m = meta.landmarks.find((l) => l.id === f.properties.lid);
      if (!m) {
        console.warn(`Monument « ${f.properties.lid} » absent de landmarks.json : ignoré.`);
        return false;
      }
      // landmarks.json fait foi pour la couleur et la hauteur (pas besoin de relancer le script)
      f.properties.color = m.color;
      f.properties.h = m.height;
      byId[m.id] = { ...m, kind: 'landmark', lon: f.properties.cx, lat: f.properties.cy };
      return true;
    });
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

  // (Re)crée toutes nos sources et couches. Appelée au chargement et après chaque setStyle ;
  // sans effet si elles existent déjà.
  function addLayers() {
    const d = state.data;
    if (!d || map.getSource('buildings')) return;
    const night = state.mode === 'night';
    styleBasemap(state.mode);

    map.addSource('zones', { type: 'geojson', data: d.zones });
    map.addSource('buildings', { type: 'geojson', data: d.buildings, promoteId: 'fid' });
    map.addSource('landmarks', { type: 'geojson', data: d.landmarks });

    map.addLayer({
      id: 'zones-fill', type: 'fill', source: 'zones',
      paint: { 'fill-color': night ? '#3b5bdb' : '#ffffff', 'fill-opacity': night ? 0.05 : 0.18 },
    });
    map.addLayer({
      id: 'zones-line', type: 'line', source: 'zones',
      paint: { 'line-color': night ? '#7aa2ff' : ACCENT, 'line-width': 2, 'line-dasharray': [3, 2], 'line-opacity': 0.7 },
    });
    map.addLayer({
      id: 'buildings-3d', type: 'fill-extrusion', source: 'buildings',
      paint: {
        'fill-extrusion-color': ['case', ['boolean', ['feature-state', 'hover'], false], HOVER_COLOR, rampExpr(state.mode)],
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
    for (const it of Object.values(state.data.byId)) {
      const el = document.createElement('div');
      el.className = 'lm-label' + (it.kind === 'poi' ? ' poi' : '') + (it.id === 'atlantique' ? ' ocean' : '');
      el.style.setProperty('--c', it.color || ACCENT);
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = it.name;
      const stem = document.createElement('div');
      stem.className = 'stem';
      el.append(name, stem);
      if (it.camera) name.addEventListener('click', (ev) => { ev.stopPropagation(); stopTour(); focus(it.id); });
      const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([it.lon, it.lat]).addTo(map);
      state.markers.push({ it, el, name, stem, marker });
    }
    onCameraMove();
  }

  function onCameraMove() {
    updateStems();
    updateLabelVisibility();
    declutter();
  }

  // Longueur de la tige ≈ hauteur du bâtiment projetée à l'écran, pour placer le nom près du sommet
  function updateStems() {
    const z = map.getZoom();
    const sinPitch = Math.sin(map.getPitch() * Math.PI / 180);
    for (const m of state.markers) {
      const metersPerPx = EARTH_CIRCUMFERENCE_M * Math.cos(m.it.lat * Math.PI / 180) / (TILE_SIZE_PX * 2 ** z);
      const margin = STEM_MARGIN_PX[m.it.kind] ?? STEM_MARGIN_PX.landmark;
      const px = (m.it.height || 0) / metersPerPx * sinPitch + margin;
      m.stem.style.height = `${Math.min(px, STEM_MAX_PX)}px`;
    }
  }

  // Étiquettes secondaires masquées quand on est très loin (le libellé de l'océan reste)
  function updateLabelVisibility() {
    const far = map.getZoom() < POI_MIN_ZOOM;
    for (const m of state.markers) {
      m.el.style.display = far && m.it.kind === 'poi' && m.it.id !== 'atlantique' ? 'none' : '';
    }
  }

  // Masque les étiquettes qui en chevauchent une plus importante (sélectionnée, puis plus haute)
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
        m.name.style.visibility = '';
        if (m.el.style.display === 'none') continue;
        const r = m.name.getBoundingClientRect();
        const hit = kept.some((k) => r.left < k.right + 4 && r.right > k.left - 4 && r.top < k.bottom + 2 && r.bottom > k.top - 2);
        m.name.style.visibility = hit ? 'hidden' : '';
        m.stem.style.visibility = hit ? 'hidden' : '';
        if (!hit) kept.push(r);
      }
    });
  }

  // ---------- Fiche infos ----------
  // facts : [libellé, valeur] ; valeur = texte, Node DOM, ou tableau des deux
  function renderFacts(facts) {
    const dl = $('card-facts');
    dl.replaceChildren();
    for (const [label, value] of facts) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.append(...[].concat(value));
      dl.append(dt, dd);
    }
  }

  function tag(ok, text) {
    const s = document.createElement('span');
    s.className = ok ? 'tag-ok' : 'tag-est';
    s.textContent = text;
    return s;
  }

  function link(href, text) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = text;
    return a;
  }

  function setActiveListItem(id) {
    document.querySelectorAll('#lm-list li').forEach((li) => li.classList.toggle('active', li.dataset.id === id));
  }

  function openCard(title, swatch, facts, desc) {
    $('card').hidden = false;
    $('card-swatch').style.background = swatch;
    $('card-title').textContent = title;
    renderFacts(facts);
    $('card-desc').textContent = desc || '';
  }

  function hideCard() {
    $('card').hidden = true;
    state.selected = null;
    setActiveListItem(null);
    declutter();
  }

  function showCard(it) {
    state.selected = it.id;
    const facts = [];
    if (it.height) {
      facts.push(['Hauteur', [`${fmtNum(it.height)} m `, tag(it.height_src === 'verifiee', it.height_src === 'verifiee' ? 'vérifiée' : 'estimée')]]);
    }
    if (it.year) facts.push([it.year_label || 'Année', it.year]);
    facts.push(['Coordonnées', `${it.lat.toFixed(4)}, ${it.lon.toFixed(4)}`]);
    if (it.source) facts.push(['Source', link(it.source.url, it.source.name)]);
    openCard(it.name, it.color || ACCENT, facts, it.description);
    setActiveListItem(it.id);
    declutter();
  }

  function showBuildingCard(p) {
    state.selected = null;
    const type = BUILDING_TYPES[p.t] || p.t;
    const src = HEIGHT_SOURCES[p.s];
    const osmType = p.o === 'r' ? 'relation' : 'way';
    openCard(p.n || BUILDING_TYPES[p.t] || 'Bâtiment', RAMP[state.mode][2][1], [
      ['Type', type],
      ['Hauteur', src ? [`${fmtNum(p.h)} m `, tag(src.ok, src.label)] : `${fmtNum(p.h)} m`],
      ['OSM', link(`https://www.openstreetmap.org/${osmType}/${p.id}`, `${osmType} ${p.id}`)],
    ]);
    setActiveListItem(null);
    declutter();
  }

  // Vole jusqu'au monument ; la promesse se résout à la fin du vol (ou s'il est interrompu)
  function focus(id, duration = 3500) {
    const it = state.data.byId[id];
    if (!it || !it.camera) return Promise.resolve();
    showCard(it);
    // Marges pour que le monument ne soit pas caché par les panneaux
    const panel = $('panel'), card = $('card');
    const panelW = panel.classList.contains('collapsed') ? 0 : panel.offsetWidth + 14;
    const padding = NARROW.matches
      ? { top: panel.offsetHeight + 20, bottom: card.offsetHeight + 40, left: 0, right: 0 }
      : { top: 40, bottom: 40, left: panelW, right: card.offsetWidth + 60 };
    // Remonter le centre de vue selon la hauteur, pour garder le sommet visible
    const offsetY = Math.min((it.height || 0) * HEIGHT_OFFSET_PX_PER_M, HEIGHT_OFFSET_MAX_PX);
    // Arrêter d'abord toute animation en cours : son « moveend » résoudrait sinon la promesse trop tôt
    map.stop();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; map.off('moveend', finish); clearTimeout(guard); resolve(); } };
      // Filet de sécurité si aucun moveend n'arrive (caméra déjà en place)
      const guard = setTimeout(finish, duration + 1000);
      map.on('moveend', finish);
      map.flyTo({ center: [it.lon, it.lat], ...it.camera, padding, offset: [0, offsetY], duration, essential: true, curve: 1.3 });
    });
  }

  // ---------- Visite guidée ----------
  // Pause interruptible : range dans le jeton le timer et la fonction de réveil,
  // que nextStep() et stopTour() utilisent pour écourter l'attente.
  function waitOrWake(token, ms) {
    return new Promise((res) => {
      token.timer = setTimeout(res, ms);
      token.wake = res;
    });
  }

  async function runTour() {
    if (!state.data) return;
    stopTour();
    const token = { cancelled: false, skip: false, timer: null, wake: null };
    state.tour = token;
    $('btn-tour').classList.add('active');
    $('btn-next').disabled = false;
    $('btn-stop').disabled = false;
    const ids = state.data.meta.tour;
    for (let i = 0; i < ids.length && !token.cancelled; i++) {
      $('status').textContent = `Visite : étape ${i + 1}/${ids.length}`;
      await focus(ids[i], 4500);
      if (token.cancelled) break;
      if (token.skip) { token.skip = false; continue; }  // « Suivant » pendant le vol
      // Petite rotation autour du monument pendant la pause
      map.easeTo({ bearing: map.getBearing() + 40, duration: 6000, easing: (t) => t });
      await waitOrWake(token, 6000);
      token.skip = false;
    }
    if (!token.cancelled) { map.flyTo({ ...HOME, duration: 4000 }); finishTour(); }
  }

  function nextStep() {
    const t = state.tour;
    if (!t) return;
    t.skip = true;
    clearTimeout(t.timer);
    map.stop();          // termine le vol ou la rotation en cours
    if (t.wake) t.wake();
  }

  function stopTour() {
    const t = state.tour;
    if (!t) return;
    t.cancelled = true;
    clearTimeout(t.timer);
    if (t.wake) t.wake();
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
    if (!state.data) return;
    state.mode = state.mode === 'day' ? 'night' : 'day';
    document.body.classList.toggle('night', state.mode === 'night');
    $('btn-daynight').textContent = state.mode === 'night' ? '☀️ Jour' : '🌙 Nuit';
    hoverId = null;   // l'ancienne source disparaît avec le style
    setRampLegend();
    map.setStyle(STYLES[state.mode], { diff: false });  // les couches sont recréées sur 'style.load'
  }

  // Légende graduée selon la valeur (et non le rang) de chaque palier
  function setRampLegend() {
    const stops = RAMP[state.mode];
    const min = stops[0][0], max = stops[stops.length - 1][0];
    const pct = (h) => ((h - min) / (max - min)) * 100;
    const gradient = stops.map(([h, c]) => `${c} ${pct(h).toFixed(1)}%`).join(',');
    document.querySelector('.legend .ramp').style.setProperty('--ramp', `linear-gradient(90deg, ${gradient})`);
    const labels = document.querySelector('.legend .ramp-labels');
    labels.replaceChildren(...stops.map(([h], i) => {
      const s = document.createElement('span');
      s.textContent = `${h} m${i === stops.length - 1 ? '+' : ''}`;
      s.style.left = `${pct(h)}%`;
      return s;
    }));
  }

  const statusText = () => (state.data
    ? `${state.data.buildings.features.length.toLocaleString('fr-FR')} bâtiments modélisés`
    : 'Chargement des données…');

  // ---------- Interactions ----------
  let hoverId = null;
  function setHover(id) {
    if (id === hoverId) return;
    if (hoverId !== null) map.setFeatureState({ source: 'buildings', id: hoverId }, { hover: false });
    hoverId = id;
    if (id !== null) map.setFeatureState({ source: 'buildings', id }, { hover: true });
  }

  const layersReady = () => !!map.getLayer('buildings-3d') && !!map.getLayer('landmarks-3d');

  function featureAt(point) {
    return map.queryRenderedFeatures(point, { layers: ['landmarks-3d', 'buildings-3d'] })[0];
  }

  function wireMapEvents() {
    map.on('mousemove', (e) => {
      if (!layersReady()) return;   // pendant un changement de style
      const f = featureAt(e.point);
      map.getCanvas().style.cursor = f ? 'pointer' : '';
      setHover(f && f.layer.id === 'buildings-3d' ? f.id : null);
    });
    map.on('click', (e) => {
      if (!layersReady()) return;
      const f = featureAt(e.point);
      if (!f) return;
      if (f.layer.id === 'landmarks-3d') { stopTour(); focus(f.properties.lid); } else showBuildingCard(f.properties);
    });
    map.on('move', onCameraMove);
    // Un seul écouteur permanent : après chaque setStyle, on recrée nos couches
    map.on('style.load', addLayers);
  }

  function buildList() {
    const ul = $('lm-list');
    const items = state.data.meta.tour.map((id) => state.data.byId[id]).filter(Boolean);
    ul.replaceChildren(...items.map((it) => {
      const li = document.createElement('li');
      li.dataset.id = it.id;
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = it.color || '#888';
      li.append(dot, it.name);
      if (it.height) {
        const h = document.createElement('span');
        h.className = 'h';
        h.textContent = `${Math.round(it.height)} m`;
        li.append(h);
      }
      li.addEventListener('click', () => { stopTour(); focus(it.id); });
      return li;
    }));
  }

  // ---------- Démarrage ----------
  const dataPromise = loadData();
  dataPromise.catch(() => {});  // l'erreur est traitée dans le gestionnaire 'load'

  // Si le fond de carte ne charge pas (pas d'internet), le statut ne doit pas rester figé
  const loadTimeout = setTimeout(() => {
    if (!state.data) $('status').textContent = 'Le fond de carte ne répond pas : vérifiez la connexion internet (MapLibre et OpenFreeMap sont en ligne).';
  }, 15000);

  map.once('load', async () => {
    try {
      state.data = await dataPromise;
    } catch (err) {
      clearTimeout(loadTimeout);
      const isNetwork = err instanceof TypeError;  // fetch impossible (page ouverte en file://)
      $('status').textContent = isNetwork
        ? 'Impossible de lire les données : ouvrez la page via serve.bat (http://localhost:8000).'
        : `Données manquantes (${err.message}) : lancez python tools/fetch_osm.py.`;
      console.error(err);
      return;
    }
    clearTimeout(loadTimeout);
    addLayers();
    buildMarkers();
    buildList();
    wireMapEvents();
    $('status').textContent = statusText();
    for (const id of ['btn-tour', 'btn-daynight', 'btn-reset']) $(id).disabled = false;
  });

  setRampLegend();
  $('btn-tour').addEventListener('click', runTour);
  $('btn-next').addEventListener('click', nextStep);
  $('btn-stop').addEventListener('click', stopTour);
  $('btn-daynight').addEventListener('click', toggleDayNight);
  $('btn-reset').addEventListener('click', () => { stopTour(); hideCard(); map.flyTo({ ...HOME, duration: 2500 }); });
  $('card-close').addEventListener('click', hideCard);
  $('btn-collapse').addEventListener('click', () => {
    const c = $('panel').classList.toggle('collapsed');
    $('btn-collapse').textContent = c ? '☰' : '–';
  });
  if (NARROW.matches) $('btn-collapse').click();

  window.__pn3d = { map, state }; // débogage
})();
