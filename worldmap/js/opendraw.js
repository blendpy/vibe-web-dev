/*************************************************************************
 * opendraw.js
 * Map-Native GeoJSON Drawing, Text & Selection Studio for MapLibre GL JS v5
 * Works seamlessly on both 3D Globe and 2D Mercator without requiring
 * external glyph servers or CORS-restricted assets.
 *************************************************************************/
(function () {
    'use strict';

    const EARTH_RADIUS_KM = 6371.0;
    const DEG2RAD = Math.PI / 180;
    const RAD2DEG = 180 / Math.PI;

    const DRAW_SRC_FEATURES = 'src-draw-features';
    const DRAW_SRC_PREVIEW = 'src-draw-preview';
    const DRAW_SRC_SELECT = 'src-draw-select';

    const DRAW_LYR_FILL = 'lyr-draw-fill';
    const DRAW_LYR_LINE = 'lyr-draw-line';
    const DRAW_LYR_LINE_DASHED = 'lyr-draw-line-dashed';
    const DRAW_LYR_POINTS = 'lyr-draw-points';
    const DRAW_LYR_LABELS = 'lyr-draw-labels';
    const DRAW_LYR_PREVIEW_FILL = 'lyr-draw-preview-fill';
    const DRAW_LYR_PREVIEW_LINE = 'lyr-draw-preview-line';
    const DRAW_LYR_PREVIEW_PTS = 'lyr-draw-preview-pts';
    const DRAW_LYR_SELECT_LINE = 'lyr-draw-select-line';
    const DRAW_LYR_SELECT_PT = 'lyr-draw-select-pt';

    const PICK_LAYERS = [
        DRAW_LYR_LABELS,
        DRAW_LYR_POINTS,
        DRAW_LYR_LINE,
        DRAW_LYR_LINE_DASHED,
        DRAW_LYR_FILL
    ];

    const QUICK_COLORS = [
        '#ef4444', '#f97316', '#facc15', '#22c55e',
        '#06b6d4', '#3b82f6', '#a855f7', '#ec4899',
        '#ffffff', '#0f172a'
    ];

    const QUICK_EMOJIS = [
        '📍', '📌', '⭐', '🚩', '🎯', '⚠️', '🏠', '🏕️',
        '🏔️', '🌋', '🌊', '🌪️', '🔥', '🧭', '✈️', '🚢',
        '🛰️', '🚀', '🚗', '🚂', '⚓', '🏖️', '🌲', '📷',
        '🇺🇸', '🇨🇦', '🇲🇽', '🇪🇺', '🇬🇧', '🇯🇵', '🇨🇳', '🇦🇺'
    ];

    const state = {
        initialized: false,
        mapReady: false,
        subTab: 'draw',          // 'draw' | 'text' | 'select'
        tool: 'pan',             // 'pan' | 'freehand' | 'line' | 'arrow' | 'polygon' | 'rect' | 'circle' | 'point' | 'text' | 'emoji' | 'select'
        visible: true,
        features: [],            // Array of internal draw items
        selectedId: null,
        nextId: 1,
        undoStack: [],
        redoStack: [],

        // Current Draw style
        strokeColor: '#ef4444',
        fillColor: '#38bdf8',
        fillEnabled: true,
        fillOpacity: 0.25,
        strokeWidth: 3,
        dashed: false,
        pointRadius: 6,

        // Current Text / Emoji style
        textValue: 'Map Label',
        textColor: '#ffffff',
        textBgEnabled: true,
        textBgColor: '#0f172a',
        textSize: 15,
        textBold: true,
        selectedEmoji: '📍',
        emojiSize: 28,

        // Interactive gesture state
        isPointerDown: false,
        dragStartLngLat: null,
        dragLastLngLat: null,
        dragMoved: false,
        freehandPts: [],
        freehandLastPx: null,
        polyVertices: [],
        cursorLngLat: null,
        movingSelected: false,
        suppressNextClickUntil: 0,

        // Sprite cache: featureId -> active map image name
        spriteMap: new Map()
    };

    // ---------------------------------------------------------------------
    // Utilities & Geodesic Math
    // ---------------------------------------------------------------------

    function notify(msg, isError = false) {
        if (typeof showStatus === 'function') {
            showStatus(msg, isError);
        }
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function haversineKm(a, b) {
        const dLat = (b[1] - a[1]) * DEG2RAD;
        const dLon = (b[0] - a[0]) * DEG2RAD;
        const lat1 = a[1] * DEG2RAD;
        const lat2 = b[1] * DEG2RAD;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
        return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
    }

    function pathLengthKm(coords) {
        let total = 0;
        for (let i = 1; i < coords.length; i++) {
            total += haversineKm(coords[i - 1], coords[i]);
        }
        return total;
    }

    function polygonAreaKm2(ring) {
        if (!ring || ring.length < 4) return 0;
        // Spherical excess approximation for geographic polygon area
        let sum = 0;
        for (let i = 0; i < ring.length - 1; i++) {
            const p1 = ring[i];
            const p2 = ring[i + 1];
            sum += ((p2[0] - p1[0]) * DEG2RAD) * (2 + Math.sin(p1[1] * DEG2RAD) + Math.sin(p2[1] * DEG2RAD));
        }
        return Math.abs(sum * EARTH_RADIUS_KM * EARTH_RADIUS_KM / 2);
    }

    function formatDist(km) {
        const mi = km * 0.621371;
        if (km < 1) return `${Math.round(km * 1000).toLocaleString()} m (${Math.round(mi * 5280).toLocaleString()} ft)`;
        return `${km.toFixed(km < 50 ? 2 : 1)} km (${mi.toFixed(mi < 50 ? 2 : 1)} mi)`;
    }

    function formatArea(km2) {
        const mi2 = km2 * 0.386102;
        if (km2 < 1) return `${km2.toFixed(3)} km²`;
        return `${Math.round(km2).toLocaleString()} km² (${Math.round(mi2).toLocaleString()} mi²)`;
    }

    function destPoint(lon, lat, bearingRad, distKm) {
        const angDist = distKm / EARTH_RADIUS_KM;
        const phi1 = lat * DEG2RAD;
        const lam1 = lon * DEG2RAD;
        const sinPhi1 = Math.sin(phi1);
        const cosPhi1 = Math.cos(phi1);
        const sinD = Math.sin(angDist);
        const cosD = Math.cos(angDist);

        const sinPhi2 = sinPhi1 * cosD + cosPhi1 * sinD * Math.cos(bearingRad);
        const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
        const y = Math.sin(bearingRad) * sinD * cosPhi1;
        const x = cosD - sinPhi1 * sinPhi2;
        const lam2 = lam1 + Math.atan2(y, x);

        let outLon = lam2 * RAD2DEG;
        // Keep longitude continuous with center lon so circles don't split across ±180°
        while (outLon - lon > 180) outLon -= 360;
        while (outLon - lon < -180) outLon += 360;
        return [outLon, phi2 * RAD2DEG];
    }

    function bearingRad(a, b) {
        const phi1 = a[1] * DEG2RAD;
        const phi2 = b[1] * DEG2RAD;
        const dLam = (b[0] - a[0]) * DEG2RAD;
        const y = Math.sin(dLam) * Math.cos(phi2);
        const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
        return Math.atan2(y, x);
    }

    function buildGeodesicCircleRing(center, radiusKm, steps = 64) {
        const rKm = Math.max(0.05, Math.min(radiusKm, 19500));
        const ring = [];
        for (let i = 0; i <= steps; i++) {
            const brng = (2 * Math.PI * i) / steps;
            ring.push(destPoint(center[0], center[1], brng, rKm));
        }
        return ring;
    }

    function buildRectRing(a, b) {
        const minLon = Math.min(a[0], b[0]);
        const maxLon = Math.max(a[0], b[0]);
        const minLat = Math.min(a[1], b[1]);
        const maxLat = Math.max(a[1], b[1]);
        return [
            [minLon, minLat],
            [maxLon, minLat],
            [maxLon, maxLat],
            [minLon, maxLat],
            [minLon, minLat]
        ];
    }

    function buildArrowGeometry(start, end) {
        const distKm = haversineKm(start, end);
        if (distKm < 0.005) {
            return { type: 'LineString', coordinates: [start, end] };
        }
        const revBrng = bearingRad(end, start);
        const headKm = Math.max(0.05, Math.min(distKm * 0.22, 650));
        const wingAngle = 28 * DEG2RAD;
        const leftWing = destPoint(end[0], end[1], revBrng - wingAngle, headKm);
        const rightWing = destPoint(end[0], end[1], revBrng + wingAngle, headKm);

        return {
            type: 'MultiLineString',
            coordinates: [
                [start, end],
                [leftWing, end, rightWing]
            ]
        };
    }

    function shiftCoords(coords, dLon, dLat) {
        if (typeof coords[0] === 'number') {
            return [coords[0] + dLon, Math.max(-89.9, Math.min(89.9, coords[1] + dLat))];
        }
        return coords.map((c) => shiftCoords(c, dLon, dLat));
    }

    function featureCenter(item) {
        const g = item.geometry;
        if (g.type === 'Point') return g.coordinates;
        let pts = [];
        if (g.type === 'LineString') pts = g.coordinates;
        else if (g.type === 'MultiLineString' || g.type === 'Polygon') pts = g.coordinates[0] || [];
        else if (g.type === 'MultiPolygon') pts = (g.coordinates[0] && g.coordinates[0][0]) || [];
        if (!pts.length) return [0, 0];
        let sx = 0, sy = 0;
        for (const p of pts) { sx += p[0]; sy += p[1]; }
        return [sx / pts.length, sy / pts.length];
    }

    // ---------------------------------------------------------------------
    // Canvas-Baked Sprites for Text Labels & Emoji Pins (Zero Glyph Server!)
    // ---------------------------------------------------------------------

    function bakeLabelSprite(item) {
        if (!state.mapReady || typeof map === 'undefined') return '';

        const prevName = state.spriteMap.get(item.id);
        item.rev = (item.rev || 0) + 1;
        const iconName = `opendraw-lbl-${item.id}-${item.rev}`;

        const scale = 2; // Retina crispness
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        if (item.drawType === 'emoji') {
            const px = Math.max(16, Math.min(64, item.emojiSize || 28));
            const size = Math.ceil((px + 14) * scale);
            canvas.width = size;
            canvas.height = size;
            ctx.scale(scale, scale);
            const half = (px + 14) / 2;

            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `${px}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
            ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
            ctx.shadowBlur = 4;
            ctx.fillText(item.emoji || '📍', half, half + 1);
        } else {
            const text = (item.text || 'Label').trim() || 'Label';
            const lines = text.split('\n');
            const fontSize = Math.max(10, Math.min(48, item.textSize || 15));
            const weight = item.textBold ? '700' : '500';
            const fontSpec = `${weight} ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;

            ctx.font = fontSpec;
            let maxW = 0;
            for (const ln of lines) {
                maxW = Math.max(maxW, ctx.measureText(ln).width);
            }
            const lineH = Math.round(fontSize * 1.28);
            const padX = item.textBgEnabled ? 10 : 6;
            const padY = item.textBgEnabled ? 6 : 4;
            const boxW = Math.ceil(maxW + padX * 2);
            const boxH = Math.ceil(lines.length * lineH + padY * 2);

            canvas.width = (boxW + 8) * scale;
            canvas.height = (boxH + 8) * scale;
            ctx.scale(scale, scale);

            const ox = 4;
            const oy = 4;

            if (item.textBgEnabled) {
                ctx.fillStyle = item.textBgColor || '#0f172a';
                ctx.globalAlpha = 0.86;
                ctx.beginPath();
                ctx.roundRect(ox, oy, boxW, boxH, 6);
                ctx.fill();
                ctx.globalAlpha = 1.0;
                ctx.strokeStyle = 'rgba(255,255,255,0.35)';
                ctx.lineWidth = 1.2;
                ctx.stroke();
            }

            ctx.font = fontSpec;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';

            for (let i = 0; i < lines.length; i++) {
                const cy = oy + padY + lineH * i + lineH / 2;
                const cx = ox + boxW / 2;
                if (!item.textBgEnabled) {
                    ctx.strokeStyle = 'rgba(15, 23, 42, 0.92)';
                    ctx.lineWidth = 3.5;
                    ctx.lineJoin = 'round';
                    ctx.strokeText(lines[i], cx, cy);
                }
                ctx.fillStyle = item.textColor || '#ffffff';
                ctx.fillText(lines[i], cx, cy);
            }
        }

        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        map.addImage(iconName, imgData, { pixelRatio: scale });
        state.spriteMap.set(item.id, iconName);

        if (prevName && map.hasImage(prevName)) {
            try { map.removeImage(prevName); } catch (_) {}
        }
        return iconName;
    }

    function clearUnusedSprites() {
        if (!state.mapReady || typeof map === 'undefined') return;
        const activeIds = new Set(state.features.map((f) => f.id));
        for (const [id, iconName] of state.spriteMap.entries()) {
            if (!activeIds.has(id)) {
                if (map.hasImage(iconName)) {
                    try { map.removeImage(iconName); } catch (_) {}
                }
                state.spriteMap.delete(id);
            }
        }
    }

    // ---------------------------------------------------------------------
    // Undo / Redo & Feature Sync to MapLibre
    // ---------------------------------------------------------------------

    function pushUndoSnapshot() {
        state.undoStack.push(JSON.stringify(state.features));
        if (state.undoStack.length > 40) state.undoStack.shift();
        state.redoStack = [];
        updateUndoButtons();
    }

    function undoDraw() {
        if (!state.undoStack.length) return;
        state.redoStack.push(JSON.stringify(state.features));
        state.features = JSON.parse(state.undoStack.pop());
        if (state.selectedId && !getSelectedItem()) state.selectedId = null;
        rebuildAllSpritesAndRender();
        updateUndoButtons();
        notify('Undid last drawing change.');
    }

    function redoDraw() {
        if (!state.redoStack.length) return;
        state.undoStack.push(JSON.stringify(state.features));
        state.features = JSON.parse(state.redoStack.pop());
        if (state.selectedId && !getSelectedItem()) state.selectedId = null;
        rebuildAllSpritesAndRender();
        updateUndoButtons();
        notify('Redid drawing change.');
    }

    function updateUndoButtons() {
        const uBtn = document.getElementById('od-btn-undo');
        const rBtn = document.getElementById('od-btn-redo');
        if (uBtn) uBtn.disabled = state.undoStack.length === 0;
        if (rBtn) rBtn.disabled = state.redoStack.length === 0;
    }

    function getSelectedItem() {
        return state.features.find((f) => f.id === state.selectedId) || null;
    }

    function itemToMapFeature(item) {
        const isPoly = item.geometry.type === 'Polygon' || item.geometry.type === 'MultiPolygon';
        const isLine = item.geometry.type === 'LineString' || item.geometry.type === 'MultiLineString';
        const isLabel = item.drawType === 'text' || item.drawType === 'emoji';
        const isPoint = item.drawType === 'point';

        let iconId = '';
        if (isLabel) {
            iconId = state.spriteMap.get(item.id) || bakeLabelSprite(item);
        }

        return {
            type: 'Feature',
            geometry: item.geometry,
            properties: {
                _id: item.id,
                _kind: isLabel ? 'label' : (isPoint ? 'point' : (isPoly ? 'polygon' : 'line')),
                _hasFill: isPoly && !!item.fillEnabled,
                _hasStroke: isPoly || isLine,
                _iconId: iconId,
                drawType: item.drawType,
                strokeColor: item.strokeColor || '#ef4444',
                fillColor: item.fillColor || '#38bdf8',
                fillOpacity: typeof item.fillOpacity === 'number' ? item.fillOpacity : 0.25,
                strokeWidth: typeof item.strokeWidth === 'number' ? item.strokeWidth : 3,
                dashed: !!item.dashed,
                pointRadius: item.pointRadius || 6
            }
        };
    }

    function syncDrawSources() {
        if (!state.mapReady || !map.getSource(DRAW_SRC_FEATURES)) return;

        const fc = {
            type: 'FeatureCollection',
            features: state.features.map(itemToMapFeature)
        };
        map.getSource(DRAW_SRC_FEATURES).setData(fc);

        const sel = getSelectedItem();
        const selFc = {
            type: 'FeatureCollection',
            features: sel ? [itemToMapFeature(sel)] : []
        };
        map.getSource(DRAW_SRC_SELECT).setData(selFc);

        refreshSelectInspector();
        refreshFeatureCountBadge();
    }

    function rebuildAllSpritesAndRender() {
        clearUnusedSprites();
        for (const item of state.features) {
            if (item.drawType === 'text' || item.drawType === 'emoji') {
                bakeLabelSprite(item);
            }
        }
        syncDrawSources();
    }

    function setPreviewFeatures(features) {
        if (!state.mapReady || !map.getSource(DRAW_SRC_PREVIEW)) return;
        map.getSource(DRAW_SRC_PREVIEW).setData({
            type: 'FeatureCollection',
            features: features || []
        });
    }

    function setDrawVisibility(vis) {
        state.visible = !!vis;
        if (!state.mapReady) return;
        const v = state.visible ? 'visible' : 'none';
        [
            DRAW_LYR_FILL, DRAW_LYR_LINE, DRAW_LYR_LINE_DASHED,
            DRAW_LYR_POINTS, DRAW_LYR_LABELS,
            DRAW_LYR_SELECT_LINE, DRAW_LYR_SELECT_PT
        ].forEach((id) => {
            if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', v);
        });
        const chk = document.getElementById('od-toggle-visible');
        if (chk && chk.checked !== state.visible) chk.checked = state.visible;
    }

    function ensureDrawLayers() {
        if (typeof map === 'undefined' || !map) return false;
        if (map.getSource(DRAW_SRC_FEATURES)) {
            state.mapReady = true;
            return true;
        }

        const emptyFc = { type: 'FeatureCollection', features: [] };
        map.addSource(DRAW_SRC_FEATURES, { type: 'geojson', data: emptyFc });
        map.addSource(DRAW_SRC_PREVIEW, { type: 'geojson', data: emptyFc });
        map.addSource(DRAW_SRC_SELECT, { type: 'geojson', data: emptyFc });

        // 1. Committed Polygon Fills
        map.addLayer({
            id: DRAW_LYR_FILL,
            type: 'fill',
            source: DRAW_SRC_FEATURES,
            filter: ['==', ['get', '_hasFill'], true],
            paint: {
                'fill-color': ['coalesce', ['get', 'fillColor'], '#38bdf8'],
                'fill-opacity': ['coalesce', ['get', 'fillOpacity'], 0.25]
            }
        });

        // 2. Selection Glow (Lines & Polygons)
        map.addLayer({
            id: DRAW_LYR_SELECT_LINE,
            type: 'line',
            source: DRAW_SRC_SELECT,
            filter: ['==', ['get', '_hasStroke'], true],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
                'line-color': '#38bdf8',
                'line-width': ['+', ['coalesce', ['get', 'strokeWidth'], 3], 6],
                'line-opacity': 0.55
            }
        });

        // 3. Committed Solid Lines & Polygon Outlines
        map.addLayer({
            id: DRAW_LYR_LINE,
            type: 'line',
            source: DRAW_SRC_FEATURES,
            filter: ['all', ['==', ['get', '_hasStroke'], true], ['!=', ['get', 'dashed'], true]],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
                'line-color': ['coalesce', ['get', 'strokeColor'], '#ef4444'],
                'line-width': ['coalesce', ['get', 'strokeWidth'], 3],
                'line-opacity': 0.95
            }
        });

        // 4. Committed Dashed Lines & Polygon Outlines
        map.addLayer({
            id: DRAW_LYR_LINE_DASHED,
            type: 'line',
            source: DRAW_SRC_FEATURES,
            filter: ['all', ['==', ['get', '_hasStroke'], true], ['==', ['get', 'dashed'], true]],
            layout: { 'line-cap': 'butt', 'line-join': 'round' },
            paint: {
                'line-color': ['coalesce', ['get', 'strokeColor'], '#ef4444'],
                'line-width': ['coalesce', ['get', 'strokeWidth'], 3],
                'line-dasharray': [5, 3],
                'line-opacity': 0.95
            }
        });

        // 5. Selection Ring (Points & Labels)
        map.addLayer({
            id: DRAW_LYR_SELECT_PT,
            type: 'circle',
            source: DRAW_SRC_SELECT,
            filter: ['in', ['get', '_kind'], ['literal', ['point', 'label']]],
            paint: {
                'circle-radius': 16,
                'circle-color': 'rgba(56, 189, 248, 0.22)',
                'circle-stroke-color': '#38bdf8',
                'circle-stroke-width': 2.5
            }
        });

        // 6. Committed Point Markers
        map.addLayer({
            id: DRAW_LYR_POINTS,
            type: 'circle',
            source: DRAW_SRC_FEATURES,
            filter: ['==', ['get', '_kind'], 'point'],
            paint: {
                'circle-radius': ['coalesce', ['get', 'pointRadius'], 6],
                'circle-color': ['coalesce', ['get', 'strokeColor'], '#ef4444'],
                'circle-stroke-color': '#ffffff',
                'circle-stroke-width': 2
            }
        });

        // 7. Committed Canvas-Baked Text & Emoji Labels
        map.addLayer({
            id: DRAW_LYR_LABELS,
            type: 'symbol',
            source: DRAW_SRC_FEATURES,
            filter: ['==', ['get', '_kind'], 'label'],
            layout: {
                'icon-image': ['get', '_iconId'],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true
            }
        });

        // 8. Live Drawing Preview Layers
        map.addLayer({
            id: DRAW_LYR_PREVIEW_FILL,
            type: 'fill',
            source: DRAW_SRC_PREVIEW,
            filter: ['==', ['geometry-type'], 'Polygon'],
            paint: {
                'fill-color': ['coalesce', ['get', 'fillColor'], '#38bdf8'],
                'fill-opacity': 0.2
            }
        });

        map.addLayer({
            id: DRAW_LYR_PREVIEW_LINE,
            type: 'line',
            source: DRAW_SRC_PREVIEW,
            filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString', 'Polygon']]],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
                'line-color': ['coalesce', ['get', 'strokeColor'], '#ef4444'],
                'line-width': ['coalesce', ['get', 'strokeWidth'], 3],
                'line-dasharray': [3, 2],
                'line-opacity': 0.9
            }
        });

        map.addLayer({
            id: DRAW_LYR_PREVIEW_PTS,
            type: 'circle',
            source: DRAW_SRC_PREVIEW,
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
                'circle-radius': 4.5,
                'circle-color': '#ffffff',
                'circle-stroke-color': '#0284c7',
                'circle-stroke-width': 2
            }
        });

        state.mapReady = true;
        rebuildAllSpritesAndRender();
        return true;
    }

    function raiseDrawLayersToTop() {
        if (!state.mapReady) return;
        [
            DRAW_LYR_FILL, DRAW_LYR_SELECT_LINE, DRAW_LYR_LINE, DRAW_LYR_LINE_DASHED,
            DRAW_LYR_SELECT_PT, DRAW_LYR_POINTS, DRAW_LYR_LABELS,
            DRAW_LYR_PREVIEW_FILL, DRAW_LYR_PREVIEW_LINE, DRAW_LYR_PREVIEW_PTS
        ].forEach((id) => {
            if (map.getLayer(id)) {
                try { map.moveLayer(id); } catch (_) {}
            }
        });
    }

    // ---------------------------------------------------------------------
    // Tool & Sub-Tab Management
    // ---------------------------------------------------------------------

    function isDrawPanelOpen() {
        const panel = document.getElementById('tab-panel-draw');
        return !!panel && !panel.classList.contains('hidden');
    }

    function cancelActiveSketch() {
        state.isPointerDown = false;
        state.movingSelected = false;
        state.dragStartLngLat = null;
        state.dragLastLngLat = null;
        state.freehandPts = [];
        state.freehandLastPx = null;
        state.polyVertices = [];
        state.cursorLngLat = null;
        setPreviewFeatures([]);
        if (typeof map !== 'undefined' && map && map.dragPan) {
            map.dragPan.enable();
        }
        updatePolyActionBar();
    }

    function setDrawSubTab(subTab) {
        cancelActiveSketch();
        state.subTab = subTab;

        ['draw', 'text', 'select'].forEach((t) => {
            const btn = document.getElementById(`od-subtab-${t}`);
            const pane = document.getElementById(`od-pane-${t}`);
            if (pane) pane.classList.toggle('hidden', t !== subTab);
            if (btn) {
                btn.className = t === subTab
                    ? 'flex-1 py-1.5 rounded-md bg-sky-600 text-white font-bold shadow-sm text-[11px] flex items-center justify-center gap-1 transition-all'
                    : 'flex-1 py-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 font-semibold text-[11px] flex items-center justify-center gap-1 transition-all';
            }
        });

        if (subTab === 'text' && state.tool !== 'text' && state.tool !== 'emoji') {
            setDrawTool('text');
        } else if (subTab === 'select') {
            setDrawTool('select');
            refreshSelectInspector();
        } else if (subTab === 'draw' && (state.tool === 'text' || state.tool === 'emoji' || state.tool === 'select')) {
            setDrawTool('pan');
        }
    }

    function setDrawTool(tool) {
        cancelActiveSketch();
        state.tool = tool;

        // Ensure draw layers exist and sit above overlays whenever a tool is armed
        if (tool !== 'pan') {
            ensureDrawLayers();
            raiseDrawLayersToTop();
            if (!state.visible) setDrawVisibility(true);
        }

        // Update active tool button highlight
        document.querySelectorAll('.od-tool-btn').forEach((btn) => {
            const active = btn.dataset.tool === tool;
            btn.classList.toggle('bg-sky-600', active);
            btn.classList.toggle('text-white', active);
            btn.classList.toggle('border-sky-600', active);
            btn.classList.toggle('shadow-sm', active);
            btn.classList.toggle('bg-white', !active);
            btn.classList.toggle('text-slate-700', !active);
            btn.classList.toggle('border-slate-300', !active);
        });

        // Update map cursor
        if (typeof map !== 'undefined' && map && map.getCanvas) {
            const canvas = map.getCanvas();
            if (tool === 'pan') canvas.style.cursor = '';
            else if (tool === 'select') canvas.style.cursor = 'pointer';
            else canvas.style.cursor = 'crosshair';
        }

        const hintEl = document.getElementById('od-tool-hint');
        const hints = {
            pan: 'Pan mode: move the map normally. Choose any tool above to draw.',
            freehand: 'Click and drag on the map to sketch a freehand path.',
            line: 'Click points on the map to build a path. Double-click or press Enter to finish.',
            arrow: 'Click and drag from tail to tip to draw a directional arrow.',
            polygon: 'Click corners on the map to outline a polygon. Double-click or press Enter to close.',
            rect: 'Click and drag diagonally to draw a geographic rectangle.',
            circle: 'Click center and drag outward to draw a geodesic circle.',
            point: 'Click anywhere on the map to drop a colored marker point.',
            text: 'Type your text below, then click anywhere on the map to place it.',
            emoji: 'Pick an emoji or flag below, then click anywhere on the map to stamp it.',
            select: 'Click any drawing to select & edit it. Drag a selected item on the map to move it.'
        };
        if (hintEl) hintEl.textContent = hints[tool] || '';

        updatePolyActionBar();
    }

    function updatePolyActionBar() {
        const bar = document.getElementById('od-poly-actions');
        if (!bar) return;
        const show = (state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length > 0;
        bar.classList.toggle('hidden', !show);
    }

    // ---------------------------------------------------------------------
    // Committing Features
    // ---------------------------------------------------------------------

    function addFeature(item, selectAfter = false) {
        pushUndoSnapshot();
        item.id = `d${state.nextId++}`;
        item.rev = 0;
        state.features.push(item);

        if (item.drawType === 'text' || item.drawType === 'emoji') {
            bakeLabelSprite(item);
        }
        if (selectAfter) {
            state.selectedId = item.id;
        }
        syncDrawSources();
        return item;
    }

    function finishMultiPointSketch() {
        const pts = state.polyVertices;
        if (state.tool === 'line' && pts.length >= 2) {
            const dist = pathLengthKm(pts);
            addFeature({
                drawType: 'line',
                name: `Path (${formatDist(dist)})`,
                geometry: { type: 'LineString', coordinates: pts.slice() },
                strokeColor: state.strokeColor,
                strokeWidth: state.strokeWidth,
                dashed: state.dashed
            });
            notify(`Added path — ${formatDist(dist)}.`);
        } else if (state.tool === 'polygon' && pts.length >= 3) {
            const ring = pts.concat([pts[0]]);
            const area = polygonAreaKm2(ring);
            addFeature({
                drawType: 'polygon',
                name: `Polygon (${formatArea(area)})`,
                geometry: { type: 'Polygon', coordinates: [ring] },
                strokeColor: state.strokeColor,
                fillColor: state.fillColor,
                fillEnabled: state.fillEnabled,
                fillOpacity: state.fillOpacity,
                strokeWidth: state.strokeWidth,
                dashed: state.dashed
            });
            notify(`Added polygon — ${formatArea(area)}.`);
        }
        cancelActiveSketch();
    }

    function updateMultiPointPreview() {
        const pts = state.polyVertices;
        if (!pts.length) {
            setPreviewFeatures([]);
            return;
        }
        const livePts = state.cursorLngLat ? pts.concat([state.cursorLngLat]) : pts.slice();
        const feats = [];

        if (state.tool === 'polygon' && livePts.length >= 3) {
            feats.push({
                type: 'Feature',
                geometry: { type: 'Polygon', coordinates: [livePts.concat([livePts[0]])] },
                properties: {
                    strokeColor: state.strokeColor,
                    fillColor: state.fillColor,
                    strokeWidth: state.strokeWidth
                }
            });
        } else if (livePts.length >= 2) {
            feats.push({
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: livePts },
                properties: {
                    strokeColor: state.strokeColor,
                    strokeWidth: state.strokeWidth
                }
            });
        }

        for (const p of pts) {
            feats.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: p },
                properties: {}
            });
        }
        setPreviewFeatures(feats);
    }

    // ---------------------------------------------------------------------
    // Map Pointer Event Handlers
    // ---------------------------------------------------------------------

    function queryDrawFeatureAt(point) {
        if (!state.mapReady || !state.visible) return null;
        const activeLayers = PICK_LAYERS.filter((id) => map.getLayer(id));
        if (!activeLayers.length) return null;

        const pad = 10;
        const hits = map.queryRenderedFeatures(
            [[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]],
            { layers: activeLayers }
        );
        if (!hits.length) return null;
        const id = hits[0].properties && hits[0].properties._id;
        return state.features.find((f) => f.id === id) || null;
    }

    function bindMapEvents() {
        const dragTools = new Set(['freehand', 'arrow', 'rect', 'circle']);

        map.on('mousedown', (e) => {
            if (!isDrawPanelOpen() || e.originalEvent.button !== 0) return;

            if (state.tool === 'select') {
                const hit = queryDrawFeatureAt(e.point);
                if (hit && hit.id === state.selectedId) {
                    // Drag-to-move currently selected item
                    state.movingSelected = true;
                    state.dragLastLngLat = [e.lngLat.lng, e.lngLat.lat];
                    state.dragMoved = false;
                    map.dragPan.disable();
                    e.preventDefault();
                }
                return;
            }

            if (dragTools.has(state.tool)) {
                state.isPointerDown = true;
                state.dragStartLngLat = [e.lngLat.lng, e.lngLat.lat];
                state.dragLastLngLat = [e.lngLat.lng, e.lngLat.lat];
                state.dragMoved = false;
                if (state.tool === 'freehand') {
                    state.freehandPts = [[e.lngLat.lng, e.lngLat.lat]];
                    state.freehandLastPx = e.point;
                }
                map.dragPan.disable();
                e.preventDefault();
            }
        });

        map.on('mousemove', (e) => {
            if (!isDrawPanelOpen()) return;
            const cur = [e.lngLat.lng, e.lngLat.lat];

            if (state.movingSelected && state.dragLastLngLat) {
                const sel = getSelectedItem();
                if (!sel) return;
                if (!state.dragMoved) {
                    pushUndoSnapshot();
                    state.dragMoved = true;
                }
                const dLon = cur[0] - state.dragLastLngLat[0];
                const dLat = cur[1] - state.dragLastLngLat[1];
                sel.geometry.coordinates = shiftCoords(sel.geometry.coordinates, dLon, dLat);
                if (sel.center) {
                    sel.center = [sel.center[0] + dLon, Math.max(-89.9, Math.min(89.9, sel.center[1] + dLat))];
                }
                state.dragLastLngLat = cur;
                syncDrawSources();
                return;
            }

            if (state.isPointerDown && state.dragStartLngLat) {
                state.dragMoved = true;
                state.dragLastLngLat = cur;

                if (state.tool === 'freehand') {
                    const dx = e.point.x - state.freehandLastPx.x;
                    const dy = e.point.y - state.freehandLastPx.y;
                    if (dx * dx + dy * dy >= 16) { // >= 4px step keeps vertices clean
                        state.freehandPts.push(cur);
                        state.freehandLastPx = e.point;
                        setPreviewFeatures([{
                            type: 'Feature',
                            geometry: { type: 'LineString', coordinates: state.freehandPts },
                            properties: { strokeColor: state.strokeColor, strokeWidth: state.strokeWidth }
                        }]);
                    }
                } else if (state.tool === 'arrow') {
                    setPreviewFeatures([{
                        type: 'Feature',
                        geometry: buildArrowGeometry(state.dragStartLngLat, cur),
                        properties: { strokeColor: state.strokeColor, strokeWidth: state.strokeWidth }
                    }]);
                } else if (state.tool === 'rect') {
                    setPreviewFeatures([{
                        type: 'Feature',
                        geometry: { type: 'Polygon', coordinates: [buildRectRing(state.dragStartLngLat, cur)] },
                        properties: { strokeColor: state.strokeColor, fillColor: state.fillColor, strokeWidth: state.strokeWidth }
                    }]);
                } else if (state.tool === 'circle') {
                    const rKm = haversineKm(state.dragStartLngLat, cur);
                    setPreviewFeatures([{
                        type: 'Feature',
                        geometry: { type: 'Polygon', coordinates: [buildGeodesicCircleRing(state.dragStartLngLat, rKm, 64)] },
                        properties: { strokeColor: state.strokeColor, fillColor: state.fillColor, strokeWidth: state.strokeWidth }
                    }]);
                }
                return;
            }

            if ((state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length > 0) {
                state.cursorLngLat = cur;
                updateMultiPointPreview();
            }
        });

        function finishDragGesture() {
            if (state.movingSelected) {
                state.movingSelected = false;
                state.dragLastLngLat = null;
                map.dragPan.enable();
                if (state.dragMoved) {
                    state.suppressNextClickUntil = Date.now() + 180;
                }
                return;
            }

            if (!state.isPointerDown || !state.dragStartLngLat) return;
            const start = state.dragStartLngLat;
            const end = state.dragLastLngLat || start;
            const moved = state.dragMoved;

            state.isPointerDown = false;
            state.dragStartLngLat = null;
            state.dragLastLngLat = null;
            map.dragPan.enable();
            setPreviewFeatures([]);

            if (!moved) return;
            state.suppressNextClickUntil = Date.now() + 180;

            if (state.tool === 'freehand' && state.freehandPts.length >= 2) {
                const dist = pathLengthKm(state.freehandPts);
                addFeature({
                    drawType: 'freehand',
                    name: `Sketch (${formatDist(dist)})`,
                    geometry: { type: 'LineString', coordinates: state.freehandPts.slice() },
                    strokeColor: state.strokeColor,
                    strokeWidth: state.strokeWidth,
                    dashed: state.dashed
                });
                notify(`Added freehand sketch — ${formatDist(dist)}.`);
            } else if (state.tool === 'arrow') {
                const dist = haversineKm(start, end);
                if (dist > 0.005) {
                    addFeature({
                        drawType: 'arrow',
                        name: `Arrow (${formatDist(dist)})`,
                        geometry: buildArrowGeometry(start, end),
                        strokeColor: state.strokeColor,
                        strokeWidth: state.strokeWidth,
                        dashed: state.dashed
                    });
                    notify(`Added arrow — ${formatDist(dist)}.`);
                }
            } else if (state.tool === 'rect') {
                const ring = buildRectRing(start, end);
                const area = polygonAreaKm2(ring);
                if (area > 0.0001) {
                    addFeature({
                        drawType: 'rect',
                        name: `Rectangle (${formatArea(area)})`,
                        geometry: { type: 'Polygon', coordinates: [ring] },
                        strokeColor: state.strokeColor,
                        fillColor: state.fillColor,
                        fillEnabled: state.fillEnabled,
                        fillOpacity: state.fillOpacity,
                        strokeWidth: state.strokeWidth,
                        dashed: state.dashed
                    });
                    notify(`Added rectangle — ${formatArea(area)}.`);
                }
            } else if (state.tool === 'circle') {
                const rKm = haversineKm(start, end);
                if (rKm > 0.05) {
                    const ring = buildGeodesicCircleRing(start, rKm, 64);
                    addFeature({
                        drawType: 'circle',
                        name: `Circle (r = ${formatDist(rKm)})`,
                        center: start.slice(),
                        radiusKm: rKm,
                        geometry: { type: 'Polygon', coordinates: [ring] },
                        strokeColor: state.strokeColor,
                        fillColor: state.fillColor,
                        fillEnabled: state.fillEnabled,
                        fillOpacity: state.fillOpacity,
                        strokeWidth: state.strokeWidth,
                        dashed: state.dashed
                    });
                    notify(`Added circle — radius ${formatDist(rKm)}.`);
                }
            }

            state.freehandPts = [];
        }

        map.on('mouseup', finishDragGesture);
        window.addEventListener('mouseup', finishDragGesture);

        map.on('click', (e) => {
            if (!isDrawPanelOpen() || state.tool === 'pan') return;
            if (Date.now() < state.suppressNextClickUntil) return;

            const pt = [e.lngLat.lng, e.lngLat.lat];

            if (state.tool === 'select') {
                const hit = queryDrawFeatureAt(e.point);
                state.selectedId = hit ? hit.id : null;
                syncDrawSources();
                return;
            }

            if (state.tool === 'line' || state.tool === 'polygon') {
                // Ignore near-duplicate vertex generated by double-click
                const last = state.polyVertices[state.polyVertices.length - 1];
                if (last && haversineKm(last, pt) < 0.001) return;
                state.polyVertices.push(pt);
                state.cursorLngLat = pt;
                updateMultiPointPreview();
                updatePolyActionBar();
                return;
            }

            if (state.tool === 'point') {
                addFeature({
                    drawType: 'point',
                    name: `Point (${pt[1].toFixed(2)}, ${pt[0].toFixed(2)})`,
                    geometry: { type: 'Point', coordinates: pt },
                    strokeColor: state.strokeColor,
                    pointRadius: state.pointRadius
                });
                notify(`Placed marker at ${pt[1].toFixed(4)}, ${pt[0].toFixed(4)}.`);
                return;
            }

            if (state.tool === 'text') {
                const inputEl = document.getElementById('od-text-input');
                const txt = (inputEl ? inputEl.value : state.textValue).trim() || 'Map Label';
                state.textValue = txt;
                addFeature({
                    drawType: 'text',
                    name: `Text: "${txt.split('\n')[0].slice(0, 22)}"`,
                    geometry: { type: 'Point', coordinates: pt },
                    text: txt,
                    textColor: state.textColor,
                    textBgEnabled: state.textBgEnabled,
                    textBgColor: state.textBgColor,
                    textSize: state.textSize,
                    textBold: state.textBold
                }, true);
                notify(`Placed text label "${txt.split('\n')[0]}".`);
                return;
            }

            if (state.tool === 'emoji') {
                addFeature({
                    drawType: 'emoji',
                    name: `${state.selectedEmoji} Pin (${pt[1].toFixed(2)}, ${pt[0].toFixed(2)})`,
                    geometry: { type: 'Point', coordinates: pt },
                    emoji: state.selectedEmoji,
                    emojiSize: state.emojiSize
                }, true);
                notify(`Placed ${state.selectedEmoji} pin.`);
            }
        });

        map.on('dblclick', (e) => {
            if (!isDrawPanelOpen()) return;
            if (state.tool === 'line' || state.tool === 'polygon') {
                e.preventDefault();
                finishMultiPointSketch();
            }
        });

        // Keyboard shortcuts while Draw tab is active
        window.addEventListener('keydown', (e) => {
            if (!isDrawPanelOpen()) return;
            const tag = document.activeElement && document.activeElement.tagName;
            const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

            if (e.key === 'Escape') {
                if (state.polyVertices.length || state.isPointerDown) {
                    cancelActiveSketch();
                } else {
                    setDrawTool('pan');
                }
                return;
            }

            if (inField) return;

            if (e.key === 'Enter' && (state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length >= 2) {
                e.preventDefault();
                finishMultiPointSketch();
            } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedId) {
                e.preventDefault();
                deleteSelectedFeature();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) redoDraw();
                else undoDraw();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redoDraw();
            }
        });
    }

    // ---------------------------------------------------------------------
    // Selection Actions, Reordering & GeoJSON Import / Export
    // ---------------------------------------------------------------------

    function deleteSelectedFeature() {
        if (!state.selectedId) return;
        const idx = state.features.findIndex((f) => f.id === state.selectedId);
        if (idx === -1) return;
        pushUndoSnapshot();
        state.features.splice(idx, 1);
        state.selectedId = null;
        clearUnusedSprites();
        syncDrawSources();
        notify('Deleted selected drawing.');
    }

    function duplicateSelectedFeature() {
        const sel = getSelectedItem();
        if (!sel) return;
        const copy = JSON.parse(JSON.stringify(sel));
        // Slight offset so duplicate is immediately visible
        const offsetDeg = Math.max(0.01, 2.0 / Math.pow(2, Math.max(0, map.getZoom() - 2)));
        copy.geometry.coordinates = shiftCoords(copy.geometry.coordinates, offsetDeg, -offsetDeg * 0.6);
        if (copy.center) copy.center = [copy.center[0] + offsetDeg, copy.center[1] - offsetDeg * 0.6];
        copy.name = `${copy.name} (copy)`;
        addFeature(copy, true);
        notify('Duplicated selected drawing.');
    }

    function reorderSelected(direction) {
        const idx = state.features.findIndex((f) => f.id === state.selectedId);
        if (idx === -1) return;
        const target = direction === 'front' ? state.features.length - 1 : 0;
        if (idx === target) return;
        pushUndoSnapshot();
        const [item] = state.features.splice(idx, 1);
        if (direction === 'front') state.features.push(item);
        else state.features.unshift(item);
        syncDrawSources();
    }

    function clearAllDrawings() {
        if (!state.features.length) return;
        if (!confirm(`Clear all ${state.features.length} drawn item(s) from the map?`)) return;
        pushUndoSnapshot();
        state.features = [];
        state.selectedId = null;
        clearUnusedSprites();
        syncDrawSources();
        notify('Cleared all map drawings.');
    }

    function buildExportGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: state.features.map((item) => {
                const props = { ...item };
                delete props.geometry;
                delete props.rev;
                return {
                    type: 'Feature',
                    geometry: item.geometry,
                    properties: props
                };
            })
        };
    }

    function downloadDrawGeoJSON() {
        if (!state.features.length) {
            notify('Nothing drawn yet to export.', true);
            return;
        }
        const blob = new Blob([JSON.stringify(buildExportGeoJSON(), null, 2)], { type: 'application/geo+json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `map-drawings-${new Date().toISOString().slice(0, 10)}.geojson`;
        a.click();
        URL.revokeObjectURL(url);
        notify(`Exported ${state.features.length} drawing(s) to GeoJSON.`);
    }

    function copyDrawGeoJSON() {
        if (!state.features.length) {
            notify('Nothing drawn yet to copy.', true);
            return;
        }
        const txt = JSON.stringify(buildExportGeoJSON(), null, 2);
        navigator.clipboard.writeText(txt).then(() => {
            notify(`Copied ${state.features.length} drawing(s) GeoJSON to clipboard.`);
        }).catch(() => {
            notify('Clipboard copy blocked by browser.', true);
        });
    }

    function importDrawGeoJSONFile(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const data = JSON.parse(reader.result);
                const list = data.type === 'FeatureCollection' ? data.features : (data.type === 'Feature' ? [data] : []);
                if (!list.length) throw new Error('No GeoJSON features found.');

                ensureDrawLayers();
                raiseDrawLayersToTop();
                pushUndoSnapshot();

                let added = 0;
                for (const f of list) {
                    if (!f || !f.geometry || !f.geometry.type) continue;
                    const p = f.properties || {};
                    const gType = f.geometry.type;
                    const defaultDrawType = p.drawType || (
                        gType === 'Point' ? (p.text ? 'text' : (p.emoji ? 'emoji' : 'point')) :
                        (gType === 'Polygon' || gType === 'MultiPolygon') ? 'polygon' : 'line'
                    );
                    const item = {
                        id: `d${state.nextId++}`,
                        rev: 0,
                        drawType: defaultDrawType,
                        name: p.name || `Imported ${defaultDrawType}`,
                        geometry: f.geometry,
                        strokeColor: p.strokeColor || state.strokeColor,
                        fillColor: p.fillColor || state.fillColor,
                        fillEnabled: p.fillEnabled !== undefined ? !!p.fillEnabled : (gType === 'Polygon' || gType === 'MultiPolygon'),
                        fillOpacity: typeof p.fillOpacity === 'number' ? p.fillOpacity : 0.25,
                        strokeWidth: typeof p.strokeWidth === 'number' ? p.strokeWidth : 3,
                        dashed: !!p.dashed,
                        pointRadius: p.pointRadius || 6,
                        text: p.text,
                        textColor: p.textColor || '#ffffff',
                        textBgEnabled: p.textBgEnabled !== undefined ? !!p.textBgEnabled : true,
                        textBgColor: p.textBgColor || '#0f172a',
                        textSize: p.textSize || 15,
                        textBold: p.textBold !== undefined ? !!p.textBold : true,
                        emoji: p.emoji,
                        emojiSize: p.emojiSize || 28
                    };
                    state.features.push(item);
                    added++;
                }

                rebuildAllSpritesAndRender();
                notify(`Imported ${added} GeoJSON drawing(s).`);
            } catch (err) {
                notify(`Import failed: ${err.message}`, true);
            }
        };
        reader.readAsText(file);
    }

    // ---------------------------------------------------------------------
    // Sidebar UI Construction (Draw, Text, Select Sub-Tabs)
    // ---------------------------------------------------------------------

    function refreshFeatureCountBadge() {
        const el = document.getElementById('od-count-badge');
        if (el) el.textContent = `${state.features.length}`;
    }

    function refreshSelectInspector() {
        const editor = document.getElementById('od-select-editor');
        const listEl = document.getElementById('od-items-list');
        if (!editor || !listEl) return;

        const sel = getSelectedItem();

        if (!sel) {
            editor.innerHTML = `
                <div class="text-[11px] text-slate-500 text-center py-3">
                    Click a drawing on the map or in the list below to inspect, edit, or drag it.
                </div>
            `;
        } else {
            const isLabel = sel.drawType === 'text';
            const isEmoji = sel.drawType === 'emoji';
            const isPoint = sel.drawType === 'point';
            const isPoly = sel.geometry.type === 'Polygon' || sel.geometry.type === 'MultiPolygon';
            const isLine = sel.geometry.type === 'LineString' || sel.geometry.type === 'MultiLineString';

            let metricLine = '';
            if (sel.drawType === 'circle' && sel.radiusKm) {
                metricLine = `Radius: <b>${formatDist(sel.radiusKm)}</b>`;
            } else if (isPoly) {
                metricLine = `Area: <b>${formatArea(polygonAreaKm2(sel.geometry.coordinates[0]))}</b>`;
            } else if (isLine) {
                const coords = sel.geometry.type === 'MultiLineString' ? sel.geometry.coordinates[0] : sel.geometry.coordinates;
                metricLine = `Length: <b>${formatDist(pathLengthKm(coords))}</b>`;
            } else {
                const c = sel.geometry.coordinates;
                metricLine = `Pos: <b>${c[1].toFixed(4)}, ${c[0].toFixed(4)}</b>`;
            }

            let fieldsHtml = '';
            if (isLabel) {
                fieldsHtml = `
                    <textarea id="od-sel-text" rows="2" class="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-sky-500">${escapeHtml(sel.text || '')}</textarea>
                    <div class="grid grid-cols-2 gap-2">
                        <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded border border-slate-200">
                            <span>Text</span>
                            <input type="color" id="od-sel-tcolor" value="${sel.textColor || '#ffffff'}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                        </label>
                        <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded border border-slate-200">
                            <span>Bg</span>
                            <input type="color" id="od-sel-tbg" value="${sel.textBgColor || '#0f172a'}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                        </label>
                    </div>
                    <div class="flex items-center gap-2 text-[11px] text-slate-600">
                        <span>Size:</span>
                        <input type="range" id="od-sel-tsize" min="10" max="42" value="${sel.textSize || 15}" class="flex-1 accent-sky-600 h-1">
                        <span id="od-sel-tsize-lbl" class="font-mono-code w-8 text-right">${sel.textSize || 15}px</span>
                    </div>
                    <div class="flex items-center gap-3 text-[11px] text-slate-700">
                        <label class="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" id="od-sel-tbg-on" ${sel.textBgEnabled ? 'checked' : ''} class="accent-sky-600"> Background Pill
                        </label>
                        <label class="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" id="od-sel-tbold" ${sel.textBold ? 'checked' : ''} class="accent-sky-600"> Bold
                        </label>
                    </div>
                `;
            } else if (isEmoji) {
                fieldsHtml = `
                    <div class="flex items-center gap-2 text-[11px] text-slate-600">
                        <span>Size:</span>
                        <input type="range" id="od-sel-esize" min="16" max="56" value="${sel.emojiSize || 28}" class="flex-1 accent-sky-600 h-1">
                        <span id="od-sel-esize-lbl" class="font-mono-code w-8 text-right">${sel.emojiSize || 28}px</span>
                    </div>
                `;
            } else {
                fieldsHtml = `
                    <div class="grid grid-cols-2 gap-2">
                        <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded border border-slate-200">
                            <span>${isPoint ? 'Color' : 'Stroke'}</span>
                            <input type="color" id="od-sel-scolor" value="${sel.strokeColor || '#ef4444'}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                        </label>
                        ${isPoly ? `
                        <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded border border-slate-200">
                            <span>Fill</span>
                            <input type="color" id="od-sel-fcolor" value="${sel.fillColor || '#38bdf8'}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                        </label>` : '<div></div>'}
                    </div>
                    ${isPoint ? `
                    <div class="flex items-center gap-2 text-[11px] text-slate-600">
                        <span>Radius:</span>
                        <input type="range" id="od-sel-prad" min="3" max="16" value="${sel.pointRadius || 6}" class="flex-1 accent-sky-600 h-1">
                        <span id="od-sel-prad-lbl" class="font-mono-code w-8 text-right">${sel.pointRadius || 6}px</span>
                    </div>` : `
                    <div class="flex items-center gap-2 text-[11px] text-slate-600">
                        <span>Width:</span>
                        <input type="range" id="od-sel-swidth" min="1" max="12" value="${sel.strokeWidth || 3}" class="flex-1 accent-sky-600 h-1">
                        <span id="od-sel-swidth-lbl" class="font-mono-code w-8 text-right">${sel.strokeWidth || 3}px</span>
                    </div>
                    <div class="flex items-center gap-3 text-[11px] text-slate-700">
                        <label class="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" id="od-sel-dashed" ${sel.dashed ? 'checked' : ''} class="accent-sky-600"> Dashed
                        </label>
                        ${isPoly ? `
                        <label class="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" id="od-sel-fillon" ${sel.fillEnabled ? 'checked' : ''} class="accent-sky-600"> Fill
                        </label>` : ''}
                    </div>`}
                    ${isPoly ? `
                    <div class="flex items-center gap-2 text-[11px] text-slate-600">
                        <span>Fill Opacity:</span>
                        <input type="range" id="od-sel-fop" min="5" max="90" value="${Math.round((sel.fillOpacity ?? 0.25) * 100)}" class="flex-1 accent-sky-600 h-1">
                        <span id="od-sel-fop-lbl" class="font-mono-code w-8 text-right">${Math.round((sel.fillOpacity ?? 0.25) * 100)}%</span>
                    </div>` : ''}
                `;
            }

            editor.innerHTML = `
                <div class="space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-bold text-slate-800 truncate">${escapeHtml(sel.name)}</span>
                        <span class="text-[10px] font-mono-code text-slate-500 shrink-0">${metricLine}</span>
                    </div>
                    ${fieldsHtml}
                    <div class="grid grid-cols-4 gap-1 pt-1 border-t border-slate-200">
                        <button type="button" id="od-sel-front" title="Bring to Front" class="py-1 px-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-700">Front</button>
                        <button type="button" id="od-sel-back" title="Send to Back" class="py-1 px-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-700">Back</button>
                        <button type="button" id="od-sel-dup" title="Duplicate" class="py-1 px-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-[10px] font-semibold text-sky-700">Copy</button>
                        <button type="button" id="od-sel-del" title="Delete Selected" class="py-1 px-1.5 rounded bg-rose-50 hover:bg-rose-100 border border-rose-300 text-[10px] font-bold text-rose-700">Delete</button>
                    </div>
                </div>
            `;

            // Bind live edit listeners
            const bindVal = (id, fn) => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('input', () => fn(el));
            };
            const bindChg = (id, fn) => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('change', () => fn(el));
            };

            bindVal('od-sel-text', (el) => {
                sel.text = el.value;
                sel.name = `Text: "${(el.value.trim() || 'Label').split('\n')[0].slice(0, 22)}"`;
                bakeLabelSprite(sel);
                syncDrawSources();
            });
            bindVal('od-sel-tcolor', (el) => { sel.textColor = el.value; bakeLabelSprite(sel); syncDrawSources(); });
            bindVal('od-sel-tbg', (el) => { sel.textBgColor = el.value; bakeLabelSprite(sel); syncDrawSources(); });
            bindVal('od-sel-tsize', (el) => {
                sel.textSize = Number(el.value);
                const lbl = document.getElementById('od-sel-tsize-lbl');
                if (lbl) lbl.textContent = `${sel.textSize}px`;
                bakeLabelSprite(sel);
                syncDrawSources();
            });
            bindChg('od-sel-tbg-on', (el) => { sel.textBgEnabled = el.checked; bakeLabelSprite(sel); syncDrawSources(); });
            bindChg('od-sel-tbold', (el) => { sel.textBold = el.checked; bakeLabelSprite(sel); syncDrawSources(); });

            bindVal('od-sel-esize', (el) => {
                sel.emojiSize = Number(el.value);
                const lbl = document.getElementById('od-sel-esize-lbl');
                if (lbl) lbl.textContent = `${sel.emojiSize}px`;
                bakeLabelSprite(sel);
                syncDrawSources();
            });

            bindVal('od-sel-scolor', (el) => { sel.strokeColor = el.value; syncDrawSources(); });
            bindVal('od-sel-fcolor', (el) => { sel.fillColor = el.value; syncDrawSources(); });
            bindVal('od-sel-prad', (el) => {
                sel.pointRadius = Number(el.value);
                const lbl = document.getElementById('od-sel-prad-lbl');
                if (lbl) lbl.textContent = `${sel.pointRadius}px`;
                syncDrawSources();
            });
            bindVal('od-sel-swidth', (el) => {
                sel.strokeWidth = Number(el.value);
                const lbl = document.getElementById('od-sel-swidth-lbl');
                if (lbl) lbl.textContent = `${sel.strokeWidth}px`;
                syncDrawSources();
            });
            bindChg('od-sel-dashed', (el) => { sel.dashed = el.checked; syncDrawSources(); });
            bindChg('od-sel-fillon', (el) => { sel.fillEnabled = el.checked; syncDrawSources(); });
            bindVal('od-sel-fop', (el) => {
                sel.fillOpacity = Number(el.value) / 100;
                const lbl = document.getElementById('od-sel-fop-lbl');
                if (lbl) lbl.textContent = `${el.value}%`;
                syncDrawSources();
            });

            document.getElementById('od-sel-front')?.addEventListener('click', () => reorderSelected('front'));
            document.getElementById('od-sel-back')?.addEventListener('click', () => reorderSelected('back'));
            document.getElementById('od-sel-dup')?.addEventListener('click', duplicateSelectedFeature);
            document.getElementById('od-sel-del')?.addEventListener('click', deleteSelectedFeature);
        }

        // Render clickable object list
        if (!state.features.length) {
            listEl.innerHTML = `<div class="text-[11px] text-slate-400 text-center py-2">No drawings yet.</div>`;
        } else {
            listEl.innerHTML = state.features.slice().reverse().map((item) => {
                const active = item.id === state.selectedId;
                const dotColor = item.drawType === 'text' ? item.textColor : (item.strokeColor || '#38bdf8');
                return `
                    <div data-pick-id="${item.id}" class="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${active ? 'bg-sky-50 border-sky-400 text-sky-900 font-semibold' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="w-2.5 h-2.5 rounded-full border border-slate-400 shrink-0" style="background:${dotColor}"></span>
                            <span class="truncate">${escapeHtml(item.name)}</span>
                        </div>
                        <button type="button" data-fly-id="${item.id}" title="Center on item" class="text-slate-400 hover:text-sky-600 px-1 shrink-0">
                            <i class="fa-solid fa-crosshairs text-[10px]"></i>
                        </button>
                    </div>
                `;
            }).join('');

            listEl.querySelectorAll('[data-pick-id]').forEach((row) => {
                row.addEventListener('click', () => {
                    state.selectedId = row.dataset.pickId;
                    syncDrawSources();
                });
            });
            listEl.querySelectorAll('[data-fly-id]').forEach((btn) => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const item = state.features.find((f) => f.id === btn.dataset.flyId);
                    if (!item) return;
                    state.selectedId = item.id;
                    syncDrawSources();
                    map.flyTo({ center: featureCenter(item), zoom: Math.max(map.getZoom(), 4), essential: true });
                });
            });
        }
    }

    function buildDrawPanelUI() {
        const host = document.getElementById('tab-panel-draw');
        if (!host) return;

        const swatchButtons = QUICK_COLORS.map((hex) => `
            <button type="button" data-swatch="${hex}" title="${hex}"
                class="od-swatch w-5 h-5 rounded-full border border-slate-300 shadow-sm hover:scale-110 transition-transform"
                style="background:${hex}"></button>
        `).join('');

        const emojiButtons = QUICK_EMOJIS.map((em) => `
            <button type="button" data-emoji="${em}"
                class="od-emoji-btn h-7 rounded border text-base flex items-center justify-center transition-colors ${em === state.selectedEmoji ? 'bg-sky-100 border-sky-500' : 'bg-white border-slate-200 hover:bg-slate-100'}">${em}</button>
        `).join('');

        host.innerHTML = `
            <!-- Sub-Tab Navigation: Draw | Text | Select -->
            <div class="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
                <button type="button" id="od-subtab-draw" class="flex-1 py-1.5 rounded-md bg-sky-600 text-white font-bold shadow-sm text-[11px] flex items-center justify-center gap-1">
                    <i class="fa-solid fa-pen"></i> Draw
                </button>
                <button type="button" id="od-subtab-text" class="flex-1 py-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 font-semibold text-[11px] flex items-center justify-center gap-1">
                    <i class="fa-solid fa-font"></i> Text
                </button>
                <button type="button" id="od-subtab-select" class="flex-1 py-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 font-semibold text-[11px] flex items-center justify-center gap-1">
                    <i class="fa-solid fa-arrow-pointer"></i> Select
                    <span id="od-count-badge" class="ml-0.5 px-1.5 py-0.2 rounded-full bg-slate-900/15 text-[10px]">0</span>
                </button>
            </div>

            <!-- Active Tool Hint + Finish/Cancel Bar for Multi-Point Shapes -->
            <div id="od-tool-hint" class="text-[11px] text-slate-600 bg-sky-50/80 border border-sky-200/80 rounded-lg px-2.5 py-1.5 leading-snug">
                Pan mode: move the map normally. Choose any tool below to draw.
            </div>
            <div id="od-poly-actions" class="hidden flex items-center gap-1.5">
                <button type="button" id="od-btn-poly-finish" class="flex-1 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm">
                    <i class="fa-solid fa-check mr-1"></i>Finish Shape (Enter)
                </button>
                <button type="button" id="od-btn-poly-cancel" class="px-3 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-semibold">
                    Cancel
                </button>
            </div>

            <!-- SUB-TAB 1: DRAW -->
            <div id="od-pane-draw" class="space-y-3">
                <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                    <div class="grid grid-cols-4 gap-1.5">
                        <button type="button" data-tool="pan" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-solid fa-hand text-xs"></i><span>Pan</span>
                        </button>
                        <button type="button" data-tool="freehand" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-solid fa-pencil text-xs"></i><span>Sketch</span>
                        </button>
                        <button type="button" data-tool="line" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-solid fa-route text-xs"></i><span>Path</span>
                        </button>
                        <button type="button" data-tool="arrow" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-solid fa-arrow-up-right-from-square text-xs"></i><span>Arrow</span>
                        </button>
                        <button type="button" data-tool="polygon" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-solid fa-draw-polygon text-xs"></i><span>Polygon</span>
                        </button>
                        <button type="button" data-tool="rect" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-regular fa-square text-xs"></i><span>Rect</span>
                        </button>
                        <button type="button" data-tool="circle" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-regular fa-circle text-xs"></i><span>Circle</span>
                        </button>
                        <button type="button" data-tool="point" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-solid fa-location-dot text-xs"></i><span>Point</span>
                        </button>
                    </div>

                    <div class="pt-2 border-t border-slate-200 space-y-2">
                        <div class="flex items-center justify-between gap-1.5 flex-wrap">${swatchButtons}</div>

                        <div class="grid grid-cols-2 gap-2">
                            <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded-md border border-slate-200">
                                <span>Stroke</span>
                                <input type="color" id="od-stroke-color" value="${state.strokeColor}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                            </label>
                            <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded-md border border-slate-200">
                                <span>Fill</span>
                                <input type="color" id="od-fill-color" value="${state.fillColor}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                            </label>
                        </div>

                        <div class="flex items-center gap-2 text-[11px] text-slate-600">
                            <span class="w-12">Width:</span>
                            <input type="range" id="od-stroke-width" min="1" max="12" value="${state.strokeWidth}" class="flex-1 accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                            <span id="od-stroke-width-lbl" class="font-mono-code w-8 text-right">${state.strokeWidth}px</span>
                        </div>

                        <div class="flex items-center gap-2 text-[11px] text-slate-600">
                            <span class="w-12">Fill Op:</span>
                            <input type="range" id="od-fill-opacity" min="5" max="90" value="${Math.round(state.fillOpacity * 100)}" class="flex-1 accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                            <span id="od-fill-opacity-lbl" class="font-mono-code w-8 text-right">${Math.round(state.fillOpacity * 100)}%</span>
                        </div>

                        <div class="flex items-center justify-between text-[11px] text-slate-700 pt-0.5">
                            <label class="flex items-center gap-1.5 cursor-pointer">
                                <input type="checkbox" id="od-fill-enabled" ${state.fillEnabled ? 'checked' : ''} class="accent-sky-600 rounded">
                                <span>Fill Shapes</span>
                            </label>
                            <label class="flex items-center gap-1.5 cursor-pointer">
                                <input type="checkbox" id="od-dashed" ${state.dashed ? 'checked' : ''} class="accent-sky-600 rounded">
                                <span>Dashed Line</span>
                            </label>
                        </div>
                    </div>
                </div>
            </div>

            <!-- SUB-TAB 2: TEXT & EMOJI PINS -->
            <div id="od-pane-text" class="hidden space-y-3">
                <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                    <div class="grid grid-cols-3 gap-1.5">
                        <button type="button" data-tool="text" class="od-tool-btn py-1.5 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1">
                            <i class="fa-solid fa-font"></i> Text Label
                        </button>
                        <button type="button" data-tool="emoji" class="od-tool-btn py-1.5 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1">
                            <span>📍</span> Emoji Pin
                        </button>
                        <button type="button" data-tool="pan" class="od-tool-btn py-1.5 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1">
                            <i class="fa-solid fa-hand"></i> Pan
                        </button>
                    </div>

                    <textarea id="od-text-input" rows="2" placeholder="Enter map label text..."
                        class="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-sky-500 resize-none">${escapeHtml(state.textValue)}</textarea>

                    <div class="grid grid-cols-2 gap-2">
                        <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded-md border border-slate-200">
                            <span>Text Color</span>
                            <input type="color" id="od-text-color" value="${state.textColor}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                        </label>
                        <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded-md border border-slate-200">
                            <span>Pill Bg</span>
                            <input type="color" id="od-text-bg-color" value="${state.textBgColor}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                        </label>
                    </div>

                    <div class="flex items-center gap-2 text-[11px] text-slate-600">
                        <span class="w-10">Size:</span>
                        <input type="range" id="od-text-size" min="10" max="42" value="${state.textSize}" class="flex-1 accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                        <span id="od-text-size-lbl" class="font-mono-code w-8 text-right">${state.textSize}px</span>
                    </div>

                    <div class="flex items-center justify-between text-[11px] text-slate-700">
                        <label class="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" id="od-text-bg-on" ${state.textBgEnabled ? 'checked' : ''} class="accent-sky-600 rounded">
                            <span>Background Pill</span>
                        </label>
                        <label class="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" id="od-text-bold" ${state.textBold ? 'checked' : ''} class="accent-sky-600 rounded">
                            <span>Bold Text</span>
                        </label>
                    </div>

                    <div class="pt-2 border-t border-slate-200 space-y-1.5">
                        <div class="flex items-center justify-between text-[11px] text-slate-600">
                            <span class="font-semibold">Quick Emoji &amp; Flag Pins:</span>
                            <span class="font-mono-code text-[10px]">Size: <b id="od-emoji-size-lbl">${state.emojiSize}px</b></span>
                        </div>
                        <input type="range" id="od-emoji-size" min="16" max="56" value="${state.emojiSize}" class="w-full accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                        <div class="grid grid-cols-8 gap-1">${emojiButtons}</div>
                    </div>
                </div>
            </div>

            <!-- SUB-TAB 3: SELECT & MANAGE -->
            <div id="od-pane-select" class="hidden space-y-2.5">
                <div id="od-select-editor" class="p-3 rounded-xl border border-slate-200 bg-slate-50/70"></div>
                <div class="p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5">
                    <div class="flex items-center justify-between text-[11px] font-bold text-slate-600">
                        <span>Drawn Items</span>
                        <label class="flex items-center gap-1 font-normal cursor-pointer">
                            <input type="checkbox" id="od-toggle-visible" checked class="accent-sky-600"> Show Layer
                        </label>
                    </div>
                    <div id="od-items-list" class="max-h-36 overflow-y-auto space-y-1"></div>
                </div>
            </div>

            <!-- Persistent Bottom Action Bar (Undo / Redo / GeoJSON / Clear) -->
            <div class="p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5">
                <div class="grid grid-cols-3 gap-1.5">
                    <button type="button" id="od-btn-undo" disabled class="py-1.5 px-2 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-40 border border-slate-300 text-[11px] font-semibold text-slate-700">
                        <i class="fa-solid fa-rotate-left mr-1"></i>Undo
                    </button>
                    <button type="button" id="od-btn-redo" disabled class="py-1.5 px-2 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-40 border border-slate-300 text-[11px] font-semibold text-slate-700">
                        <i class="fa-solid fa-rotate-right mr-1"></i>Redo
                    </button>
                    <button type="button" id="od-btn-clear" class="py-1.5 px-2 rounded-lg bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 border border-slate-300 text-[11px] font-semibold text-slate-700">
                        <i class="fa-solid fa-trash-can mr-1"></i>Clear
                    </button>
                </div>
                <div class="grid grid-cols-3 gap-1.5">
                    <button type="button" id="od-btn-export" class="py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold">
                        <i class="fa-solid fa-download mr-1"></i>Save
                    </button>
                    <button type="button" id="od-btn-copy" class="py-1.5 px-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-[11px] font-semibold">
                        <i class="fa-solid fa-copy mr-1"></i>Copy
                    </button>
                    <button type="button" id="od-btn-import" class="py-1.5 px-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold">
                        <i class="fa-solid fa-upload mr-1"></i>Load
                    </button>
                    <input type="file" id="od-import-file" accept=".geojson,.json" class="hidden">
                </div>
            </div>
        `;

        // Bind sub-tabs
        document.getElementById('od-subtab-draw').addEventListener('click', () => setDrawSubTab('draw'));
        document.getElementById('od-subtab-text').addEventListener('click', () => setDrawSubTab('text'));
        document.getElementById('od-subtab-select').addEventListener('click', () => setDrawSubTab('select'));

        // Bind tool buttons
        host.querySelectorAll('.od-tool-btn').forEach((btn) => {
            btn.addEventListener('click', () => setDrawTool(btn.dataset.tool));
        });

        // Bind multi-point Finish / Cancel
        document.getElementById('od-btn-poly-finish').addEventListener('click', finishMultiPointSketch);
        document.getElementById('od-btn-poly-cancel').addEventListener('click', cancelActiveSketch);

        // Bind Draw style controls
        host.querySelectorAll('.od-swatch').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.strokeColor = btn.dataset.swatch;
                const picker = document.getElementById('od-stroke-color');
                if (picker) picker.value = state.strokeColor;
            });
        });
        document.getElementById('od-stroke-color').addEventListener('input', (e) => { state.strokeColor = e.target.value; });
        document.getElementById('od-fill-color').addEventListener('input', (e) => { state.fillColor = e.target.value; });
        document.getElementById('od-stroke-width').addEventListener('input', (e) => {
            state.strokeWidth = Number(e.target.value);
            document.getElementById('od-stroke-width-lbl').textContent = `${state.strokeWidth}px`;
        });
        document.getElementById('od-fill-opacity').addEventListener('input', (e) => {
            state.fillOpacity = Number(e.target.value) / 100;
            document.getElementById('od-fill-opacity-lbl').textContent = `${e.target.value}%`;
        });
        document.getElementById('od-fill-enabled').addEventListener('change', (e) => { state.fillEnabled = e.target.checked; });
        document.getElementById('od-dashed').addEventListener('change', (e) => { state.dashed = e.target.checked; });

        // Bind Text & Emoji controls
        document.getElementById('od-text-input').addEventListener('input', (e) => { state.textValue = e.target.value; });
        document.getElementById('od-text-color').addEventListener('input', (e) => { state.textColor = e.target.value; });
        document.getElementById('od-text-bg-color').addEventListener('input', (e) => { state.textBgColor = e.target.value; });
        document.getElementById('od-text-size').addEventListener('input', (e) => {
            state.textSize = Number(e.target.value);
            document.getElementById('od-text-size-lbl').textContent = `${state.textSize}px`;
        });
        document.getElementById('od-text-bg-on').addEventListener('change', (e) => { state.textBgEnabled = e.target.checked; });
        document.getElementById('od-text-bold').addEventListener('change', (e) => { state.textBold = e.target.checked; });
        document.getElementById('od-emoji-size').addEventListener('input', (e) => {
            state.emojiSize = Number(e.target.value);
            document.getElementById('od-emoji-size-lbl').textContent = `${state.emojiSize}px`;
        });
        host.querySelectorAll('.od-emoji-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.selectedEmoji = btn.dataset.emoji;
                host.querySelectorAll('.od-emoji-btn').forEach((b) => {
                    const on = b.dataset.emoji === state.selectedEmoji;
                    b.classList.toggle('bg-sky-100', on);
                    b.classList.toggle('border-sky-500', on);
                    b.classList.toggle('bg-white', !on);
                    b.classList.toggle('border-slate-200', !on);
                });
                setDrawTool('emoji');
            });
        });

        // Bind Select & Global actions
        document.getElementById('od-toggle-visible').addEventListener('change', (e) => setDrawVisibility(e.target.checked));
        document.getElementById('od-btn-undo').addEventListener('click', undoDraw);
        document.getElementById('od-btn-redo').addEventListener('click', redoDraw);
        document.getElementById('od-btn-clear').addEventListener('click', clearAllDrawings);
        document.getElementById('od-btn-export').addEventListener('click', downloadDrawGeoJSON);
        document.getElementById('od-btn-copy').addEventListener('click', copyDrawGeoJSON);
        const fileInput = document.getElementById('od-import-file');
        document.getElementById('od-btn-import').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                importDrawGeoJSONFile(e.target.files[0]);
                e.target.value = '';
            }
        });

        // Automatically disarm active drawing tool when user leaves the Draw tab
        const observer = new MutationObserver(() => {
            if (!isDrawPanelOpen() && state.tool !== 'pan') {
                setDrawTool('pan');
            } else if (isDrawPanelOpen()) {
                ensureDrawLayers();
                raiseDrawLayersToTop();
            }
        });
        observer.observe(host, { attributes: true, attributeFilter: ['class'] });

        setDrawTool('pan');
        refreshSelectInspector();
    }

    // ---------------------------------------------------------------------
    // Initialization & Public Hooks
    // ---------------------------------------------------------------------

    function initOpenDraw() {
        if (state.initialized) return;
        state.initialized = true;

        buildDrawPanelUI();

        const attachToMap = () => {
            if (typeof map === 'undefined' || !map) return;
            const onReady = () => {
                ensureDrawLayers();
                bindMapEvents();
            };
            if (typeof map.loaded === 'function' && map.loaded()) {
                onReady();
            } else {
                map.once('load', onReady);
            }
        };

        attachToMap();
    }

    // Global helper so map_app.js can skip elevation clicks while drawing/selecting
    window.isOpenDrawActive = function () {
        if (!isDrawPanelOpen()) return false;
        if (state.tool !== 'pan') return true;
        return Date.now() < state.suppressNextClickUntil;
    };

    window.setOpenDrawTool = setDrawTool;
    window.setOpenDrawSubTab = setDrawSubTab;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initOpenDraw);
    } else {
        initOpenDraw();
    }
})();