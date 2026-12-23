/*************************************************************************
 * openflights.js
 * Offline OpenFlights Airports & Great-Circle Route Network for MapLibre
 * + Close-Zoom Extra Wikipedia Airports (custom symbols + 1-click Wiki)
 * + Non-overlapping Airport Labels, Closest-Cursor Highlight & Enlarged Hover
 *************************************************************************/
let openflightsInitialized = false;
let openflightsVisible = false;
let airportLabelsEnabled = false;
let openflightsMode = 'major'; // 'major' | 'top10' | 'all' | 'airport'
let previousOpenFlightsMode = 'major';
let selectedAirportIata = null;
let lastRouteCount = 0;
let cachedTop10Airports = null;

// Layer ID constants for deterministic z-ordering & hover/click handling
const OF_SRC_ROUTES         = 'src-of-routes';
const OF_SRC_AIRPORTS       = 'src-of-airports';
const OF_SRC_HOVER_LABEL    = 'src-of-hover-label';
const OF_LYR_ROUTES         = 'lyr-of-routes';
const OF_LYR_AIRPORTS       = 'lyr-of-airports';
const OF_LYR_AIRPORT_LABELS = 'lyr-of-airport-labels';
const OF_LYR_HOVER_RING     = 'lyr-of-hover-ring';
const OF_LYR_HOVER_LABEL    = 'lyr-of-hover-label';

const EXTRA_SRC             = 'src-openflights-extra-airports';
const EXTRA_LYR_MAJOR       = 'lyr-openflights-extra-major';
const EXTRA_LYR_SMALL       = 'lyr-openflights-extra-small';
const EXTRA_LYR_LABEL_MAJOR = 'lyr-openflights-extra-labels-major';
const EXTRA_LYR_LABEL_SMALL = 'lyr-openflights-extra-labels-small';

const EXTRA_ZOOM_MAJOR = 6;
const EXTRA_ZOOM_ALL   = 8;

// Unified circular pixel radius for hover highlighting and click selection
const AIRPORT_HIT_RADIUS_PX = 28;

const EXTRA_MAJOR_TYPES = ['large_airport', 'medium_airport'];
const EXTRA_MAJOR_TYPE_FILTER = ['in', ['get', 'type'], ['literal', EXTRA_MAJOR_TYPES]];
const EXTRA_SMALL_TYPE_FILTER = ['!', EXTRA_MAJOR_TYPE_FILTER];

const extraState = {
    enabled: false,
    built: false,
    spritesReady: false
};

const hoverState = {
    bound: false,
    hoverId: '',
    isHovering: false
};

const ofRouteCache = {
    major: null,
    top10: null,
    all: null
};

function hasStyleGlyphs() {
    return typeof map !== 'undefined' && map && !!map.getStyle?.()?.glyphs;
}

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

if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', setupOpenFlightsUI, { once: true });
} else {
    setupOpenFlightsUI();
}


/**
 * Keep consistent z-order across all airport & label layers:
 *   routes < hover ring < extra icons < commercial hubs < extra labels < commercial labels < hover label
 */
function ensureAirportLayerOrder() {
    if (typeof map === 'undefined' || !map) return;
    const stack = [
        OF_LYR_ROUTES,
        OF_LYR_HOVER_RING,
        EXTRA_LYR_SMALL,
        EXTRA_LYR_MAJOR,
        OF_LYR_AIRPORTS,
        EXTRA_LYR_LABEL_SMALL,
        EXTRA_LYR_LABEL_MAJOR,
        OF_LYR_AIRPORT_LABELS,
        OF_LYR_HOVER_LABEL
    ];
    for (const id of stack) {
        if (map.getLayer(id)) map.moveLayer(id);
    }
}

/**
 * Unselect the currently selected OpenFlights airport and restore the previous browse mode.
 */
function unselectOpenFlightsAirport(clearWikiHighlight = false) {
    if (!selectedAirportIata) return;

    selectedAirportIata = null;

    const iataInput = document.getElementById('of-iata-input');
    if (iataInput) iataInput.value = '';

    const restoreMode = ['major', 'top10', 'all', 'airport'].includes(previousOpenFlightsMode)
        ? previousOpenFlightsMode
        : 'major';
    openflightsMode = restoreMode;

    const modeSelect = document.getElementById('of-mode-select');
    if (modeSelect && modeSelect.value !== restoreMode) {
        modeSelect.value = restoreMode;
    }

    if (openflightsInitialized && map.getSource(OF_SRC_ROUTES)) {
        const fc = buildRoutesGeoJson(restoreMode, null);
        lastRouteCount = fc.features.length;
        map.getSource(OF_SRC_ROUTES).setData(fc);
        updateOpenFlightsStyling();
    }

    if (clearWikiHighlight && map.getSource('src-openwiki-selected')) {
        map.getSource('src-openwiki-selected').setData({ type: 'FeatureCollection', features: [] });
    }
}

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
            properties: {
                hoverId: `of:${iata}`,
                iata,
                name,
                city,
                country,
                dests
            }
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
    if (!map.getLayer(OF_LYR_ROUTES) || !map.getLayer(OF_LYR_AIRPORTS)) return;

    const isSingleAirport = openflightsMode === 'airport' && !!selectedAirportIata;
    const isTop10 = openflightsMode === 'top10';

    const opacity = isSingleAirport
        ? 0.92
        : (openflightsMode === 'all' ? 0.16 : (isTop10 ? 0.36 : 0.42));

    map.setPaintProperty(OF_LYR_ROUTES, 'line-opacity', opacity);
    map.setPaintProperty(OF_LYR_ROUTES, 'line-width', isSingleAirport
        ? ['interpolate', ['linear'], ['zoom'], 2, 1.8, 6, 2.5, 10, 3.2]
        : ['interpolate', ['linear'], ['zoom'], 2, 0.7, 6, 1.2, 10, 1.8]
    );

    if (isTop10) {
        const top10Codes = getTopAirports(10).map((ap) => ap.iata);
        map.setPaintProperty(OF_LYR_AIRPORTS, 'circle-color', [
            'case',
            ['in', ['get', 'iata'], ['literal', top10Codes]], '#f43f5e',
            ['>=', ['get', 'dests'], 80], '#f59e0b',
            ['>=', ['get', 'dests'], 20], '#38bdf8',
            '#94a3b8'
        ]);
    } else {
        map.setPaintProperty(OF_LYR_AIRPORTS, 'circle-color', [
            'case',
            ['==', ['get', 'iata'], selectedAirportIata || ''], '#f43f5e',
            ['>=', ['get', 'dests'], 80], '#f59e0b',
            ['>=', ['get', 'dests'], 20], '#38bdf8',
            '#94a3b8'
        ]);
    }
}

/*************************************************************************
 * UNIFIED LABELS, HIGHLIGHT RING & CLOSEST-CURSOR INTERACTION ENGINE
 *************************************************************************/
function ensureHoverLabelLayer() {
    if (typeof map === 'undefined' || !map) return;

    if (!map.getSource(OF_SRC_HOVER_LABEL)) {
        map.addSource(OF_SRC_HOVER_LABEL, {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
        });
    }

    if (!map.getLayer(OF_LYR_HOVER_RING)) {
        map.addLayer({
            id: OF_LYR_HOVER_RING,
            type: 'circle',
            source: OF_SRC_HOVER_LABEL,
            layout: { visibility: 'visible' },
            paint: {
                // Single outer zoom interpolate with data-driven case inside each stop
                'circle-radius': [
                    'interpolate', ['linear'], ['zoom'],
                    2,  10,
                    6,  ['case', ['==', ['get', 'kind'], 'openflights'], 17, 14],
                    10, ['case', ['==', ['get', 'kind'], 'openflights'], 21, 17],
                    14, ['case', ['==', ['get', 'kind'], 'openflights'], 24, 20]
                ],
                'circle-color': [
                    'case',
                    ['==', ['get', 'kind'], 'openflights'], 'rgba(14, 165, 233, 0.24)',
                    'rgba(13, 148, 136, 0.24)'
                ],
                'circle-stroke-color': [
                    'case',
                    ['==', ['get', 'kind'], 'openflights'], '#0284c7',
                    '#0d9488'
                ],
                'circle-stroke-width': 2
            }
        });
    }

    if (hasStyleGlyphs() && !map.getLayer(OF_LYR_HOVER_LABEL)) {
        map.addLayer({
            id: OF_LYR_HOVER_LABEL,
            type: 'symbol',
            source: OF_SRC_HOVER_LABEL,
            layout: {
                visibility: 'visible',
                'text-field': ['get', 'label'],
                'text-font': ['Noto Sans Bold'],
                'text-size': airportLabelsEnabled ? 15.5 : 12.5,
                'text-anchor': 'bottom',
                'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 2, 1.0, 6, 1.35, 10, 1.55],
                'text-max-width': 16,
                'text-allow-overlap': true,
                'text-ignore-placement': true
            },
            paint: {
                'text-color': '#0f172a',
                'text-halo-color': 'rgba(255, 255, 255, 0.96)',
                'text-halo-width': 2.2
            }
        });
    }
}

function updateRegularLabelHoverFilters() {
    if (typeof map === 'undefined' || !map) return;
    const hideId = airportLabelsEnabled && hoverState.hoverId ? hoverState.hoverId : '';

    if (map.getLayer(OF_LYR_AIRPORT_LABELS)) {
        map.setFilter(
            OF_LYR_AIRPORT_LABELS,
            hideId ? ['!=', ['get', 'hoverId'], hideId] : null
        );
    }
    if (map.getLayer(EXTRA_LYR_LABEL_MAJOR)) {
        map.setFilter(
            EXTRA_LYR_LABEL_MAJOR,
            hideId
                ? ['all', EXTRA_MAJOR_TYPE_FILTER, ['!=', ['get', 'hoverId'], hideId]]
                : EXTRA_MAJOR_TYPE_FILTER
        );
    }
    if (map.getLayer(EXTRA_LYR_LABEL_SMALL)) {
        map.setFilter(
            EXTRA_LYR_LABEL_SMALL,
            hideId
                ? ['all', EXTRA_SMALL_TYPE_FILTER, ['!=', ['get', 'hoverId'], hideId]]
                : EXTRA_SMALL_TYPE_FILTER
        );
    }
}

function clearHoveredAirport() {
    if (!hoverState.hoverId && !hoverState.isHovering) return;

    hoverState.hoverId = '';
    if (hoverState.isHovering) {
        hoverState.isHovering = false;
        if (typeof map !== 'undefined' && map) {
            map.getCanvas().style.cursor = '';
        }
    }

    if (typeof map !== 'undefined' && map && map.getSource(OF_SRC_HOVER_LABEL)) {
        map.getSource(OF_SRC_HOVER_LABEL).setData({ type: 'FeatureCollection', features: [] });
    }
    updateRegularLabelHoverFilters();
}

function setHoveredAirport(hit) {
    const feat = hit?.feature;
    const props = feat?.properties || {};
    const hoverId = props.hoverId || '';
    if (!hoverId) {
        clearHoveredAirport();
        return;
    }

    if (!hoverState.isHovering) {
        hoverState.isHovering = true;
        map.getCanvas().style.cursor = 'pointer';
    }

    if (hoverState.hoverId === hoverId) return;
    hoverState.hoverId = hoverId;

    ensureHoverLabelLayer();
    const coords = feat.geometry?.type === 'Point' ? feat.geometry.coordinates : null;
    if (coords && map.getSource(OF_SRC_HOVER_LABEL)) {
        map.getSource(OF_SRC_HOVER_LABEL).setData({
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                geometry: { type: 'Point', coordinates: coords },
                properties: {
                    label: props.name || props.iata || props.ident || '',
                    kind: hit.kind
                }
            }]
        });
    }
    updateRegularLabelHoverFilters();
}

function getVisibleAirportHitLayers() {
    if (typeof map === 'undefined' || !map) return [];
    const candidates = [OF_LYR_AIRPORTS, EXTRA_LYR_MAJOR, EXTRA_LYR_SMALL];
    return candidates.filter(
        (id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none'
    );
}

/**
 * Find the single visible airport (OpenFlights OR Extra Wiki Airport)
 * closest to `point` within a circular `radiusPx` distance.
 */
function queryAirportAtPoint(point, radiusPx = AIRPORT_HIT_RADIUS_PX) {
    const visible = getVisibleAirportHitLayers();
    if (!visible.length) return null;

    const bbox = [
        [point.x - radiusPx, point.y - radiusPx],
        [point.x + radiusPx, point.y + radiusPx]
    ];
    const hits = map.queryRenderedFeatures(bbox, { layers: visible });
    if (!hits.length) return null;

    const maxDistSq = radiusPx * radiusPx;
    let best = null;
    let bestDistSq = Infinity;
    let bestIsPrimary = false;

    for (const feat of hits) {
        if (feat.geometry?.type !== 'Point') continue;
        const pt = map.project(feat.geometry.coordinates);
        const dx = pt.x - point.x;
        const dy = pt.y - point.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > maxDistSq) continue;

        const isPrimary = feat.layer?.id === OF_LYR_AIRPORTS;
        const isCloser = d2 < bestDistSq - 2;
        const isNearTieForPrimary = Math.abs(d2 - bestDistSq) <= 2 && isPrimary && !bestIsPrimary;

        if (!best || isCloser || isNearTieForPrimary) {
            best = feat;
            bestDistSq = d2;
            bestIsPrimary = isPrimary;
        }
    }

    if (!best) return null;
    return {
        kind: bestIsPrimary ? 'openflights' : 'extra',
        feature: best,
        distSq: bestDistSq
    };
}

function bindUnifiedAirportInteractions() {
    if (hoverState.bound || typeof map === 'undefined' || !map) return;
    hoverState.bound = true;

    map.on('mousemove', (e) => {
        if (!openflightsVisible || (typeof isOpenDrawActive === 'function' && isOpenDrawActive())) {
            clearHoveredAirport();
            return;
        }

        const hit = queryAirportAtPoint(e.point, AIRPORT_HIT_RADIUS_PX);
        if (hit && hit.feature) {
            setHoveredAirport(hit);
        } else {
            clearHoveredAirport();
        }
    });

    map.getCanvas().addEventListener('mouseleave', clearHoveredAirport);

    map.on('click', (e) => {
        if (!openflightsVisible) return;
        if (typeof isOpenDrawActive === 'function' && isOpenDrawActive()) return;

        const hit = queryAirportAtPoint(e.point, AIRPORT_HIT_RADIUS_PX);
        if (!hit) {
            if (selectedAirportIata) {
                const hitWiki = typeof isOpenWikiHit === 'function' && isOpenWikiHit(e.point);
                unselectOpenFlightsAirport(!hitWiki);
                if (!hitWiki) {
                    showStatus('Airport selection cleared.');
                }
            }
            return;
        }

        if (e.originalEvent) e.originalEvent._skipMapInspect = true;

        if (hit.kind === 'openflights') {
            filterOpenFlightsByAirport(hit.feature.properties.iata, false, false);
        } else if (hit.kind === 'extra') {
            if (selectedAirportIata) {
                unselectOpenFlightsAirport(false);
            }
            openExtraAirportWikipedia(hit.feature, e.lngLat);
        }
    });

    map.on('zoomend', () => updateExtraZoomHint());
}

function applyAirportLabelVisibilities() {
    if (typeof map === 'undefined' || !map) return;

    const showCommercialLabels = openflightsVisible && airportLabelsEnabled;
    if (map.getLayer(OF_LYR_AIRPORT_LABELS)) {
        map.setLayoutProperty(OF_LYR_AIRPORT_LABELS, 'visibility', showCommercialLabels ? 'visible' : 'none');
    }

    const showExtraLabels = openflightsVisible && extraState.enabled && airportLabelsEnabled;
    for (const id of [EXTRA_LYR_LABEL_MAJOR, EXTRA_LYR_LABEL_SMALL]) {
        if (map.getLayer(id)) {
            map.setLayoutProperty(id, 'visibility', showExtraLabels ? 'visible' : 'none');
        }
    }

    if (map.getLayer(OF_LYR_HOVER_LABEL)) {
        map.setLayoutProperty(OF_LYR_HOVER_LABEL, 'text-size', airportLabelsEnabled ? 15.5 : 12.5);
    }

    updateRegularLabelHoverFilters();
}

window.toggleAirportLabels = function (checked) {
    airportLabelsEnabled = !!checked;
    const cb = document.getElementById('toggle-airport-labels');
    if (cb && cb.checked !== airportLabelsEnabled) cb.checked = airportLabelsEnabled;

    if (airportLabelsEnabled && !hasStyleGlyphs() && typeof showStatus === 'function') {
        showStatus('Add a glyphs URL to mapStyle in map_app.js to render airport text labels.', true);
    }

    applyAirportLabelVisibilities();
};

/*************************************************************************
 * CORE OPENFLIGHTS LAYERS & CONTROLS
 *************************************************************************/
function initOpenFlightsLayers() {
    if (openflightsInitialized) return true;

    if (!window.OPENFLIGHTS_DATA) {
        showStatus('openflights_data.js not loaded. Run openflights_data_BUILD_2.py first.', true);
        return false;
    }

    setupOpenFlightsUI();

    const airportsGeo = buildAirportGeoJson();
    const routesGeo = buildRoutesGeoJson(openflightsMode, selectedAirportIata);
    lastRouteCount = routesGeo.features.length;

    map.addSource(OF_SRC_ROUTES, { type: 'geojson', data: routesGeo });
    map.addSource(OF_SRC_AIRPORTS, { type: 'geojson', data: airportsGeo });

    map.addLayer({
        id: OF_LYR_ROUTES,
        type: 'line',
        source: OF_SRC_ROUTES,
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

    // Major commercial hubs step up prominently starting at z6 (where extra airports appear)
    map.addLayer({
        id: OF_LYR_AIRPORTS,
        type: 'circle',
        source: OF_SRC_AIRPORTS,
        layout: { 'visibility': 'visible' },
        paint: {
            'circle-radius': [
                'interpolate', ['linear'], ['zoom'],
                2,   ['interpolate', ['linear'], ['get', 'dests'], 1, 1.4, 40, 2.8,  150, 5.0],
                5.5, ['interpolate', ['linear'], ['get', 'dests'], 1, 2.5, 40, 4.6,  150, 7.2],
                6,   ['interpolate', ['linear'], ['get', 'dests'], 1, 4.8, 40, 8.0,  150, 11.5],
                9,   ['interpolate', ['linear'], ['get', 'dests'], 1, 6.8, 40, 10.5, 150, 14.0],
                13,  ['interpolate', ['linear'], ['get', 'dests'], 1, 8.5, 40, 12.5, 150, 16.0]
            ],
            'circle-color': [
                'case',
                ['>=', ['get', 'dests'], 80], '#f59e0b',
                ['>=', ['get', 'dests'], 20], '#38bdf8',
                '#94a3b8'
            ],
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 2, 0.9, 5.5, 1.1, 6, 1.8, 10, 2.2],
            'circle-opacity': 0.94
        }
    });

    // Non-overlapping commercial airport labels (guarded so missing glyphs never abort init)
    if (hasStyleGlyphs()) {
        map.addLayer({
            id: OF_LYR_AIRPORT_LABELS,
            type: 'symbol',
            source: OF_SRC_AIRPORTS,
            minzoom: 3,
            layout: {
                visibility: airportLabelsEnabled ? 'visible' : 'none',
                'text-field': ['get', 'name'],
                'text-font': ['Noto Sans Regular'],
                'text-size': ['interpolate', ['linear'], ['zoom'], 3, 9.5, 8, 10.5, 13, 11.5],
                'text-anchor': 'bottom',
                'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 3, 0.85, 6, 1.3, 10, 1.55],
                'text-max-width': 12,
                'text-padding': 6,
                'text-allow-overlap': false,
                'text-ignore-placement': false,
                'symbol-sort-key': ['-', 0, ['to-number', ['get', 'dests'], 0]]
            },
            paint: {
                'text-color': '#1e293b',
                'text-halo-color': 'rgba(255, 255, 255, 0.92)',
                'text-halo-width': 1.6
            }
        });
    }

    ensureHoverLabelLayer();
    bindUnifiedAirportInteractions();
    ensureAirportLayerOrder();

    openflightsInitialized = true;
    updateOpenFlightsStyling();
    applyAirportLabelVisibilities();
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
            previousOpenFlightsMode = openflightsMode;
        }
        if (!initOpenFlightsLayers()) {
            openflightsVisible = false;
            if (chk) chk.checked = false;
            syncExtraAirportsWithParent(false);
            applyAirportLabelVisibilities();
            return;
        }
        openflightsVisible = true;
        map.setLayoutProperty(OF_LYR_ROUTES, 'visibility', 'visible');
        map.setLayoutProperty(OF_LYR_AIRPORTS, 'visibility', 'visible');
        syncExtraAirportsWithParent(true);
        applyAirportLabelVisibilities();
        ensureAirportLayerOrder();
        showStatus(`OpenFlights enabled (${lastRouteCount.toLocaleString()} corridors visible). Click any airport dot to view routes & Wikipedia.`);
    } else {
        openflightsVisible = false;
        clearHoveredAirport();
        if (map.getLayer(OF_LYR_ROUTES)) map.setLayoutProperty(OF_LYR_ROUTES, 'visibility', 'none');
        if (map.getLayer(OF_LYR_AIRPORTS)) map.setLayoutProperty(OF_LYR_AIRPORTS, 'visibility', 'none');
        syncExtraAirportsWithParent(false);
        applyAirportLabelVisibilities();
    }
}

function setOpenFlightsMode(mode, forceClear = false) {
    // Handle quick-pick of an individual Top 10 airport from the dropdown and keep dropdown focus
    if (mode && mode.startsWith('airport:')) {
        filterOpenFlightsByAirport(mode.slice(8), true, true);
        return;
    }

    openflightsMode = mode;
    previousOpenFlightsMode = mode;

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

    const chk = document.getElementById('toggle-openflights');
    if (chk && !chk.checked) chk.checked = true;
    if (!initOpenFlightsLayers()) return;

    openflightsVisible = true;
    map.setLayoutProperty(OF_LYR_ROUTES, 'visibility', 'visible');
    map.setLayoutProperty(OF_LYR_AIRPORTS, 'visibility', 'visible');
    syncExtraAirportsWithParent(true);
    applyAirportLabelVisibilities();
    ensureAirportLayerOrder();

    const fc = buildRoutesGeoJson(mode, null);
    lastRouteCount = fc.features.length;
    map.getSource(OF_SRC_ROUTES).setData(fc);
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

function openAirportWikipedia(code, switchToWiki = true) {
    const ap = window.OPENFLIGHTS_DATA?.airports?.[code];
    if (!ap) return;
    if (typeof window.openWikiForAirport !== 'function') {
        showStatus('Wiki-Place module (openwiki.js) is not loaded.', true);
        return;
    }
    const [lon, lat, name, city, country, dests] = ap;
    const wikiSlug = typeof ap[6] === 'string' ? ap[6] : '';
    window.openWikiForAirport(name, lon, lat, code, wikiSlug, {
        name,
        code,
        city,
        country,
        nonstopFlights: Number.isFinite(Number(dests)) ? Number(dests) : null,
        switchToWiki
    });
}

function filterOpenFlightsByAirport(rawCode, flyToAirport = true, keepDropdownFocus = false) {
    const code = (rawCode || '').trim().toUpperCase();
    if (!code) {
        setOpenFlightsMode('airport', true);
        return;
    }

    if (!window.OPENFLIGHTS_DATA) {
        showStatus('openflights_data.js not loaded. Run openflights_data_BUILD_2.py first.', true);
        return;
    }

    const ap = window.OPENFLIGHTS_DATA.airports[code];
    if (!ap) {
        showStatus(`Airport code "${code}" not found in OpenFlights dataset.`, true);
        return;
    }

    if (!selectedAirportIata && openflightsMode !== 'airport') {
        previousOpenFlightsMode = openflightsMode;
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
        map.getSource(OF_SRC_ROUTES).setData(fc);
    }

    openflightsVisible = true;
    map.setLayoutProperty(OF_LYR_ROUTES, 'visibility', 'visible');
    map.setLayoutProperty(OF_LYR_AIRPORTS, 'visibility', 'visible');
    updateOpenFlightsStyling();
    syncExtraAirportsWithParent(true);
    applyAirportLabelVisibilities();
    ensureAirportLayerOrder();

    const [lon, lat, , city] = ap;
    if (flyToAirport) {
        map.flyTo({ center: [lon, lat], zoom: 4.5, essential: true });
    }

    // Directly show the left-side Wikipedia card with non-stop flights (no map popup)
    openAirportWikipedia(code, !keepDropdownFocus);

    if (keepDropdownFocus && modeSelect) {
        requestAnimationFrame(() => {
            modeSelect.focus();
        });
    }

    showStatus(`${code} (${city}): showing ${lastRouteCount} nonstop great-circle routes.`);
}

/*************************************************************************
 * EXTRA WIKIPEDIA AIRPORTS (wiki_airports_data.js)
 * - Color-coded canvas symbols:
 *     Large = Indigo Diamond, Medium = Teal Diamond, Small = Emerald Triangle,
 *     Seaplane = Blue Diamond, Heliport = Purple "H" Badge
 * - Direct 1-click Wikipedia card in sidebar via openWikiForAirport()
 *************************************************************************/
function ensureExtraAirportSprites() {
    if (extraState.spritesReady || typeof map === 'undefined' || !map) return;

    const size = 48;
    const cx = size / 2;
    const cy = size / 2;

    const registerCanvas = (id, drawFn) => {
        if (map.hasImage(id)) return;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        drawFn(ctx);
        map.addImage(id, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
    };

    const drawDiamond = (ctx, r, fill) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r);
        ctx.lineTo(cx - r, cy);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
    };

    const drawTriangle = (ctx, r, fill) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r * 0.94, cy + r * 0.78);
        ctx.lineTo(cx - r * 0.94, cy + r * 0.78);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 2.8;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
    };

    const drawHeliportH = (ctx, half, fill) => {
        const x = cx - half;
        const y = cy - half;
        const w = half * 2;
        const rad = 5;

        ctx.beginPath();
        ctx.moveTo(x + rad, y);
        ctx.lineTo(x + w - rad, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
        ctx.lineTo(x + w, y + w - rad);
        ctx.quadraticCurveTo(x + w, y + w, x + w - rad, y + w);
        ctx.lineTo(x + rad, y + w);
        ctx.quadraticCurveTo(x, y + w, x, y + w - rad);
        ctx.lineTo(x, y + rad);
        ctx.quadraticCurveTo(x, y, x + rad, y);
        ctx.closePath();

        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 19px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('H', cx, cy + 1);
    };

    registerCanvas('extra-ap-large',    (ctx) => drawDiamond(ctx, 18, '#4f46e5')); // Large indigo diamond
    registerCanvas('extra-ap-medium',   (ctx) => drawDiamond(ctx, 15, '#0d9488')); // Medium teal diamond
    registerCanvas('extra-ap-small',    (ctx) => drawTriangle(ctx, 13, '#10b981')); // Small emerald triangle
    registerCanvas('extra-ap-seaplane', (ctx) => drawDiamond(ctx, 14, '#0284c7')); // Seaplane blue diamond
    registerCanvas('extra-ap-heliport', (ctx) => drawHeliportH(ctx, 13, '#7c3aed')); // Heliport purple H
    registerCanvas('extra-ap-other',    (ctx) => drawDiamond(ctx, 12, '#64748b')); // Slate fallback

    extraState.spritesReady = true;
}

function buildExtraAirportsGeoJSON() {
    const raw = window.WIKI_AIRPORTS_DATA?.airports || {};
    const features = [];

    const sortPriority = {
        large_airport: 1,
        medium_airport: 2,
        seaplane_base: 3,
        small_airport: 4,
        heliport: 5,
        balloonport: 6,
        closed: 7,
        closed_airport: 7
    };

    for (const [ident, rec] of Object.entries(raw)) {
        if (!Array.isArray(rec) || rec.length < 9) continue;
        const [lon, lat, name, city, country, type, iata, icao, wikiSlug] = rec;
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;

        const normType = type || 'small_airport';
        features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lon, lat] },
            properties: {
                hoverId: `ex:${ident}`,
                ident,
                name: name || ident,
                city: city || '',
                country: country || '',
                type: normType,
                sortRank: sortPriority[normType] ?? 6,
                iata: iata || '',
                icao: icao || '',
                wiki_slug: wikiSlug || ''
            }
        });
    }

    return { type: 'FeatureCollection', features };
}

function buildExtraIconExpr() {
    return [
        'match', ['get', 'type'],
        'large_airport',  'extra-ap-large',
        'medium_airport', 'extra-ap-medium',
        'small_airport',  'extra-ap-small',
        'seaplane_base',  'extra-ap-seaplane',
        'heliport',       'extra-ap-heliport',
        'extra-ap-other'
    ];
}

function ensureExtraAirportsLayers() {
    if (typeof map === 'undefined' || !map) return false;
    if (map.getSource(EXTRA_SRC)) return true;

    ensureExtraAirportSprites();
    ensureHoverLabelLayer();
    bindUnifiedAirportInteractions();

    map.addSource(EXTRA_SRC, {
        type: 'geojson',
        data: buildExtraAirportsGeoJSON()
    });

    const iconExpr = buildExtraIconExpr();

    // Tier 1 Icons: Large & Medium extra airports (z6+, sized clearly larger than small airfields)
    map.addLayer({
        id: EXTRA_LYR_MAJOR,
        type: 'symbol',
        source: EXTRA_SRC,
        minzoom: EXTRA_ZOOM_MAJOR,
        filter: EXTRA_MAJOR_TYPE_FILTER,
        layout: {
            visibility: 'none',
            'icon-image': iconExpr,
            'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.72, 10, 0.96, 14, 1.18],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true
        }
    });

    // Tier 2 Icons: Small (triangle), Seaplane (blue diamond), Heliport (H) & others (z8+)
    map.addLayer({
        id: EXTRA_LYR_SMALL,
        type: 'symbol',
        source: EXTRA_SRC,
        minzoom: EXTRA_ZOOM_ALL,
        filter: EXTRA_SMALL_TYPE_FILTER,
        layout: {
            visibility: 'none',
            'icon-image': iconExpr,
            'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.52, 11, 0.68, 14, 0.84],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true
        }
    });

    if (hasStyleGlyphs()) {
        // Tier 1 Labels: Large & Medium extra airports (z6+, only when Labels ON)
        map.addLayer({
            id: EXTRA_LYR_LABEL_MAJOR,
            type: 'symbol',
            source: EXTRA_SRC,
            minzoom: EXTRA_ZOOM_MAJOR,
            filter: EXTRA_MAJOR_TYPE_FILTER,
            layout: {
                visibility: 'none',
                'text-field': ['get', 'name'],
                'text-font': ['Noto Sans Regular'],
                'text-size': ['interpolate', ['linear'], ['zoom'], 6, 9.5, 10, 10.5, 13, 11.5],
                'text-anchor': 'bottom',
                'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 6, 1.15, 10, 1.4],
                'text-max-width': 12,
                'text-padding': 6,
                'text-allow-overlap': false,
                'text-ignore-placement': false,
                'symbol-sort-key': ['get', 'sortRank']
            },
            paint: {
                'text-color': '#0f766e',
                'text-halo-color': 'rgba(255, 255, 255, 0.92)',
                'text-halo-width': 1.6
            }
        });

        // Tier 2 Labels: Small, Seaplane & Heliport extra airports (z8+, only when Labels ON)
        map.addLayer({
            id: EXTRA_LYR_LABEL_SMALL,
            type: 'symbol',
            source: EXTRA_SRC,
            minzoom: EXTRA_ZOOM_ALL,
            filter: EXTRA_SMALL_TYPE_FILTER,
            layout: {
                visibility: 'none',
                'text-field': ['get', 'name'],
                'text-font': ['Noto Sans Regular'],
                'text-size': ['interpolate', ['linear'], ['zoom'], 8, 9.5, 11, 10.5, 14, 11.5],
                'text-anchor': 'bottom',
                'text-radial-offset': 0.95,
                'text-max-width': 12,
                'text-padding': 6,
                'text-allow-overlap': false,
                'text-ignore-placement': false,
                'symbol-sort-key': ['get', 'sortRank']
            },
            paint: {
                'text-color': '#0f766e',
                'text-halo-color': 'rgba(255, 255, 255, 0.92)',
                'text-halo-width': 1.6
            }
        });
    }

    extraState.built = true;
    ensureAirportLayerOrder();
    return true;
}

function openExtraAirportWikipedia(feat, lngLat) {
    const p = feat.properties || {};
    const coords = feat.geometry?.type === 'Point'
        ? feat.geometry.coordinates
        : [lngLat.lng, lngLat.lat];

    if (typeof window.openWikiForAirport !== 'function') {
        showStatus('Wiki-Place module (openwiki.js) is not loaded.', true);
        return;
    }

    window.openWikiForAirport(p.name, coords[0], coords[1], p.iata || p.ident, p.wiki_slug, {
        name: p.name || p.ident,
        code: p.iata || p.icao || p.ident || '',
        city: p.city || '',
        country: p.country || '',
        nonstopFlights: null,
        switchToWiki: true
    });
}

function isParentFlightsVisible(parentOverride) {
    if (typeof parentOverride === 'boolean') return parentOverride;
    if (openflightsVisible) return true;
    const cb = document.getElementById('toggle-openflights');
    return cb ? cb.checked : false;
}

function updateExtraZoomHint(parentOverride) {
    const hint = document.getElementById('of-extra-zoom-hint');
    if (!hint) return;

    const legend = document.getElementById('of-extra-legend');
    const active = extraState.enabled && isParentFlightsVisible(parentOverride);
    if (legend) legend.classList.toggle('hidden', !active);

    if (!active) {
        hint.textContent = `z${EXTRA_ZOOM_MAJOR}+`;
        hint.className = 'text-[10px] font-mono-code text-slate-400';
        return;
    }

    const z = typeof map !== 'undefined' && map ? map.getZoom() : 0;
    if (z < EXTRA_ZOOM_MAJOR) {
        hint.textContent = `Zoom in (z${EXTRA_ZOOM_MAJOR}+)`;
        hint.className = 'text-[10px] font-mono-code text-amber-600 font-semibold';
    } else if (z < EXTRA_ZOOM_ALL) {
        hint.textContent = `Med/Lg (z${EXTRA_ZOOM_ALL}+ all)`;
        hint.className = 'text-[10px] font-mono-code text-teal-600 font-medium';
    } else {
        hint.textContent = 'All visible';
        hint.className = 'text-[10px] font-mono-code text-emerald-600 font-semibold';
    }
}

function applyExtraVisibility(parentOverride) {
    const show = extraState.enabled && isParentFlightsVisible(parentOverride);
    const vis = show ? 'visible' : 'none';

    for (const id of [EXTRA_LYR_MAJOR, EXTRA_LYR_SMALL]) {
        if (typeof map !== 'undefined' && map && map.getLayer(id)) {
            map.setLayoutProperty(id, 'visibility', vis);
        }
    }

    if (!show && hoverState.hoverId.startsWith('ex:')) {
        clearHoveredAirport();
    }

    applyAirportLabelVisibilities();
    updateExtraZoomHint(parentOverride);
}

window.toggleExtraAirportsLayer = function (checked) {
    extraState.enabled = !!checked;
    const cb = document.getElementById('toggle-extra-airports');
    if (cb && cb.checked !== extraState.enabled) cb.checked = extraState.enabled;

    if (extraState.enabled) {
        if (!window.WIKI_AIRPORTS_DATA?.airports) {
            extraState.enabled = false;
            if (cb) cb.checked = false;
            if (typeof showStatus === 'function') {
                showStatus('wiki_airports_data.js is not loaded. Run openflights_data_BUILD_2.py first.', true);
            }
            updateExtraZoomHint();
            return;
        }
        ensureExtraAirportsLayers();
    }
    applyExtraVisibility();
    ensureAirportLayerOrder();
};

function syncExtraAirportsWithParent(parentVisible) {
    if (extraState.built || extraState.enabled) {
        applyExtraVisibility(parentVisible);
    }
}
window.syncExtraAirportsWithParent = syncExtraAirportsWithParent;

// Covers both commercial hubs and extra airports so map_app.js keeps an unpinned sidebar open
window.isOpenFlightsAirportHit = function (point) {
    if (!isParentFlightsVisible() || typeof map === 'undefined' || !map) return false;
    return !!queryAirportAtPoint(point, AIRPORT_HIT_RADIUS_PX);
};
window.isExtraAirportHit = window.isOpenFlightsAirportHit;
