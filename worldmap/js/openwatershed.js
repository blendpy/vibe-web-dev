/*************************************************************************
 * OPENWATERSHED.JS — Global Streams & Nested 3-Tier Watersheds (PMTiles)
 * - Lazy-loaded controller; registers 22 PMTiles sources only on first toggle
 * - Nested L5 / L7 / L11 upstream watershed fill + current dashed outline + downstream tracing
 * - Reuses map_app.js universal pan controls & shared pmtiles:// protocol
 *************************************************************************/
(function () {
    const PMTILES_BASE = 'https://blendpy.github.io/bigdata/worldmap/streams/pmtiles';
    const CLICK_TOLERANCE_PX = 16;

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

    // 9 continental regions for L11 detailed basins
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

    const baseLayerIds = [];
    const upLayerIds = [];
    const downLayerIds = [];
    const l11HitLayerIds = [];
    const l11UpLayerIds = [];
    const l11UpOutlineLayerIds = [];
    const l5OutlineLayerIds = ['basins-l5-outline'];
    const l7OutlineLayerIds = ['basins-l7-outline'];
    const l11OutlineLayerIds = [];

    const state = {
        visible: false,
        initialized: false,
        eventsBound: false,
        selectionMode: 'both', // 'watershed' | 'downstream' | 'both'
        lastClicked: null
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

    function getActiveTierLabel(z) {
        if (z < 5) return 'L5';
        if (z < 7) return 'L7';
        return 'L11';
    }

    function updateTierBadge() {
        const badge = document.getElementById('ws-tier-badge');
        if (!badge || typeof map === 'undefined' || !map) return;
        const z = map.getZoom();
        badge.textContent = `z${z.toFixed(1)} · ${getActiveTierLabel(z)}`;
    }

    function ensureSharedPMTilesProtocol() {
        if (typeof pmtiles === 'undefined' || typeof maplibregl === 'undefined') return;
        if (!window.__sharedPMTilesProtocol) {
            window.__sharedPMTilesProtocol = new pmtiles.Protocol();
            maplibregl.addProtocol('pmtiles', window.__sharedPMTilesProtocol.tile);
        }
    }

    function getWatershedAnchorId() {
        if (typeof map === 'undefined' || !map) return undefined;
        if (map.getLayer('lyr-ref-transport')) return 'lyr-ref-transport';
        if (map.getLayer('lyr-ref-boundaries')) return 'lyr-ref-boundaries';
        if (map.getLayer('lyr-ovl-hydro')) return 'lyr-ovl-hydro';
        return undefined;
    }

    function ensureSourcesAndLayers() {
        if (state.initialized || typeof map === 'undefined' || !map) return;
        ensureSharedPMTilesProtocol();

        const beforeId = getWatershedAnchorId();

        // A1. Tier 1: Global L5 Coarse Basins
        map.addSource('src-basins-l5', {
            type: 'vector',
            url: `pmtiles://${PMTILES_BASE}/basins_l5.pmtiles`
        });

        map.addLayer({
            id: 'basins-l5-hit',
            type: 'fill',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            paint: { 'fill-color': '#000000', 'fill-opacity': 0.001 }
        }, beforeId);

        map.addLayer({
            id: 'basins-l5-up',
            type: 'fill',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: BASIN_FILL_PAINT
        }, beforeId);

        map.addLayer({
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
        map.addSource('src-basins-l7', {
            type: 'vector',
            url: `pmtiles://${PMTILES_BASE}/basins_l7.pmtiles`
        });

        map.addLayer({
            id: 'basins-l7-hit',
            type: 'fill',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            paint: { 'fill-color': '#000000', 'fill-opacity': 0.001 }
        }, beforeId);

        map.addLayer({
            id: 'basins-l7-up',
            type: 'fill',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: BASIN_FILL_PAINT
        }, beforeId);

        map.addLayer({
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
            l11HitLayerIds.push(hitId);
            l11UpLayerIds.push(upId);

            map.addSource(srcId, {
                type: 'vector',
                url: `pmtiles://${PMTILES_BASE}/basins_l11_${reg.id}.pmtiles`
            });

            map.addLayer({
                id: hitId,
                type: 'fill',
                source: srcId,
                'source-layer': 'basins_l11',
                minzoom: 7,
                layout: { visibility: 'none' },
                paint: { 'fill-color': '#000000', 'fill-opacity': 0.001 }
            }, beforeId);

            map.addLayer({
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
            l11OutlineLayerIds.push(l11OutId);

            map.addLayer({
                id: l11OutId,
                type: 'line',
                source: `src-basins-l11-${reg.id}`,
                'source-layer': 'basins_l11',
                minzoom: 7,
                layout: { visibility: 'none' },
                paint: L11_OUTLINE_PAINT
            }, beforeId);
        }

        map.addLayer({
            id: 'basins-l7-outline',
            type: 'line',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            paint: L7_OUTLINE_PAINT
        }, beforeId);

        map.addLayer({
            id: 'basins-l5-outline',
            type: 'line',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            paint: BASIN_OUTLINE_PAINT
        }, beforeId);

        // A5. Current selected watershed basin thin red dashed outlines (above fills/outlines, below streams)
        map.addLayer({
            id: 'basins-l5-up-outline',
            type: 'line',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: CURRENT_BASIN_OUTLINE_PAINT
        }, beforeId);

        map.addLayer({
            id: 'basins-l5-c5-outline',
            type: 'line',
            source: 'src-basins-l5',
            'source-layer': 'basins_l5',
            maxzoom: 5,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: CURRENT_BASIN_OUTLINE_PAINT
        }, beforeId);

        map.addLayer({
            id: 'basins-l7-up-outline',
            type: 'line',
            source: 'src-basins-l7',
            'source-layer': 'basins_l7',
            minzoom: 5,
            layout: { visibility: 'none' },
            filter: NO_MATCH_BASIN_FILTER,
            paint: CURRENT_BASIN_OUTLINE_PAINT
        }, beforeId);

        map.addLayer({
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
            l11UpOutlineLayerIds.push(upOutId);

            map.addLayer({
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
            map.addSource(srcId, {
                type: 'vector',
                url: `pmtiles://${PMTILES_BASE}/${arc.file}`
            });

            const baseId = `streams-base-${arc.id}`;
            baseLayerIds.push(baseId);
            map.addLayer({
                id: baseId,
                type: 'line',
                source: srcId,
                'source-layer': 'streams',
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
            upLayerIds.push(upId);
            map.addLayer({
                id: upId,
                type: 'line',
                source: `src-ws-${arc.id}`,
                'source-layer': 'streams',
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
            downLayerIds.push(downId);
            map.addLayer({
                id: downId,
                type: 'line',
                source: `src-ws-${arc.id}`,
                'source-layer': 'streams',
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

    function syncLayerVisibilities() {
        if (!state.initialized || typeof map === 'undefined' || !map) return;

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

    // Screen-pixel distance and closest point from (px, py) to segment (x1, y1)-(x2, y2)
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

        const fillOn = !!document.getElementById('ws-toggle-basin')?.checked;
        const currentOn = !!document.getElementById('ws-outline-current')?.checked;
        const showBasin = (fillOn || currentOn) &&
            (state.selectionMode === 'watershed' || state.selectionMode === 'both');

        if (!state.lastClicked || !showBasin) {
            if (state.lastClicked) state.lastClicked.usedL11Fallback = false;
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

        // Case 1: Clicked an L5 basin directly (no stream clicked)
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

        // Case 2: Stream clicked, no L5 polygon found -> L5 range fallback
        if (!l5) {
            setBasinPairFilter('basins-l5-up', rangeFilter);
            state.lastClicked.basinStatus = 'L5 upstream';
            return;
        }

        // Case 3: Nested 3-tier GPU assembly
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

        const { min_w, max_w, up, sourceLabel, l5, l7, l11 } = state.lastClicked;
        const tierParts = [];
        if (l5) tierParts.push(`L5:${l5.id}`);
        if (l7) tierParts.push(`L7:${l7.id}`);
        if (l11 && l11.id != null) tierParts.push(`L11:${l11.id}`);

        box.classList.remove('hidden');
        box.innerHTML =
            `<div class="flex items-center justify-between gap-2">` +
                `<span class="truncate"><b class="text-slate-800">${sourceLabel}</b></span>` +
                `<span class="shrink-0 font-semibold text-sky-700">${Number(up).toLocaleString()} km&sup2;</span>` +
            `</div>` +
            `<div class="flex items-center justify-between gap-2 text-[9.5px] text-slate-500 mt-0.5">` +
                `<span class="truncate">${tierParts.length ? tierParts.join(' · ') : 'Stream match'}</span>` +
                `<span class="shrink-0">w: ${min_w.toLocaleString()}–${max_w.toLocaleString()}</span>` +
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

    function bindMapEventsOnce() {
        if (state.eventsBound || typeof map === 'undefined' || !map) return;
        state.eventsBound = true;

        map.on('click', (e) => {
            if (!state.visible || !state.initialized) return;
            if (typeof isTempPanActive === 'function' && isTempPanActive()) return;
            if (typeof isOpenDrawActive === 'function' && isOpenDrawActive()) return;
            if (typeof isOpenWikiHit === 'function' && isOpenWikiHit(e.point)) return;
            if (e.defaultPrevented || e.originalEvent?._skipMapInspect) return;

            const streamHit = findNearestStream(e.point, CLICK_TOLERANCE_PX);
            const lookupPoint = streamHit ? streamHit.snapPoint : e.point;
            let { l5, l7, l11 } = findBasinsAtPoint(lookupPoint);

            if (streamHit && (!l5 || !l7 || !l11)) {
                const raw = findBasinsAtPoint(e.point);
                if (!l5) l5 = raw.l5;
                if (!l7) l7 = raw.l7;
                if (!l11) l11 = raw.l11;
            }

            if (streamHit) {
                const streamFeat = streamHit.feat;
                const props = streamFeat.properties;
                const arcId = streamFeat.layer.id.replace('streams-base-', '');
                const arcInfo = ARCHIVE_BY_ID[arcId];

                state.lastClicked = {
                    min_w: Number(props.min_w),
                    max_w: Number(props.max_w),
                    up: props.up ?? 0,
                    sourceLabel: arcInfo ? arcInfo.label : arcId,
                    l5,
                    l7,
                    l11,
                    clickedBasinDirectly: false,
                    usedL11Fallback: false,
                    basinStatus: ''
                };
                applySelectionFilters();
            } else if (l5) {
                const outlinesVisible = !!document.getElementById('ws-outline-l5')?.checked;
                if (outlinesVisible || (l5.min_w === 0 && l5.max_w === 0)) {
                    state.lastClicked = {
                        min_w: l5.min_w,
                        max_w: l5.max_w,
                        up: 0,
                        sourceLabel: 'L5 Basin',
                        l5,
                        l7: null,
                        l11: null,
                        clickedBasinDirectly: true,
                        usedL11Fallback: false,
                        basinStatus: ''
                    };
                    applySelectionFilters();
                }
            }
        });

        // Upgrade from enclosing L11 fallback to exact matches once higher-zoom tiles load
        map.on('moveend', () => {
            if (!state.visible || !state.lastClicked || state.lastClicked.clickedBasinDirectly || !state.lastClicked.usedL11Fallback) return;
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
            if (state.visible) updateTierBadge();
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

        document.getElementById('ws-btn-clear')?.addEventListener('click', () => {
            window.clearWatershedSelection();
        });

        syncModeButtonsUI();
    }

    /*********************************************************************
     * PUBLIC API (CALLED BY index.html & map_app.js)
     *********************************************************************/
    window.isOpenWatershedVisible = function () {
        return !!state.visible;
    };

    window.clearWatershedSelection = function () {
        state.lastClicked = null;
        applySelectionFilters();
    };

    window.toggleWatershedLayer = function (checked) {
        state.visible = !!checked;
        const mapEl = document.getElementById('map');
        if (mapEl) mapEl.classList.toggle('cursor-watershed-map', state.visible);

        if (typeof map === 'undefined' || !map) return;

        const apply = () => {
            if (state.visible) {
                ensureSourcesAndLayers();
                bindMapEventsOnce();
                updateTierBadge();
            }
            syncLayerVisibilities();
        };

        if (map.loaded()) {
            apply();
        } else {
            map.once('load', apply);
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindUIControls, { once: true });
    } else {
        bindUIControls();
    }
})();