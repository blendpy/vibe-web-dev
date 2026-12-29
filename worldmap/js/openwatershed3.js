/*************************************************************************
 * OPENWATERSHED.JS — Global Streams, Nested 3-Tier Watersheds,
 * Waterfalls, Hybrid Major/T4 Dams & Merged Lakes/Reservoirs
 * - Lazy-loaded controller; registers 22 basin/stream PMTiles on first toggle
 * - Lazy-loads ./js/waterfalls_data.js, ./openmaps/dams_data.js (T1-T3),
 *   dams_t4.pmtiles (T4 z8+), and water_bodies.pmtiles (GDW + HydroLAKES)
 * - Reads PMTiles header minZoom/maxZoom explicitly so MapLibre overzooms
 *   cleanly past z9 (z10+) instead of requesting nonexistent higher tiles
 * - Uses water_labels interior points inside water_bodies.pmtiles so each
 *   named lake/reservoir is labeled once across tile boundaries
 * - Water bodies (lakes & reservoirs) take click priority over streams
 * - Clicking a reservoir highlights its T1-T3 or T4 dam & traces streams
 * - Clicking a natural lake highlights it and opens the Lake card
 *************************************************************************/
(function () {
    const PMTILES_BASE = 'https://blendpy.github.io/bigdata/worldmap/pmtiles';

    // Merged GDW Reservoirs + HydroLAKES archive (includes water_labels point layer)
    const WATER_CACHE_BUST = '4'; // Bump when re-uploading a rebuilt water_bodies.pmtiles
    const WATER_HTTP_URL = `${PMTILES_BASE}/water_bodies.pmtiles?v=${WATER_CACHE_BUST}`;
    const WATER_PMTILES_URL = `pmtiles://${WATER_HTTP_URL}`;
    const WATER_SOURCE_LAYER = 'water_bodies';
    const WATER_LABELS_SOURCE_LAYER = 'water_labels';
    const WATER_FALLBACK_MINZOOM = 2;
    const WATER_FALLBACK_MAXZOOM = 9;

    // Tier 4 GDW barriers archive (~36k remaining dams, z8+)
    const DAMS_T4_CACHE_BUST = '1'; // Bump when re-uploading a rebuilt dams_t4.pmtiles
    const DAMS_T4_HTTP_URL = `${PMTILES_BASE}/dams_t4.pmtiles?v=${DAMS_T4_CACHE_BUST}`;
    const DAMS_T4_PMTILES_URL = `pmtiles://${DAMS_T4_HTTP_URL}`;
    const DAMS_T4_SOURCE_LAYER = 'dams_t4';
    const DAMS_T4_FALLBACK_MINZOOM = 8;
    const DAMS_T4_FALLBACK_MAXZOOM = 9;
    const DAMS_T4_MIN_DISPLAY_ZOOM = 8;
    const STREAM_MIN_ZOOM = 4;

    // If you moved these data files into ./openmaps/, update these two paths:
    const WATERFALLS_DATA_URL = './openmaps/waterfalls_data.js';
    const DAMS_DATA_URL = './openmaps/dams_data.js';

    const CLICK_TOLERANCE_PX = 16;
    const MARKER_CLICK_TOLERANCE_PX = 14;
    const T4_DAM_CLICK_TOLERANCE_PX = 12;
    const WATER_CLICK_TOLERANCE_PX = 6;

    const SRC_WF = 'src-ws-waterfalls';
    const SRC_WF_SELECTED = 'src-ws-waterfalls-selected';
    const LYR_WF = 'lyr-ws-waterfalls';
    const LYR_WF_LABELS = 'lyr-ws-waterfalls-labels';
    const LYR_WF_SELECTED = 'lyr-ws-waterfalls-selected';

    const SRC_DAM = 'src-ws-dams';
    const SRC_DAM_SELECTED = 'src-ws-dams-selected';
    const LYR_DAM = 'lyr-ws-dams';
    const LYR_DAM_LABELS = 'lyr-ws-dams-labels';
    const LYR_DAM_SELECTED = 'lyr-ws-dams-selected';

    const SRC_DAM_T4 = 'src-ws-dams-t4';
    const LYR_DAM_T4 = 'lyr-ws-dams-t4';
    const LYR_DAM_T4_HIT = 'lyr-ws-dams-t4-hit';
    const LYR_DAM_T4_LABELS = 'lyr-ws-dams-t4-labels';

    const SRC_WATER = 'src-water-bodies';
    const SRC_WATER_SELECTED_LAKE = 'src-water-selected-lake';
    const LYR_WATER_FILL = 'water-bodies-fill';
    const LYR_WATER_OUTLINE = 'water-bodies-outline';
    const LYR_WATER_SELECTED_FILL = 'water-bodies-selected-fill';
    const LYR_WATER_SELECTED_OUTLINE = 'water-bodies-selected-outline';
    const LYR_WATER_LAKE_SEL_FILL = 'water-selected-lake-fill';
    const LYR_WATER_LAKE_SEL_OUTLINE = 'water-selected-lake-outline';
    const LYR_WATER_LABELS = 'water-bodies-labels';

    // All 11 stream PMTiles archives (2 global + 9 continents)
    const STREAM_ARCHIVES = [
        { id: 't1', file: 'streams_t1.pmtiles', label: 'Global T1' },
        { id: 't2', file: 'streams_t2.pmtiles', label: 'Global T2' },
        { id: 'af', file: 'streams_t3t4t5_af.pmtiles', label: 'Africa' },
        { id: 'eu', file: 'streams_t3t4t5_eu.pmtiles', label: 'Europe' },
        { id: 'si', file: 'streams_t3t4t5_si.pmtiles', label: 'Siberia' },
        { id: 'as', file: 'streams_t3t4t5_as.pmtiles', label: 'Asia' },
        { id: 'au', file: 'streams_t3t4t5_au.pmtiles', label: 'Australia & Oceania' },
        { id: 'sa', file: 'streams_t3t4t5_sa.pmtiles', label: 'South America' },
        { id: 'na', file: 'streams_t3t4t5_na.pmtiles', label: 'North America' },
        { id: 'ar', file: 'streams_t3t4t5_ar.pmtiles', label: 'American Arctic' },
        { id: 'gr', file: 'streams_t3t4t5_gr.pmtiles', label: 'Greenland' }
    ];

    // 9 continental regions for L11 detailed basins (used for direct stream clicks)
    const BASIN_REGIONS = [
        { digit: '1', id: 'af' },
        { digit: '2', id: 'eu' },
        { digit: '3', id: 'si' },
        { digit: '4', id: 'as' },
        { digit: '5', id: 'au' },
        { digit: '6', id: 'sa' },
        { digit: '7', id: 'na' },
        { digit: '8', id: 'ar' },
        { digit: '9', id: 'gr' }
    ];

    const ARCHIVE_BY_ID = Object.fromEntries(STREAM_ARCHIVES.map((a) => [a.id, a]));
    const REGION_BY_DIGIT = Object.fromEntries(BASIN_REGIONS.map((r) => [r.digit, r.id]));

    const NO_MATCH_FILTER = ['==', ['get', 'min_w'], -1];
    const NO_MATCH_BASIN_FILTER = ['==', ['get', 'min_w'], -1];
    const WATER_TYPE_EXPR = ['to-number', ['coalesce', ['get', 't'], 0], 0];
    const WATER_GDW_ID_EXPR = ['to-number', ['coalesce', ['get', 'GDW_ID'], ['get', 'gdw_id']], -1];
    const NO_MATCH_WATER_FILTER = ['==', WATER_TYPE_EXPR, -1];
    const DAM_T4_GDW_ID_EXPR = ['to-number', ['get', 'gdw_id'], -1];

    const baseLayerIds = [];
    const upLayerIds = [];
    const downLayerIds = [];
    const l11HitLayerIds = [];
    const l11UpLayerIds = [];
    const l11UpOutlineLayerIds = [];
    const l5OutlineLayerIds = ['basins-l5-outline'];
    const l7OutlineLayerIds = ['basins-l7-outline'];
    const l11OutlineLayerIds = [];

    const waterfallByQid = new Map();
    const wfTierCounts = { 1: 0, 2: 0, 3: 0 };
    let wfDataLoadPromise = null;

    const damByQid = new Map();
    const damByGdwId = new Map();
    const damTierCounts = { 1: 0, 2: 0, 3: 0 };
    let damDataLoadPromise = null;
    let damT4InitPromise = null;
    let waterInitPromise = null;
    let pendingStyleRetry = null;
    let pendingIdleSync = null;

    const state = {
        visible: false,
        initialized: false,
        eventsBound: false,
        selectionMode: 'both', // 'watershed' | 'downstream' | 'both'
        lastClicked: null,
        markerHovering: false,
        wfVisible: false,
        wfInitialized: false,
        lastWfMaxTier: null,
        selectedWaterfallQid: null,
        damVisible: false,
        damInitialized: false,
        damT4Initialized: false,
        damT4MinZoom: DAMS_T4_FALLBACK_MINZOOM,
        lastDamFilterKey: null,
        selectedDamQid: null,
        selectedT4GdwId: null,
        waterVisible: false,
        waterInitialized: false,
        selectedWaterFilter: null,
        selectedReservoirGdwId: null,
        selectedLakeGeom: null
    };

    const baseLineWidth = [
        'interpolate', ['linear'], ['get', 'up'],
        1, 0.9,
        100, 1.2,
        1000, 1.6,
        10000, 2.3,
        100000, 3.2,
        1000000, 4.6
    ];

    const highlightLineWidth = [
        'interpolate', ['linear'], ['get', 'up'],
        1, 2.2,
        1000, 3.0,
        10000, 3.8,
        100000, 5.0,
        1000000, 6.4
    ];

    const BASIN_FILL_PAINT = {
        'fill-color': '#f59e0b',
        'fill-opacity': 0.24,
        'fill-antialias': false
    };

    const CURRENT_BASIN_OUTLINE_PAINT = {
        'line-color': '#ef4444',
        'line-width': [
            'interpolate', ['linear'], ['zoom'],
            2, 0.8,
            6, 1.1,
            10, 1.4,
            14, 1.8
        ],
        'line-dasharray': [3, 2],
        'line-opacity': 0.9
    };

    const BASIN_OUTLINE_PAINT = {
        'line-color': '#16a34a',
        'line-width': [
            'interpolate', ['linear'], ['zoom'],
            2, 0.6,
            5, 1.5,
            8, 3.0,
            11, 4.5,
            14, 6.0
        ],
        'line-opacity': 0.8
    };

    const L7_OUTLINE_PAINT = {
        'line-color': '#7c3aed',
        'line-width': [
            'interpolate', ['linear'], ['zoom'],
            5, 0.8,
            7, 1.6,
            10, 2.8,
            13, 4.0
        ],
        'line-opacity': 0.8
    };

    const L11_OUTLINE_PAINT = {
        'line-color': '#1e293b',
        'line-width': [
            'interpolate', ['linear'], ['zoom'],
            7, 0.4,
            10, 0.8,
            13, 1.2
        ],
        'line-opacity': 0.65
    };

    const MISSING_STRINGS = new Set(['', 'none', 'null', 'nan', 'n/a', 'na', 'unknown', 'unnamed', '-99', '-999', '-9999']);

    function getActiveTierLabel(z) {
        if (z < 5) return 'L5';
        if (z < 7) return 'L7';
        return 'L11';
    }

    function getMaxTierForZoom(z) {
        if (z < 4) return 1; // z1-z3: T1 only (major/global icons)
        if (z < 6) return 2; // z4-z5: T1 + T2 (regional)
        return 3;            // z6+: all T1-T3 (+ T4 PMTiles at z8+)
    }

    function updateTierBadge() {
        const badge = document.getElementById('ws-tier-badge');
        if (!badge || typeof map === 'undefined' || !map) return;
        const z = map.getZoom();
        const suffix = z < STREAM_MIN_ZOOM ? ` · streams z${STREAM_MIN_ZOOM}+` : '';
        badge.textContent = `z${z.toFixed(1)} · ${getActiveTierLabel(z)}${suffix}`;
    }
    function updateCountBadge(elId, initialized, total, tierCounts, maxTier, extraSuffix = '') {
        const countEl = document.getElementById(elId);
        if (!countEl || !initialized) return;
        if (total === 0) {
            countEl.textContent = '';
            return;
        }
        if (maxTier === 1) {
            countEl.textContent = `(T1: ${tierCounts[1].toLocaleString()}/${total.toLocaleString()})`;
        } else if (maxTier === 2) {
            const shown = tierCounts[1] + tierCounts[2];
            countEl.textContent = `(T1–2: ${shown.toLocaleString()}/${total.toLocaleString()})`;
        } else {
            countEl.textContent = `(${total.toLocaleString()}${extraSuffix})`;
        }
    }

    function applyWaterfallZoomFilter(force = false) {
        if (!state.wfInitialized || typeof map === 'undefined' || !map) return;
        const maxTier = getMaxTierForZoom(map.getZoom());
        if (!force && maxTier === state.lastWfMaxTier) return;
        state.lastWfMaxTier = maxTier;

        const tierFilter = maxTier >= 3 ? null : ['<=', ['get', 'tier'], maxTier];
        if (map.getLayer(LYR_WF)) map.setFilter(LYR_WF, tierFilter);
        if (map.getLayer(LYR_WF_LABELS)) map.setFilter(LYR_WF_LABELS, tierFilter);
        updateCountBadge('ws-wf-count', state.wfInitialized, waterfallByQid.size, wfTierCounts, maxTier);
    }

    function applyDamZoomFilter(force = false) {
        if (!state.damInitialized || typeof map === 'undefined' || !map) return;
        const z = map.getZoom();
        const maxTier = getMaxTierForZoom(z);
        const t4Active = state.damT4Initialized && z >= state.damT4MinZoom;
        const filterKey = `${maxTier}|${t4Active ? 1 : 0}`;
        if (!force && filterKey === state.lastDamFilterKey) return;
        state.lastDamFilterKey = filterKey;

        const tierFilter = maxTier >= 3 ? null : ['<=', ['get', 'tier'], maxTier];
        if (map.getLayer(LYR_DAM)) map.setFilter(LYR_DAM, tierFilter);
        if (map.getLayer(LYR_DAM_LABELS)) map.setFilter(LYR_DAM_LABELS, tierFilter);
        updateCountBadge(
            'ws-dam-count',
            state.damInitialized,
            damByQid.size,
            damTierCounts,
            maxTier,
            t4Active ? ' + T4' : ''
        );
    }

    function ensureSharedPMTilesProtocol() {
        if (typeof pmtiles === 'undefined' || typeof maplibregl === 'undefined') return;
        if (!window.__sharedPMTilesProtocol) {
            window.__sharedPMTilesProtocol = new pmtiles.Protocol();
            maplibregl.addProtocol('pmtiles', window.__sharedPMTilesProtocol.tile);
        }
    }

    async function registerPMTilesHeader(httpUrl, fallbackMin, fallbackMax, label) {
        let minZoom = fallbackMin;
        let maxZoom = fallbackMax;
        if (typeof pmtiles !== 'undefined' && window.__sharedPMTilesProtocol) {
            try {
                const archive = new pmtiles.PMTiles(httpUrl);
                window.__sharedPMTilesProtocol.add(archive);
                const header = await archive.getHeader();
                if (header) {
                    if (Number.isFinite(header.minZoom)) minZoom = header.minZoom;
                    if (Number.isFinite(header.maxZoom)) maxZoom = header.maxZoom;
                }
                console.info(`[${label}] PMTiles header: minZoom=${minZoom}, maxZoom=${maxZoom}`);
            } catch (err) {
                console.warn(`[${label}] Header lookup failed; using fallback z${fallbackMin}-z${fallbackMax}:`, err);
            }
        }
        return { minZoom, maxZoom };
    }

    function getWatershedAnchorId() {
        if (typeof map === 'undefined' || !map) return undefined;
        if (map.getLayer('lyr-ref-transport')) return 'lyr-ref-transport';
        if (map.getLayer('lyr-ref-boundaries')) return 'lyr-ref-boundaries';
        if (map.getLayer('lyr-ovl-hydro')) return 'lyr-ovl-hydro';
        return undefined;
    }

    function getWaterAnchorId() {
        if (typeof map === 'undefined' || !map) return undefined;
        const anchor = getFirstExistingLayerId([
            ...baseLayerIds,
            ...upLayerIds,
            ...downLayerIds,
            LYR_WF_SELECTED,
            LYR_DAM_SELECTED,
            LYR_DAM_T4,
            LYR_WF,
            LYR_DAM,
            LYR_DAM_T4_LABELS,
            LYR_WF_LABELS,
            LYR_DAM_LABELS
        ]);
        return anchor || getWatershedAnchorId();
    }

    function getFirstExistingLayerId(ids) {
        if (typeof map === 'undefined' || !map) return undefined;
        for (const id of ids) {
            if (map.getLayer(id)) return id;
        }
        return undefined;
    }

    function pushUnique(arr, id) {
        if (!arr.includes(id)) arr.push(id);
    }

    function ensureSource(id, spec) {
        if (!map.getSource(id)) map.addSource(id, spec);
    }

    function ensureLayer(spec, beforeId) {
        if (!map.getLayer(spec.id)) map.addLayer(spec, beforeId);
    }

    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function getPropCaseInsensitive(props, upperKey, lowerKey) {
        if (!props) return undefined;
        if (props[upperKey] !== undefined && props[upperKey] !== null) return props[upperKey];
        if (props[lowerKey] !== undefined && props[lowerKey] !== null) return props[lowerKey];
        return undefined;
    }

    function cleanGdwStrProp(val) {
        if (val === null || val === undefined) return '';
        const s = String(val).replace(/\s+/g, ' ').trim();
        return MISSING_STRINGS.has(s.toLowerCase()) ? '' : s;
    }

    function cleanGdwNumProp(val, minVal = 0, maxVal = Infinity) {
        if (val === null || val === undefined || val === '') return null;
        const n = Number(val);
        if (!Number.isFinite(n) || n <= -90 || n < minVal || n > maxVal) return null;
        if (n >= 100) return Math.round(n);
        if (n >= 10) return Math.abs(n - Math.round(n)) < 0.05 ? Math.round(n) : Math.round(n * 10) / 10;
        const r = Math.round(n * 10) / 10;
        return r === Math.trunc(r) ? Math.trunc(r) : r;
    }

    function loadScriptOnce(url, globalName, label, getPromise, setPromise) {
        const existing = window[globalName];
        if (existing) return Promise.resolve(existing);
        const pending = getPromise();
        if (pending) return pending;

        const p = new Promise((resolve, reject) => {
            if (typeof showStatus === 'function') showStatus(`Loading ${label}...`);
            const s = document.createElement('script');
            s.src = url;
            s.async = false;
            s.onload = () => {
                if (typeof hideStatus === 'function') hideStatus();
                if (window[globalName]) {
                    resolve(window[globalName]);
                } else {
                    setPromise(null);
                    reject(new Error(`${url} did not define window.${globalName}`));
                }
            };
            s.onerror = () => {
                if (typeof hideStatus === 'function') hideStatus();
                s.remove();
                setPromise(null);
                reject(new Error(`Could not load ${url}`));
            };
            document.head.appendChild(s);
        });
        setPromise(p);
        return p;
    }

    /*********************************************************************
     * 1. WATERSHED SOURCES & LAYERS (PMTiles — Idempotent Init)
     *********************************************************************/
    function ensureSourcesAndLayers() {
        if (typeof map === 'undefined' || !map) return;
        if (state.initialized && map.getLayer('streams-base-t1')) return;
        state.initialized = false;
        ensureSharedPMTilesProtocol();

        const beforeId = getWatershedAnchorId();

        // A1. Tier 1: Global L5 Coarse Basins
        ensureSource('src-basins-l5', {
            type: 'vector',
            url: `pmtiles://${PMTILES_BASE}/basins_l5.pmtiles`
        });

        ensureLayer({
            id: 'basins-l5-hit',
            type: 'fill',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            paint: { 'fill-color': '#000000', 'fill-opacity': 0.001 }
        }, beforeId);

        ensureLayer({
            id: 'basins-l5-up',
            type: 'fill',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: BASIN_FILL_PAINT
        }, beforeId);

        ensureLayer({
            id: 'basins-l5-c5',
            type: 'fill',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            maxzoom: 5,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: BASIN_FILL_PAINT
        }, beforeId);

        // A2. Tier 2: Global L7 Mid Basins
        ensureSource('src-basins-l7', {
            type: 'vector',
            url: `pmtiles://${PMTILES_BASE}/basins_l7.pmtiles`
        });

        ensureLayer({
            id: 'basins-l7-hit',
            type: 'fill',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            paint: { 'fill-color': '#000000', 'fill-opacity': 0.001 }
        }, beforeId);

        ensureLayer({
            id: 'basins-l7-up',
            type: 'fill',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: BASIN_FILL_PAINT
        }, beforeId);

        ensureLayer({
            id: 'basins-l7-c7',
            type: 'fill',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            maxzoom: 7,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: BASIN_FILL_PAINT
        }, beforeId);

        // A3. Tier 3: 9 Regional L11 Detailed Basins (inside C7, z7+)
        for (const reg of BASIN_REGIONS) {
            const srcId = `src-basins-l11-${reg.id}`;
            const hitId = `basins-l11-hit-${reg.id}`;
            const upId = `basins-l11-up-${reg.id}`;
            pushUnique(l11HitLayerIds, hitId);
            pushUnique(l11UpLayerIds, upId);

            ensureSource(srcId, {
                type: 'vector',
                url: `pmtiles://${PMTILES_BASE}/basins_l11_${reg.id}.pmtiles`
            });

            ensureLayer({
                id: hitId,
                type: 'fill',
                source: srcId,
                'source-layer': 'basins_l11',
                minzoom: 7,
                layout: { visibility: 'none' },
                paint: { 'fill-color': '#000000', 'fill-opacity': 0.001 }
            }, beforeId);

            ensureLayer({
                id: upId,
                type: 'fill',
                source: srcId,
                'source-layer': 'basins_l11',
                minzoom: 7,
                layout: { visibility: 'none' },
                filter: NO_MATCH_BASIN_FILTER,
                paint: BASIN_FILL_PAINT
            }, beforeId);
        }

        // A4. Optional global basin outlines (drawn L11 -> L7 -> L5 underneath streams)
        for (const reg of BASIN_REGIONS) {
            const l11OutId = `basins-l11-outline-${reg.id}`;
            pushUnique(l11OutlineLayerIds, l11OutId);

            ensureLayer({
                id: l11OutId,
                type: 'line',
                source: `src-basins-l11-${reg.id}`,
                'source-layer': 'basins_l11',
                minzoom: 7,
                layout: { visibility: 'none' },
                paint: L11_OUTLINE_PAINT
            }, beforeId);
        }

        ensureLayer({
            id: 'basins-l7-outline',
            type: 'line',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            paint: L7_OUTLINE_PAINT
        }, beforeId);

        ensureLayer({
            id: 'basins-l5-outline',
            type: 'line',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            paint: BASIN_OUTLINE_PAINT
        }, beforeId);

        // A5. Current selected watershed basin thin red dashed outlines
        ensureLayer({
            id: 'basins-l5-up-outline',
            type: 'line',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: CURRENT_BASIN_OUTLINE_PAINT
        }, beforeId);

        ensureLayer({
            id: 'basins-l5-c5-outline',
            type: 'line',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            maxzoom: 5,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: CURRENT_BASIN_OUTLINE_PAINT
        }, beforeId);

        ensureLayer({
            id: 'basins-l7-up-outline',
            type: 'line',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: CURRENT_BASIN_OUTLINE_PAINT
        }, beforeId);

        ensureLayer({
            id: 'basins-l7-c7-outline',
            type: 'line',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            maxzoom: 7,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: CURRENT_BASIN_OUTLINE_PAINT
        }, beforeId);

        for (const reg of BASIN_REGIONS) {
            const upOutId = `basins-l11-up-${reg.id}-outline`;
            pushUnique(l11UpOutlineLayerIds, upOutId);

            ensureLayer({
                id: upOutId,
                type: 'line',
                source: `src-basins-l11-${reg.id}`,
                'source-layer': 'basins_l11',
                minzoom: 7,
                layout: { visibility: 'none' },
                filter: NO_MATCH_BASIN_FILTER,
                paint: CURRENT_BASIN_OUTLINE_PAINT
            }, beforeId);
        }

        // B1. Stream base layers (11 PMTiles archives)
        for (const arc of STREAM_ARCHIVES) {
            const srcId = `src-ws-${arc.id}`;
            ensureSource(srcId, {
                type: 'vector',
                url: `pmtiles://${PMTILES_BASE}/${arc.file}`
            });

            const baseId = `streams-base-${arc.id}`;
            pushUnique(baseLayerIds, baseId);
            ensureLayer({
                id: baseId,
                type: 'line',
                source: srcId,
                'source-layer': 'streams',
                minzoom: STREAM_MIN_ZOOM,
                layout: {
                    visibility: 'none',
                    'line-join': 'round',
                    'line-cap': 'round'
                },
                paint: {
                    'line-color': '#0284c7',
                    'line-width': baseLineWidth,
                    'line-opacity': 0.92
                }
            }, beforeId);
        }

        // B2. Watershed (Upstream) highlight layers
        for (const arc of STREAM_ARCHIVES) {
            const upId = `streams-up-${arc.id}`;
            pushUnique(upLayerIds, upId);
            ensureLayer({
                id: upId,
                type: 'line',
                source: `src-ws-${arc.id}`,
                'source-layer': 'streams',
                minzoom: STREAM_MIN_ZOOM,
                filter: NO_MATCH_FILTER,
                layout: {
                    visibility: 'none',
                    'line-join': 'round',
                    'line-cap': 'round'
                },
                paint: {
                    'line-color': '#f59e0b',
                    'line-width': highlightLineWidth
                }
            }, beforeId);
        }

        // B3. Downstream highlight layers
        for (const arc of STREAM_ARCHIVES) {
            const downId = `streams-down-${arc.id}`;
            pushUnique(downLayerIds, downId);
            ensureLayer({
                id: downId,
                type: 'line',
                source: `src-ws-${arc.id}`,
                'source-layer': 'streams',
                minzoom: STREAM_MIN_ZOOM,
                filter: NO_MATCH_FILTER,
                layout: {
                    visibility: 'none',
                    'line-join': 'round',
                    'line-cap': 'round'
                },
                paint: {
                    'line-color': '#ef4444',
                    'line-width': highlightLineWidth
                }
            }, beforeId);
        }

        state.initialized = true;
    }

    /*********************************************************************
     * 2. MERGED LAKES & RESERVOIRS (water_bodies.pmtiles — UNDER STREAMS)
     *********************************************************************/
    function applyWaterSelectedFilter() {
        if (!state.waterInitialized || typeof map === 'undefined' || !map) return;
        const filter = state.selectedWaterFilter || NO_MATCH_WATER_FILTER;
        if (map.getLayer(LYR_WATER_SELECTED_FILL)) map.setFilter(LYR_WATER_SELECTED_FILL, filter);
        if (map.getLayer(LYR_WATER_SELECTED_OUTLINE)) map.setFilter(LYR_WATER_SELECTED_OUTLINE, filter);

        const lakeSrc = map.getSource(SRC_WATER_SELECTED_LAKE);
        if (lakeSrc) {
            lakeSrc.setData({
                type: 'FeatureCollection',
                features: state.selectedLakeGeom
                    ? [{ type: 'Feature', geometry: state.selectedLakeGeom, properties: {} }]
                    : []
            });
        }
    }

    function ensureWaterBodiesLayers() {
        if (state.waterInitialized || typeof map === 'undefined' || !map) return Promise.resolve();
        if (waterInitPromise) return waterInitPromise;

        waterInitPromise = (async () => {
            ensureSharedPMTilesProtocol();

            const { minZoom, maxZoom } = await registerPMTilesHeader(
                WATER_HTTP_URL,
                WATER_FALLBACK_MINZOOM,
                WATER_FALLBACK_MAXZOOM,
                'WaterBodies'
            );

            if (!map.getSource(SRC_WATER)) {
                map.addSource(SRC_WATER, {
                    type: 'vector',
                    url: WATER_PMTILES_URL,
                    minzoom: minZoom,
                    maxzoom: maxZoom
                });
            }

            if (!map.getSource(SRC_WATER_SELECTED_LAKE)) {
                map.addSource(SRC_WATER_SELECTED_LAKE, {
                    type: 'geojson',
                    data: { type: 'FeatureCollection', features: [] }
                });
            }

            // Insert above basin fills/outlines and beneath stream lines & dam/waterfall markers
            const beforeId = getWaterAnchorId();

            if (!map.getLayer(LYR_WATER_FILL)) {
                map.addLayer({
                    id: LYR_WATER_FILL,
                    type: 'fill',
                    source: SRC_WATER,
                    'source-layer': WATER_SOURCE_LAYER,
                    layout: { visibility: 'none' },
                    paint: {
                        'fill-color': ['match', WATER_TYPE_EXPR, 1, '#0284c7', '#38bdf8'],
                        'fill-opacity': [
                            'interpolate', ['linear'], ['zoom'],
                            2,  ['match', WATER_TYPE_EXPR, 1, 0.54, 0.42],
                            6,  ['match', WATER_TYPE_EXPR, 1, 0.44, 0.34],
                            11, ['match', WATER_TYPE_EXPR, 1, 0.36, 0.28]
                        ]
                    }
                }, beforeId);
            }

            if (!map.getLayer(LYR_WATER_OUTLINE)) {
                map.addLayer({
                    id: LYR_WATER_OUTLINE,
                    type: 'line',
                    source: SRC_WATER,
                    'source-layer': WATER_SOURCE_LAYER,
                    layout: { visibility: 'none' },
                    paint: {
                        'line-color': ['match', WATER_TYPE_EXPR, 1, '#0369a1', '#0ea5e9'],
                        'line-width': [
                            'interpolate', ['linear'], ['zoom'],
                            2, 0.45,
                            7, 0.85,
                            12, 1.25
                        ],
                        'line-opacity': ['match', WATER_TYPE_EXPR, 1, 0.72, 0.58]
                    }
                }, beforeId);
            }

            if (!map.getLayer(LYR_WATER_SELECTED_FILL)) {
                map.addLayer({
                    id: LYR_WATER_SELECTED_FILL,
                    type: 'fill',
                    source: SRC_WATER,
                    'source-layer': WATER_SOURCE_LAYER,
                    filter: NO_MATCH_WATER_FILTER,
                    layout: { visibility: 'none' },
                    paint: {
                        'fill-color': '#38bdf8',
                        'fill-opacity': 0.58
                    }
                }, beforeId);
            }

            if (!map.getLayer(LYR_WATER_SELECTED_OUTLINE)) {
                map.addLayer({
                    id: LYR_WATER_SELECTED_OUTLINE,
                    type: 'line',
                    source: SRC_WATER,
                    'source-layer': WATER_SOURCE_LAYER,
                    filter: NO_MATCH_WATER_FILTER,
                    layout: { visibility: 'none' },
                    paint: {
                        'line-color': '#f59e0b',
                        'line-width': [
                            'interpolate', ['linear'], ['zoom'],
                            2, 1.4,
                            6, 2.2,
                            11, 3.0
                        ],
                        'line-opacity': 0.96
                    }
                }, beforeId);
            }

            // Fallback highlight for unnamed natural lakes (no GDW_ID or name/area filter key)
            if (!map.getLayer(LYR_WATER_LAKE_SEL_FILL)) {
                map.addLayer({
                    id: LYR_WATER_LAKE_SEL_FILL,
                    type: 'fill',
                    source: SRC_WATER_SELECTED_LAKE,
                    layout: { visibility: 'none' },
                    paint: {
                        'fill-color': '#38bdf8',
                        'fill-opacity': 0.55
                    }
                }, beforeId);
            }

            if (!map.getLayer(LYR_WATER_LAKE_SEL_OUTLINE)) {
                map.addLayer({
                    id: LYR_WATER_LAKE_SEL_OUTLINE,
                    type: 'line',
                    source: SRC_WATER_SELECTED_LAKE,
                    layout: { visibility: 'none' },
                    paint: {
                        'line-color': '#f59e0b',
                        'line-width': [
                            'interpolate', ['linear'], ['zoom'],
                            2, 1.4,
                            6, 2.2,
                            11, 3.0
                        ],
                        'line-opacity': 0.96
                    }
                }, beforeId);
            }

            if (!map.getLayer(LYR_WATER_LABELS)) {
                const beforeWaterLabels = getFirstExistingLayerId([LYR_WF_LABELS, LYR_DAM_LABELS]);
                map.addLayer({
                    id: LYR_WATER_LABELS,
                    type: 'symbol',
                    source: SRC_WATER,
                    'source-layer': WATER_LABELS_SOURCE_LAYER,
                    minzoom: 2,
                    layout: {
                        visibility: 'none',
                        'text-field': ['get', 'n'],
                        'text-font': ['Noto Sans Bold'],
                        'text-size': [
                            'interpolate', ['linear'], ['zoom'],
                            2, 10.5,
                            6, 12.0,
                            10, 13.5
                        ],
                        'text-optional': true,
                        'text-padding': 3,
                        'symbol-sort-key': ['-', 0, ['to-number', ['coalesce', ['get', 'a'], 0], 0]]
                    },
                    paint: {
                        'text-color': '#0369a1',
                        'text-halo-color': 'rgba(255, 255, 255, 0.92)',
                        'text-halo-width': 1.6
                    }
                }, beforeWaterLabels);
            }

            state.waterInitialized = true;
            applyWaterSelectedFilter();
            syncLayerVisibilities();
        })().catch((err) => {
            waterInitPromise = null;
            console.warn('Could not initialize water_bodies layers:', err);
        });

        return waterInitPromise;
    }

    function setSelectedReservoirGdwId(rawGdwId) {
        const gdwId = (rawGdwId !== null && rawGdwId !== undefined && Number(rawGdwId) > 0)
            ? Number(rawGdwId)
            : null;
        state.selectedReservoirGdwId = gdwId;
        state.selectedLakeGeom = null;
        state.selectedWaterFilter = gdwId !== null
            ? ['==', WATER_GDW_ID_EXPR, gdwId]
            : null;

        if (gdwId !== null && !state.waterInitialized && state.initialized) {
            ensureWaterBodiesLayers();
            return;
        }
        applyWaterSelectedFilter();
        syncLayerVisibilities();
    }

    function setSelectedLakeHighlight(waterHit) {
        state.selectedReservoirGdwId = null;
        if (!waterHit) {
            state.selectedWaterFilter = null;
            state.selectedLakeGeom = null;
            applyWaterSelectedFilter();
            syncLayerVisibilities();
            return;
        }

        const { typeCode, name, areaSkm, feat } = waterHit;
        if (name) {
            // Named lakes / unmatched Lake_type=2 reservoirs match seamlessly across tile borders
            const clauses = [
                ['==', WATER_TYPE_EXPR, typeCode],
                ['==', ['get', 'n'], name]
            ];
            if (areaSkm !== null && Number.isFinite(areaSkm)) {
                clauses.push(['==', ['get', 'a'], areaSkm]);
            }
            state.selectedWaterFilter = ['all', ...clauses];
            state.selectedLakeGeom = null;
        } else {
            // Unnamed lakes highlight their rendered geometry directly
            state.selectedWaterFilter = null;
            state.selectedLakeGeom = feat && feat.geometry ? feat.geometry : null;
        }

        applyWaterSelectedFilter();
        syncLayerVisibilities();
    }

    /*********************************************************************
     * 3. WATERFALLS LAZY LOADER, GEOJSON & 3-TIER LAYERS
     *********************************************************************/
    function ensureWaterfallsDataScript() {
        return loadScriptOnce(
            WATERFALLS_DATA_URL,
            'WATERFALLS_DATA',
            'Global Waterfalls',
            () => wfDataLoadPromise,
            (p) => { wfDataLoadPromise = p; }
        );
    }

    function computeFallbackWaterfallTier(up, dis, sitelinks, heightM) {
        const h = heightM !== null ? heightM : 0;
        if (dis >= 500 || up >= 50000 || sitelinks >= 15 || h >= 250) return 1;
        if (dis >= 100 || up >= 10000 || sitelinks >= 8 || h >= 100) return 2;
        return 3;
    }

    function parseWsArray(rawWs, wsFields) {
        if (!Array.isArray(rawWs) || rawWs.length < 2) return null;
        const minW = Number(rawWs[0]) || 0;
        const maxW = Number(rawWs[1]) || 0;
        const up = rawWs.length >= 3 ? (Number(rawWs[2]) || 0) : 0;
        const wsHasDis = wsFields.includes('dis');
        const dis = (wsHasDis || (!wsFields.length && rawWs.length === 4))
            ? (Number(rawWs[3]) || 0)
            : 0;
        return (minW > 0 && maxW > 0) ? [minW, maxW, up, dis] : null;
    }

    function buildWaterfallsGeoJSON(payload) {
        const fields = Array.isArray(payload.fields)
            ? payload.fields
            : ['lon', 'lat', 'name', 'country', 'height_m', 'sitelinks', 'wiki_slug', 'type', 'ws', 'tier'];
        const wsFields = Array.isArray(payload.wsFields) ? payload.wsFields : [];
        const idx = Object.fromEntries(fields.map((f, i) => [f, i]));
        const entries = payload.waterfalls || {};
        const features = [];

        waterfallByQid.clear();
        wfTierCounts[1] = 0;
        wfTierCounts[2] = 0;
        wfTierCounts[3] = 0;

        for (const [qid, row] of Object.entries(entries)) {
            if (!Array.isArray(row) || row.length < 7) continue;
            const lon = Number(row[idx.lon ?? 0]);
            const lat = Number(row[idx.lat ?? 1]);
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;

            const name = String(row[idx.name ?? 2] || '');
            const country = String(row[idx.country ?? 3] || '');
            const rawHeight = row[idx.height_m ?? 4];
            const heightM = (rawHeight !== null && rawHeight !== undefined && Number.isFinite(Number(rawHeight)))
                ? Number(rawHeight)
                : null;
            const sitelinks = Number(row[idx.sitelinks ?? 5]) || 0;
            const wikiSlug = String(row[idx.wiki_slug ?? 6] || '');
            const wfType = idx.type != null ? String(row[idx.type] || '') : '';
            const ws = parseWsArray(idx.ws != null ? row[idx.ws] : null, wsFields);

            const rawTier = idx.tier != null ? Number(row[idx.tier]) : NaN;
            const tier = (rawTier === 1 || rawTier === 2 || rawTier === 3)
                ? rawTier
                : computeFallbackWaterfallTier(ws ? ws[2] : 0, ws ? ws[3] : 0, sitelinks, heightM);

            wfTierCounts[tier]++;

            const rec = {
                qid, lon, lat, name, country,
                height_m: heightM, sitelinks, wiki_slug: wikiSlug,
                type: wfType, ws, tier
            };
            waterfallByQid.set(qid, rec);

            const disScore = ws ? Math.min(50, ws[3] / 100) : 0;
            const heightScore = heightM ? Math.min(25, heightM / 20) : 0;
            const rankScore = (4 - tier) * 10000 + sitelinks * 10 + disScore + heightScore;

            features.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [lon, lat] },
                properties: {
                    qid, name, tier, rankScore,
                    hasWs: ws ? 1 : 0
                }
            });
        }

        return { type: 'FeatureCollection', features };
    }

    function ensureWaterfallLayers(payload) {
        if (state.wfInitialized || typeof map === 'undefined' || !map) return;

        const geojson = buildWaterfallsGeoJSON(payload);

        if (!map.getSource(SRC_WF)) {
            map.addSource(SRC_WF, { type: 'geojson', data: geojson });
        }
        if (!map.getSource(SRC_WF_SELECTED)) {
            map.addSource(SRC_WF_SELECTED, {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: [] }
            });
        }

        if (!map.getLayer(LYR_WF_SELECTED)) {
            const beforeHalo = getFirstExistingLayerId([LYR_DAM_T4, LYR_WF, LYR_DAM, LYR_DAM_T4_LABELS, LYR_WF_LABELS, LYR_DAM_LABELS]);
            map.addLayer({
                id: LYR_WF_SELECTED,
                type: 'circle',
                source: SRC_WF_SELECTED,
                layout: { visibility: 'none' },
                paint: {
                    'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 13, 8, 16, 14, 19],
                    'circle-color': 'rgba(6, 182, 212, 0.28)',
                    'circle-stroke-color': '#06b6d4',
                    'circle-stroke-width': 2.5
                }
            }, beforeHalo);
        }

        if (!map.getLayer(LYR_WF)) {
            const beforeMarker = getFirstExistingLayerId([LYR_DAM_T4_LABELS, LYR_WF_LABELS, LYR_DAM_LABELS]);
            map.addLayer({
                id: LYR_WF,
                type: 'circle',
                source: SRC_WF,
                layout: {
                    visibility: 'none',
                    'circle-sort-key': ['get', 'rankScore']
                },
                paint: {
                    'circle-radius': [
                        'interpolate', ['linear'], ['zoom'],
                        2,  ['match', ['get', 'tier'], 1, 6.2, 2, 4.2, 3.0],
                        6,  ['match', ['get', 'tier'], 1, 8.0, 2, 5.5, 4.0],
                        11, ['match', ['get', 'tier'], 1, 10.0, 2, 7.2, 5.6]
                    ],
                    'circle-color': [
                        'case',
                        ['==', ['get', 'hasWs'], 0], '#64748b',
                        ['match', ['get', 'tier'], 1, '#06b6d4', 2, '#0891b2', '#22d3ee']
                    ],
                    'circle-stroke-color': '#ffffff',
                    'circle-stroke-width': [
                        'interpolate', ['linear'], ['zoom'],
                        2, ['match', ['get', 'tier'], 1, 1.5, 0.9],
                        8, ['match', ['get', 'tier'], 1, 2.2, 1.4]
                    ],
                    'circle-opacity': 0.95
                }
            }, beforeMarker);
        }

        if (!map.getLayer(LYR_WF_LABELS)) {
            map.addLayer({
                id: LYR_WF_LABELS,
                type: 'symbol',
                source: SRC_WF,
                minzoom: 2,
                layout: {
                    visibility: 'none',
                    'text-field': ['get', 'name'],
                    'text-font': ['Noto Sans Bold'],
                    'text-size': [
                        'interpolate', ['linear'], ['zoom'],
                        2,  ['match', ['get', 'tier'], 1, 11.5, 2, 10.0, 9.5],
                        6,  ['match', ['get', 'tier'], 1, 13.0, 2, 11.5, 10.5],
                        11, ['match', ['get', 'tier'], 1, 14.5, 2, 12.5, 11.5]
                    ],
                    'text-offset': [0, 1.05],
                    'text-anchor': 'top',
                    'text-optional': true,
                    'text-padding': 4,
                    'symbol-sort-key': ['-', 0, ['get', 'rankScore']]
                },
                paint: {
                    'text-color': '#0f172a',
                    'text-halo-color': 'rgba(255, 255, 255, 0.92)',
                    'text-halo-width': 1.6
                }
            });
        }

        state.wfInitialized = true;
        applyWaterfallZoomFilter(true);
    }

    function setSelectedWaterfallMarker(wf) {
        state.selectedWaterfallQid = wf ? wf.qid : null;
        if (!state.wfInitialized || typeof map === 'undefined' || !map) return;
        const src = map.getSource(SRC_WF_SELECTED);
        if (!src) return;
        src.setData({
            type: 'FeatureCollection',
            features: wf
                ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [wf.lon, wf.lat] }, properties: { qid: wf.qid } }]
                : []
        });
    }

    /*********************************************************************
     * 4. HYBRID DAMS (T1-T3 dams_data.js + T4 dams_t4.pmtiles z8+)
     *********************************************************************/
    function ensureDamsDataScript() {
        return loadScriptOnce(
            DAMS_DATA_URL,
            'DAMS_DATA',
            'Global Major Dams',
            () => damDataLoadPromise,
            (p) => { damDataLoadPromise = p; }
        );
    }

    function createDamIconImage(fillColor, barColor, strokeColor) {
        const size = 32;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const pad = 4;
        const s = size - pad * 2;

        ctx.fillStyle = fillColor;
        ctx.fillRect(pad, pad, s, s);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 3;
        ctx.strokeRect(pad, pad, s, s);

        ctx.fillStyle = barColor;
        ctx.fillRect(pad + 4, size / 2 - 2.2, s - 8, 4.4);

        const img = ctx.getImageData(0, 0, size, size);
        return { width: img.width, height: img.height, data: img.data };
    }

    function ensureDamIcons() {
        if (typeof map === 'undefined' || !map) return;
        const specs = [
            ['dam-icon-t1',   '#1e293b', '#fbbf24', '#ffffff'],
            ['dam-icon-t2',   '#334155', '#f59e0b', '#ffffff'],
            ['dam-icon-t3',   '#475569', '#fcd34d', '#ffffff'],
            ['dam-icon-t4',   '#64748b', '#fde68a', '#ffffff'],
            ['dam-icon-none', '#64748b', '#cbd5e1', '#ffffff']
        ];
        for (const [id, fill, bar, stroke] of specs) {
            if (!map.hasImage(id)) {
                map.addImage(id, createDamIconImage(fill, bar, stroke), { pixelRatio: 2 });
            }
        }
    }

    function ensureDamSelectedLayer() {
        if (typeof map === 'undefined' || !map) return;
        if (!map.getSource(SRC_DAM_SELECTED)) {
            map.addSource(SRC_DAM_SELECTED, {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: [] }
            });
        }
        if (!map.getLayer(LYR_DAM_SELECTED)) {
            const beforeHalo = getFirstExistingLayerId([LYR_DAM_T4, LYR_WF, LYR_DAM, LYR_DAM_T4_LABELS, LYR_WF_LABELS, LYR_DAM_LABELS]);
            map.addLayer({
                id: LYR_DAM_SELECTED,
                type: 'circle',
                source: SRC_DAM_SELECTED,
                layout: { visibility: 'none' },
                paint: {
                    'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 13, 8, 16, 14, 19],
                    'circle-color': 'rgba(245, 158, 11, 0.34)',
                    'circle-stroke-color': '#d97706',
                    'circle-stroke-width': 2.5
                }
            }, beforeHalo);
        }
    }

    function computeFallbackDamTier(dis, capacityMw, heightM, sitelinks) {
        const mw = capacityMw !== null ? capacityMw : 0;
        const h = heightM !== null ? heightM : 0;
        if (mw >= 2000 || dis >= 2000 || h >= 180 || sitelinks >= 20) return 1;
        if (mw >= 500 || dis >= 500 || h >= 100 || sitelinks >= 12) return 2;
        return 3;
    }

    function formatDamStorage(capMcm) {
        const v = Number(capMcm);
        if (!Number.isFinite(v) || v <= 0) return '';
        if (v >= 1000) {
            const km3 = v / 1000;
            const txt = km3 >= 100 ? Math.round(km3).toLocaleString() : km3.toFixed(1).replace(/\.0$/, '');
            return `${txt} km&sup3;`;
        }
        return `${Math.round(v).toLocaleString()} MCM`;
    }

    function buildDamsGeoJSON(payload) {
        const fields = Array.isArray(payload.fields)
            ? payload.fields
            : ['lon', 'lat', 'name', 'country', 'height_m', 'capacity_mw', 'cap_mcm', 'area_skm', 'year', 'sitelinks', 'wiki_slug', 'gdw_id', 'ws', 'tier'];
        const wsFields = Array.isArray(payload.wsFields) ? payload.wsFields : [];
        const idx = Object.fromEntries(fields.map((f, i) => [f, i]));
        const entries = payload.dams || {};
        const features = [];

        const numOrNull = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) ? Number(v) : null;

        damByQid.clear();
        damByGdwId.clear();
        damTierCounts[1] = 0;
        damTierCounts[2] = 0;
        damTierCounts[3] = 0;

        for (const [qid, row] of Object.entries(entries)) {
            if (!Array.isArray(row) || row.length < 8) continue;
            const lon = Number(row[idx.lon ?? 0]);
            const lat = Number(row[idx.lat ?? 1]);
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;

            const name = String(row[idx.name ?? 2] || '');
            const country = String(row[idx.country ?? 3] || '');
            const heightM = numOrNull(idx.height_m != null ? row[idx.height_m] : null);
            const capacityMw = numOrNull(idx.capacity_mw != null ? row[idx.capacity_mw] : null);
            const capMcm = numOrNull(idx.cap_mcm != null ? row[idx.cap_mcm] : null);
            const areaSkm = numOrNull(idx.area_skm != null ? row[idx.area_skm] : null);
            const year = numOrNull(idx.year != null ? row[idx.year] : null);
            const sitelinks = Number(idx.sitelinks != null ? row[idx.sitelinks] : 0) || 0;
            const wikiSlug = String(idx.wiki_slug != null ? row[idx.wiki_slug] : '');
            const gdwId = numOrNull(idx.gdw_id != null ? row[idx.gdw_id] : null);
            const ws = parseWsArray(idx.ws != null ? row[idx.ws] : null, wsFields);

            const rawTier = idx.tier != null ? Number(row[idx.tier]) : NaN;
            const tier = (rawTier === 1 || rawTier === 2 || rawTier === 3)
                ? rawTier
                : computeFallbackDamTier(ws ? ws[3] : 0, capacityMw, heightM, sitelinks);

            damTierCounts[tier]++;

            const rec = {
                qid, lon, lat, name, country,
                height_m: heightM, capacity_mw: capacityMw,
                cap_mcm: capMcm, area_skm: areaSkm, year,
                sitelinks, wiki_slug: wikiSlug, gdw_id: gdwId,
                ws, tier
            };
            damByQid.set(qid, rec);
            if (gdwId !== null && gdwId > 0) {
                damByGdwId.set(gdwId, rec);
            }

            const capScore = capMcm ? Math.min(80, capMcm / 500) : 0;
            const mwScore = capacityMw ? Math.min(80, capacityMw / 250) : 0;
            const disScore = ws ? Math.min(50, ws[3] / 250) : 0;
            const rankScore = (4 - tier) * 10000 + sitelinks * 10 + Math.max(mwScore, capScore) + disScore;

            features.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [lon, lat] },
                properties: {
                    qid, name, tier, rankScore,
                    hasWs: ws ? 1 : 0
                }
            });
        }

        return { type: 'FeatureCollection', features };
    }

    function ensureDamLayers(payload) {
        if (state.damInitialized || typeof map === 'undefined' || !map) return;

        ensureDamIcons();
        ensureDamSelectedLayer();
        const geojson = buildDamsGeoJSON(payload);

        if (!map.getSource(SRC_DAM)) {
            map.addSource(SRC_DAM, { type: 'geojson', data: geojson });
        }

        if (!map.getLayer(LYR_DAM)) {
            const beforeMarker = getFirstExistingLayerId([LYR_DAM_T4_LABELS, LYR_WF_LABELS, LYR_DAM_LABELS]);
            map.addLayer({
                id: LYR_DAM,
                type: 'symbol',
                source: SRC_DAM,
                layout: {
                    visibility: 'none',
                    'icon-image': [
                        'case',
                        ['==', ['get', 'hasWs'], 0], 'dam-icon-none',
                        ['match', ['get', 'tier'], 1, 'dam-icon-t1', 2, 'dam-icon-t2', 'dam-icon-t3']
                    ],
                    'icon-size': [
                        'interpolate', ['linear'], ['zoom'],
                        2,  ['match', ['get', 'tier'], 1, 0.78, 2, 0.56, 0.44],
                        6,  ['match', ['get', 'tier'], 1, 0.96, 2, 0.72, 0.56],
                        11, ['match', ['get', 'tier'], 1, 1.16, 2, 0.90, 0.72]
                    ],
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true,
                    'symbol-sort-key': ['-', 0, ['get', 'rankScore']]
                }
            }, beforeMarker);
        }

        if (!map.getLayer(LYR_DAM_LABELS)) {
            map.addLayer({
                id: LYR_DAM_LABELS,
                type: 'symbol',
                source: SRC_DAM,
                minzoom: 2,
                layout: {
                    visibility: 'none',
                    'text-field': ['get', 'name'],
                    'text-font': ['Noto Sans Bold'],
                    'text-size': [
                        'interpolate', ['linear'], ['zoom'],
                        2,  ['match', ['get', 'tier'], 1, 11.5, 2, 10.0, 9.5],
                        6,  ['match', ['get', 'tier'], 1, 13.0, 2, 11.5, 10.5],
                        11, ['match', ['get', 'tier'], 1, 14.5, 2, 12.5, 11.5]
                    ],
                    'text-offset': [0, 1.05],
                    'text-anchor': 'top',
                    'text-optional': true,
                    'text-padding': 4,
                    'symbol-sort-key': ['-', 0, ['get', 'rankScore']]
                },
                paint: {
                    'text-color': '#1e293b',
                    'text-halo-color': 'rgba(255, 255, 255, 0.92)',
                    'text-halo-width': 1.6
                }
            });
        }

        state.damInitialized = true;
        applyDamZoomFilter(true);
    }

    function ensureDamT4Layers() {
        if (state.damT4Initialized || typeof map === 'undefined' || !map) return Promise.resolve();
        if (damT4InitPromise) return damT4InitPromise;

        damT4InitPromise = (async () => {
            ensureSharedPMTilesProtocol();
            ensureDamIcons();
            ensureDamSelectedLayer();

            const { minZoom, maxZoom } = await registerPMTilesHeader(
                DAMS_T4_HTTP_URL,
                DAMS_T4_FALLBACK_MINZOOM,
                DAMS_T4_FALLBACK_MAXZOOM,
                'DamsT4'
            );
            state.damT4MinZoom = minZoom;

            if (!map.getSource(SRC_DAM_T4)) {
                map.addSource(SRC_DAM_T4, {
                    type: 'vector',
                    url: DAMS_T4_PMTILES_URL,
                    minzoom: minZoom,
                    maxzoom: maxZoom
                });
            }

            // Invisible tile-keeper layer so z8+ T4 dam data stays cached for reservoir clicks
            // even when the Dams checkbox is OFF.
            if (!map.getLayer(LYR_DAM_T4_HIT)) {
                map.addLayer({
                    id: LYR_DAM_T4_HIT,
                    type: 'circle',
                    source: SRC_DAM_T4,
                    'source-layer': DAMS_T4_SOURCE_LAYER,
                    minzoom: minZoom,
                    layout: { visibility: 'none' },
                    paint: {
                        'circle-radius': 1,
                        'circle-color': '#000000',
                        'circle-opacity': 0.001
                    }
                });
            }

            // Insert T4 icons beneath T1-T3 major dams & waterfalls
            const beforeT4 = getFirstExistingLayerId([LYR_WF, LYR_DAM, LYR_DAM_T4_LABELS, LYR_WF_LABELS, LYR_DAM_LABELS]);
            if (!map.getLayer(LYR_DAM_T4)) {
                map.addLayer({
                    id: LYR_DAM_T4,
                    type: 'symbol',
                    source: SRC_DAM_T4,
                    'source-layer': DAMS_T4_SOURCE_LAYER,
                    minzoom: minZoom,
                    layout: {
                        visibility: 'none',
                        'icon-image': [
                            'case',
                            ['>', ['to-number', ['coalesce', ['get', 'min_w'], 0], 0], 0], 'dam-icon-t4',
                            'dam-icon-none'
                        ],
                        'icon-size': [
                            'interpolate', ['linear'], ['zoom'],
                            8,  0.34,
                            10, 0.48,
                            12, 0.62
                        ],
                        'icon-allow-overlap': true,
                        'icon-ignore-placement': true
                    }
                }, beforeT4);
            }

            // Named T4 labels appear at z10+ when both Dams and Labels are ON
            const beforeT4Labels = getFirstExistingLayerId([LYR_WF_LABELS, LYR_DAM_LABELS]);
            if (!map.getLayer(LYR_DAM_T4_LABELS)) {
                map.addLayer({
                    id: LYR_DAM_T4_LABELS,
                    type: 'symbol',
                    source: SRC_DAM_T4,
                    'source-layer': DAMS_T4_SOURCE_LAYER,
                    minzoom: 9,
                    filter: ['any', ['has', 'n'], ['has', 'r']],
                    layout: {
                        visibility: 'none',
                        'text-field': ['coalesce', ['get', 'n'], ['get', 'r']],
                        'text-font': ['Noto Sans Bold'],
                        'text-size': [
                            'interpolate', ['linear'], ['zoom'],
                            9,  9.5,
                            11, 10.5,
                            13, 11.5
                        ],
                        'text-offset': [0, 0.95],
                        'text-anchor': 'top',
                        'text-optional': true,
                        'text-padding': 3
                    },
                    paint: {
                        'text-color': '#334155',
                        'text-halo-color': 'rgba(255, 255, 255, 0.90)',
                        'text-halo-width': 1.4
                    }
                }, beforeT4Labels);
            }

            state.damT4Initialized = true;
            applyDamZoomFilter(true);
            syncLayerVisibilities();
        })().catch((err) => {
            damT4InitPromise = null;
            console.warn('Could not initialize dams_t4 PMTiles layers:', err);
        });

        return damT4InitPromise;
    }

    function parseT4DamFeature(feat) {
        if (!feat || !feat.geometry || feat.geometry.type !== 'Point') return null;
        const coords = feat.geometry.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) return null;
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;

        const p = feat.properties || {};
        const gdwId = cleanGdwNumProp(p.gdw_id, 1);
        if (gdwId === null) return null;
        const idInt = Math.round(gdwId);

        const label = cleanGdwStrProp(p.n);
        const river = cleanGdwStrProp(p.r);
        const name = label || (river ? `Unnamed Dam (${river})` : `Unnamed Dam (GDW ${idInt})`);

        const minW = cleanGdwNumProp(p.min_w, 1) || 0;
        const maxW = cleanGdwNumProp(p.max_w, 1) || 0;
        const up = cleanGdwNumProp(p.up, 0) || 0;
        const dis = cleanGdwNumProp(p.dis, 0) || 0;

        return {
            qid: `GDW_${idInt}`,
            gdw_id: idInt,
            lon,
            lat,
            name,
            country: '',
            height_m: cleanGdwNumProp(p.h, 1, 450),
            capacity_mw: null,
            cap_mcm: cleanGdwNumProp(p.m, 0),
            area_skm: cleanGdwNumProp(p.a, 0),
            year: cleanGdwNumProp(p.y, 1000, 2035),
            sitelinks: 0,
            wiki_slug: '',
            ws: (minW > 0 && maxW > 0) ? [Math.round(minW), Math.round(maxW), Math.round(up), dis] : null,
            tier: 4
        };
    }

    function setSelectedDamMarker(dam) {
        if (dam && dam.tier === 4) {
            state.selectedDamQid = null;
            state.selectedT4GdwId = dam.gdw_id;
        } else {
            state.selectedDamQid = dam ? dam.qid : null;
            state.selectedT4GdwId = null;
        }

        const src = (typeof map !== 'undefined' && map) ? map.getSource(SRC_DAM_SELECTED) : null;
        if (!src) return;
        src.setData({
            type: 'FeatureCollection',
            features: dam
                ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [dam.lon, dam.lat] }, properties: { qid: dam.qid } }]
                : []
        });
    }

    /*********************************************************************
     * 5. UI TOGGLE HELPERS, LAYER ORDER & VISIBILITY SYNC
     *********************************************************************/
    function syncPairedLabelUI(toggleId, labelId, wrapId) {
        const chk = document.getElementById(toggleId);
        const lblChk = document.getElementById(labelId);
        const lblWrap = document.getElementById(wrapId);
        const on = !!(chk && chk.checked);
        if (lblChk) lblChk.disabled = !on;
        if (lblWrap) {
            lblWrap.classList.toggle('opacity-50', !on);
            lblWrap.classList.toggle('cursor-not-allowed', !on);
            lblWrap.classList.toggle('cursor-pointer', on);
            lblWrap.classList.toggle('text-slate-700', on);
            lblWrap.classList.toggle('text-slate-500', !on);
        }
    }

    function syncWaterfallControlsUI() {
        syncPairedLabelUI('ws-toggle-waterfalls', 'ws-wf-labels', 'ws-wf-labels-wrap');
    }

    function syncDamControlsUI() {
        syncPairedLabelUI('ws-toggle-dams', 'ws-dam-labels', 'ws-dam-labels-wrap');
    }

    function syncLakeControlsUI() {
        syncPairedLabelUI('ws-toggle-reservoirs', 'ws-lake-labels', 'ws-lake-labels-wrap');
    }

    function clearHoverCursorIfNeeded() {
        if (!state.wfVisible && !state.damVisible && !state.waterVisible && state.markerHovering && typeof map !== 'undefined' && map) {
            state.markerHovering = false;
            map.getCanvas().style.cursor = '';
        }
    }

    async function setWaterfallsEnabled(enabled) {
        state.wfVisible = !!enabled;
        syncWaterfallControlsUI();

        if (!state.wfVisible) {
            clearHoverCursorIfNeeded();
            syncLayerVisibilities();
            return;
        }

        try {
            const payload = await ensureWaterfallsDataScript();
            const chk = document.getElementById('ws-toggle-waterfalls');
            if (chk && !chk.checked) {
                state.wfVisible = false;
                syncWaterfallControlsUI();
                return;
            }
            ensureWaterfallLayers(payload);
            applyWaterfallZoomFilter(true);
            syncLayerVisibilities();
        } catch (err) {
            state.wfVisible = false;
            const chk = document.getElementById('ws-toggle-waterfalls');
            if (chk) chk.checked = false;
            syncWaterfallControlsUI();
            if (typeof showStatus === 'function') showStatus(err.message, true);
            console.error(err);
        }
    }

    async function setDamsEnabled(enabled) {
        state.damVisible = !!enabled;
        syncDamControlsUI();

        if (!state.damVisible) {
            clearHoverCursorIfNeeded();
            syncLayerVisibilities();
            return;
        }

        try {
            const payload = await ensureDamsDataScript();
            const chk = document.getElementById('ws-toggle-dams');
            if (chk && !chk.checked) {
                state.damVisible = false;
                syncDamControlsUI();
                return;
            }
            ensureDamLayers(payload);
            applyDamZoomFilter(true);
            syncLayerVisibilities();
            if (state.initialized) {
                await ensureDamT4Layers();
            }
        } catch (err) {
            state.damVisible = false;
            const chk = document.getElementById('ws-toggle-dams');
            if (chk) chk.checked = false;
            syncDamControlsUI();
            if (typeof showStatus === 'function') showStatus(err.message, true);
            console.error(err);
        }
    }

    async function setWaterBodiesEnabled(enabled) {
        state.waterVisible = !!enabled;
        syncLakeControlsUI();

        if (!state.waterVisible) {
            clearHoverCursorIfNeeded();
            syncLayerVisibilities();
            return;
        }

        if (state.initialized) {
            await ensureWaterBodiesLayers();
            ensureDamT4Layers();
            syncLayerVisibilities();
        }

        // Preload dams_data.js quietly so clicking any T1-T3 reservoir highlights its dam & traces streams
        if (!state.damInitialized) {
            try {
                const payload = await ensureDamsDataScript();
                if (!state.damInitialized) ensureDamLayers(payload);
                syncLayerVisibilities();
            } catch (err) {
                console.warn('Could not preload dams_data.js for water body linking:', err);
            }
        }
    }

    function syncWatershedLayerOrder() {
        if (typeof map === 'undefined' || !map) return;

        const styleLayers = map.getStyle()?.layers;
        if (!styleLayers || !styleLayers.length) return;

        const overlayAnchor = getWatershedAnchorId();
        const orderedBottomToTop = [
            // 1. Basins (fills & outlines)
            'basins-l5-hit', 'basins-l5-up', 'basins-l5-c5',
            'basins-l7-hit', 'basins-l7-up', 'basins-l7-c7',
            ...l11HitLayerIds, ...l11UpLayerIds,
            ...l11OutlineLayerIds, ...l7OutlineLayerIds, ...l5OutlineLayerIds,
            'basins-l5-up-outline', 'basins-l5-c5-outline',
            'basins-l7-up-outline', 'basins-l7-c7-outline',
            ...l11UpOutlineLayerIds,
            // 2. Lakes & Reservoirs (below streams)
            LYR_WATER_FILL,
            LYR_WATER_OUTLINE,
            LYR_WATER_SELECTED_FILL,
            LYR_WATER_SELECTED_OUTLINE,
            LYR_WATER_LAKE_SEL_FILL,
            LYR_WATER_LAKE_SEL_OUTLINE,
            // 3. Stream network (base -> upstream -> downstream)
            ...baseLayerIds,
            ...upLayerIds,
            ...downLayerIds,
            // 4. Markers & labels (above streams, below reference overlays)
            LYR_DAM_T4,
            LYR_WF_SELECTED,
            LYR_DAM_SELECTED,
            LYR_WF,
            LYR_DAM,
            LYR_WATER_LABELS,
            LYR_DAM_T4_LABELS,
            LYR_WF_LABELS,
            LYR_DAM_LABELS
        ];

        const idxById = new Map(styleLayers.map((l, i) => [l.id, i]));
        const present = orderedBottomToTop.filter((id) => idxById.has(id));
        if (!present.length) return;

        let anchorIdx = overlayAnchor ? idxById.get(overlayAnchor) : styleLayers.length;
        if (anchorIdx === undefined) anchorIdx = styleLayers.length;

        let prevIdx = -1;
        let needsReorder = false;
        for (const id of present) {
            const idx = idxById.get(id);
            if (idx <= prevIdx || idx >= anchorIdx) {
                needsReorder = true;
                break;
            }
            prevIdx = idx;
        }

        // Pull streams back above any shaded relief / DEM / hillshade layer added after them
        if (!needsReorder) {
            const firstStreamId = present.find((id) => baseLayerIds.includes(id));
            const firstStreamIdx = firstStreamId ? idxById.get(firstStreamId) : -1;
            if (firstStreamIdx >= 0) {
                for (let i = firstStreamIdx + 1; i < anchorIdx; i++) {
                    if (/(shaded|hillshade|dem|terrarium|relief)/i.test(styleLayers[i].id)) {
                        needsReorder = true;
                        break;
                    }
                }
            }
        }

        if (!needsReorder) return;

        for (const id of present) {
            map.moveLayer(id, overlayAnchor);
        }
    }

    function syncLayerVisibilities() {
        if (typeof map === 'undefined' || !map) return;

        if (state.initialized) {
            const mainVis = state.visible ? 'visible' : 'none';
            const fillVis = state.visible && document.getElementById('ws-toggle-basin')?.checked ? 'visible' : 'none';
            const currentOutVis = state.visible && document.getElementById('ws-outline-current')?.checked ? 'visible' : 'none';
            const l5OutVis = state.visible && document.getElementById('ws-outline-l5')?.checked ? 'visible' : 'none';
            const l7OutVis = state.visible && document.getElementById('ws-outline-l7')?.checked ? 'visible' : 'none';
            const l11OutVis = state.visible && document.getElementById('ws-outline-l11')?.checked ? 'visible' : 'none';

            const coreIds = [
                'basins-l5-hit',
                'basins-l7-hit',
                ...l11HitLayerIds,
                ...baseLayerIds,
                ...upLayerIds,
                ...downLayerIds
            ];
            const fillIds = [
                'basins-l5-up', 'basins-l5-c5',
                'basins-l7-up', 'basins-l7-c7',
                ...l11UpLayerIds
            ];
            const currentOutIds = [
                'basins-l5-up-outline', 'basins-l5-c5-outline',
                'basins-l7-up-outline', 'basins-l7-c7-outline',
                ...l11UpOutlineLayerIds
            ];

            for (const id of coreIds) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', mainVis);
            }
            for (const id of fillIds) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', fillVis);
            }
            for (const id of currentOutIds) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', currentOutVis);
            }
            for (const id of l5OutlineLayerIds) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', l5OutVis);
            }
            for (const id of l7OutlineLayerIds) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', l7OutVis);
            }
            for (const id of l11OutlineLayerIds) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', l11OutVis);
            }
        }

        const lakeLabelsWanted = state.visible && state.waterVisible && !!document.getElementById('ws-lake-labels')?.checked;
        const damLabelsWanted = state.visible && state.damVisible && !!document.getElementById('ws-dam-labels')?.checked;

        // If both lake and dam labels are ON, show ONLY lake labels
        const showLakeLabels = lakeLabelsWanted;
        const showDamLabels = damLabelsWanted && !lakeLabelsWanted;

        if (state.waterInitialized) {
            const showAllWater = state.visible && state.waterVisible;
            const showSelWater = state.visible && state.selectedWaterFilter !== null;
            const showSelLake = state.visible && state.selectedLakeGeom !== null;
            if (map.getLayer(LYR_WATER_FILL)) map.setLayoutProperty(LYR_WATER_FILL, 'visibility', showAllWater ? 'visible' : 'none');
            if (map.getLayer(LYR_WATER_OUTLINE)) map.setLayoutProperty(LYR_WATER_OUTLINE, 'visibility', showAllWater ? 'visible' : 'none');
            if (map.getLayer(LYR_WATER_SELECTED_FILL)) map.setLayoutProperty(LYR_WATER_SELECTED_FILL, 'visibility', showSelWater ? 'visible' : 'none');
            if (map.getLayer(LYR_WATER_SELECTED_OUTLINE)) map.setLayoutProperty(LYR_WATER_SELECTED_OUTLINE, 'visibility', showSelWater ? 'visible' : 'none');
            if (map.getLayer(LYR_WATER_LAKE_SEL_FILL)) map.setLayoutProperty(LYR_WATER_LAKE_SEL_FILL, 'visibility', showSelLake ? 'visible' : 'none');
            if (map.getLayer(LYR_WATER_LAKE_SEL_OUTLINE)) map.setLayoutProperty(LYR_WATER_LAKE_SEL_OUTLINE, 'visibility', showSelLake ? 'visible' : 'none');
            if (map.getLayer(LYR_WATER_LABELS)) map.setLayoutProperty(LYR_WATER_LABELS, 'visibility', showLakeLabels ? 'visible' : 'none');
        }

        if (state.wfInitialized) {
            const showWf = state.visible && state.wfVisible;
            const showWfLabels = showWf && !!document.getElementById('ws-wf-labels')?.checked;
            if (map.getLayer(LYR_WF)) map.setLayoutProperty(LYR_WF, 'visibility', showWf ? 'visible' : 'none');
            if (map.getLayer(LYR_WF_SELECTED)) map.setLayoutProperty(LYR_WF_SELECTED, 'visibility', showWf ? 'visible' : 'none');
            if (map.getLayer(LYR_WF_LABELS)) map.setLayoutProperty(LYR_WF_LABELS, 'visibility', showWfLabels ? 'visible' : 'none');
        }

        if (map.getLayer(LYR_DAM_SELECTED)) {
            const showDamHalo = state.visible && (
                state.damVisible || state.selectedDamQid !== null || state.selectedT4GdwId !== null
            );
            map.setLayoutProperty(LYR_DAM_SELECTED, 'visibility', showDamHalo ? 'visible' : 'none');
        }

        if (state.damInitialized) {
            const showDam = state.visible && state.damVisible;
            if (map.getLayer(LYR_DAM)) map.setLayoutProperty(LYR_DAM, 'visibility', showDam ? 'visible' : 'none');
            if (map.getLayer(LYR_DAM_LABELS)) map.setLayoutProperty(LYR_DAM_LABELS, 'visibility', showDamLabels ? 'visible' : 'none');
        }

        if (state.damT4Initialized) {
            const showT4 = state.visible && state.damVisible;
            const keepT4Loaded = state.visible && (state.damVisible || state.waterVisible);
            if (map.getLayer(LYR_DAM_T4_HIT)) map.setLayoutProperty(LYR_DAM_T4_HIT, 'visibility', keepT4Loaded ? 'visible' : 'none');
            if (map.getLayer(LYR_DAM_T4)) map.setLayoutProperty(LYR_DAM_T4, 'visibility', showT4 ? 'visible' : 'none');
            if (map.getLayer(LYR_DAM_T4_LABELS)) map.setLayoutProperty(LYR_DAM_T4_LABELS, 'visibility', showDamLabels ? 'visible' : 'none');
        }

        syncWatershedLayerOrder();
    }

    /*********************************************************************
     * 6. HIT-TESTING (MARKERS, T4 DAMS, WATER BODIES, STREAMS & BASINS)
     *********************************************************************/
    function findNearestPointFeature(point, tolerancePx, layerId, lookupMap) {
        if (!map.getLayer(layerId)) return null;
        const bbox = [
            [point.x - tolerancePx, point.y - tolerancePx],
            [point.x + tolerancePx, point.y + tolerancePx]
        ];
        const hits = map.queryRenderedFeatures(bbox, { layers: [layerId] });
        if (!hits.length) return null;

        const ranked = [];
        for (const f of hits) {
            const qid = f.properties?.qid;
            const rec = qid ? lookupMap.get(qid) : null;
            if (!rec) continue;
            const proj = map.project([rec.lon, rec.lat]);
            const dist = Math.hypot(point.x - proj.x, point.y - proj.y);
            ranked.push({ rec, dist, rankScore: Number(f.properties?.rankScore) || 0 });
        }
        if (!ranked.length) return null;

        ranked.sort((a, b) => {
            if (Math.abs(a.dist - b.dist) <= 3) return b.rankScore - a.rankScore;
            return a.dist - b.dist;
        });
        return ranked[0];
    }

    function pickNearestMarkerHit(point, tolerancePx) {
        if (!state.visible) return null;
        const candidates = [];
        if (state.wfVisible && state.wfInitialized) {
            const wfHit = findNearestPointFeature(point, tolerancePx, LYR_WF, waterfallByQid);
            if (wfHit) candidates.push({ kind: 'waterfall', ...wfHit });
        }
        if (state.damVisible && state.damInitialized) {
            const damHit = findNearestPointFeature(point, tolerancePx, LYR_DAM, damByQid);
            if (damHit) candidates.push({ kind: 'dam', ...damHit });
        }
        if (!candidates.length) return null;
        candidates.sort((a, b) => {
            if (Math.abs(a.dist - b.dist) <= 3) return b.rankScore - a.rankScore;
            return a.dist - b.dist;
        });
        return candidates[0];
    }

    function findNearestT4Dam(point, tolerancePx) {
        if (
            !state.visible || !state.damVisible || !state.damT4Initialized ||
            map.getZoom() < state.damT4MinZoom || !map.getLayer(LYR_DAM_T4)
        ) {
            return null;
        }
        const bbox = [
            [point.x - tolerancePx, point.y - tolerancePx],
            [point.x + tolerancePx, point.y + tolerancePx]
        ];
        const hits = map.queryRenderedFeatures(bbox, { layers: [LYR_DAM_T4] });
        if (!hits.length) return null;

        const seen = new Set();
        const ranked = [];
        for (const f of hits) {
            const rec = parseT4DamFeature(f);
            if (!rec || seen.has(rec.gdw_id)) continue;
            seen.add(rec.gdw_id);
            const proj = map.project([rec.lon, rec.lat]);
            const dist = Math.hypot(point.x - proj.x, point.y - proj.y);
            ranked.push({ rec, dist, hasName: cleanGdwStrProp(f.properties?.n) ? 1 : 0, cap: rec.cap_mcm || 0 });
        }
        if (!ranked.length) return null;

        ranked.sort((a, b) => {
            if (Math.abs(a.dist - b.dist) <= 3) {
                if (a.hasName !== b.hasName) return b.hasName - a.hasName;
                return b.cap - a.cap;
            }
            return a.dist - b.dist;
        });
        return ranked[0].rec;
    }

    function findT4DamByGdwId(gdwId) {
        if (
            !state.damT4Initialized || !gdwId ||
            map.getZoom() < state.damT4MinZoom || !map.getSource(SRC_DAM_T4)
        ) {
            return null;
        }
        const feats = map.querySourceFeatures(SRC_DAM_T4, {
            sourceLayer: DAMS_T4_SOURCE_LAYER,
            filter: ['==', DAM_T4_GDW_ID_EXPR, gdwId]
        });
        for (const f of feats) {
            const rec = parseT4DamFeature(f);
            if (rec) return rec;
        }
        return null;
    }

    function findWaterBodyAtPoint(point, tolerancePx = 0) {
        if (!state.visible || !state.waterVisible || !state.waterInitialized || !map.getLayer(LYR_WATER_FILL)) {
            return null;
        }
        let hits = map.queryRenderedFeatures(point, { layers: [LYR_WATER_FILL] });
        if (!hits.length && tolerancePx > 0) {
            const bbox = [
                [point.x - tolerancePx, point.y - tolerancePx],
                [point.x + tolerancePx, point.y + tolerancePx]
            ];
            hits = map.queryRenderedFeatures(bbox, { layers: [LYR_WATER_FILL] });
        }
        if (!hits.length) return null;

        const parsed = [];
        const seenKeys = new Set();
        for (const f of hits) {
            const props = f.properties || {};
            const typeCode = Number(getPropCaseInsensitive(props, 't', 'T')) === 1 ? 1 : 0;
            const gdwRaw = getPropCaseInsensitive(props, 'GDW_ID', 'gdw_id');
            const gdwNum = cleanGdwNumProp(gdwRaw, 1);
            const gdwId = gdwNum !== null ? Math.round(gdwNum) : null;
            const name = cleanGdwStrProp(props.n);
            const areaSkm = cleanGdwNumProp(
                typeCode === 1
                    ? (props.a !== undefined ? props.a : getPropCaseInsensitive(props, 'AREA_SKM', 'area_skm'))
                    : props.a,
                0
            );

            const dedupKey = gdwId !== null
                ? `g:${gdwId}`
                : (name ? `l:${typeCode}:${name}:${areaSkm ?? ''}` : null);
            if (dedupKey) {
                if (seenKeys.has(dedupKey)) continue;
                seenKeys.add(dedupKey);
            }

            parsed.push({
                feat: f,
                props,
                typeCode,
                gdwId,
                name,
                areaSkm,
                hasT1T3Dam: gdwId !== null && damByGdwId.has(gdwId)
            });
        }
        if (!parsed.length) return null;

        // Priority: T1-T3 dam reservoir > other GDW reservoir > larger natural lake
        parsed.sort((a, b) => {
            if (a.hasT1T3Dam !== b.hasT1T3Dam) return a.hasT1T3Dam ? -1 : 1;
            if (a.typeCode !== b.typeCode) return b.typeCode - a.typeCode;
            return (b.areaSkm || 0) - (a.areaSkm || 0);
        });
        return parsed[0];
    }

    function distToSegmentSqAndClosest(px, py, x1, y1, x2, y2) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const lenSq = dx * dx + dy * dy;
        if (lenSq === 0) {
            return { distSq: (px - x1) ** 2 + (py - y1) ** 2, x: x1, y: y1 };
        }
        let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
        t = Math.max(0, Math.min(1, t));
        const cx = x1 + t * dx;
        const cy = y1 + t * dy;
        return { distSq: (px - cx) ** 2 + (py - cy) ** 2, x: cx, y: cy };
    }

    function featurePixelMatch(feat, pt) {
        const geom = feat.geometry;
        if (!geom) return { dist: Infinity, snapPoint: pt };
        const parts =
            geom.type === 'LineString'
                ? [geom.coordinates]
                : geom.type === 'MultiLineString'
                    ? geom.coordinates
                    : [];

        let minSq = Infinity;
        let bestX = pt.x;
        let bestY = pt.y;
        for (const coords of parts) {
            for (let i = 0; i < coords.length - 1; i++) {
                const p1 = map.project(coords[i]);
                const p2 = map.project(coords[i + 1]);
                const hit = distToSegmentSqAndClosest(pt.x, pt.y, p1.x, p1.y, p2.x, p2.y);
                if (hit.distSq < minSq) {
                    minSq = hit.distSq;
                    bestX = hit.x;
                    bestY = hit.y;
                }
            }
        }
        return { dist: Math.sqrt(minSq), snapPoint: new maplibregl.Point(bestX, bestY) };
    }

    function findNearestStream(point, tolerancePx) {
        const activeBase = baseLayerIds.filter((id) => map.getLayer(id));
        if (!activeBase.length) return null;

        const bbox = [
            [point.x - tolerancePx, point.y - tolerancePx],
            [point.x + tolerancePx, point.y + tolerancePx]
        ];
        const features = map.queryRenderedFeatures(bbox, { layers: activeBase });
        if (!features.length) return null;

        const ranked = features
            .filter((f) => f.properties.min_w != null && f.properties.max_w != null)
            .map((f) => {
                const m = featurePixelMatch(f, point);
                return {
                    feat: f,
                    dist: m.dist,
                    snapPoint: m.snapPoint,
                    up: Number(f.properties.up) || 0
                };
            });

        if (!ranked.length) return null;

        ranked.sort((a, b) => {
            if (Math.abs(a.dist - b.dist) <= 3) return b.up - a.up;
            return a.dist - b.dist;
        });

        return { feat: ranked[0].feat, snapPoint: ranked[0].snapPoint };
    }

    function findBasinsAtPoint(point) {
        let l5 = null;
        let l7 = null;
        let l11 = null;

        if (map.getLayer('basins-l5-hit')) {
            const f5 = map.queryRenderedFeatures(point, { layers: ['basins-l5-hit'] });
            if (f5.length && f5[0].properties.id != null) {
                const p = f5[0].properties;
                l5 = {
                    id: Number(p.id),
                    min_w: Number(p.min_w ?? 0),
                    max_w: Number(p.max_w ?? 0)
                };
            }
        }

        if (map.getLayer('basins-l7-hit')) {
            const f7 = map.queryRenderedFeatures(point, { layers: ['basins-l7-hit'] });
            if (f7.length && f7[0].properties.id != null) {
                const p = f7[0].properties;
                l7 = {
                    id: Number(p.id),
                    pid: Number(p.pid ?? 0),
                    min_w: Number(p.min_w ?? 0),
                    max_w: Number(p.max_w ?? 0)
                };
            }
        }

        const preferredReg = l7
            ? REGION_BY_DIGIT[String(l7.id).charAt(0)]
            : l5
                ? REGION_BY_DIGIT[String(l5.id).charAt(0)]
                : null;
        const preferredHitId = preferredReg ? `basins-l11-hit-${preferredReg}` : null;

        let f11 = [];
        if (preferredHitId && map.getLayer(preferredHitId)) {
            f11 = map.queryRenderedFeatures(point, { layers: [preferredHitId] });
        }
        if (!f11.length) {
            const existingL11Hits = l11HitLayerIds.filter((id) => map.getLayer(id));
            if (existingL11Hits.length) {
                f11 = map.queryRenderedFeatures(point, { layers: existingL11Hits });
            }
        }
        if (f11.length) {
            const p = f11[0].properties || {};
            l11 = {
                region: f11[0].layer.id.replace('basins-l11-hit-', ''),
                id: p.id != null ? Number(p.id) : null,
                pid: Number(p.pid ?? 0),
                min_w: Number(p.min_w ?? 0)
            };
        }

        return { l5, l7, l11 };
    }

    function countL11InLoadedTiles(srcId, targetPid, minW, maxW) {
        if (!map.getSource(srcId)) return { loaded: 0, matches: 0 };
        const feats = map.querySourceFeatures(srcId, { sourceLayer: 'basins_l11' });
        if (!feats.length) return { loaded: 0, matches: 0 };

        let matches = 0;
        for (const f of feats) {
            const p = f.properties || {};
            const mw = Number(p.min_w);
            if (
                p.pid === targetPid &&
                Number.isFinite(mw) &&
                mw > 0 &&
                mw >= minW &&
                mw <= maxW
            ) {
                matches++;
            }
        }
        return { loaded: feats.length, matches };
    }

    /*********************************************************************
     * 7. WATERSHED & STREAM SELECTION FILTERING
     *********************************************************************/
    function setBasinPairFilter(baseId, filter) {
        if (map.getLayer(baseId)) map.setFilter(baseId, filter);
        const outId = `${baseId}-outline`;
        if (map.getLayer(outId)) map.setFilter(outId, filter);
    }

    function clearBasinDisplay() {
        for (const id of ['basins-l5-up', 'basins-l5-c5', 'basins-l7-up', 'basins-l7-c7']) {
            setBasinPairFilter(id, NO_MATCH_BASIN_FILTER);
        }
        for (const id of l11UpLayerIds) {
            setBasinPairFilter(id, NO_MATCH_BASIN_FILTER);
        }
    }

    function updateBasinWatershed() {
        if (!state.initialized) return;
        clearBasinDisplay();

        if (!state.lastClicked || state.lastClicked.isPointFeature) {
            if (state.lastClicked) state.lastClicked.usedL11Fallback = false;
            return;
        }

        const fillOn = !!document.getElementById('ws-toggle-basin')?.checked;
        const currentOn = !!document.getElementById('ws-outline-current')?.checked;
        const showBasin = (fillOn || currentOn) &&
            (state.selectionMode === 'watershed' || state.selectionMode === 'both');

        if (!showBasin) {
            state.lastClicked.usedL11Fallback = false;
            return;
        }

        const { min_w, max_w, l5, l7, l11, clickedBasinDirectly } = state.lastClicked;
        state.lastClicked.usedL11Fallback = false;

        const rangeFilter = [
            'all',
            ['>', ['get', 'min_w'], 0],
            ['>=', ['get', 'min_w'], min_w],
            ['<=', ['get', 'min_w'], max_w]
        ];

        if (clickedBasinDirectly && l5) {
            if (min_w > 0 && max_w > 0) {
                setBasinPairFilter('basins-l5-up', ['any', ['==', ['get', 'id'], l5.id], rangeFilter]);
                state.lastClicked.basinStatus = `L5 ${l5.id} + upstream`;
            } else {
                setBasinPairFilter('basins-l5-up', ['==', ['get', 'id'], l5.id]);
                state.lastClicked.basinStatus = `L5 ${l5.id} (no mapped streams)`;
            }
            return;
        }

        if (min_w <= 0 || max_w <= 0) return;

        if (!l5) {
            setBasinPairFilter('basins-l5-up', rangeFilter);
            state.lastClicked.basinStatus = 'L5 upstream';
            return;
        }

        setBasinPairFilter('basins-l5-up', ['all', ['!=', ['get', 'id'], l5.id], rangeFilter]);
        setBasinPairFilter('basins-l5-c5', ['==', ['get', 'id'], l5.id]);

        if (l7) {
            setBasinPairFilter('basins-l7-up', [
                'all',
                ['==', ['get', 'pid'], l5.id],
                ['!=', ['get', 'id'], l7.id],
                rangeFilter
            ]);
            setBasinPairFilter('basins-l7-c7', ['==', ['get', 'id'], l7.id]);

            const regCode = REGION_BY_DIGIT[String(l7.id).charAt(0)];
            const l11SrcId = regCode ? `src-basins-l11-${regCode}` : null;
            const l11LayerId = regCode ? `basins-l11-up-${regCode}` : null;

            if (l11LayerId && map.getLayer(l11LayerId)) {
                const { loaded, matches } = countL11InLoadedTiles(l11SrcId, l7.id, min_w, max_w);
                const canFallback =
                    loaded > 0 &&
                    matches === 0 &&
                    l11 &&
                    l11.region === regCode &&
                    (l11.id != null || l11.min_w > 0);

                if (canFallback) {
                    const c11Filter = l11.id != null
                        ? ['==', ['get', 'id'], l11.id]
                        : ['all', ['==', ['get', 'pid'], l11.pid], ['==', ['get', 'min_w'], l11.min_w]];
                    setBasinPairFilter(l11LayerId, c11Filter);
                    state.lastClicked.usedL11Fallback = true;
                    state.lastClicked.basinStatus = 'Nested L11(enclosing) + L7 + L5';
                } else {
                    setBasinPairFilter(l11LayerId, ['all', ['==', ['get', 'pid'], l7.id], rangeFilter]);
                    state.lastClicked.basinStatus = 'Nested L11 + L7 + L5';
                }
            } else {
                state.lastClicked.basinStatus = 'Nested L7 + L5';
            }
        } else {
            setBasinPairFilter('basins-l7-up', ['all', ['==', ['get', 'pid'], l5.id], rangeFilter]);
            state.lastClicked.basinStatus = 'Nested L7 + L5 (click at z5+ for L11)';
        }
    }

    function updateInfoBox() {
        const box = document.getElementById('ws-info-box');
        if (!box) return;
        if (!state.lastClicked) {
            box.classList.add('hidden');
            box.innerHTML = '';
            return;
        }

        const {
            min_w, max_w, up, dis, capacity_mw, cap_mcm, area_skm, gdw_id, tier,
            sourceLabel, l5, l7, l11, isPointFeature, featureKind, hintText
        } = state.lastClicked;
        const hasStream = min_w > 0 && max_w > 0;

        let rightTop;
        if (featureKind === 'lake') {
            rightTop = area_skm > 0 ? `${Number(area_skm).toLocaleString()} km&sup2;` : 'Natural lake';
        } else if (featureKind === 'reservoir') {
            if (cap_mcm > 0 && area_skm > 0) {
                rightTop = `${formatDamStorage(cap_mcm)} · ${Number(area_skm).toLocaleString()} km&sup2;`;
            } else if (cap_mcm > 0) {
                rightTop = formatDamStorage(cap_mcm);
            } else if (area_skm > 0) {
                rightTop = `${Number(area_skm).toLocaleString()} km&sup2;`;
            } else {
                rightTop = 'Reservoir';
            }
        } else if (!hasStream) {
            rightTop = isPointFeature ? 'No stream' : 'Unmapped';
        } else if (featureKind === 'dam' && capacity_mw > 0 && dis > 0) {
            rightTop = `${Number(capacity_mw).toLocaleString()} MW · ${Number(dis).toLocaleString()} m&sup3;/s`;
        } else if (featureKind === 'dam' && cap_mcm > 0 && dis > 0) {
            rightTop = `${formatDamStorage(cap_mcm)} · ${Number(dis).toLocaleString()} m&sup3;/s`;
        } else if (isPointFeature && dis > 0) {
            rightTop = `${Number(dis).toLocaleString()} m&sup3;/s · ${Number(up).toLocaleString()} km&sup2;`;
        } else {
            rightTop = `${Number(up).toLocaleString()} km&sup2;`;
        }

        let leftBottom;
        if (featureKind === 'lake') {
            leftBottom = 'Natural lake (HydroLAKES)';
        } else if (featureKind === 'reservoir') {
            leftBottom = gdw_id ? `GDW ${gdw_id}` : 'Reservoir (HydroLAKES)';
        } else if (isPointFeature) {
            const modeLabel = state.selectionMode === 'watershed'
                ? 'Upstream'
                : state.selectionMode === 'downstream'
                    ? 'Downstream'
                    : 'Up + Down';
            leftBottom = tier ? `${modeLabel} (T${tier})` : `${modeLabel} network`;
        } else {
            const tierParts = [];
            if (l5) tierParts.push(`L5:${l5.id}`);
            if (l7) tierParts.push(`L7:${l7.id}`);
            if (l11 && l11.id != null) tierParts.push(`L11:${l11.id}`);
            leftBottom = tierParts.length ? tierParts.join(' · ') : 'Stream match';
        }

        const rightBottom = hintText
            ? escapeHtml(hintText)
            : (featureKind === 'lake'
                ? 'No dam'
                : (featureKind === 'reservoir'
                    ? 'No linked stream'
                    : (hasStream ? `w: ${min_w.toLocaleString()}–${max_w.toLocaleString()}` : 'No stream match')));

        box.classList.remove('hidden');
        box.innerHTML =
            `<div class="flex items-center justify-between gap-2">` +
                `<span class="truncate"><b class="text-slate-800">${escapeHtml(sourceLabel)}</b></span>` +
                `<span class="shrink-0 font-semibold text-sky-700">${rightTop}</span>` +
            `</div>` +
            `<div class="flex items-center justify-between gap-2 text-[9.5px] text-slate-500 mt-0.5">` +
                `<span class="truncate">${leftBottom}</span>` +
                `<span class="shrink-0">${rightBottom}</span>` +
            `</div>`;
    }

    function applySelectionFilters() {
        if (!state.initialized) return;

        if (!state.lastClicked) {
            for (const id of upLayerIds) if (map.getLayer(id)) map.setFilter(id, NO_MATCH_FILTER);
            for (const id of downLayerIds) if (map.getLayer(id)) map.setFilter(id, NO_MATCH_FILTER);
            clearBasinDisplay();
            updateInfoBox();
            return;
        }

        const { min_w, max_w } = state.lastClicked;
        const hasStream = min_w > 0 && max_w > 0;

        const watershedFilter = hasStream
            ? ['all', ['>=', ['get', 'min_w'], min_w], ['<=', ['get', 'min_w'], max_w]]
            : NO_MATCH_FILTER;

        const downstreamFilter = hasStream
            ? ['all', ['<=', ['get', 'min_w'], min_w], ['>=', ['get', 'max_w'], max_w]]
            : NO_MATCH_FILTER;

        const showUp = state.selectionMode === 'watershed' || state.selectionMode === 'both';
        const showDown = state.selectionMode === 'downstream' || state.selectionMode === 'both';

        const activeUpFilter = showUp ? watershedFilter : NO_MATCH_FILTER;
        const activeDownFilter = showDown ? downstreamFilter : NO_MATCH_FILTER;

        for (const id of upLayerIds) if (map.getLayer(id)) map.setFilter(id, activeUpFilter);
        for (const id of downLayerIds) if (map.getLayer(id)) map.setFilter(id, activeDownFilter);

        updateBasinWatershed();
        updateInfoBox();
    }

    function resolvePointStream(rec, clickPoint) {
        let minW = 0;
        let maxW = 0;
        let upSkm = 0;
        let disCms = 0;

        if (rec.ws) {
            [minW, maxW, upSkm, disCms] = rec.ws;
        } else {
            const pt = clickPoint || map.project([rec.lon, rec.lat]);
            const streamHit = findNearestStream(pt, CLICK_TOLERANCE_PX);
            if (streamHit) {
                const props = streamHit.feat.properties || {};
                minW = Number(props.min_w) || 0;
                maxW = Number(props.max_w) || 0;
                upSkm = Number(props.up) || 0;
            }
        }
        return { minW, maxW, upSkm, disCms, hasStream: minW > 0 && maxW > 0 };
    }

    function selectWaterfall(wf, clickPoint) {
        setSelectedDamMarker(null);
        setSelectedReservoirGdwId(null);
        setSelectedWaterfallMarker(wf);

        const { minW, maxW, upSkm, disCms, hasStream } = resolvePointStream(wf, clickPoint);

        state.lastClicked = {
            min_w: minW,
            max_w: maxW,
            up: upSkm,
            dis: disCms,
            capacity_mw: 0,
            cap_mcm: 0,
            tier: wf.tier,
            sourceLabel: wf.name,
            l5: null,
            l7: null,
            l11: null,
            featureKind: 'waterfall',
            isPointFeature: true,
            clickedBasinDirectly: false,
            usedL11Fallback: false,
            basinStatus: ''
        };
        applySelectionFilters();

        if (typeof window.openWikiForWaterfall === 'function') {
            window.openWikiForWaterfall({
                qid: wf.qid,
                name: wf.name,
                country: wf.country,
                height_m: wf.height_m,
                type: wf.type,
                wikiSlug: wf.wiki_slug,
                lon: wf.lon,
                lat: wf.lat,
                uplandSkm: upSkm,
                dischargeCms: disCms,
                tier: wf.tier,
                hasStream,
                hasBasin: false
            });
        }
    }

    function selectDam(dam, clickPoint) {
        setSelectedWaterfallMarker(null);
        setSelectedDamMarker(dam);
        setSelectedReservoirGdwId(dam.gdw_id);

        const { minW, maxW, upSkm, disCms, hasStream } = resolvePointStream(dam, clickPoint);

        state.lastClicked = {
            min_w: minW,
            max_w: maxW,
            up: upSkm,
            dis: disCms,
            capacity_mw: dam.capacity_mw || 0,
            cap_mcm: dam.cap_mcm || 0,
            tier: dam.tier,
            sourceLabel: dam.name,
            l5: null,
            l7: null,
            l11: null,
            featureKind: 'dam',
            isPointFeature: true,
            clickedBasinDirectly: false,
            usedL11Fallback: false,
            basinStatus: ''
        };
        applySelectionFilters();

        if (typeof window.openWikiForDam === 'function') {
            window.openWikiForDam({
                qid: dam.qid,
                name: dam.name,
                country: dam.country,
                height_m: dam.height_m,
                capacity_mw: dam.capacity_mw,
                cap_mcm: dam.cap_mcm,
                area_skm: dam.area_skm,
                year: dam.year,
                gdw_id: dam.gdw_id,
                wikiSlug: dam.wiki_slug,
                lon: dam.lon,
                lat: dam.lat,
                uplandSkm: upSkm,
                dischargeCms: disCms,
                tier: dam.tier,
                hasStream,
                hasBasin: false
            });
        }
    }

    function selectUnmatchedReservoir(waterHit, lngLat) {
        const { props, gdwId, name, areaSkm } = waterHit;
        const resName = cleanGdwStrProp(getPropCaseInsensitive(props, 'RES_NAME', 'res_name')) || name;
        const damName = cleanGdwStrProp(getPropCaseInsensitive(props, 'DAM_NAME', 'dam_name'));
        const capMcm = cleanGdwNumProp(getPropCaseInsensitive(props, 'CAP_MCM', 'cap_mcm'), 0);
        const heightM = cleanGdwNumProp(getPropCaseInsensitive(props, 'DAM_HGT_M', 'dam_hgt_m'), 1, 450);
        const displayName = resName || damName || (gdwId ? `Unnamed Reservoir (GDW ${gdwId})` : 'Unnamed Reservoir');
        const needsZoomHint = gdwId !== null && map.getZoom() < state.damT4MinZoom
            ? `Zoom to z${state.damT4MinZoom}+ for T4 dam/stream`
            : '';

        setSelectedWaterfallMarker(null);
        setSelectedDamMarker(null);
        if (gdwId !== null) {
            setSelectedReservoirGdwId(gdwId);
        } else {
            setSelectedLakeHighlight(waterHit);
        }

        state.lastClicked = {
            min_w: 0,
            max_w: 0,
            up: 0,
            dis: 0,
            capacity_mw: 0,
            cap_mcm: capMcm || 0,
            area_skm: areaSkm || 0,
            gdw_id: gdwId,
            tier: null,
            sourceLabel: displayName,
            l5: null,
            l7: null,
            l11: null,
            featureKind: 'reservoir',
            isPointFeature: true,
            clickedBasinDirectly: false,
            usedL11Fallback: false,
            basinStatus: '',
            hintText: needsZoomHint
        };
        applySelectionFilters();

        if (typeof window.openWikiForDam === 'function') {
            window.openWikiForDam({
                qid: gdwId ? `GDW_${gdwId}` : 'RES_UNMATCHED',
                name: displayName,
                country: '',
                height_m: heightM,
                capacity_mw: null,
                cap_mcm: capMcm,
                area_skm: areaSkm,
                year: null,
                gdw_id: gdwId,
                wikiSlug: '',
                lon: lngLat.lng,
                lat: lngLat.lat,
                uplandSkm: 0,
                dischargeCms: 0,
                tier: null,
                hasStream: false,
                hasBasin: false
            });
        }
    }

    function selectNaturalLake(waterHit, lngLat, clickPoint) {
        const { name, areaSkm } = waterHit;
        const displayName = name || 'Unnamed Lake';

        setSelectedWaterfallMarker(null);
        setSelectedDamMarker(null);
        setSelectedLakeHighlight(waterHit);

        // Find the closest stream line to build the watershed when no dam matches
        const streamHit = clickPoint
            ? (findNearestStream(clickPoint, CLICK_TOLERANCE_PX * 3) ||
               findNearestStream(clickPoint, 160))
            : null;

        let minW = 0;
        let maxW = 0;
        let upSkm = 0;
        let l5 = null;
        let l7 = null;
        let l11 = null;

        if (streamHit) {
            const props = streamHit.feat.properties || {};
            minW = Number(props.min_w) || 0;
            maxW = Number(props.max_w) || 0;
            upSkm = Number(props.up) || 0;

            const lookupPoint = streamHit.snapPoint;
            ({ l5, l7, l11 } = findBasinsAtPoint(lookupPoint));
            if ((!l5 || !l7 || !l11) && clickPoint) {
                const raw = findBasinsAtPoint(clickPoint);
                if (!l5) l5 = raw.l5;
                if (!l7) l7 = raw.l7;
                if (!l11) l11 = raw.l11;
            }
        }

        const hasStream = minW > 0 && maxW > 0;

        state.lastClicked = {
            min_w: minW,
            max_w: maxW,
            up: upSkm,
            dis: 0,
            capacity_mw: 0,
            cap_mcm: 0,
            area_skm: areaSkm || 0,
            gdw_id: null,
            tier: null,
            sourceLabel: displayName,
            l5,
            l7,
            l11,
            featureKind: 'lake',
            isPointFeature: !hasStream,
            clickedBasinDirectly: false,
            usedL11Fallback: false,
            basinStatus: '',
            hintText: hasStream ? 'Closest stream' : 'No nearby stream'
        };
        applySelectionFilters();

        if (typeof window.openWikiForLake === 'function') {
            window.openWikiForLake({
                name: displayName,
                isNamed: !!name,
                area_skm: areaSkm,
                lon: lngLat.lng,
                lat: lngLat.lat
            });
        }
    }

    /*********************************************************************
     * 8. MAP EVENTS & UI WIRING
     *********************************************************************/
    function bindMapEventsOnce() {
        if (state.eventsBound || typeof map === 'undefined' || !map) return;
        state.eventsBound = true;

        map.on('mousemove', (e) => {
            if (
                !state.visible || (!state.wfVisible && !state.damVisible && !state.waterVisible) ||
                (!state.wfInitialized && !state.damInitialized && !state.damT4Initialized && !state.waterInitialized) ||
                (typeof isTempPanActive === 'function' && isTempPanActive()) ||
                (typeof isOpenDrawActive === 'function' && isOpenDrawActive())
            ) {
                if (state.markerHovering) {
                    state.markerHovering = false;
                    map.getCanvas().style.cursor = '';
                }
                return;
            }
            const hit =
                !!pickNearestMarkerHit(e.point, 12) ||
                !!findNearestT4Dam(e.point, 10) ||
                !!findWaterBodyAtPoint(e.point, 0);
            if (hit !== state.markerHovering) {
                state.markerHovering = hit;
                map.getCanvas().style.cursor = hit ? 'pointer' : '';
            }
        });

        map.on('click', (e) => {
            if (!state.visible || !state.initialized) return;
            if (typeof isTempPanActive === 'function' && isTempPanActive()) return;
            if (typeof isOpenDrawActive === 'function' && isOpenDrawActive()) return;
            if (typeof isOpenWikiHit === 'function' && isOpenWikiHit(e.point)) return;
            if (e.defaultPrevented || e.originalEvent?._skipMapInspect) return;

            // 1. Waterfall & T1-T3 dam markers take highest priority
            const markerHit = pickNearestMarkerHit(e.point, MARKER_CLICK_TOLERANCE_PX);
            if (markerHit) {
                if (markerHit.kind === 'waterfall') {
                    selectWaterfall(markerHit.rec, e.point);
                } else {
                    selectDam(markerHit.rec, e.point);
                }
                return;
            }

            // 2. T4 dam markers (visible at z8+) take priority over water polygons & streams
            const t4Hit = findNearestT4Dam(e.point, T4_DAM_CLICK_TOLERANCE_PX);
            if (t4Hit) {
                selectDam(t4Hit, map.project([t4Hit.lon, t4Hit.lat]));
                return;
            }

            // 3. Water bodies (lakes & reservoirs) take priority over overlapping streams
            const waterHit = findWaterBodyAtPoint(e.point, WATER_CLICK_TOLERANCE_PX);
            if (waterHit) {
                if (waterHit.typeCode === 1) {
                    if (waterHit.hasT1T3Dam && waterHit.gdwId !== null) {
                        const matchedDam = damByGdwId.get(waterHit.gdwId);
                        if (matchedDam) {
                            selectDam(matchedDam, map.project([matchedDam.lon, matchedDam.lat]));
                            return;
                        }
                    }
                    if (waterHit.gdwId !== null) {
                        const t4Dam = findT4DamByGdwId(waterHit.gdwId);
                        if (t4Dam) {
                            selectDam(t4Dam, map.project([t4Dam.lon, t4Dam.lat]));
                            return;
                        }
                    }
                    selectUnmatchedReservoir(waterHit, e.lngLat);
                    return;
                }
                selectNaturalLake(waterHit, e.lngLat, e.point);
                return;
            }

            // 4. Direct stream & basin click (full Up / Down / Both + nested L5/L7/L11)
            const streamHit = findNearestStream(e.point, CLICK_TOLERANCE_PX);
            if (streamHit) {
                setSelectedWaterfallMarker(null);
                setSelectedDamMarker(null);
                setSelectedReservoirGdwId(null);

                const lookupPoint = streamHit.snapPoint;
                let { l5, l7, l11 } = findBasinsAtPoint(lookupPoint);
                if (!l5 || !l7 || !l11) {
                    const raw = findBasinsAtPoint(e.point);
                    if (!l5) l5 = raw.l5;
                    if (!l7) l7 = raw.l7;
                    if (!l11) l11 = raw.l11;
                }

                const streamFeat = streamHit.feat;
                const props = streamFeat.properties;
                const arcId = streamFeat.layer.id.replace('streams-base-', '');
                const arcInfo = ARCHIVE_BY_ID[arcId];

                state.lastClicked = {
                    min_w: Number(props.min_w),
                    max_w: Number(props.max_w),
                    up: props.up ?? 0,
                    dis: 0,
                    capacity_mw: 0,
                    cap_mcm: 0,
                    tier: null,
                    sourceLabel: arcInfo ? arcInfo.label : arcId,
                    l5,
                    l7,
                    l11,
                    featureKind: 'stream',
                    isPointFeature: false,
                    clickedBasinDirectly: false,
                    usedL11Fallback: false,
                    basinStatus: ''
                };
                applySelectionFilters();
                return;
            }

            // 5. Fallback: direct L5 basin click
            const { l5 } = findBasinsAtPoint(e.point);
            if (l5) {
                const outlinesVisible = !!document.getElementById('ws-outline-l5')?.checked;
                if (outlinesVisible || (l5.min_w === 0 && l5.max_w === 0)) {
                    setSelectedWaterfallMarker(null);
                    setSelectedDamMarker(null);
                    setSelectedReservoirGdwId(null);

                    state.lastClicked = {
                        min_w: l5.min_w,
                        max_w: l5.max_w,
                        up: 0,
                        dis: 0,
                        capacity_mw: 0,
                        cap_mcm: 0,
                        tier: null,
                        sourceLabel: 'L5 Basin',
                        l5,
                        l7: null,
                        l11: null,
                        featureKind: 'basin',
                        isPointFeature: false,
                        clickedBasinDirectly: true,
                        usedL11Fallback: false,
                        basinStatus: ''
                    };
                    applySelectionFilters();
                }
            }
        });

        // Upgrade from enclosing L11 fallback to exact matches once higher-zoom tiles load (stream clicks only)
        map.on('moveend', () => {
            if (
                !state.visible || !state.lastClicked ||
                state.lastClicked.isPointFeature ||
                state.lastClicked.clickedBasinDirectly ||
                !state.lastClicked.usedL11Fallback
            ) {
                return;
            }
            if (!state.lastClicked.l7) return;
            const regCode = REGION_BY_DIGIT[String(state.lastClicked.l7.id).charAt(0)];
            if (!regCode) return;
            const { loaded, matches } = countL11InLoadedTiles(
                `src-basins-l11-${regCode}`,
                state.lastClicked.l7.id,
                state.lastClicked.min_w,
                state.lastClicked.max_w
            );
            if (loaded > 0 && matches > 0) {
                updateBasinWatershed();
                updateInfoBox();
            }
        });

        map.on('zoom', () => {
            if (!state.visible) return;
            updateTierBadge();
            if (state.wfVisible && state.wfInitialized) {
                applyWaterfallZoomFilter(false);
            }
            if (state.damVisible && state.damInitialized) {
                applyDamZoomFilter(false);
            }
        });
    }

    function syncModeButtonsUI() {
        const activeColors = {
            watershed: 'bg-amber-500 text-white border-amber-500',
            downstream: 'bg-rose-500 text-white border-rose-500',
            both: 'bg-purple-600 text-white border-purple-600'
        };
        document.querySelectorAll('.ws-mode-btn').forEach((btn) => {
            const isAct = btn.dataset.wsMode === state.selectionMode;
            btn.className = isAct
                ? `ws-mode-btn flex-1 py-1 px-1.5 rounded border text-[10px] font-semibold transition cursor-pointer flex items-center justify-center gap-1 ${activeColors[state.selectionMode]}`
                : 'ws-mode-btn flex-1 py-1 px-1.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-semibold transition cursor-pointer flex items-center justify-center gap-1';
        });
    }

    function bindUIControls() {
        document.querySelectorAll('.ws-mode-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.selectionMode = btn.dataset.wsMode;
                syncModeButtonsUI();
                applySelectionFilters();
            });
        });

        ['ws-toggle-basin', 'ws-outline-current'].forEach((id) => {
            document.getElementById(id)?.addEventListener('change', () => {
                updateBasinWatershed();
                syncLayerVisibilities();
                updateInfoBox();
            });
        });

        ['ws-outline-l5', 'ws-outline-l7', 'ws-outline-l11'].forEach((id) => {
            document.getElementById(id)?.addEventListener('change', syncLayerVisibilities);
        });

        document.getElementById('ws-toggle-waterfalls')?.addEventListener('change', (e) => {
            setWaterfallsEnabled(e.target.checked);
        });
        document.getElementById('ws-wf-labels')?.addEventListener('change', syncLayerVisibilities);

        document.getElementById('ws-toggle-dams')?.addEventListener('change', (e) => {
            setDamsEnabled(e.target.checked);
        });
        document.getElementById('ws-dam-labels')?.addEventListener('change', syncLayerVisibilities);

        document.getElementById('ws-toggle-reservoirs')?.addEventListener('change', (e) => {
            setWaterBodiesEnabled(e.target.checked);
        });
        document.getElementById('ws-lake-labels')?.addEventListener('change', syncLayerVisibilities);

        document.getElementById('ws-btn-clear')?.addEventListener('click', () => {
            window.clearWatershedSelection();
        });

        syncModeButtonsUI();
        syncWaterfallControlsUI();
        syncDamControlsUI();
        syncLakeControlsUI();
    }

    /*********************************************************************
     * PUBLIC API (CALLED BY index.html, map_app.js & openwiki.js)
     *********************************************************************/
    function cancelPendingStyleRetry() {
        if (pendingStyleRetry && typeof map !== 'undefined' && map) {
            map.off('styledata', pendingStyleRetry);
            pendingStyleRetry = null;
        }
    }

    function cancelPendingIdleSync() {
        if (pendingIdleSync && typeof map !== 'undefined' && map) {
            map.off('idle', pendingIdleSync);
            pendingIdleSync = null;
        }
    }

    window.isOpenWatershedVisible = function () {
        return !!state.visible;
    };

    window.flyToWatershedPoint = function (lon, lat) {
        if (typeof map === 'undefined' || !map) return;
        const targetZoom = Math.max(map.getZoom(), 10);
        if (typeof safeFlyTo === 'function') {
            safeFlyTo({ center: [lon, lat], zoom: targetZoom });
        } else {
            map.flyTo({ center: [lon, lat], zoom: targetZoom, essential: true });
        }
    };

    window.clearWatershedSelection = function () {
        state.lastClicked = null;
        setSelectedWaterfallMarker(null);
        setSelectedDamMarker(null);
        setSelectedReservoirGdwId(null);
        applySelectionFilters();
    };

    window.toggleWatershedLayer = function (checked) {
        state.visible = !!checked;
        const mapEl = document.getElementById('map');
        if (mapEl) mapEl.classList.toggle('cursor-watershed-map', state.visible);

        if (!state.visible && state.markerHovering && typeof map !== 'undefined' && map) {
            state.markerHovering = false;
            map.getCanvas().style.cursor = '';
        }

        if (typeof map === 'undefined' || !map) return;

        cancelPendingStyleRetry();
        cancelPendingIdleSync();

        if (!state.visible && !state.initialized) {
            return;
        }

        const apply = () => {
            if (state.visible) {
                ensureSourcesAndLayers();
                bindMapEventsOnce();
                updateTierBadge();

                const wfChk = document.getElementById('ws-toggle-waterfalls');
                if (wfChk && wfChk.checked && !state.wfInitialized) {
                    setWaterfallsEnabled(true);
                } else {
                    state.wfVisible = !!(wfChk && wfChk.checked);
                    if (state.wfInitialized) applyWaterfallZoomFilter(true);
                }

                const damChk = document.getElementById('ws-toggle-dams');
                if (damChk && damChk.checked && !state.damInitialized) {
                    setDamsEnabled(true);
                } else {
                    state.damVisible = !!(damChk && damChk.checked);
                    if (state.damInitialized) applyDamZoomFilter(true);
                    if (state.damVisible && !state.damT4Initialized) ensureDamT4Layers();
                }

                const waterChk = document.getElementById('ws-toggle-reservoirs');
                if (waterChk && waterChk.checked) {
                    setWaterBodiesEnabled(true);
                } else {
                    state.waterVisible = !!(waterChk && waterChk.checked);
                }
            }
            syncWaterfallControlsUI();
            syncDamControlsUI();
            syncLakeControlsUI();
            syncLayerVisibilities();

            if (state.visible && typeof map.triggerRepaint === 'function') {
                map.triggerRepaint();
                pendingIdleSync = () => {
                    pendingIdleSync = null;
                    if (state.visible) syncWatershedLayerOrder();
                };
                map.once('idle', pendingIdleSync);
            }
        };

        const runApply = () => {
            cancelPendingStyleRetry();
            if (!state.visible && !state.initialized) return;
            try {
                apply();
            } catch (err) {
                if (/style is not done loading/i.test(err.message || '')) {
                    pendingStyleRetry = runApply;
                    map.once('styledata', pendingStyleRetry);
                } else {
                    console.error('openwatershed error:', err);
                }
            }
        };

        if (map.getStyle()) {
            runApply();
        } else {
            pendingStyleRetry = runApply;
            map.once('styledata', pendingStyleRetry);
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindUIControls, { once: true });
    } else {
        bindUIControls();
    }
})();
