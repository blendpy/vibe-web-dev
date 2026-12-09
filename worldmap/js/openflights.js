/*************************************************************************
 * openflights.js
 * Offline OpenFlights Airports & Great-Circle Route Network for MapLibre
 *************************************************************************/
let openflightsInitialized = false;
let openflightsMode = 'major'; // 'major' | 'top10' | 'all' | 'airport'
let selectedAirportIata = null;
let openflightsPopup = null;
let lastRouteCount = 0;
let cachedTop10Airports = null;

const ofRouteCache = {
    major: null,
    top10: null,
    all: null
};

/**
 * Return the top N airports ranked by nonstop destination count.
 */
function getTopAirports(count = 10) {
    if (count === 10 && cachedTop10Airports) return cachedTop10Airports;
    if (!window.OPENFLIGHTS_DATA || !window.OPENFLIGHTS_DATA.airports) return [];

    const airports = window.OPENFLIGHTS_DATA.airports;
    const list = Object.keys(airports).map((iata) => {
        const [lon, lat, name, city, country, dests] = airports[iata];
        return { iata, lon, lat, name, city, country, dests };
    });

    list.sort((a, b) => b.dests - a.dests);
    const top = list.slice(0, count);
    if (count === 10) cachedTop10Airports = top;
    return top;
}

function isTop10Airport(iata) {
    if (!iata) return false;
    const upper = iata.trim().toUpperCase();
    return getTopAirports(10).some((ap) => ap.iata === upper);
}

/**
 * Populate the Top 10 Hub Quick-Pick optgroup inside #of-mode-select
 * and attach 3-letter auto-filter to #of-iata-input.
 */
function setupOpenFlightsUI() {
    const modeSelect = document.getElementById('of-mode-select');
    if (modeSelect && window.OPENFLIGHTS_DATA) {
        let group = document.getElementById('of-top10-group');
        if (!group) {
            group = document.createElement('optgroup');
            group.id = 'of-top10-group';
            group.label = 'Top 10 Hub Quick-Pick';
            modeSelect.appendChild(group);
        }

        if (group.children.length === 0) {
            const top10 = getTopAirports(10);
            top10.forEach((ap) => {
                const opt = document.createElement('option');
                opt.value = `airport:${ap.iata}`;
                opt.textContent = `${ap.iata} — ${ap.city} (${ap.dests})`;
                group.appendChild(opt);
            });
        }
    }

    const iataInput = document.getElementById('of-iata-input');
    if (iataInput && !iataInput.dataset.ofBound) {
        iataInput.dataset.ofBound = '1';
        iataInput.addEventListener('input', () => {
            const val = iataInput.value.trim().toUpperCase();
            if (val.length === 3 && window.OPENFLIGHTS_DATA?.airports?.[val]) {
                filterOpenFlightsByAirport(val, true, false);
            }
        });
    }
}

window.addEventListener('DOMContentLoaded', setupOpenFlightsUI);

/**
 * Spherical linear interpolation (SLERP) between two WGS84 points,
 * automatically splitting segments that cross the ±180° antimeridian.
 */
function buildGreatCircleGeometry(lon1, lat1, lon2, lat2) {
    const toRad = Math.PI / 180;
    const toDeg = 180 / Math.PI;

    const phi1 = lat1 * toRad, lam1 = lon1 * toRad;
    const phi2 = lat2 * toRad, lam2 = lon2 * toRad;

    const x1 = Math.cos(phi1) * Math.cos(lam1);
    const y1 = Math.cos(phi1) * Math.sin(lam1);
    const z1 = Math.sin(phi1);

    const x2 = Math.cos(phi2) * Math.cos(lam2);
    const y2 = Math.cos(phi2) * Math.sin(lam2);
    const z2 = Math.sin(phi2);

    const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
    const d = Math.acos(dot);

    if (d < 1e-6) {
        return { type: 'LineString', coordinates: [[lon1, lat1], [lon2, lat2]] };
    }

    const sinD = Math.sin(d);
    const steps = Math.max(4, Math.min(32, Math.ceil((d * toDeg) / 4)));
    const pts = new Array(steps + 1);

    for (let i = 0; i <= steps; i++) {
        const f = i / steps;
        const a = Math.sin((1 - f) * d) / sinD;
        const b = Math.sin(f * d) / sinD;
        const x = a * x1 + b * x2;
        const y = a * y1 + b * y2;
        const z = a * z1 + b * z2;

        const lat = Math.atan2(z, Math.hypot(x, y)) * toDeg;
        const lon = Math.atan2(y, x) * toDeg;
        pts[i] = [lon, lat];
    }

    // Split across ±180° longitude so trans-Pacific routes never streak across 2D Mercator
    const parts = [];
    let current = [pts[0]];

    for (let i = 1; i < pts.length; i++) {
        const [lonA, latA] = pts[i - 1];
        const [lonB, latB] = pts[i];

        if (Math.abs(lonB - lonA) > 180) {
            const lonBUnwrapped = lonB > lonA ? lonB - 360 : lonB + 360;
            const crossLon = lonB > lonA ? -180 : 180;
            const t = (crossLon - lonA) / (lonBUnwrapped - lonA);
            const crossLat = latA + t * (latB - latA);

            current.push([crossLon, crossLat]);
            parts.push(current);
            current = [[-crossLon, crossLat], [lonB, latB]];
        } else {
            current.push([lonB, latB]);
        }
    }
    parts.push(current);

    if (parts.length === 1) {
        return { type: 'LineString', coordinates: parts[0] };
    }
    return { type: 'MultiLineString', coordinates: parts };
}

function buildAirportGeoJson() {
    const airports = window.OPENFLIGHTS_DATA.airports;
    const features = [];

    for (const iata in airports) {
        const [lon, lat, name, city, country, dests] = airports[iata];
        features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lon, lat] },
            properties: { iata, name, city, country, dests }
        });
    }
    return { type: 'FeatureCollection', features };
}

function buildRoutesGeoJson(mode, iataFilter = null) {
    if (mode === 'airport' && !iataFilter) {
        return { type: 'FeatureCollection', features: [] };
    }
    if (mode === 'major' && ofRouteCache.major) return ofRouteCache.major;
    if (mode === 'top10' && ofRouteCache.top10) return ofRouteCache.top10;
    if (mode === 'all' && ofRouteCache.all) return ofRouteCache.all;

    const { airports, routes } = window.OPENFLIGHTS_DATA;
    const top10Set = mode === 'top10'
        ? new Set(getTopAirports(10).map((ap) => ap.iata))
        : null;

    const features = [];

    for (let i = 0; i < routes.length; i++) {
        const [src, dst, airlines] = routes[i];

        if (mode === 'major' && airlines < 3) continue;
        if (mode === 'top10' && !top10Set.has(src) && !top10Set.has(dst)) continue;
        if (mode === 'airport' && src !== iataFilter && dst !== iataFilter) continue;

        const a = airports[src];
        const b = airports[dst];
        if (!a || !b) continue;

        features.push({
            type: 'Feature',
            geometry: buildGreatCircleGeometry(a[0], a[1], b[0], b[1]),
            properties: { src, dst, airlines }
        });
    }

    const fc = { type: 'FeatureCollection', features };
    if (mode === 'major') ofRouteCache.major = fc;
    if (mode === 'top10') ofRouteCache.top10 = fc;
    if (mode === 'all') ofRouteCache.all = fc;
    return fc;
}

function updateOpenFlightsStyling() {
    if (!map.getLayer('lyr-of-routes') || !map.getLayer('lyr-of-airports')) return;

    const isSingleAirport = openflightsMode === 'airport' && !!selectedAirportIata;
    const isTop10 = openflightsMode === 'top10';

    const opacity = isSingleAirport
        ? 0.92
        : (openflightsMode === 'all' ? 0.16 : (isTop10 ? 0.36 : 0.42));

    map.setPaintProperty('lyr-of-routes', 'line-opacity', opacity);
    map.setPaintProperty('lyr-of-routes', 'line-width', isSingleAirport
        ? ['interpolate', ['linear'], ['zoom'], 2, 1.8, 6, 2.5, 10, 3.2]
        : ['interpolate', ['linear'], ['zoom'], 2, 0.7, 6, 1.2, 10, 1.8]
    );

    if (isTop10) {
        const top10Codes = getTopAirports(10).map((ap) => ap.iata);
        map.setPaintProperty('lyr-of-airports', 'circle-color', [
            'case',
            ['in', ['get', 'iata'], ['literal', top10Codes]], '#f43f5e',
            ['>=', ['get', 'dests'], 80], '#f59e0b',
            ['>=', ['get', 'dests'], 20], '#38bdf8',
            '#94a3b8'
        ]);
    } else {
        map.setPaintProperty('lyr-of-airports', 'circle-color', [
            'case',
            ['==', ['get', 'iata'], selectedAirportIata || ''], '#f43f5e',
            ['>=', ['get', 'dests'], 80], '#f59e0b',
            ['>=', ['get', 'dests'], 20], '#38bdf8',
            '#94a3b8'
        ]);
    }
}

function initOpenFlightsLayers() {
    if (openflightsInitialized) return true;

    if (!window.OPENFLIGHTS_DATA) {
        showStatus('openflights_data.js not loaded. Run build_openflights_data.py first.', true);
        return false;
    }

    setupOpenFlightsUI();

    const airportsGeo = buildAirportGeoJson();
    const routesGeo = buildRoutesGeoJson(openflightsMode, selectedAirportIata);
    lastRouteCount = routesGeo.features.length;

    map.addSource('src-of-routes', { type: 'geojson', data: routesGeo });
    map.addSource('src-of-airports', { type: 'geojson', data: airportsGeo });

    map.addLayer({
        id: 'lyr-of-routes',
        type: 'line',
        source: 'src-of-routes',
        layout: { 'visibility': 'visible', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
            'line-color': [
                'interpolate', ['linear'], ['get', 'airlines'],
                1, '#0284c7',
                4, '#f59e0b',
                8, '#e11d48'
            ],
            'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.7, 6, 1.2, 10, 1.8],
            'line-opacity': 0.42
        }
    });

    map.addLayer({
        id: 'lyr-of-airports',
        type: 'circle',
        source: 'src-of-airports',
        layout: { 'visibility': 'visible' },
        paint: {
            'circle-radius': [
                'interpolate', ['linear'], ['zoom'],
                2, ['interpolate', ['linear'], ['get', 'dests'], 1, 1.4, 40, 2.8, 150, 5.0],
                7, ['interpolate', ['linear'], ['get', 'dests'], 1, 2.8, 40, 5.0, 150, 8.0],
                12, ['interpolate', ['linear'], ['get', 'dests'], 1, 4.5, 40, 7.0, 150, 10.5]
            ],
            'circle-color': [
                'case',
                ['>=', ['get', 'dests'], 80], '#f59e0b',
                ['>=', ['get', 'dests'], 20], '#38bdf8',
                '#94a3b8'
            ],
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 0.9,
            'circle-opacity': 0.9
        }
    });

    map.on('click', (e) => {
        if (!map.getLayer('lyr-of-airports')) return;
        if (map.getLayoutProperty('lyr-of-airports', 'visibility') === 'none') return;

        const pad = 20;
        const bbox = [
            [e.point.x - pad, e.point.y - pad],
            [e.point.x + pad, e.point.y + pad]
        ];
        const hits = map.queryRenderedFeatures(bbox, { layers: ['lyr-of-airports'] });
        if (!hits.length) return;

        let closest = null;
        let minDistSq = Infinity;
        for (const feat of hits) {
            const pt = map.project(feat.geometry.coordinates);
            const dx = pt.x - e.point.x;
            const dy = pt.y - e.point.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < minDistSq) {
                minDistSq = d2;
                closest = feat;
            }
        }

        if (closest) {
            filterOpenFlightsByAirport(closest.properties.iata, false, false);
        }
    });

    map.on('mouseenter', 'lyr-of-airports', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'lyr-of-airports', () => { map.getCanvas().style.cursor = ''; });

    openflightsInitialized = true;
    updateOpenFlightsStyling();
    return true;
}

function toggleOpenFlightsLayer(enabled) {
    const chk = document.getElementById('toggle-openflights');
    if (enabled) {
        const modeSelect = document.getElementById('of-mode-select');
        if (!openflightsInitialized && modeSelect) {
            if (modeSelect.value.startsWith('airport:')) {
                filterOpenFlightsByAirport(modeSelect.value.slice(8), true, false);
                return;
            }
            openflightsMode = modeSelect.value;
        }
        if (!initOpenFlightsLayers()) {
            if (chk) chk.checked = false;
            return;
        }
        map.setLayoutProperty('lyr-of-routes', 'visibility', 'visible');
        map.setLayoutProperty('lyr-of-airports', 'visibility', 'visible');
        showStatus(`OpenFlights enabled (${lastRouteCount.toLocaleString()} corridors visible). Click any airport dot to filter.`);
    } else {
        if (map.getLayer('lyr-of-routes')) map.setLayoutProperty('lyr-of-routes', 'visibility', 'none');
        if (map.getLayer('lyr-of-airports')) map.setLayoutProperty('lyr-of-airports', 'visibility', 'none');
        if (openflightsPopup) {
            openflightsPopup.remove();
            openflightsPopup = null;
        }
    }
}

function setOpenFlightsMode(mode, forceClear = false) {
    // Handle quick-pick of an individual Top 10 airport from the dropdown and keep dropdown focus
    if (mode && mode.startsWith('airport:')) {
        filterOpenFlightsByAirport(mode.slice(8), true, true);
        return;
    }

    openflightsMode = mode;

    const modeSelect = document.getElementById('of-mode-select');
    if (modeSelect && modeSelect.value !== mode) modeSelect.value = mode;

    const iataInput = document.getElementById('of-iata-input');
    const existingCode = !forceClear && iataInput ? iataInput.value.trim().toUpperCase() : '';

    if (mode === 'airport' && existingCode && window.OPENFLIGHTS_DATA?.airports?.[existingCode]) {
        filterOpenFlightsByAirport(existingCode, false, false);
        return;
    }

    selectedAirportIata = null;
    if (iataInput) iataInput.value = '';
    if (openflightsPopup) {
        openflightsPopup.remove();
        openflightsPopup = null;
    }

    const chk = document.getElementById('toggle-openflights');
    if (chk && !chk.checked) chk.checked = true;
    if (!initOpenFlightsLayers()) return;

    map.setLayoutProperty('lyr-of-routes', 'visibility', 'visible');
    map.setLayoutProperty('lyr-of-airports', 'visibility', 'visible');

    const fc = buildRoutesGeoJson(mode, null);
    lastRouteCount = fc.features.length;
    map.getSource('src-of-routes').setData(fc);
    updateOpenFlightsStyling();

    if (mode === 'airport') {
        showStatus('Selected Airport Only: click any airport dot or type a 3-letter IATA code.');
    } else if (mode === 'top10') {
        const codes = getTopAirports(10).map((ap) => ap.iata).join(', ');
        showStatus(`Top 10 Busiest Hubs (${codes}): showing ${lastRouteCount.toLocaleString()} routes.`);
    } else {
        const label = mode === 'all' ? 'all global corridors' : 'major corridors (3+ airlines)';
        showStatus(`Showing ${lastRouteCount.toLocaleString()} ${label}.`);
    }
}

function openAirportWikipedia(code) {
    const ap = window.OPENFLIGHTS_DATA?.airports?.[code];
    if (!ap) return;
    if (typeof window.openWikiForAirport !== 'function') {
        showStatus('Wiki-Place module (openwiki.js) is not loaded.', true);
        return;
    }
    const [lon, lat, name] = ap;
    window.openWikiForAirport(name, lon, lat, code);
}

function filterOpenFlightsByAirport(rawCode, flyToAirport = true, keepDropdownFocus = false) {
    const code = (rawCode || '').trim().toUpperCase();
    if (!code) {
        setOpenFlightsMode('airport', true);
        return;
    }

    if (!window.OPENFLIGHTS_DATA) {
        showStatus('openflights_data.js not loaded. Run build_openflights_data.py first.', true);
        return;
    }

    const ap = window.OPENFLIGHTS_DATA.airports[code];
    if (!ap) {
        showStatus(`Airport code "${code}" not found in OpenFlights dataset.`, true);
        return;
    }

    openflightsMode = 'airport';
    selectedAirportIata = code;

    const chk = document.getElementById('toggle-openflights');
    if (chk && !chk.checked) chk.checked = true;

    const wasInitialized = openflightsInitialized;
    if (!initOpenFlightsLayers()) return;

    const modeSelect = document.getElementById('of-mode-select');
    const top10OptionValue = `airport:${code}`;
    if (modeSelect) {
        if (isTop10Airport(code)) {
            modeSelect.value = top10OptionValue;
        } else {
            modeSelect.value = 'airport';
        }
    }

    const iataInput = document.getElementById('of-iata-input');
    if (iataInput) iataInput.value = code;

    if (wasInitialized) {
        const fc = buildRoutesGeoJson('airport', code);
        lastRouteCount = fc.features.length;
        map.getSource('src-of-routes').setData(fc);
    }

    map.setLayoutProperty('lyr-of-routes', 'visibility', 'visible');
    map.setLayoutProperty('lyr-of-airports', 'visibility', 'visible');
    map.moveLayer('lyr-of-routes');
    map.moveLayer('lyr-of-airports');
    updateOpenFlightsStyling();

    const [lon, lat, name, city, country, dests] = ap;
    if (flyToAirport) {
        map.flyTo({ center: [lon, lat], zoom: 4.5, essential: true });
    }

    if (openflightsPopup) openflightsPopup.remove();
    openflightsPopup = new maplibregl.Popup({ offset: 10 })
        .setLngLat([lon, lat])
        .setHTML(`
            <div class="text-xs text-slate-800">
                <div class="font-bold text-sm text-slate-900">
                    <i class="fa-solid fa-plane-departure text-sky-600 mr-1"></i>${code} &mdash; ${name}
                </div>
                <div class="text-slate-500 mb-1.5">${city}, ${country}</div>
                <div class="font-mono-code text-[11px] bg-slate-100 px-2 py-1 rounded border border-slate-200 mb-2">
                    Nonstop destinations: <b>${dests}</b>
                </div>
                <div class="grid grid-cols-2 gap-1.5">
                    <button onclick="setOpenFlightsMode('airport', true)"
                        class="py-1 px-2 bg-slate-200 hover:bg-slate-300 text-slate-800 text-[11px] font-semibold rounded transition-colors">
                        Clear Routes
                    </button>
                    <button onclick="setOpenFlightsMode('top10', true)"
                        class="py-1 px-2 bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold rounded transition-colors">
                        Top 10 Hubs
                    </button>
                </div>
                <button onclick="openAirportWikipedia('${code}')"
                    class="mt-1.5 w-full py-1.5 px-2 bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold rounded flex items-center justify-center gap-1.5 transition-colors">
                    <i class="fa-solid fa-book-atlas"></i> Wikipedia
                </button>
            </div>
        `)
        .addTo(map);

    if (keepDropdownFocus && modeSelect) {
        requestAnimationFrame(() => {
            modeSelect.focus();
        });
    }

    showStatus(`${code} (${city}): showing ${lastRouteCount} nonstop great-circle routes.`);
}
