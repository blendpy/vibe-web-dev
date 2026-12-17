/*************************************************************************
 * opendraw.js
 * Map-Native GeoJSON Drawing, Text, Emoji & Selection Studio for MapLibre
 * - Live geodesic measurements (length, radius, area) with Metric/Imperial
 * - Snap to clean distances & 45° angles + persistent measurement Text
 * - Equilateral Polygon (Eq-Poly) with configurable sides
 * - Uniform zoom-bucketed arrowheads across all arrows
 * - Dedicated Draw | Text | Emoji | Select tabs & remembered Draw tool
 * - Shift/Ctrl & marquee box multi-select across all Draw sub-tabs
 * - 8-handle resize box + top rotation lollipop in Select mode
 * - Focus-safe DEL deletion & auto-clearing default label input
 *************************************************************************/
(function () {
    'use strict';

    const EARTH_RADIUS_KM = 6371.0;
    const DEG2RAD = Math.PI / 180;
    const RAD2DEG = 180 / Math.PI;
    const SNAP_ANGLE_RAD = 45 * DEG2RAD;
    const DEFAULT_TEXT_LABEL = 'Map Label';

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

    const DRAW_TOOLS = new Set(['pan', 'freehand', 'line', 'arrow', 'polygon', 'rect', 'circle', 'eqpoly']);
    const FILL_TOOLS = new Set(['polygon', 'rect', 'circle', 'eqpoly']);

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
        subTab: 'draw',          // 'draw' | 'text' | 'emoji' | 'select'
        tool: 'pan',             // 'pan' | 'freehand' | 'line' | 'arrow' | 'polygon' | 'rect' | 'circle' | 'eqpoly' | 'text' | 'emoji' | 'select'
        lastDrawTool: 'pan',     // Remembered Draw sub-tab tool
        wasDrawPanelOpen: false,
        boxZoomWasEnabled: false,
        visible: true,
        features: [],            // Array of internal draw items
        selectedIds: new Set(),  // Multi-selection set of feature IDs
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
        eqPolySides: 6,

        // Measurement & Snapping preferences
        metricUnits: true,
        snapEnabled: false,
        keepMeasureText: false,

        // Current Text / Emoji style
        textValue: DEFAULT_TEXT_LABEL,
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

        // Marquee & modifier selection state
        marqueeActive: false,
        marqueeMode: 'replace',  // 'replace' | 'add' | 'toggle'
        marqueeStartPx: null,
        marqueeCurPx: null,
        marqueeMoved: false,
        marqueeEl: null,

        // Transform box (resize & rotate) state
        transformOverlayEl: null,
        transformBoxEl: null,
        transformMode: null,     // null | 'resize' | 'rotate'
        transformHandle: null,   // 'nw'|'n'|'ne'|'e'|'se'|'s'|'sw'|'w'|'rotate'
        transformMoved: false,
        transformOrigBox: null,
        transformOrigItems: null,
        transformOrigProj: null,
        transformStartAngle: 0,
        transformLiveDeg: 0,

        // Keyboard modifier tracking
        spaceHeld: false,
        shiftHeld: false,
        ctrlHeld: false,

        middlePanning: false,
        middlePanLastPx: null,
        middlePanPausedZoom: false,

        // Arrow zoom bucket & live inspector state
        lastArrowZoomBucket: null,
        renderedEditorKey: '__UNSET__',
        renderedEditorType: null,
        editUndoArmed: false,
        measureTooltipEl: null,

        // Sprite cache: featureId -> active map image name
        spriteMap: new Map()
    };

    // ---------------------------------------------------------------------
    // Utilities, Units, Snapping & Geodesic Math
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

    function clampLat(lat) {
        return Math.max(-85.0, Math.min(85.0, lat));
    }

    function normalizeDeg(deg) {
        return ((deg % 360) + 360) % 360;
    }

    function isTextEditingElement(el) {
        if (!el) return false;
        if (el.isContentEditable) return true;
        const tag = el.tagName;
        if (tag === 'TEXTAREA') return true;
        if (tag === 'INPUT') {
            const type = (el.type || 'text').toLowerCase();
            return ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(type);
        }
        return false;
    }

    function getMapZoom() {
        return (typeof map !== 'undefined' && map && typeof map.getZoom === 'function')
            ? map.getZoom()
            : 4;
    }

    function getArrowZoomBucket() {
        return Math.max(0, Math.min(20, Math.round(getMapZoom() / 2) * 2));
    }

    function formatCleanNumber(val, decimals) {
        if (decimals <= 0) return Math.round(val).toLocaleString();
        const fixed = Number(val.toFixed(decimals));
        return fixed.toLocaleString(undefined, { maximumFractionDigits: decimals });
    }

    function shouldUseSmallDistUnit(km, zoom = getMapZoom()) {
        if (state.metricUnits) {
            return km < 1 || (zoom >= 13 && km < 10) || zoom >= 14;
        }
        const mi = km * 0.621371;
        return mi < 0.5 || (zoom >= 13 && mi < 5) || zoom >= 14;
    }

    function formatDist(km, zoom = getMapZoom()) {
        const useSmall = shouldUseSmallDistUnit(km, zoom);
        if (state.metricUnits) {
            if (useSmall) {
                const m = km * 1000;
                return `${formatCleanNumber(m, m < 10 ? 1 : 0)} m`;
            }
            const dec = km < 10 ? 2 : (km < 100 ? 1 : 0);
            return `${formatCleanNumber(km, dec)} km`;
        }
        const mi = km * 0.621371;
        if (useSmall) {
            const ft = mi * 5280;
            return `${formatCleanNumber(ft, ft < 10 ? 1 : 0)} ft`;
        }
        const dec = mi < 10 ? 2 : (mi < 100 ? 1 : 0);
        return `${formatCleanNumber(mi, dec)} mi`;
    }

    function formatArea(km2, zoom = getMapZoom()) {
        if (state.metricUnits) {
            const useSqM = km2 < 0.1 || (zoom >= 13 && km2 < 1) || zoom >= 15;
            if (useSqM) {
                const m2 = km2 * 1e6;
                return `${formatCleanNumber(m2, 0)} m²`;
            }
            const dec = km2 < 10 ? 2 : (km2 < 100 ? 1 : 0);
            return `${formatCleanNumber(km2, dec)} km²`;
        }
        const mi2 = km2 * 0.386102;
        const useSqFt = mi2 < 0.05 || (zoom >= 13 && mi2 < 0.5) || zoom >= 15;
        if (useSqFt) {
            const ft2 = mi2 * 27878400;
            return `${formatCleanNumber(ft2, 0)} ft²`;
        }
        const dec = mi2 < 10 ? 2 : (mi2 < 100 ? 1 : 0);
        return `${formatCleanNumber(mi2, dec)} mi²`;
    }

    function snapNiceValue(val) {
        if (!Number.isFinite(val) || val <= 0) return 0;
        const mag = Math.pow(10, Math.floor(Math.log10(val)));
        const norm = val / mag;
        let step;
        if (norm < 2) step = 0.1 * mag;
        else if (norm < 5) step = 0.5 * mag;
        else step = mag;
        return Math.max(step, Math.round(val / step) * step);
    }

    function snapDistanceKm(rawKm, zoom = getMapZoom()) {
        if (!state.snapEnabled || rawKm <= 0) return rawKm;
        const useSmall = shouldUseSmallDistUnit(rawKm, zoom);
        if (state.metricUnits) {
            if (useSmall) {
                const snappedM = snapNiceValue(rawKm * 1000);
                return snappedM / 1000;
            }
            return snapNiceValue(rawKm);
        }
        const mi = rawKm * 0.621371;
        if (useSmall) {
            const snappedFt = snapNiceValue(mi * 5280);
            return (snappedFt / 5280) / 0.621371;
        }
        return snapNiceValue(mi) / 0.621371;
    }

    function snapAngleRad(rad) {
        if (!state.snapEnabled) return rad;
        return Math.round(rad / SNAP_ANGLE_RAD) * SNAP_ANGLE_RAD;
    }

    function formatAngleDeg(rad) {
        const deg = ((Math.round(rad * RAD2DEG) % 360) + 360) % 360;
        return `${deg}°`;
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
        let sum = 0;
        for (let i = 0; i < ring.length - 1; i++) {
            const p1 = ring[i];
            const p2 = ring[i + 1];
            sum += ((p2[0] - p1[0]) * DEG2RAD) * (2 + Math.sin(p1[1] * DEG2RAD) + Math.sin(p2[1] * DEG2RAD));
        }
        return Math.abs(sum * EARTH_RADIUS_KM * EARTH_RADIUS_KM / 2);
    }

    function destPoint(lon, lat, bearing, distKm) {
        const angDist = distKm / EARTH_RADIUS_KM;
        const phi1 = lat * DEG2RAD;
        const lam1 = lon * DEG2RAD;
        const sinPhi1 = Math.sin(phi1);
        const cosPhi1 = Math.cos(phi1);
        const sinD = Math.sin(angDist);
        const cosD = Math.cos(angDist);

        const sinPhi2 = sinPhi1 * cosD + cosPhi1 * sinD * Math.cos(bearing);
        const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
        const y = Math.sin(bearing) * sinD * cosPhi1;
        const x = cosD - sinPhi1 * sinPhi2;
        const lam2 = lam1 + Math.atan2(y, x);

        let outLon = lam2 * RAD2DEG;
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

    function getSnappedPointFromAnchor(anchor, cur) {
        if (!state.snapEnabled || !anchor) {
            return {
                point: cur,
                distKm: anchor ? haversineKm(anchor, cur) : 0,
                brng: anchor ? bearingRad(anchor, cur) : 0
            };
        }
        const rawDist = haversineKm(anchor, cur);
        if (rawDist < 0.0002) return { point: cur, distKm: rawDist, brng: 0 };
        const brng = snapAngleRad(bearingRad(anchor, cur));
        const distKm = snapDistanceKm(rawDist);
        return {
            point: destPoint(anchor[0], anchor[1], brng, distKm),
            distKm,
            brng
        };
    }

    function getSnappedRectCorner(start, cur) {
        if (!state.snapEnabled) return cur;
        const rawW = haversineKm(start, [cur[0], start[1]]);
        const rawH = haversineKm(start, [start[0], cur[1]]);
        const wKm = snapDistanceKm(rawW);
        const hKm = snapDistanceKm(rawH);
        const lonBrng = cur[0] >= start[0] ? Math.PI / 2 : -Math.PI / 2;
        const latBrng = cur[1] >= start[1] ? 0 : Math.PI;
        const outLon = wKm > 0 ? destPoint(start[0], start[1], lonBrng, wKm)[0] : cur[0];
        const outLat = hKm > 0 ? destPoint(start[0], start[1], latBrng, hKm)[1] : cur[1];
        return [outLon, outLat];
    }

    function buildGeodesicCircleRing(center, radiusKm, steps = 64) {
        const rKm = Math.max(0.001, Math.min(radiusKm, 19500));
        const ring = [];
        for (let i = 0; i <= steps; i++) {
            const brng = (2 * Math.PI * i) / steps;
            ring.push(destPoint(center[0], center[1], brng, rKm));
        }
        ring[steps] = ring[0].slice();
        return ring;
    }

    function buildGeodesicRegularPolyRing(center, radiusKm, sides = 6, startBearing = 0) {
        const n = Math.max(3, Math.min(24, Math.round(sides || 6)));
        const rKm = Math.max(0.001, Math.min(radiusKm, 19500));
        const ring = [];
        for (let i = 0; i < n; i++) {
            const brng = startBearing + (2 * Math.PI * i) / n;
            ring.push(destPoint(center[0], center[1], brng, rKm));
        }
        ring.push(ring[0].slice());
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

    function getRectMetrics(a, b) {
        const midLat = (a[1] + b[1]) / 2;
        const widthKm = haversineKm([a[0], midLat], [b[0], midLat]);
        const heightKm = haversineKm([a[0], a[1]], [a[0], b[1]]);
        const ring = buildRectRing(a, b);
        const areaKm2 = polygonAreaKm2(ring);
        const center = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        return { ring, widthKm, heightKm, areaKm2, center };
    }

    function buildArrowGeometry(start, end, zoomBucket = getArrowZoomBucket()) {
        const distKm = haversineKm(start, end);
        if (distKm < 0.0005) {
            return { type: 'LineString', coordinates: [start, end] };
        }
        const revBrng = bearingRad(end, start);
        const cosLat = Math.max(0.15, Math.cos(end[1] * DEG2RAD));
        // Consistent ~18px head length at the rounded even zoom level
        const kmPerPx = (40075.017 * cosLat) / (512 * Math.pow(2, zoomBucket));
        const headKm = Math.max(0.001, Math.min(kmPerPx * 18, distKm * 0.45));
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
            return [coords[0] + dLon, clampLat(coords[1] + dLat)];
        }
        return coords.map((c) => shiftCoords(c, dLon, dLat));
    }

    function projectCoordTree(coords) {
        if (typeof coords[0] === 'number') {
            const p = map.project(coords);
            return [p.x, p.y];
        }
        return coords.map(projectCoordTree);
    }

    function transformProjectedTree(projTree, fn) {
        if (typeof projTree[0] === 'number') {
            const [nx, ny] = fn(projTree[0], projTree[1]);
            const ll = map.unproject([nx, ny]);
            return [ll.lng, clampLat(ll.lat)];
        }
        return projTree.map((sub) => transformProjectedTree(sub, fn));
    }

    function visitCoords(coords, cb) {
        if (!coords || !coords.length) return;
        if (typeof coords[0] === 'number') {
            cb(coords);
        } else {
            for (const c of coords) visitCoords(c, cb);
        }
    }

    function coordsCentroid(pts) {
        if (!pts || !pts.length) return [0, 0];
        let sx = 0, sy = 0;
        for (const p of pts) { sx += p[0]; sy += p[1]; }
        return [sx / pts.length, sy / pts.length];
    }

    function pathMidpoint(pts) {
        if (!pts || !pts.length) return [0, 0];
        if (pts.length === 1) return pts[0];
        const half = pathLengthKm(pts) / 2;
        let acc = 0;
        for (let i = 1; i < pts.length; i++) {
            const seg = haversineKm(pts[i - 1], pts[i]);
            if (acc + seg >= half && seg > 0) {
                const t = (half - acc) / seg;
                return [
                    pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
                    pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t
                ];
            }
            acc += seg;
        }
        return pts[Math.floor(pts.length / 2)];
    }

    function featureCenter(item) {
        const g = item.geometry;
        if (g.type === 'Point') return g.coordinates;
        let pts = [];
        if (g.type === 'LineString') pts = g.coordinates;
        else if (g.type === 'MultiLineString' || g.type === 'Polygon') pts = g.coordinates[0] || [];
        else if (g.type === 'MultiPolygon') pts = (g.coordinates[0] && g.coordinates[0][0]) || [];
        return coordsCentroid(pts);
    }

    function updateAutoMetricName(item) {
        if (!item || !item.name) return;
        if (item.drawType === 'freehand' && /^Sketch \(/.test(item.name)) {
            item.name = `Sketch (${formatDist(pathLengthKm(item.geometry.coordinates))})`;
        } else if (item.drawType === 'line' && /^Path \(/.test(item.name)) {
            item.name = `Path (${formatDist(pathLengthKm(item.geometry.coordinates))})`;
        } else if (item.drawType === 'arrow' && item.start && item.end && /^Arrow \(/.test(item.name)) {
            item.name = `Arrow (${formatDist(haversineKm(item.start, item.end))})`;
        } else if (item.drawType === 'polygon' && /^Polygon \(/.test(item.name)) {
            item.name = `Polygon (${formatArea(polygonAreaKm2(item.geometry.coordinates[0]))})`;
        } else if (item.drawType === 'rect' && /^Rect \(/.test(item.name)) {
            item.name = `Rect (${formatArea(polygonAreaKm2(item.geometry.coordinates[0]))})`;
        } else if (item.drawType === 'circle' && /^Circle \(/.test(item.name)) {
            item.name = item.radiusKm
                ? `Circle (r = ${formatDist(item.radiusKm)})`
                : `Circle (${formatArea(polygonAreaKm2(item.geometry.coordinates[0]))})`;
        } else if (item.drawType === 'eqpoly' && /^\d+-Poly \(/.test(item.name)) {
            item.name = item.radiusKm
                ? `${item.sides || 6}-Poly (r = ${formatDist(item.radiusKm)})`
                : `${item.sides || 6}-Poly (${formatArea(polygonAreaKm2(item.geometry.coordinates[0]))})`;
        }
    }

    // ---------------------------------------------------------------------
    // Selection Helpers
    // ---------------------------------------------------------------------

    function getSelectedItems() {
        if (!state.selectedIds.size) return [];
        return state.features.filter((f) => state.selectedIds.has(f.id));
    }

    function getSingleSelectedItem() {
        if (state.selectedIds.size !== 1) return null;
        const onlyId = state.selectedIds.values().next().value;
        return state.features.find((f) => f.id === onlyId) || null;
    }

    function pruneSelectionIds() {
        const valid = new Set(state.features.map((f) => f.id));
        for (const id of Array.from(state.selectedIds)) {
            if (!valid.has(id)) state.selectedIds.delete(id);
        }
    }

    function getClientToMapPx(clientX, clientY) {
        const rect = map.getContainer().getBoundingClientRect();
        return { x: clientX - rect.left, y: clientY - rect.top };
    }

    // ---------------------------------------------------------------------
    // Floating Live Measurement Badge, Marquee Box & Transform Handles
    // ---------------------------------------------------------------------

    function ensureMeasureTooltip() {
        if (state.measureTooltipEl) return state.measureTooltipEl;
        if (typeof map === 'undefined' || !map || !map.getContainer) return null;

        const el = document.createElement('div');
        el.id = 'od-live-measure';
        el.className = 'hidden pointer-events-none absolute z-20 px-2 py-1 rounded-md bg-slate-900/90 text-white font-mono-code text-[11px] leading-tight whitespace-pre text-center shadow-lg border border-sky-400/50';
        el.style.transform = 'translate(-50%, -125%)';
        map.getContainer().appendChild(el);
        state.measureTooltipEl = el;
        return el;
    }

    function showLiveMeasure(lngLat, text) {
        const el = ensureMeasureTooltip();
        if (!el || !lngLat || !text) return;
        const px = map.project(lngLat);
        el.textContent = text;
        el.style.left = `${px.x}px`;
        el.style.top = `${px.y}px`;
        el.classList.remove('hidden');
    }

    function showLiveMeasureAtPx(px, text) {
        const el = ensureMeasureTooltip();
        if (!el || !px || !text) return;
        el.textContent = text;
        el.style.left = `${px.x}px`;
        el.style.top = `${px.y}px`;
        el.classList.remove('hidden');
    }

    function hideLiveMeasure() {
        if (state.measureTooltipEl) {
            state.measureTooltipEl.classList.add('hidden');
        }
    }

    function ensureMarqueeEl() {
        if (state.marqueeEl) return state.marqueeEl;
        if (typeof map === 'undefined' || !map || !map.getContainer) return null;

        const el = document.createElement('div');
        el.id = 'od-marquee-box';
        el.className = 'hidden pointer-events-none absolute z-[18]';
        el.style.border = '1.5px dashed #38bdf8';
        el.style.background = 'rgba(56, 189, 248, 0.16)';
        el.style.borderRadius = '3px';
        el.style.boxShadow = '0 0 0 1px rgba(15, 23, 42, 0.35)';
        map.getContainer().appendChild(el);
        state.marqueeEl = el;
        return el;
    }

    function updateMarqueeBoxVisual() {
        const el = ensureMarqueeEl();
        if (!el) return;
        if (!state.marqueeActive || !state.marqueeMoved || !state.marqueeStartPx || !state.marqueeCurPx) {
            el.classList.add('hidden');
            return;
        }
        const left = Math.min(state.marqueeStartPx.x, state.marqueeCurPx.x);
        const top = Math.min(state.marqueeStartPx.y, state.marqueeCurPx.y);
        const width = Math.abs(state.marqueeCurPx.x - state.marqueeStartPx.x);
        const height = Math.abs(state.marqueeCurPx.y - state.marqueeStartPx.y);
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
        el.style.width = `${width}px`;
        el.style.height = `${height}px`;
        el.classList.remove('hidden');
    }

    function hideMarqueeBox() {
        if (state.marqueeEl) state.marqueeEl.classList.add('hidden');
    }

    function getItemScreenBox(item) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

        if (item.drawType === 'text' || item.drawType === 'emoji') {
            const p = map.project(item.geometry.coordinates);
            const w = item._spriteW || (item.drawType === 'emoji' ? (item.emojiSize || 28) + 14 : 72);
            const h = item._spriteH || (item.drawType === 'emoji' ? (item.emojiSize || 28) + 14 : 28);
            const hw = w / 2;
            const hh = h / 2;
            const rad = (item.rotationDeg || 0) * DEG2RAD;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            const corners = [
                [-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]
            ];
            for (const [dx, dy] of corners) {
                const rx = p.x + dx * cos - dy * sin;
                const ry = p.y + dx * sin + dy * cos;
                if (rx < minX) minX = rx;
                if (rx > maxX) maxX = rx;
                if (ry < minY) minY = ry;
                if (ry > maxY) maxY = ry;
            }
            return { minX, maxX, minY, maxY };
        }

        if (item.drawType === 'point') {
            const p = map.project(item.geometry.coordinates);
            const r = (item.pointRadius || 6) + 8;
            return { minX: p.x - r, maxX: p.x + r, minY: p.y - r, maxY: p.y + r };
        }

        visitCoords(item.geometry.coordinates, (pt) => {
            const p = map.project(pt);
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
        });

        if (!Number.isFinite(minX)) return null;
        const pad = 6;
        return { minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad };
    }

    function getSelectionScreenBounds() {
        const items = getSelectedItems();
        if (!items.length || !state.mapReady) return null;

        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const item of items) {
            const b = getItemScreenBox(item);
            if (!b) continue;
            if (b.minX < minX) minX = b.minX;
            if (b.maxX > maxX) maxX = b.maxX;
            if (b.minY < minY) minY = b.minY;
            if (b.maxY > maxY) maxY = b.maxY;
        }
        if (!Number.isFinite(minX)) return null;

        // Enforce a comfortable minimum box size for flat horizontal/vertical lines
        const minSpan = 20;
        if (maxX - minX < minSpan) {
            const mid = (minX + maxX) / 2;
            minX = mid - minSpan / 2;
            maxX = mid + minSpan / 2;
        }
        if (maxY - minY < minSpan) {
            const mid = (minY + maxY) / 2;
            minY = mid - minSpan / 2;
            maxY = mid + minSpan / 2;
        }

        return {
            minX,
            maxX,
            minY,
            maxY,
            w: maxX - minX,
            h: maxY - minY,
            cx: (minX + maxX) / 2,
            cy: (minY + maxY) / 2
        };
    }

    function ensureTransformOverlay() {
        if (state.transformOverlayEl) return state.transformOverlayEl;
        if (typeof map === 'undefined' || !map || !map.getContainer) return null;

        const overlay = document.createElement('div');
        overlay.id = 'od-transform-overlay';
        overlay.className = 'hidden pointer-events-none absolute inset-0 z-[15] overflow-hidden';

        const box = document.createElement('div');
        box.id = 'od-sel-box';
        box.style.position = 'absolute';
        box.style.pointerEvents = 'none';
        box.style.border = '1.5px dashed #38bdf8';
        box.style.boxShadow = '0 0 0 1px rgba(15, 23, 42, 0.35)';
        box.style.boxSizing = 'border-box';
        box.style.transformOrigin = 'center center';

        // Lollipop stem extending upward from top-center
        const stem = document.createElement('div');
        stem.style.position = 'absolute';
        stem.style.left = '50%';
        stem.style.top = '-28px';
        stem.style.width = '2px';
        stem.style.height = '24px';
        stem.style.transform = 'translateX(-50%)';
        stem.style.background = '#38bdf8';
        stem.style.boxShadow = '0 0 2px rgba(15, 23, 42, 0.6)';
        stem.style.pointerEvents = 'none';
        box.appendChild(stem);

        // Rotation lollipop knob at the top
        const rotKnob = document.createElement('div');
        rotKnob.dataset.odHandle = 'rotate';
        rotKnob.title = 'Drag to rotate selected feature(s)';
        rotKnob.style.position = 'absolute';
        rotKnob.style.left = '50%';
        rotKnob.style.top = '-42px';
        rotKnob.style.width = '16px';
        rotKnob.style.height = '16px';
        rotKnob.style.transform = 'translateX(-50%)';
        rotKnob.style.borderRadius = '9999px';
        rotKnob.style.background = '#ffffff';
        rotKnob.style.border = '2px solid #0284c7';
        rotKnob.style.boxShadow = '0 1px 4px rgba(15, 23, 42, 0.55)';
        rotKnob.style.cursor = 'grab';
        rotKnob.style.pointerEvents = 'auto';
        rotKnob.style.display = 'flex';
        rotKnob.style.alignItems = 'center';
        rotKnob.style.justifyContent = 'center';
        rotKnob.innerHTML = '<i class="fa-solid fa-rotate-right" style="font-size:8px;color:#0284c7;pointer-events:none;"></i>';
        box.appendChild(rotKnob);

        // 8 Resize Handles (4 corners maintain aspect ratio, 4 edges stretch freely)
        const handleDefs = [
            { id: 'nw', style: 'left:-5px;top:-5px;cursor:nwse-resize;', title: 'Resize proportionally' },
            { id: 'n',  style: 'left:50%;top:-5px;transform:translateX(-50%);cursor:ns-resize;', title: 'Resize height' },
            { id: 'ne', style: 'right:-5px;top:-5px;cursor:nesw-resize;', title: 'Resize proportionally' },
            { id: 'e',  style: 'right:-5px;top:50%;transform:translateY(-50%);cursor:ew-resize;', title: 'Resize width' },
            { id: 'se', style: 'right:-5px;bottom:-5px;cursor:nwse-resize;', title: 'Resize proportionally' },
            { id: 's',  style: 'left:50%;bottom:-5px;transform:translateX(-50%);cursor:ns-resize;', title: 'Resize height' },
            { id: 'sw', style: 'left:-5px;bottom:-5px;cursor:nesw-resize;', title: 'Resize proportionally' },
            { id: 'w',  style: 'left:-5px;top:50%;transform:translateY(-50%);cursor:ew-resize;', title: 'Resize width' }
        ];

        for (const h of handleDefs) {
            const el = document.createElement('div');
            el.dataset.odHandle = h.id;
            el.title = h.title;
            el.style.cssText = `position:absolute;width:10px;height:10px;background:#ffffff;border:2px solid #0284c7;border-radius:2px;box-shadow:0 1px 3px rgba(15,23,42,0.5);pointer-events:auto;${h.style}`;
            box.appendChild(el);
        }

        box.addEventListener('mousedown', onTransformHandleMouseDown);
        overlay.appendChild(box);
        map.getContainer().appendChild(overlay);

        state.transformOverlayEl = overlay;
        state.transformBoxEl = box;
        return overlay;
    }

    function hideTransformOverlay() {
        if (state.transformOverlayEl) {
            state.transformOverlayEl.classList.add('hidden');
        }
    }

    function updateTransformOverlay() {
        if (!state.mapReady || !isDrawPanelOpen() || state.tool !== 'select' || !state.visible || state.selectedIds.size === 0) {
            hideTransformOverlay();
            return;
        }

        const overlay = ensureTransformOverlay();
        const box = state.transformBoxEl;
        if (!overlay || !box) return;

        // While actively rotating, keep the original box size and spin it smoothly
        if (state.transformMode === 'rotate' && state.transformOrigBox) {
            const b = state.transformOrigBox;
            box.style.left = `${b.minX}px`;
            box.style.top = `${b.minY}px`;
            box.style.width = `${b.w}px`;
            box.style.height = `${b.h}px`;
            box.style.transform = `rotate(${state.transformLiveDeg}deg)`;
            overlay.classList.remove('hidden');
            return;
        }

        const b = getSelectionScreenBounds();
        if (!b) {
            hideTransformOverlay();
            return;
        }

        box.style.left = `${b.minX}px`;
        box.style.top = `${b.minY}px`;
        box.style.width = `${b.w}px`;
        box.style.height = `${b.h}px`;
        box.style.transform = '';
        overlay.classList.remove('hidden');
    }

    // ---------------------------------------------------------------------
    // Resize & Rotate Handle Drag Logic
    // ---------------------------------------------------------------------

    function snapshotProjectedForItem(item) {
        const snap = {
            coords: projectCoordTree(item.geometry.coordinates)
        };
        if (item.start) {
            const ps = map.project(item.start);
            snap.start = [ps.x, ps.y];
        }
        if (item.end) {
            const pe = map.project(item.end);
            snap.end = [pe.x, pe.y];
        }
        if (item.center) {
            const pc = map.project(item.center);
            snap.center = [pc.x, pc.y];
        }
        return snap;
    }

    function onTransformHandleMouseDown(e) {
        const handleEl = e.target.closest('[data-od-handle]');
        if (!handleEl || e.button !== 0 || state.spaceHeld) return;
        const handle = handleEl.dataset.odHandle;
        const items = getSelectedItems();
        if (!items.length) return;

        const origBox = getSelectionScreenBounds();
        if (!origBox) return;

        e.preventDefault();
        e.stopPropagation();

        state.transformMode = handle === 'rotate' ? 'rotate' : 'resize';
        state.transformHandle = handle;
        state.transformMoved = false;
        state.transformOrigBox = origBox;
        state.transformOrigItems = items.map((it) => JSON.parse(JSON.stringify(it)));
        state.transformOrigProj = items.map(snapshotProjectedForItem);
        state.transformLiveDeg = 0;

        if (handle === 'rotate') {
            const px = getClientToMapPx(e.clientX, e.clientY);
            state.transformStartAngle = Math.atan2(px.y - origBox.cy, px.x - origBox.cx);
            map.getCanvas().style.cursor = 'grabbing';
        } else {
            map.getCanvas().style.cursor = handleEl.style.cursor || 'crosshair';
        }

        if (map.dragPan) map.dragPan.disable();
    }

    function applyAffineToSelected(transformPtFn, scaleX, scaleY, deltaDeg) {
        const items = getSelectedItems();
        const isUniformScale = Math.abs(scaleX - scaleY) < 1e-4;
        const avgScale = (Math.abs(scaleX) + Math.abs(scaleY)) / 2;
        const zBucket = getArrowZoomBucket();

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const orig = state.transformOrigItems[i];
            const proj = state.transformOrigProj[i];
            if (!orig || !proj) continue;

            if (item.drawType === 'arrow' && proj.start && proj.end) {
                const [sx, sy] = transformPtFn(proj.start[0], proj.start[1]);
                const [ex, ey] = transformPtFn(proj.end[0], proj.end[1]);
                const sLL = map.unproject([sx, sy]);
                const eLL = map.unproject([ex, ey]);
                item.start = [sLL.lng, clampLat(sLL.lat)];
                item.end = [eLL.lng, clampLat(eLL.lat)];
                item.geometry = buildArrowGeometry(item.start, item.end, zBucket);
                continue;
            }

            if (item.drawType === 'text' || item.drawType === 'emoji') {
                const [nx, ny] = transformPtFn(proj.coords[0], proj.coords[1]);
                const ll = map.unproject([nx, ny]);
                item.geometry.coordinates = [ll.lng, clampLat(ll.lat)];

                if (state.transformMode === 'rotate') {
                    item.rotationDeg = normalizeDeg((orig.rotationDeg || 0) + deltaDeg);
                } else if (state.transformMode === 'resize') {
                    if (item.drawType === 'text') {
                        const nextSize = Math.max(10, Math.min(72, Math.round((orig.textSize || 15) * avgScale)));
                        if (nextSize !== item.textSize) {
                            item.textSize = nextSize;
                            bakeLabelSprite(item);
                            const slider = document.getElementById('od-sel-tsize');
                            const lbl = document.getElementById('od-sel-tsize-lbl');
                            if (slider) slider.value = String(nextSize);
                            if (lbl) lbl.textContent = `${nextSize}px`;
                        }
                    } else {
                        const nextSize = Math.max(16, Math.min(96, Math.round((orig.emojiSize || 28) * avgScale)));
                        if (nextSize !== item.emojiSize) {
                            item.emojiSize = nextSize;
                            bakeLabelSprite(item);
                            const slider = document.getElementById('od-sel-esize');
                            const lbl = document.getElementById('od-sel-esize-lbl');
                            if (slider) slider.value = String(nextSize);
                            if (lbl) lbl.textContent = `${nextSize}px`;
                        }
                    }
                }
                continue;
            }

            if (item.drawType === 'point') {
                const [nx, ny] = transformPtFn(proj.coords[0], proj.coords[1]);
                const ll = map.unproject([nx, ny]);
                item.geometry.coordinates = [ll.lng, clampLat(ll.lat)];
                if (state.transformMode === 'resize') {
                    item.pointRadius = Math.max(3, Math.min(24, Math.round((orig.pointRadius || 6) * avgScale)));
                }
                continue;
            }

            // Lines, freehand, polygons, rects, circles, eqpolys
            item.geometry.coordinates = transformProjectedTree(proj.coords, transformPtFn);

            // Ensure polygon rings stay explicitly closed
            if (item.geometry.type === 'Polygon' && item.geometry.coordinates[0] && item.geometry.coordinates[0].length > 2) {
                const ring = item.geometry.coordinates[0];
                ring[ring.length - 1] = ring[0].slice();
            }

            if (proj.center) {
                const [cx, cy] = transformPtFn(proj.center[0], proj.center[1]);
                const cLL = map.unproject([cx, cy]);
                item.center = [cLL.lng, clampLat(cLL.lat)];
            }

            if (item.drawType === 'circle' || item.drawType === 'eqpoly') {
                if (orig.radiusKm && item.center && item.geometry.coordinates[0] && item.geometry.coordinates[0].length) {
                    if (state.transformMode === 'rotate' || isUniformScale) {
                        const v0 = item.geometry.coordinates[0][0];
                        item.radiusKm = haversineKm(item.center, v0);
                        if (item.drawType === 'eqpoly') {
                            item.startBearingRad = bearingRad(item.center, v0);
                        }
                    } else {
                        // Stretched non-uniformly into ellipse/irregular polygon
                        item.radiusKm = null;
                    }
                }
            }
        }
    }

    function handleTransformMouseMove(e) {
        if (!state.transformMode || !state.transformOrigBox) return;

        const px = getClientToMapPx(e.clientX, e.clientY);
        const b = state.transformOrigBox;

        if (!state.transformMoved) {
            pushUndoSnapshot();
            state.transformMoved = true;
        }

        if (state.transformMode === 'rotate') {
            const curAngle = Math.atan2(px.y - b.cy, px.x - b.cx);
            let deltaRad = curAngle - state.transformStartAngle;
            if (state.snapEnabled) {
                deltaRad = Math.round(deltaRad / SNAP_ANGLE_RAD) * SNAP_ANGLE_RAD;
            }
            const deltaDeg = deltaRad * RAD2DEG;
            state.transformLiveDeg = deltaDeg;

            const cos = Math.cos(deltaRad);
            const sin = Math.sin(deltaRad);
            applyAffineToSelected((x, y) => {
                const dx = x - b.cx;
                const dy = y - b.cy;
                return [
                    b.cx + dx * cos - dy * sin,
                    b.cy + dx * sin + dy * cos
                ];
            }, 1, 1, deltaDeg);

            updateMapDrawSourcesOnly();
            updateTransformOverlay();
            const dispDeg = Math.round(normalizeDeg(deltaDeg));
            showLiveMeasureAtPx({ x: b.cx, y: b.minY - 46 }, `↻ ${dispDeg}°`);
            return;
        }

        // Resize mode
        const h = state.transformHandle;
        const isCorner = h.length === 2;
        const single = getSingleSelectedItem();
        const isSingleSymbol = !!(single && (single.drawType === 'text' || single.drawType === 'emoji' || single.drawType === 'point'));

        const anchorX = h.includes('w') ? b.maxX : (h.includes('e') ? b.minX : b.cx);
        const anchorY = h.includes('n') ? b.maxY : (h.includes('s') ? b.minY : b.cy);

        let scaleX = 1;
        let scaleY = 1;

        if (isCorner) {
            const origHx = h.includes('e') ? b.maxX : b.minX;
            const origHy = h.includes('s') ? b.maxY : b.minY;
            const dirX = origHx - anchorX;
            const dirY = origHy - anchorY;
            const denom = Math.max(1, dirX * dirX + dirY * dirY);
            const projScale = ((px.x - anchorX) * dirX + (px.y - anchorY) * dirY) / denom;
            const s = Math.max(0.08, Math.min(20, projScale));
            scaleX = s;
            scaleY = s;
        } else if (h === 'e') {
            scaleX = Math.max(0.08, Math.min(20, (px.x - anchorX) / Math.max(10, b.w)));
            if (isSingleSymbol) scaleY = scaleX;
        } else if (h === 'w') {
            scaleX = Math.max(0.08, Math.min(20, (anchorX - px.x) / Math.max(10, b.w)));
            if (isSingleSymbol) scaleY = scaleX;
        } else if (h === 's') {
            scaleY = Math.max(0.08, Math.min(20, (px.y - anchorY) / Math.max(10, b.h)));
            if (isSingleSymbol) scaleX = scaleY;
        } else if (h === 'n') {
            scaleY = Math.max(0.08, Math.min(20, (anchorY - px.y) / Math.max(10, b.h)));
            if (isSingleSymbol) scaleX = scaleY;
        }

        applyAffineToSelected((x, y) => [
            anchorX + (x - anchorX) * scaleX,
            anchorY + (y - anchorY) * scaleY
        ], scaleX, scaleY, 0);

        updateMapDrawSourcesOnly();
        updateTransformOverlay();

        const pctX = Math.round(scaleX * 100);
        const pctY = Math.round(scaleY * 100);
        const label = pctX === pctY ? `Scale: ${pctX}%` : `Scale: ${pctX}% × ${pctY}%`;
        showLiveMeasureAtPx({ x: px.x, y: px.y - 12 }, label);
    }

    function finishTransformGesture() {
        if (!state.transformMode) return;
        const moved = state.transformMoved;
        state.transformMode = null;
        state.transformHandle = null;
        state.transformMoved = false;
        state.transformOrigBox = null;
        state.transformOrigItems = null;
        state.transformOrigProj = null;
        state.transformLiveDeg = 0;

        if (map.dragPan) map.dragPan.enable();
        map.getCanvas().style.cursor = getActiveToolCursor();
        hideLiveMeasure();

        if (moved) {
            state.suppressNextClickUntil = Date.now() + 200;
            for (const item of getSelectedItems()) {
                updateAutoMetricName(item);
            }
            syncDrawSources(true, false);
        } else {
            updateTransformOverlay();
        }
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
            const px = Math.max(16, Math.min(96, item.emojiSize || 28));
            const logical = Math.ceil(px + 14);
            item._spriteW = logical;
            item._spriteH = logical;
            const size = logical * scale;
            canvas.width = size;
            canvas.height = size;
            ctx.scale(scale, scale);
            const half = logical / 2;

            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `${px}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
            ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
            ctx.shadowBlur = 4;
            ctx.fillText(item.emoji || '📍', half, half + 1);
        } else {
            const text = (item.text || 'Label').trim() || 'Label';
            const lines = text.split('\n');
            const fontSize = Math.max(10, Math.min(72, item.textSize || 15));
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

            item._spriteW = boxW + 8;
            item._spriteH = boxH + 8;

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

    function serializeFeaturesForUndo() {
        return JSON.stringify(state.features.map((item) => {
            const copy = { ...item };
            delete copy._spriteW;
            delete copy._spriteH;
            return copy;
        }));
    }

    function pushUndoSnapshot() {
        state.undoStack.push(serializeFeaturesForUndo());
        if (state.undoStack.length > 40) state.undoStack.shift();
        state.redoStack = [];
        updateUndoButtons();
    }

    function undoDraw() {
        if (!state.undoStack.length) return;
        state.redoStack.push(serializeFeaturesForUndo());
        state.features = JSON.parse(state.undoStack.pop());
        pruneSelectionIds();
        rebuildAllSpritesAndRender(true);
        updateUndoButtons();
        notify('Undid last drawing change.');
    }

    function redoDraw() {
        if (!state.redoStack.length) return;
        state.undoStack.push(serializeFeaturesForUndo());
        state.features = JSON.parse(state.redoStack.pop());
        pruneSelectionIds();
        rebuildAllSpritesAndRender(true);
        updateUndoButtons();
        notify('Redid drawing change.');
    }

    function updateUndoButtons() {
        const uBtn = document.getElementById('od-btn-undo');
        const rBtn = document.getElementById('od-btn-redo');
        if (uBtn) uBtn.disabled = state.undoStack.length === 0;
        if (rBtn) rBtn.disabled = state.redoStack.length === 0;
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
                pointRadius: item.pointRadius || 6,
                rotationDeg: typeof item.rotationDeg === 'number' ? item.rotationDeg : 0
            }
        };
    }

    function updateMapDrawSourcesOnly() {
        if (!state.mapReady || !map.getSource(DRAW_SRC_FEATURES)) return;

        const fc = {
            type: 'FeatureCollection',
            features: state.features.map(itemToMapFeature)
        };
        map.getSource(DRAW_SRC_FEATURES).setData(fc);

        const selItems = getSelectedItems();
        const selFc = {
            type: 'FeatureCollection',
            features: selItems.map(itemToMapFeature)
        };
        map.getSource(DRAW_SRC_SELECT).setData(selFc);
    }

    function syncDrawSources(refreshInspector = true, forceInspectorRebuild = false) {
        updateMapDrawSourcesOnly();
        updateTransformOverlay();
        if (refreshInspector) {
            refreshSelectInspector(forceInspectorRebuild);
        } else {
            updateSelectedHeaderAndListRow();
        }
        refreshFeatureCountBadge();
    }

    function rebuildAllSpritesAndRender(forceInspectorRebuild = false) {
        clearUnusedSprites();
        const zBucket = getArrowZoomBucket();
        state.lastArrowZoomBucket = zBucket;
        for (const item of state.features) {
            if (item.drawType === 'text' || item.drawType === 'emoji') {
                bakeLabelSprite(item);
            } else if (item.drawType === 'arrow' && item.start && item.end) {
                item.geometry = buildArrowGeometry(item.start, item.end, zBucket);
            }
        }
        syncDrawSources(true, forceInspectorRebuild);
    }

    function refreshAllArrowsForZoom() {
        const zBucket = getArrowZoomBucket();
        if (zBucket === state.lastArrowZoomBucket) return;
        state.lastArrowZoomBucket = zBucket;
        let changed = false;
        for (const item of state.features) {
            if (item.drawType === 'arrow' && item.start && item.end) {
                item.geometry = buildArrowGeometry(item.start, item.end, zBucket);
                changed = true;
            }
        }
        if (changed) {
            updateMapDrawSourcesOnly();
            updateTransformOverlay();
        }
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
        updateTransformOverlay();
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

        // 6. Committed Point Markers (retained for GeoJSON import compatibility)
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

        // 7. Committed Canvas-Baked Text & Emoji Labels (with rotation support)
        map.addLayer({
            id: DRAW_LYR_LABELS,
            type: 'symbol',
            source: DRAW_SRC_FEATURES,
            filter: ['==', ['get', '_kind'], 'label'],
            layout: {
                'icon-image': ['get', '_iconId'],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'icon-rotate': ['coalesce', ['get', 'rotationDeg'], 0],
                'icon-rotation-alignment': 'map'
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
        rebuildAllSpritesAndRender(true);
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

    function syncBoxZoomState() {
        if (typeof map === 'undefined' || !map || !map.boxZoom) return;
        if (isDrawPanelOpen()) {
            if (map.boxZoom.isEnabled()) {
                state.boxZoomWasEnabled = true;
                map.boxZoom.disable();
            }
        } else if (state.boxZoomWasEnabled) {
            map.boxZoom.enable();
            state.boxZoomWasEnabled = false;
        }
    }

    function getActiveToolCursor() {
        if (state.shiftHeld || state.ctrlHeld) return 'pointer';
        if (state.tool === 'pan') return '';
        if (state.tool === 'select') return 'pointer';
        return 'crosshair';
    }

    function stopMiddlePan() {
        if (!state.middlePanning) return;
        state.middlePanning = false;
        state.middlePanLastPx = null;
        if (state.middlePanPausedZoom && typeof map !== 'undefined' && map && map.scrollZoom) {
            map.scrollZoom.enable();
        }
        state.middlePanPausedZoom = false;
        if (typeof map !== 'undefined' && map && map.getCanvas) {
            map.getCanvas().style.cursor = getActiveToolCursor();
        }
    }

    function cancelActiveSketch() {
        state.isPointerDown = false;
        state.movingSelected = false;
        state.marqueeActive = false;
        state.marqueeMoved = false;
        state.transformMode = null;
        state.transformHandle = null;
        state.dragStartLngLat = null;
        state.dragLastLngLat = null;
        state.freehandPts = [];
        state.freehandLastPx = null;
        state.polyVertices = [];
        state.cursorLngLat = null;
        setPreviewFeatures([]);
        hideMarqueeBox();
        hideLiveMeasure();
        if (typeof map !== 'undefined' && map && map.dragPan) {
            map.dragPan.enable();
        }
        updatePolyActionBar();
    }

    function updateDrawToolControlsVisibility() {
        const fillControls = document.getElementById('od-fill-controls');
        if (fillControls) {
            fillControls.classList.toggle('hidden', !FILL_TOOLS.has(state.tool));
        }
        const eqPolyControls = document.getElementById('od-eqpoly-controls');
        if (eqPolyControls) {
            eqPolyControls.classList.toggle('hidden', state.tool !== 'eqpoly');
        }
    }

    function setDrawSubTab(subTab) {
        cancelActiveSketch();
        state.subTab = subTab;

        ['draw', 'text', 'emoji', 'select'].forEach((t) => {
            const btn = document.getElementById(`od-subtab-${t}`);
            const pane = document.getElementById(`od-pane-${t}`);
            if (pane) pane.classList.toggle('hidden', t !== subTab);
            if (btn) {
                const sizing = t === 'select' ? 'flex-[1.35] px-2' : 'flex-1 px-1.5';
                btn.className = t === subTab
                    ? `${sizing} py-1.5 rounded-md bg-sky-600 text-white font-bold shadow-sm text-[11px] flex items-center justify-center gap-1 whitespace-nowrap transition-all`
                    : `${sizing} py-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 font-semibold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap transition-all`;
            }
        });

        const measureOpts = document.getElementById('od-measure-options');
        if (measureOpts) {
            measureOpts.classList.toggle('hidden', subTab !== 'draw');
        }

        if (subTab === 'text') {
            setDrawTool('text', { remember: false });
        } else if (subTab === 'emoji') {
            setDrawTool('emoji', { remember: false });
        } else if (subTab === 'select') {
            setDrawTool('select', { remember: false });
            refreshSelectInspector(true);
        } else if (subTab === 'draw') {
            setDrawTool(state.lastDrawTool || 'pan', { remember: false });
        }
    }

    function setDrawTool(tool, options = {}) {
        const remember = options.remember !== false;
        cancelActiveSketch();
        state.tool = tool;

        if (remember && DRAW_TOOLS.has(tool)) {
            state.lastDrawTool = tool;
        }

        if (tool !== 'pan') {
            ensureDrawLayers();
            raiseDrawLayersToTop();
            if (!state.visible) setDrawVisibility(true);
        }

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

        if (typeof map !== 'undefined' && map && map.getCanvas) {
            map.getCanvas().style.cursor = getActiveToolCursor();
        }

        const hintEl = document.getElementById('od-tool-hint');
        const hints = {
            pan: 'Pan mode: move the map normally. Shift/Ctrl-click or drag to select drawings.',
            freehand: 'Click and drag to sketch. Hold Shift/Ctrl anytime to select drawings.',
            line: 'Click points to build a path. Enter to finish. Shift/Ctrl selects drawings.',
            arrow: 'Click and drag from tail to tip to draw an arrow. Shift/Ctrl selects.',
            polygon: 'Click corners to outline a polygon. Enter to close. Shift/Ctrl selects.',
            rect: 'Click and drag diagonally for a rectangle. Shift/Ctrl selects.',
            circle: 'Click center and drag outward for a geodesic circle. Shift/Ctrl selects.',
            eqpoly: 'Click center and drag outward for an equilateral polygon. Shift/Ctrl selects.',
            text: 'Type your text below, then click on the map. Shift/Ctrl selects drawings.',
            emoji: 'Pick an emoji below, then click on the map. Shift/Ctrl selects drawings.',
            select: 'Click or drag a box to select. Shift adds, Ctrl toggles. Drag handles to resize, top handle to rotate, DEL to delete.'
        };
        if (hintEl) hintEl.textContent = hints[tool] || '';

        updateDrawToolControlsVisibility();
        updatePolyActionBar();
        updateTransformOverlay();
    }

    function updatePolyActionBar() {
        const bar = document.getElementById('od-poly-actions');
        if (!bar) return;
        const show = (state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length > 0;
        bar.classList.toggle('hidden', !show);
    }

    // ---------------------------------------------------------------------
    // Committing Features + Optional Persistent Measurement Label
    // ---------------------------------------------------------------------

    function addFeature(item, selectAfter = false, measureLabel = null) {
        pushUndoSnapshot();
        item.id = `d${state.nextId++}`;
        item.rev = 0;
        if (typeof item.rotationDeg !== 'number') item.rotationDeg = 0;
        state.features.push(item);

        if (item.drawType === 'text' || item.drawType === 'emoji') {
            bakeLabelSprite(item);
        }

        if (state.keepMeasureText && measureLabel && measureLabel.text && measureLabel.coords) {
            const labelItem = {
                id: `d${state.nextId++}`,
                rev: 0,
                drawType: 'text',
                name: `Measure: ${measureLabel.text.replace(/\n/g, ' · ').slice(0, 26)}`,
                geometry: { type: 'Point', coordinates: measureLabel.coords.slice() },
                text: measureLabel.text,
                textColor: '#ffffff',
                textBgEnabled: true,
                textBgColor: '#0f172a',
                textSize: 12,
                textBold: true,
                rotationDeg: 0
            };
            state.features.push(labelItem);
            bakeLabelSprite(labelItem);
        }

        if (selectAfter) {
            state.selectedIds = new Set([item.id]);
        }
        syncDrawSources(true, false);
        return item;
    }

    function finishMultiPointSketch() {
        const pts = state.polyVertices;
        if (state.tool === 'line' && pts.length >= 2) {
            const dist = pathLengthKm(pts);
            const distText = formatDist(dist);
            addFeature({
                drawType: 'line',
                name: `Path (${distText})`,
                geometry: { type: 'LineString', coordinates: pts.slice() },
                strokeColor: state.strokeColor,
                strokeWidth: state.strokeWidth,
                dashed: state.dashed
            }, false, { text: distText, coords: pathMidpoint(pts) });
            notify(`Added path — ${distText}.`);
        } else if (state.tool === 'polygon' && pts.length >= 3) {
            const ring = pts.concat([pts[0]]);
            const area = polygonAreaKm2(ring);
            const perim = pathLengthKm(ring);
            const areaText = formatArea(area);
            const perimText = formatDist(perim);
            addFeature({
                drawType: 'polygon',
                name: `Polygon (${areaText})`,
                geometry: { type: 'Polygon', coordinates: [ring] },
                strokeColor: state.strokeColor,
                fillColor: state.fillColor,
                fillEnabled: state.fillEnabled,
                fillOpacity: state.fillOpacity,
                strokeWidth: state.strokeWidth,
                dashed: state.dashed
            }, false, { text: `Area: ${areaText}\nPerim: ${perimText}`, coords: coordsCentroid(pts) });
            notify(`Added polygon — ${areaText} (Perim: ${perimText}).`);
        }
        cancelActiveSketch();
    }

    function updateMultiPointPreview() {
        const pts = state.polyVertices;
        if (!pts.length) {
            setPreviewFeatures([]);
            hideLiveMeasure();
            return;
        }

        const prev = pts[pts.length - 1];
        let liveEnd = state.cursorLngLat;
        let snapAngleLabel = '';

        if (liveEnd && state.snapEnabled) {
            const snapped = getSnappedPointFromAnchor(prev, liveEnd);
            liveEnd = snapped.point;
            snapAngleLabel = ` · ${formatAngleDeg(snapped.brng)}`;
        }

        const livePts = liveEnd ? pts.concat([liveEnd]) : pts.slice();
        const feats = [];

        if (state.tool === 'polygon' && livePts.length >= 3) {
            const ring = livePts.concat([livePts[0]]);
            feats.push({
                type: 'Feature',
                geometry: { type: 'Polygon', coordinates: [ring] },
                properties: {
                    strokeColor: state.strokeColor,
                    fillColor: state.fillColor,
                    strokeWidth: state.strokeWidth
                }
            });
            const areaText = formatArea(polygonAreaKm2(ring));
            const perimText = formatDist(pathLengthKm(ring));
            const segText = liveEnd ? formatDist(haversineKm(prev, liveEnd)) : '';
            const label = segText
                ? `Area: ${areaText}\nPerim: ${perimText} (Seg: ${segText}${snapAngleLabel})`
                : `Area: ${areaText}\nPerim: ${perimText}`;
            showLiveMeasure(coordsCentroid(livePts), label);
        } else if (livePts.length >= 2) {
            feats.push({
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: livePts },
                properties: {
                    strokeColor: state.strokeColor,
                    strokeWidth: state.strokeWidth
                }
            });
            const totalText = formatDist(pathLengthKm(livePts));
            if (livePts.length > 2 && liveEnd) {
                const segText = formatDist(haversineKm(prev, liveEnd));
                showLiveMeasure(liveEnd, `Total: ${totalText}\nSeg: ${segText}${snapAngleLabel}`);
            } else {
                showLiveMeasure(liveEnd || prev, `${totalText}${snapAngleLabel}`);
            }
        } else {
            hideLiveMeasure();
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
    // Hit Testing & Marquee Box Query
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

    function queryDrawFeaturesInBox(p1, p2) {
        if (!state.mapReady || !state.visible) return [];
        const minX = Math.min(p1.x, p2.x);
        const maxX = Math.max(p1.x, p2.x);
        const minY = Math.min(p1.y, p2.y);
        const maxY = Math.max(p1.y, p2.y);

        const matchedIds = new Set();

        // 1. Native MapLibre rendered-feature box hit test
        const activeLayers = PICK_LAYERS.filter((id) => map.getLayer(id));
        if (activeLayers.length) {
            const hits = map.queryRenderedFeatures(
                [[minX, minY], [maxX, maxY]],
                { layers: activeLayers }
            );
            for (const h of hits) {
                const id = h.properties && h.properties._id;
                if (id) matchedIds.add(id);
            }
        }

        // 2. Projected screen-bounds intersection fallback (catches thin strokes & symbols)
        for (const item of state.features) {
            if (matchedIds.has(item.id)) continue;
            const b = getItemScreenBox(item);
            if (!b) continue;
            const overlaps = !(b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY);
            if (!overlaps) continue;

            if (item.geometry.type === 'Point') {
                matchedIds.add(item.id);
            } else {
                // Confirm at least one vertex lies inside the marquee box
                let inside = false;
                visitCoords(item.geometry.coordinates, (pt) => {
                    if (inside) return;
                    const p = map.project(pt);
                    if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) {
                        inside = true;
                    }
                });
                if (inside) matchedIds.add(item.id);
            }
        }

        return state.features.filter((f) => matchedIds.has(f.id));
    }

    // ---------------------------------------------------------------------
    // Map Pointer & Keyboard Event Handlers
    // ---------------------------------------------------------------------

    function bindMapEvents() {
        const dragTools = new Set(['freehand', 'arrow', 'rect', 'circle', 'eqpoly']);

        map.on('zoomend', refreshAllArrowsForZoom);
        map.on('move', updateTransformOverlay);
        map.on('resize', updateTransformOverlay);

        const canvas = map.getCanvas();
        canvas.addEventListener('mousedown', (e) => {
            if (e.button !== 1) return;
            if (!isDrawPanelOpen()) return;
            if (state.isPointerDown || state.movingSelected || state.marqueeActive || state.transformMode) return;

            e.preventDefault();
            state.middlePanning = true;
            state.middlePanLastPx = { x: e.clientX, y: e.clientY };
            hideLiveMeasure();

            if (map.scrollZoom && map.scrollZoom.isEnabled()) {
                map.scrollZoom.disable();
                state.middlePanPausedZoom = true;
            }
            canvas.style.cursor = 'grabbing';
        });

        canvas.addEventListener('auxclick', (e) => {
            if (e.button === 1 && isDrawPanelOpen()) {
                e.preventDefault();
            }
        });

        window.addEventListener('mousemove', (e) => {
            if (state.middlePanning && state.middlePanLastPx) {
                const dx = e.clientX - state.middlePanLastPx.x;
                const dy = e.clientY - state.middlePanLastPx.y;
                state.middlePanLastPx = { x: e.clientX, y: e.clientY };
                if (dx !== 0 || dy !== 0) {
                    map.panBy([-dx, -dy], { animate: false });
                }
                return;
            }

            if (state.transformMode) {
                handleTransformMouseMove(e);
                return;
            }

            if (state.marqueeActive && state.marqueeStartPx) {
                const px = getClientToMapPx(e.clientX, e.clientY);
                state.marqueeCurPx = px;
                const dx = px.x - state.marqueeStartPx.x;
                const dy = px.y - state.marqueeStartPx.y;
                if (!state.marqueeMoved && dx * dx + dy * dy >= 25) {
                    state.marqueeMoved = true;
                }
                updateMarqueeBoxVisual();
            }
        });

        window.addEventListener('mouseup', (e) => {
            if (e.button === 1 || state.middlePanning) stopMiddlePan();
            if (state.transformMode) finishTransformGesture();
        });
        window.addEventListener('blur', () => {
            stopMiddlePan();
            state.spaceHeld = false;
            state.shiftHeld = false;
            state.ctrlHeld = false;
            if (state.transformMode) finishTransformGesture();
            if (state.marqueeActive) {
                state.marqueeActive = false;
                state.marqueeMoved = false;
                hideMarqueeBox();
                if (map.dragPan) map.dragPan.enable();
            }
        });

        map.on('mousedown', (e) => {
            if (!isDrawPanelOpen() || e.originalEvent.button !== 0) return;
            if (state.spaceHeld || state.transformMode) return;

            const modShift = !!e.originalEvent.shiftKey;
            const modCtrl = !!(e.originalEvent.ctrlKey || e.originalEvent.metaKey);

            // Shift or Ctrl ALWAYS enters selection/marquee mode under ANY Draw sub-tab
            if (modShift || modCtrl) {
                ensureDrawLayers();
                state.marqueeActive = true;
                state.marqueeMode = modCtrl ? 'toggle' : 'add';
                state.marqueeStartPx = { x: e.point.x, y: e.point.y };
                state.marqueeCurPx = { x: e.point.x, y: e.point.y };
                state.marqueeMoved = false;
                map.dragPan.disable();
                e.preventDefault();
                return;
            }

            if (state.tool === 'select') {
                const hit = queryDrawFeatureAt(e.point);
                if (hit) {
                    if (!state.selectedIds.has(hit.id)) {
                        state.selectedIds = new Set([hit.id]);
                        syncDrawSources(true, false);
                    }
                    state.movingSelected = true;
                    state.dragLastLngLat = [e.lngLat.lng, e.lngLat.lat];
                    state.dragMoved = false;
                    map.dragPan.disable();
                    e.preventDefault();
                } else {
                    // Drag on empty space in Select mode draws a marquee selection box
                    state.marqueeActive = true;
                    state.marqueeMode = 'replace';
                    state.marqueeStartPx = { x: e.point.x, y: e.point.y };
                    state.marqueeCurPx = { x: e.point.x, y: e.point.y };
                    state.marqueeMoved = false;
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
            if (!isDrawPanelOpen() || state.transformMode || state.marqueeActive) return;
            const cur = [e.lngLat.lng, e.lngLat.lat];

            if (state.movingSelected && state.dragLastLngLat) {
                const selItems = getSelectedItems();
                if (!selItems.length) return;
                if (!state.dragMoved) {
                    pushUndoSnapshot();
                    state.dragMoved = true;
                }
                const dLon = cur[0] - state.dragLastLngLat[0];
                const dLat = cur[1] - state.dragLastLngLat[1];
                const zBucket = getArrowZoomBucket();
                for (const sel of selItems) {
                    if (sel.drawType === 'arrow' && sel.start && sel.end) {
                        sel.start = [sel.start[0] + dLon, clampLat(sel.start[1] + dLat)];
                        sel.end = [sel.end[0] + dLon, clampLat(sel.end[1] + dLat)];
                        sel.geometry = buildArrowGeometry(sel.start, sel.end, zBucket);
                    } else {
                        sel.geometry.coordinates = shiftCoords(sel.geometry.coordinates, dLon, dLat);
                    }
                    if (sel.center) {
                        sel.center = [sel.center[0] + dLon, clampLat(sel.center[1] + dLat)];
                    }
                }
                state.dragLastLngLat = cur;
                syncDrawSources(false);
                return;
            }

            if (state.isPointerDown && state.dragStartLngLat) {
                state.dragMoved = true;
                state.dragLastLngLat = cur;
                const start = state.dragStartLngLat;

                if (state.tool === 'freehand') {
                    const dx = e.point.x - state.freehandLastPx.x;
                    const dy = e.point.y - state.freehandLastPx.y;
                    if (dx * dx + dy * dy >= 16) {
                        state.freehandPts.push(cur);
                        state.freehandLastPx = e.point;
                        setPreviewFeatures([{
                            type: 'Feature',
                            geometry: { type: 'LineString', coordinates: state.freehandPts },
                            properties: { strokeColor: state.strokeColor, strokeWidth: state.strokeWidth }
                        }]);
                        showLiveMeasure(cur, formatDist(pathLengthKm(state.freehandPts)));
                    }
                } else if (state.tool === 'arrow') {
                    const snapped = getSnappedPointFromAnchor(start, cur);
                    const end = snapped.point;
                    setPreviewFeatures([{
                        type: 'Feature',
                        geometry: buildArrowGeometry(start, end, getArrowZoomBucket()),
                        properties: { strokeColor: state.strokeColor, strokeWidth: state.strokeWidth }
                    }]);
                    const ang = state.snapEnabled ? ` · ${formatAngleDeg(snapped.brng)}` : '';
                    showLiveMeasure(end, `${formatDist(snapped.distKm)}${ang}`);
                } else if (state.tool === 'rect') {
                    const end = getSnappedRectCorner(start, cur);
                    const m = getRectMetrics(start, end);
                    setPreviewFeatures([{
                        type: 'Feature',
                        geometry: { type: 'Polygon', coordinates: [m.ring] },
                        properties: { strokeColor: state.strokeColor, fillColor: state.fillColor, strokeWidth: state.strokeWidth }
                    }]);
                    showLiveMeasure(m.center, `${formatDist(m.widthKm)} × ${formatDist(m.heightKm)}\nArea: ${formatArea(m.areaKm2)}`);
                } else if (state.tool === 'circle') {
                    const rKm = snapDistanceKm(haversineKm(start, cur));
                    const ring = buildGeodesicCircleRing(start, rKm, 64);
                    setPreviewFeatures([{
                        type: 'Feature',
                        geometry: { type: 'Polygon', coordinates: [ring] },
                        properties: { strokeColor: state.strokeColor, fillColor: state.fillColor, strokeWidth: state.strokeWidth }
                    }]);
                    showLiveMeasure(start, `r = ${formatDist(rKm)}\nArea: ${formatArea(polygonAreaKm2(ring))}`);
                } else if (state.tool === 'eqpoly') {
                    const rKm = snapDistanceKm(haversineKm(start, cur));
                    const brng = snapAngleRad(bearingRad(start, cur));
                    const ring = buildGeodesicRegularPolyRing(start, rKm, state.eqPolySides, brng);
                    setPreviewFeatures([{
                        type: 'Feature',
                        geometry: { type: 'Polygon', coordinates: [ring] },
                        properties: { strokeColor: state.strokeColor, fillColor: state.fillColor, strokeWidth: state.strokeWidth }
                    }]);
                    const ang = state.snapEnabled ? ` · ${formatAngleDeg(brng)}` : '';
                    showLiveMeasure(start, `r = ${formatDist(rKm)}${ang}\nArea: ${formatArea(polygonAreaKm2(ring))}`);
                }
                return;
            }

            if ((state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length > 0) {
                state.cursorLngLat = cur;
                updateMultiPointPreview();
            }
        });

        function finishDragGesture() {
            if (state.marqueeActive) {
                const startPx = state.marqueeStartPx;
                const endPx = state.marqueeCurPx || startPx;
                const moved = state.marqueeMoved;
                const mode = state.marqueeMode;

                state.marqueeActive = false;
                state.marqueeMoved = false;
                state.marqueeStartPx = null;
                state.marqueeCurPx = null;
                hideMarqueeBox();
                if (map.dragPan) map.dragPan.enable();
                state.suppressNextClickUntil = Date.now() + 200;

                if (moved && startPx && endPx) {
                    const hits = queryDrawFeaturesInBox(startPx, endPx);
                    if (mode === 'replace') {
                        state.selectedIds = new Set(hits.map((f) => f.id));
                    } else if (mode === 'add') {
                        hits.forEach((f) => state.selectedIds.add(f.id));
                    } else if (mode === 'toggle') {
                        hits.forEach((f) => {
                            if (state.selectedIds.has(f.id)) state.selectedIds.delete(f.id);
                            else state.selectedIds.add(f.id);
                        });
                    }
                    syncDrawSources(true, false);
                    if (state.selectedIds.size > 0) {
                        const hint = state.tool === 'select' ? 'Drag handles to resize or rotate.' : 'Press DEL to delete or open Select tab to resize/rotate.';
                        notify(`Selected ${state.selectedIds.size} drawing(s). ${hint}`);
                    }
                } else if (startPx) {
                    const hit = queryDrawFeatureAt(startPx);
                    if (mode === 'replace') {
                        state.selectedIds = hit ? new Set([hit.id]) : new Set();
                    } else if (mode === 'add') {
                        if (hit) state.selectedIds.add(hit.id);
                    } else if (mode === 'toggle') {
                        if (hit) {
                            if (state.selectedIds.has(hit.id)) state.selectedIds.delete(hit.id);
                            else state.selectedIds.add(hit.id);
                        }
                    }
                    syncDrawSources(true, false);
                }
                return;
            }

            if (state.movingSelected) {
                state.movingSelected = false;
                state.dragLastLngLat = null;
                if (map.dragPan) map.dragPan.enable();
                if (state.dragMoved) {
                    state.suppressNextClickUntil = Date.now() + 180;
                }
                updateTransformOverlay();
                return;
            }

            if (!state.isPointerDown || !state.dragStartLngLat) return;
            const start = state.dragStartLngLat;
            const rawEnd = state.dragLastLngLat || start;
            const moved = state.dragMoved;

            state.isPointerDown = false;
            state.dragStartLngLat = null;
            state.dragLastLngLat = null;
            if (map.dragPan) map.dragPan.enable();
            setPreviewFeatures([]);
            hideLiveMeasure();

            if (!moved) return;
            state.suppressNextClickUntil = Date.now() + 180;

            if (state.tool === 'freehand' && state.freehandPts.length >= 2) {
                const dist = pathLengthKm(state.freehandPts);
                const distText = formatDist(dist);
                addFeature({
                    drawType: 'freehand',
                    name: `Sketch (${distText})`,
                    geometry: { type: 'LineString', coordinates: state.freehandPts.slice() },
                    strokeColor: state.strokeColor,
                    strokeWidth: state.strokeWidth,
                    dashed: state.dashed
                }, false, { text: distText, coords: pathMidpoint(state.freehandPts) });
                notify(`Added freehand sketch — ${distText}.`);
            } else if (state.tool === 'arrow') {
                const snapped = getSnappedPointFromAnchor(start, rawEnd);
                const end = snapped.point;
                const dist = snapped.distKm;
                if (dist > 0.0005) {
                    const distText = formatDist(dist);
                    const zBucket = getArrowZoomBucket();
                    state.lastArrowZoomBucket = zBucket;
                    addFeature({
                        drawType: 'arrow',
                        name: `Arrow (${distText})`,
                        start: start.slice(),
                        end: end.slice(),
                        geometry: buildArrowGeometry(start, end, zBucket),
                        strokeColor: state.strokeColor,
                        strokeWidth: state.strokeWidth,
                        dashed: state.dashed
                    }, false, { text: distText, coords: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2] });
                    notify(`Added arrow — ${distText}.`);
                }
            } else if (state.tool === 'rect') {
                const end = getSnappedRectCorner(start, rawEnd);
                const m = getRectMetrics(start, end);
                if (m.areaKm2 > 1e-7) {
                    const areaText = formatArea(m.areaKm2);
                    const dimText = `${formatDist(m.widthKm)} × ${formatDist(m.heightKm)}`;
                    addFeature({
                        drawType: 'rect',
                        name: `Rect (${areaText})`,
                        geometry: { type: 'Polygon', coordinates: [m.ring] },
                        strokeColor: state.strokeColor,
                        fillColor: state.fillColor,
                        fillEnabled: state.fillEnabled,
                        fillOpacity: state.fillOpacity,
                        strokeWidth: state.strokeWidth,
                        dashed: state.dashed
                    }, false, { text: `${dimText}\nArea: ${areaText}`, coords: m.center });
                    notify(`Added rectangle — ${dimText}, Area: ${areaText}.`);
                }
            } else if (state.tool === 'circle') {
                const rKm = snapDistanceKm(haversineKm(start, rawEnd));
                if (rKm > 0.001) {
                    const ring = buildGeodesicCircleRing(start, rKm, 64);
                    const rText = formatDist(rKm);
                    const areaText = formatArea(polygonAreaKm2(ring));
                    addFeature({
                        drawType: 'circle',
                        name: `Circle (r = ${rText})`,
                        center: start.slice(),
                        radiusKm: rKm,
                        geometry: { type: 'Polygon', coordinates: [ring] },
                        strokeColor: state.strokeColor,
                        fillColor: state.fillColor,
                        fillEnabled: state.fillEnabled,
                        fillOpacity: state.fillOpacity,
                        strokeWidth: state.strokeWidth,
                        dashed: state.dashed
                    }, false, { text: `r = ${rText}\nArea: ${areaText}`, coords: start });
                    notify(`Added circle — r = ${rText}, Area: ${areaText}.`);
                }
            } else if (state.tool === 'eqpoly') {
                const rKm = snapDistanceKm(haversineKm(start, rawEnd));
                if (rKm > 0.001) {
                    const brng = snapAngleRad(bearingRad(start, rawEnd));
                    const sides = state.eqPolySides;
                    const ring = buildGeodesicRegularPolyRing(start, rKm, sides, brng);
                    const rText = formatDist(rKm);
                    const areaText = formatArea(polygonAreaKm2(ring));
                    addFeature({
                        drawType: 'eqpoly',
                        name: `${sides}-Poly (r = ${rText})`,
                        center: start.slice(),
                        radiusKm: rKm,
                        sides,
                        startBearingRad: brng,
                        geometry: { type: 'Polygon', coordinates: [ring] },
                        strokeColor: state.strokeColor,
                        fillColor: state.fillColor,
                        fillEnabled: state.fillEnabled,
                        fillOpacity: state.fillOpacity,
                        strokeWidth: state.strokeWidth,
                        dashed: state.dashed
                    }, false, { text: `r = ${rText}\nArea: ${areaText}`, coords: start });
                    notify(`Added ${sides}-sided polygon — r = ${rText}, Area: ${areaText}.`);
                }
            }

            state.freehandPts = [];
        }

        map.on('mouseup', finishDragGesture);
        window.addEventListener('mouseup', finishDragGesture);

        map.on('click', (e) => {
            if (!isDrawPanelOpen() || state.tool === 'pan' || state.tool === 'select') return;
            if (Date.now() < state.suppressNextClickUntil) return;
            if (e.originalEvent && (e.originalEvent.shiftKey || e.originalEvent.ctrlKey || e.originalEvent.metaKey)) return;

            let pt = [e.lngLat.lng, e.lngLat.lat];

            if (state.tool === 'line' || state.tool === 'polygon') {
                const last = state.polyVertices[state.polyVertices.length - 1];
                if (last) {
                    if (haversineKm(last, pt) < 0.0002) return;
                    if (state.snapEnabled) {
                        pt = getSnappedPointFromAnchor(last, pt).point;
                    }
                }
                state.polyVertices.push(pt);
                state.cursorLngLat = pt;
                updateMultiPointPreview();
                updatePolyActionBar();
                return;
            }

            if (state.tool === 'text') {
                const inputEl = document.getElementById('od-text-input');
                const txt = (inputEl ? inputEl.value : state.textValue).trim() || DEFAULT_TEXT_LABEL;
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
                    textBold: state.textBold,
                    rotationDeg: 0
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
                    emojiSize: state.emojiSize,
                    rotationDeg: 0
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

        window.addEventListener('keydown', (e) => {
            if (e.code === 'Space' && !isTextEditingElement(document.activeElement)) {
                state.spaceHeld = true;
            }
            if (e.key === 'Shift') {
                state.shiftHeld = true;
                if (isDrawPanelOpen() && !state.spaceHeld && !state.transformMode && typeof map !== 'undefined' && map && map.getCanvas) {
                    map.getCanvas().style.cursor = 'pointer';
                }
            }
            if (e.key === 'Control' || e.key === 'Meta') {
                state.ctrlHeld = true;
                if (isDrawPanelOpen() && !state.spaceHeld && !state.transformMode && typeof map !== 'undefined' && map && map.getCanvas) {
                    map.getCanvas().style.cursor = 'pointer';
                }
            }

            if (!isDrawPanelOpen()) return;

            const activeEl = document.activeElement;
            const typing = isTextEditingElement(activeEl);
            const tag = activeEl && activeEl.tagName;

            if (e.key === 'Escape') {
                if (state.polyVertices.length || state.isPointerDown || state.marqueeActive || state.transformMode) {
                    cancelActiveSketch();
                } else if (state.selectedIds.size > 0) {
                    state.selectedIds.clear();
                    syncDrawSources(true, false);
                } else if (state.subTab === 'draw') {
                    setDrawTool('pan');
                }
                return;
            }

            if (typing) return;

            const isDelKey = e.key === 'Delete' || e.key === 'Del' || e.code === 'Delete';
            const isBackspaceKey = e.key === 'Backspace';

            if (e.key === 'Enter' && (state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length >= 2) {
                e.preventDefault();
                finishMultiPointSketch();
            } else if ((isDelKey || (isBackspaceKey && tag !== 'SELECT')) && state.selectedIds.size > 0) {
                e.preventDefault();
                deleteSelectedFeatures();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
                if (state.features.length > 0) {
                    e.preventDefault();
                    state.selectedIds = new Set(state.features.map((f) => f.id));
                    syncDrawSources(true, false);
                    notify(`Selected all ${state.selectedIds.size} drawing(s).`);
                }
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) redoDraw();
                else undoDraw();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redoDraw();
            }
        });

        window.addEventListener('keyup', (e) => {
            if (e.code === 'Space') state.spaceHeld = false;
            if (e.key === 'Shift') state.shiftHeld = false;
            if (e.key === 'Control' || e.key === 'Meta') state.ctrlHeld = false;
            if (isDrawPanelOpen() && !state.transformMode && !state.middlePanning && typeof map !== 'undefined' && map && map.getCanvas) {
                map.getCanvas().style.cursor = getActiveToolCursor();
            }
        });
    }

    // ---------------------------------------------------------------------
    // Selection Actions, Reordering & GeoJSON Import / Export
    // ---------------------------------------------------------------------

    function deleteSelectedFeatures() {
        if (!state.selectedIds.size) return;
        const count = state.selectedIds.size;
        pushUndoSnapshot();
        state.features = state.features.filter((f) => !state.selectedIds.has(f.id));
        state.selectedIds.clear();
        clearUnusedSprites();
        syncDrawSources(true, true);
        notify(`Deleted ${count} selected drawing${count > 1 ? 's' : ''}.`);
    }

    function duplicateSelectedFeatures() {
        const items = getSelectedItems();
        if (!items.length) return;
        pushUndoSnapshot();
        const offsetDeg = Math.max(0.01, 2.0 / Math.pow(2, Math.max(0, getMapZoom() - 2)));
        const zBucket = getArrowZoomBucket();
        const newIds = new Set();

        for (const sel of items) {
            const copy = JSON.parse(JSON.stringify(sel));
            delete copy._spriteW;
            delete copy._spriteH;
            copy.id = `d${state.nextId++}`;
            copy.rev = 0;

            if (copy.drawType === 'arrow' && copy.start && copy.end) {
                copy.start = [copy.start[0] + offsetDeg, clampLat(copy.start[1] - offsetDeg * 0.6)];
                copy.end = [copy.end[0] + offsetDeg, clampLat(copy.end[1] - offsetDeg * 0.6)];
                copy.geometry = buildArrowGeometry(copy.start, copy.end, zBucket);
            } else {
                copy.geometry.coordinates = shiftCoords(copy.geometry.coordinates, offsetDeg, -offsetDeg * 0.6);
            }
            if (copy.center) {
                copy.center = [copy.center[0] + offsetDeg, clampLat(copy.center[1] - offsetDeg * 0.6)];
            }
            copy.name = `${copy.name} (copy)`;
            state.features.push(copy);
            if (copy.drawType === 'text' || copy.drawType === 'emoji') {
                bakeLabelSprite(copy);
            }
            newIds.add(copy.id);
        }

        state.selectedIds = newIds;
        syncDrawSources(true, true);
        notify(`Duplicated ${newIds.size} drawing${newIds.size > 1 ? 's' : ''}.`);
    }

    function reorderSelected(direction) {
        if (!state.selectedIds.size) return;
        const selected = state.features.filter((f) => state.selectedIds.has(f.id));
        const others = state.features.filter((f) => !state.selectedIds.has(f.id));
        if (!selected.length || !others.length) return;
        pushUndoSnapshot();
        state.features = direction === 'front'
            ? others.concat(selected)
            : selected.concat(others);
        syncDrawSources(true, false);
    }

    function clearAllDrawings() {
        if (!state.features.length) return;
        if (!confirm(`Clear all ${state.features.length} drawn item(s) from the map?`)) return;
        pushUndoSnapshot();
        state.features = [];
        state.selectedIds.clear();
        clearUnusedSprites();
        syncDrawSources(true, true);
        notify('Cleared all map drawings.');
    }

    function buildExportGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: state.features.map((item) => {
                const props = { ...item };
                delete props.geometry;
                delete props.rev;
                delete props._spriteW;
                delete props._spriteH;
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

                    let start = p.start;
                    let end = p.end;
                    if (defaultDrawType === 'arrow' && (!start || !end)) {
                        const shaft = gType === 'MultiLineString' ? f.geometry.coordinates[0] : f.geometry.coordinates;
                        if (Array.isArray(shaft) && shaft.length >= 2) {
                            start = shaft[0];
                            end = shaft[shaft.length - 1];
                        }
                    }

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
                        center: p.center,
                        radiusKm: p.radiusKm,
                        sides: p.sides,
                        startBearingRad: p.startBearingRad,
                        start,
                        end,
                        text: p.text,
                        textColor: p.textColor || '#ffffff',
                        textBgEnabled: p.textBgEnabled !== undefined ? !!p.textBgEnabled : true,
                        textBgColor: p.textBgColor || '#0f172a',
                        textSize: p.textSize || 15,
                        textBold: p.textBold !== undefined ? !!p.textBold : true,
                        emoji: p.emoji,
                        emojiSize: p.emojiSize || 28,
                        rotationDeg: typeof p.rotationDeg === 'number' ? p.rotationDeg : 0
                    };
                    state.features.push(item);
                    added++;
                }

                rebuildAllSpritesAndRender(true);
                notify(`Imported ${added} GeoJSON drawing(s).`);
            } catch (err) {
                notify(`Import failed: ${err.message}`, true);
            }
        };
        reader.readAsText(file);
    }

    // ---------------------------------------------------------------------
    // Sidebar UI Construction (Draw, Text, Emoji, Select Sub-Tabs)
    // ---------------------------------------------------------------------

    function refreshFeatureCountBadge() {
        const el = document.getElementById('od-count-badge');
        if (el) el.textContent = `${state.features.length}`;
    }

    function computeItemMetricHtml(item) {
        if (!item) return '';
        const isPoly = item.geometry.type === 'Polygon' || item.geometry.type === 'MultiPolygon';
        const isLine = item.geometry.type === 'LineString' || item.geometry.type === 'MultiLineString';

        if ((item.drawType === 'circle' || item.drawType === 'eqpoly') && item.radiusKm) {
            const area = polygonAreaKm2(item.geometry.coordinates[0]);
            return `r: <b>${formatDist(item.radiusKm)}</b> · <b>${formatArea(area)}</b>`;
        }
        if (isPoly) {
            return `Area: <b>${formatArea(polygonAreaKm2(item.geometry.coordinates[0]))}</b>`;
        }
        if (isLine) {
            const coords = item.geometry.type === 'MultiLineString' ? item.geometry.coordinates[0] : item.geometry.coordinates;
            return `Len: <b>${formatDist(pathLengthKm(coords))}</b>`;
        }
        const c = item.geometry.coordinates;
        return `Pos: <b>${c[1].toFixed(4)}, ${c[0].toFixed(4)}</b>`;
    }

    function updateSelectedHeaderAndListRow() {
        const sel = getSingleSelectedItem();
        if (sel) {
            const titleEl = document.getElementById('od-sel-title');
            if (titleEl) titleEl.textContent = sel.name;
            const metricEl = document.getElementById('od-sel-metric');
            if (metricEl) metricEl.innerHTML = computeItemMetricHtml(sel);
        }

        for (const item of getSelectedItems()) {
            const row = document.querySelector(`#od-items-list [data-pick-id="${item.id}"]`);
            if (row) {
                const nameSpan = row.querySelector('.od-item-name');
                if (nameSpan) nameSpan.textContent = item.name;
                const dot = row.querySelector('.od-item-dot');
                if (dot) {
                    dot.style.background = item.drawType === 'text' ? item.textColor : (item.strokeColor || '#38bdf8');
                }
            }
        }
    }

    function renderItemsList() {
        const listEl = document.getElementById('od-items-list');
        if (!listEl) return;

        if (!state.features.length) {
            listEl.innerHTML = `<div class="text-[11px] text-slate-400 text-center py-2">No drawings yet.</div>`;
            return;
        }

        listEl.innerHTML = state.features.slice().reverse().map((item) => {
            const active = state.selectedIds.has(item.id);
            const dotColor = item.drawType === 'text' ? item.textColor : (item.strokeColor || '#38bdf8');
            return `
                <div data-pick-id="${item.id}" class="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${active ? 'bg-sky-50 border-sky-400 text-sky-900 font-semibold' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}">
                    <div class="flex items-center gap-1.5 min-w-0">
                        <span class="od-item-dot w-2.5 h-2.5 rounded-full border border-slate-400 shrink-0" style="background:${dotColor}"></span>
                        <span class="od-item-name truncate">${escapeHtml(item.name)}</span>
                    </div>
                    <button type="button" data-fly-id="${item.id}" title="Center on item" class="text-slate-400 hover:text-sky-600 px-1 shrink-0">
                        <i class="fa-solid fa-crosshairs text-[10px]"></i>
                    </button>
                </div>
            `;
        }).join('');

        listEl.querySelectorAll('[data-pick-id]').forEach((row) => {
            row.addEventListener('click', (e) => {
                const id = row.dataset.pickId;
                if (e.ctrlKey || e.metaKey) {
                    if (state.selectedIds.has(id)) state.selectedIds.delete(id);
                    else state.selectedIds.add(id);
                } else if (e.shiftKey) {
                    state.selectedIds.add(id);
                } else {
                    state.selectedIds = new Set([id]);
                }
                syncDrawSources(true, false);
            });
        });
        listEl.querySelectorAll('[data-fly-id]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const item = state.features.find((f) => f.id === btn.dataset.flyId);
                if (!item) return;
                state.selectedIds = new Set([item.id]);
                syncDrawSources(true, false);
                map.flyTo({ center: featureCenter(item), zoom: Math.max(getMapZoom(), 4), essential: true });
            });
        });
    }

    function refreshSelectInspector(forceRebuild = false) {
        const editor = document.getElementById('od-select-editor');
        if (!editor) return;

        const selItems = getSelectedItems();
        const sel = selItems.length === 1 ? selItems[0] : null;
        const nextKey = selItems.length === 0
            ? '__NONE__'
            : (sel ? sel.id : `__MULTI__:${selItems.length}`);
        const nextType = sel ? sel.drawType : (selItems.length > 1 ? '__MULTI__' : null);

        renderItemsList();

        // Preserve live focus: do NOT rebuild editor DOM if same selection & type are already mounted
        if (!forceRebuild && state.renderedEditorKey === nextKey && state.renderedEditorType === nextType) {
            updateSelectedHeaderAndListRow();
            return;
        }

        state.renderedEditorKey = nextKey;
        state.renderedEditorType = nextType;
        state.editUndoArmed = false;

        if (!selItems.length) {
            editor.innerHTML = `
                <div class="text-[11px] text-slate-500 text-center py-3 leading-relaxed">
                    Click a drawing or drag a box on the map to select.<br>
                    Hold <b>Shift</b> to add, <b>Ctrl</b> to toggle, or press <b>DEL</b> to delete.
                </div>
            `;
            return;
        }

        // Multi-selection inspector (2+ features selected)
        if (selItems.length > 1) {
            const hasShapes = selItems.some((it) => it.drawType !== 'text' && it.drawType !== 'emoji');
            editor.innerHTML = `
                <div class="space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-bold text-slate-800">${selItems.length} drawings selected</span>
                        <button type="button" id="od-sel-clear" class="text-[10px] font-semibold text-sky-600 hover:underline">Clear</button>
                    </div>
                    <p class="text-[10px] text-slate-500 leading-snug">
                        Drag to move together, use box handles to resize, top handle to rotate, or press <b>DEL</b>.
                    </p>
                    ${hasShapes ? `
                    <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded border border-slate-200">
                        <span>Apply Stroke Color</span>
                        <input type="color" id="od-multi-scolor" value="${state.strokeColor}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                    </label>` : ''}
                    <div class="grid grid-cols-4 gap-1 pt-1 border-t border-slate-200">
                        <button type="button" id="od-sel-front" title="Bring Selected to Front" class="py-1 px-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-700">Front</button>
                        <button type="button" id="od-sel-back" title="Send Selected to Back" class="py-1 px-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-700">Back</button>
                        <button type="button" id="od-sel-dup" title="Duplicate Selected" class="py-1 px-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-[10px] font-semibold text-sky-700">Copy</button>
                        <button type="button" id="od-sel-del" title="Delete Selected (DEL)" class="py-1 px-1.5 rounded bg-rose-50 hover:bg-rose-100 border border-rose-300 text-[10px] font-bold text-rose-700">Delete</button>
                    </div>
                </div>
            `;

            const multiColor = document.getElementById('od-multi-scolor');
            if (multiColor) {
                multiColor.addEventListener('pointerdown', () => { state.editUndoArmed = true; });
                multiColor.addEventListener('input', (e) => {
                    if (state.editUndoArmed) {
                        pushUndoSnapshot();
                        state.editUndoArmed = false;
                    }
                    for (const it of getSelectedItems()) {
                        if (it.drawType !== 'text' && it.drawType !== 'emoji') {
                            it.strokeColor = e.target.value;
                        }
                    }
                    syncDrawSources(false);
                });
            }
            document.getElementById('od-sel-clear')?.addEventListener('click', () => {
                state.selectedIds.clear();
                syncDrawSources(true, false);
            });
            document.getElementById('od-sel-front')?.addEventListener('click', () => reorderSelected('front'));
            document.getElementById('od-sel-back')?.addEventListener('click', () => reorderSelected('back'));
            document.getElementById('od-sel-dup')?.addEventListener('click', duplicateSelectedFeatures);
            document.getElementById('od-sel-del')?.addEventListener('click', deleteSelectedFeatures);
            return;
        }

        // Single-selection inspector
        const isLabel = sel.drawType === 'text';
        const isEmoji = sel.drawType === 'emoji';
        const isPoint = sel.drawType === 'point';
        const isEqPoly = sel.drawType === 'eqpoly';
        const isPoly = sel.geometry.type === 'Polygon' || sel.geometry.type === 'MultiPolygon';

        const metricLine = computeItemMetricHtml(sel);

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
                    <input type="range" id="od-sel-tsize" min="10" max="72" value="${sel.textSize || 15}" class="flex-1 accent-sky-600 h-1">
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
            const selEmojiButtons = QUICK_EMOJIS.map((em) => `
                <button type="button" data-sel-emoji="${em}"
                    class="od-sel-emoji-btn h-7 rounded border text-base flex items-center justify-center transition-colors ${em === sel.emoji ? 'bg-sky-100 border-sky-500' : 'bg-white border-slate-200 hover:bg-slate-100'}">${em}</button>
            `).join('');
            fieldsHtml = `
                <div class="flex items-center gap-2 text-[11px] text-slate-600">
                    <span>Size:</span>
                    <input type="range" id="od-sel-esize" min="16" max="96" value="${sel.emojiSize || 28}" class="flex-1 accent-sky-600 h-1">
                    <span id="od-sel-esize-lbl" class="font-mono-code w-8 text-right">${sel.emojiSize || 28}px</span>
                </div>
                <div class="space-y-1">
                    <div class="text-[11px] font-semibold text-slate-600">Change Icon:</div>
                    <div class="grid grid-cols-8 gap-1">${selEmojiButtons}</div>
                </div>
            `;
        } else {
            fieldsHtml = `
                <div class="grid grid-cols-2 gap-2 items-center">
                    <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded border border-slate-200">
                        <span>${isPoint ? 'Color' : 'Stroke'}</span>
                        <input type="color" id="od-sel-scolor" value="${sel.strokeColor || '#ef4444'}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                    </label>
                    ${!isPoint ? `
                    <label class="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer px-1">
                        <input type="checkbox" id="od-sel-dashed" ${sel.dashed ? 'checked' : ''} class="accent-sky-600"> Dashed Line
                    </label>` : '<div></div>'}
                </div>
                ${isPoly ? `
                <div class="grid grid-cols-2 gap-2 items-center">
                    <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded border border-slate-200">
                        <span>Fill</span>
                        <input type="color" id="od-sel-fcolor" value="${sel.fillColor || '#38bdf8'}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                    </label>
                    <label class="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer px-1">
                        <input type="checkbox" id="od-sel-fillon" ${sel.fillEnabled ? 'checked' : ''} class="accent-sky-600"> Fill Shapes
                    </label>
                </div>` : ''}
                ${isPoint ? `
                <div class="flex items-center gap-2 text-[11px] text-slate-600">
                    <span>Radius:</span>
                    <input type="range" id="od-sel-prad" min="3" max="24" value="${sel.pointRadius || 6}" class="flex-1 accent-sky-600 h-1">
                    <span id="od-sel-prad-lbl" class="font-mono-code w-8 text-right">${sel.pointRadius || 6}px</span>
                </div>` : `
                <div class="flex items-center gap-2 text-[11px] text-slate-600">
                    <span>Width:</span>
                    <input type="range" id="od-sel-swidth" min="1" max="12" value="${sel.strokeWidth || 3}" class="flex-1 accent-sky-600 h-1">
                    <span id="od-sel-swidth-lbl" class="font-mono-code w-8 text-right">${sel.strokeWidth || 3}px</span>
                </div>`}
                ${isPoly ? `
                <div class="flex items-center gap-2 text-[11px] text-slate-600">
                    <span>Fill Op:</span>
                    <input type="range" id="od-sel-fop" min="5" max="90" value="${Math.round((sel.fillOpacity ?? 0.25) * 100)}" class="flex-1 accent-sky-600 h-1">
                    <span id="od-sel-fop-lbl" class="font-mono-code w-8 text-right">${Math.round((sel.fillOpacity ?? 0.25) * 100)}%</span>
                </div>` : ''}
                ${isEqPoly && sel.center && sel.radiusKm ? `
                <div class="flex items-center gap-2 text-[11px] text-slate-600">
                    <span>Sides:</span>
                    <input type="range" id="od-sel-sides" min="3" max="16" value="${sel.sides || 6}" class="flex-1 accent-sky-600 h-1">
                    <span id="od-sel-sides-lbl" class="font-mono-code w-8 text-right">${sel.sides || 6}</span>
                </div>` : ''}
            `;
        }

        editor.innerHTML = `
            <div class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <span id="od-sel-title" class="text-xs font-bold text-slate-800 truncate">${escapeHtml(sel.name)}</span>
                    <span id="od-sel-metric" class="text-[10px] font-mono-code text-slate-500 shrink-0">${metricLine}</span>
                </div>
                ${fieldsHtml}
                <div class="grid grid-cols-4 gap-1 pt-1 border-t border-slate-200">
                    <button type="button" id="od-sel-front" title="Bring to Front" class="py-1 px-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-700">Front</button>
                    <button type="button" id="od-sel-back" title="Send to Back" class="py-1 px-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-700">Back</button>
                    <button type="button" id="od-sel-dup" title="Duplicate" class="py-1 px-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-[10px] font-semibold text-sky-700">Copy</button>
                    <button type="button" id="od-sel-del" title="Delete Selected (DEL)" class="py-1 px-1.5 rounded bg-rose-50 hover:bg-rose-100 border border-rose-300 text-[10px] font-bold text-rose-700">Delete</button>
                </div>
            </div>
        `;

        const armUndo = () => { state.editUndoArmed = true; };
        const commitEditUndoIfArmed = () => {
            if (state.editUndoArmed) {
                pushUndoSnapshot();
                state.editUndoArmed = false;
            }
        };

        // Live edit helpers call syncDrawSources(false) so DOM controls NEVER lose focus
        const bindLiveInput = (id, fn) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('focus', armUndo);
            el.addEventListener('pointerdown', armUndo);
            el.addEventListener('input', () => {
                commitEditUndoIfArmed();
                fn(el);
                syncDrawSources(false);
            });
        };
        const bindLiveChange = (id, fn) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('change', () => {
                pushUndoSnapshot();
                fn(el);
                syncDrawSources(false);
            });
        };

        bindLiveInput('od-sel-text', (el) => {
            sel.text = el.value;
            sel.name = `Text: "${(el.value.trim() || 'Label').split('\n')[0].slice(0, 22)}"`;
            bakeLabelSprite(sel);
        });
        bindLiveInput('od-sel-tcolor', (el) => { sel.textColor = el.value; bakeLabelSprite(sel); });
        bindLiveInput('od-sel-tbg', (el) => { sel.textBgColor = el.value; bakeLabelSprite(sel); });
        bindLiveInput('od-sel-tsize', (el) => {
            sel.textSize = Number(el.value);
            const lbl = document.getElementById('od-sel-tsize-lbl');
            if (lbl) lbl.textContent = `${sel.textSize}px`;
            bakeLabelSprite(sel);
        });
        bindLiveChange('od-sel-tbg-on', (el) => { sel.textBgEnabled = el.checked; bakeLabelSprite(sel); });
        bindLiveChange('od-sel-tbold', (el) => { sel.textBold = el.checked; bakeLabelSprite(sel); });

        bindLiveInput('od-sel-esize', (el) => {
            sel.emojiSize = Number(el.value);
            const lbl = document.getElementById('od-sel-esize-lbl');
            if (lbl) lbl.textContent = `${sel.emojiSize}px`;
            bakeLabelSprite(sel);
        });

        editor.querySelectorAll('.od-sel-emoji-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const nextEmoji = btn.dataset.selEmoji;
                if (!nextEmoji || sel.emoji === nextEmoji) return;
                pushUndoSnapshot();
                sel.emoji = nextEmoji;
                const c = sel.geometry && sel.geometry.coordinates;
                sel.name = Array.isArray(c) && c.length >= 2
                    ? `${sel.emoji} Pin (${c[1].toFixed(2)}, ${c[0].toFixed(2)})`
                    : `${sel.emoji} Pin`;
                bakeLabelSprite(sel);
                editor.querySelectorAll('.od-sel-emoji-btn').forEach((b) => {
                    const on = b.dataset.selEmoji === sel.emoji;
                    b.classList.toggle('bg-sky-100', on);
                    b.classList.toggle('border-sky-500', on);
                    b.classList.toggle('bg-white', !on);
                    b.classList.toggle('border-slate-200', !on);
                });
                syncDrawSources(false);
            });
        });

        bindLiveInput('od-sel-scolor', (el) => { sel.strokeColor = el.value; });
        bindLiveInput('od-sel-fcolor', (el) => { sel.fillColor = el.value; });
        bindLiveInput('od-sel-prad', (el) => {
            sel.pointRadius = Number(el.value);
            const lbl = document.getElementById('od-sel-prad-lbl');
            if (lbl) lbl.textContent = `${sel.pointRadius}px`;
        });
        bindLiveInput('od-sel-swidth', (el) => {
            sel.strokeWidth = Number(el.value);
            const lbl = document.getElementById('od-sel-swidth-lbl');
            if (lbl) lbl.textContent = `${sel.strokeWidth}px`;
        });
        bindLiveChange('od-sel-dashed', (el) => { sel.dashed = el.checked; });
        bindLiveChange('od-sel-fillon', (el) => { sel.fillEnabled = el.checked; });
        bindLiveInput('od-sel-fop', (el) => {
            sel.fillOpacity = Number(el.value) / 100;
            const lbl = document.getElementById('od-sel-fop-lbl');
            if (lbl) lbl.textContent = `${el.value}%`;
        });
        bindLiveInput('od-sel-sides', (el) => {
            sel.sides = Number(el.value);
            const lbl = document.getElementById('od-sel-sides-lbl');
            if (lbl) lbl.textContent = `${sel.sides}`;
            if (sel.center && sel.radiusKm) {
                const ring = buildGeodesicRegularPolyRing(sel.center, sel.radiusKm, sel.sides, sel.startBearingRad || 0);
                sel.geometry = { type: 'Polygon', coordinates: [ring] };
                sel.name = `${sel.sides}-Poly (r = ${formatDist(sel.radiusKm)})`;
            }
        });

        document.getElementById('od-sel-front')?.addEventListener('click', () => reorderSelected('front'));
        document.getElementById('od-sel-back')?.addEventListener('click', () => reorderSelected('back'));
        document.getElementById('od-sel-dup')?.addEventListener('click', duplicateSelectedFeatures);
        document.getElementById('od-sel-del')?.addEventListener('click', deleteSelectedFeatures);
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
            <!-- Sub-Tab Navigation: Draw | Text | Emoji | Select (#) -->
            <div class="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
                <button type="button" id="od-subtab-draw" class="flex-1 px-1.5 py-1.5 rounded-md bg-sky-600 text-white font-bold shadow-sm text-[11px] flex items-center justify-center gap-1 whitespace-nowrap">
                    <i class="fa-solid fa-pen"></i> Draw
                </button>
                <button type="button" id="od-subtab-text" class="flex-1 px-1.5 py-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 font-semibold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap">
                    <i class="fa-solid fa-font"></i> Text
                </button>
                <button type="button" id="od-subtab-emoji" class="flex-1 px-1.5 py-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 font-semibold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap">
                    <span>📍</span> Emoji
                </button>
                <button type="button" id="od-subtab-select" class="flex-[1.35] px-2 py-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 font-semibold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap">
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
                        <button type="button" data-tool="eqpoly" class="od-tool-btn py-1.5 px-1 rounded-lg border text-[11px] font-semibold flex flex-col items-center gap-0.5 transition-colors">
                            <i class="fa-solid fa-shapes text-xs"></i><span>Eq-Poly</span>
                        </button>
                    </div>

                    <div class="pt-2 border-t border-slate-200 space-y-2">
                        <div class="flex items-center justify-between gap-1.5 flex-wrap">${swatchButtons}</div>

                        <!-- Stroke Color + Dashed Line -->
                        <div class="grid grid-cols-2 gap-2 items-center">
                            <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded-md border border-slate-200">
                                <span>Stroke</span>
                                <input type="color" id="od-stroke-color" value="${state.strokeColor}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                            </label>
                            <label class="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer px-1 select-none">
                                <input type="checkbox" id="od-dashed" ${state.dashed ? 'checked' : ''} class="accent-sky-600 rounded cursor-pointer">
                                <span>Dashed Line</span>
                            </label>
                        </div>

                        <!-- Fill Color + Fill Shapes + Fill Opacity (visible only for Polygon, Rect, Circle, Eq-Poly) -->
                        <div id="od-fill-controls" class="hidden space-y-2">
                            <div class="grid grid-cols-2 gap-2 items-center">
                                <label class="flex items-center justify-between text-[11px] text-slate-600 bg-white px-2 py-1 rounded-md border border-slate-200">
                                    <span>Fill</span>
                                    <input type="color" id="od-fill-color" value="${state.fillColor}" class="w-6 h-5 cursor-pointer bg-transparent border-0">
                                </label>
                                <label class="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer px-1 select-none">
                                    <input type="checkbox" id="od-fill-enabled" ${state.fillEnabled ? 'checked' : ''} class="accent-sky-600 rounded cursor-pointer">
                                    <span>Fill Shapes</span>
                                </label>
                            </div>
                            <div class="flex items-center gap-2 text-[11px] text-slate-600">
                                <span class="w-12">Fill Op:</span>
                                <input type="range" id="od-fill-opacity" min="5" max="90" value="${Math.round(state.fillOpacity * 100)}" class="flex-1 accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                                <span id="od-fill-opacity-lbl" class="font-mono-code w-8 text-right">${Math.round(state.fillOpacity * 100)}%</span>
                            </div>
                        </div>

                        <!-- Stroke Width -->
                        <div class="flex items-center gap-2 text-[11px] text-slate-600">
                            <span class="w-12">Width:</span>
                            <input type="range" id="od-stroke-width" min="1" max="12" value="${state.strokeWidth}" class="flex-1 accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                            <span id="od-stroke-width-lbl" class="font-mono-code w-8 text-right">${state.strokeWidth}px</span>
                        </div>

                        <!-- Eq-Poly Sides Parameter (visible only for Eq-Poly) -->
                        <div id="od-eqpoly-controls" class="hidden flex items-center gap-2 text-[11px] text-slate-600">
                            <span class="w-12">Sides:</span>
                            <input type="range" id="od-eqpoly-sides" min="3" max="16" value="${state.eqPolySides}" class="flex-1 accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                            <span id="od-eqpoly-sides-lbl" class="font-mono-code w-8 text-right">${state.eqPolySides}</span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- SUB-TAB 2: TEXT LABELS -->
            <div id="od-pane-text" class="hidden space-y-3">
                <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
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
                </div>
            </div>

            <!-- SUB-TAB 3: EMOJI & FLAG PINS -->
            <div id="od-pane-emoji" class="hidden space-y-3">
                <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
                    <div class="flex items-center justify-between text-[11px] text-slate-600">
                        <span class="font-semibold">Quick Emoji &amp; Flag Pins:</span>
                        <span class="font-mono-code text-[10px]">Size: <b id="od-emoji-size-lbl">${state.emojiSize}px</b></span>
                    </div>
                    <input type="range" id="od-emoji-size" min="16" max="56" value="${state.emojiSize}" class="w-full accent-sky-600 h-1 bg-slate-200 rounded cursor-pointer">
                    <div class="grid grid-cols-8 gap-1">${emojiButtons}</div>
                </div>
            </div>

            <!-- SUB-TAB 4: SELECT & MANAGE -->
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

            <!-- Persistent Bottom Action Bar (Undo / Redo / GeoJSON / Draw-Only Measure Options) -->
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
                <div id="od-measure-options" class="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200 text-[11px] text-slate-700">
                    <label class="flex items-center gap-1.5 cursor-pointer select-none" title="Use metric units (m / km) instead of imperial (ft / mi)">
                        <input type="checkbox" id="od-unit-metric" ${state.metricUnits ? 'checked' : ''} class="accent-sky-600 rounded cursor-pointer">
                        <span>Metric</span>
                    </label>
                    <label class="flex items-center gap-1.5 cursor-pointer select-none" title="Snap measurements to rounded values and angles to 45° steps">
                        <input type="checkbox" id="od-snap-enabled" ${state.snapEnabled ? 'checked' : ''} class="accent-sky-600 rounded cursor-pointer">
                        <span>Snap</span>
                    </label>
                    <label class="flex items-center gap-1.5 cursor-pointer select-none" title="Keep measurement text label on the map after finishing a shape">
                        <input type="checkbox" id="od-keep-measure-text" ${state.keepMeasureText ? 'checked' : ''} class="accent-sky-600 rounded cursor-pointer">
                        <span>Text</span>
                    </label>
                </div>
            </div>
        `;

        // Bind sub-tabs
        document.getElementById('od-subtab-draw').addEventListener('click', () => setDrawSubTab('draw'));
        document.getElementById('od-subtab-text').addEventListener('click', () => setDrawSubTab('text'));
        document.getElementById('od-subtab-emoji').addEventListener('click', () => setDrawSubTab('emoji'));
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
        document.getElementById('od-eqpoly-sides').addEventListener('input', (e) => {
            state.eqPolySides = Number(e.target.value);
            document.getElementById('od-eqpoly-sides-lbl').textContent = `${state.eqPolySides}`;
        });

        // Bind Units, Snap & Measure Text controls
        document.getElementById('od-unit-metric').addEventListener('change', (e) => {
            state.metricUnits = e.target.checked;
            updateSelectedHeaderAndListRow();
            if ((state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length > 0) {
                updateMultiPointPreview();
            }
        });
        document.getElementById('od-snap-enabled').addEventListener('change', (e) => {
            state.snapEnabled = e.target.checked;
            if ((state.tool === 'line' || state.tool === 'polygon') && state.polyVertices.length > 0) {
                updateMultiPointPreview();
            }
        });
        document.getElementById('od-keep-measure-text').addEventListener('change', (e) => {
            state.keepMeasureText = e.target.checked;
        });

        // Bind Text controls (auto-clear default "Map Label" on focus)
        const textInput = document.getElementById('od-text-input');
        textInput.addEventListener('focus', () => {
            if (textInput.value.trim() === DEFAULT_TEXT_LABEL) {
                textInput.value = '';
                state.textValue = '';
            }
        });
        textInput.addEventListener('input', (e) => { state.textValue = e.target.value; });
        document.getElementById('od-text-color').addEventListener('input', (e) => { state.textColor = e.target.value; });
        document.getElementById('od-text-bg-color').addEventListener('input', (e) => { state.textBgColor = e.target.value; });
        document.getElementById('od-text-size').addEventListener('input', (e) => {
            state.textSize = Number(e.target.value);
            document.getElementById('od-text-size-lbl').textContent = `${state.textSize}px`;
        });
        document.getElementById('od-text-bg-on').addEventListener('change', (e) => { state.textBgEnabled = e.target.checked; });
        document.getElementById('od-text-bold').addEventListener('change', (e) => { state.textBold = e.target.checked; });

        // Bind Emoji controls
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
                setDrawTool('emoji', { remember: false });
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

        // Disarm cursor when leaving Draw tab, and restore remembered tool upon return
        state.wasDrawPanelOpen = isDrawPanelOpen();
        const observer = new MutationObserver(() => {
            const open = isDrawPanelOpen();
            if (open === state.wasDrawPanelOpen) return;
            state.wasDrawPanelOpen = open;

            if (!open) {
                if (state.tool !== 'pan') {
                    setDrawTool('pan', { remember: false });
                } else {
                    cancelActiveSketch();
                }
            } else {
                ensureDrawLayers();
                raiseDrawLayersToTop();
                if (state.subTab === 'draw') {
                    setDrawTool(state.lastDrawTool || 'pan', { remember: false });
                } else if (state.subTab === 'text') {
                    setDrawTool('text', { remember: false });
                } else if (state.subTab === 'emoji') {
                    setDrawTool('emoji', { remember: false });
                } else if (state.subTab === 'select') {
                    setDrawTool('select', { remember: false });
                    refreshSelectInspector(true);
                }
            }
        });
        observer.observe(host, { attributes: true, attributeFilter: ['class'] });

        setDrawSubTab('draw');
        refreshSelectInspector(true);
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

    window.getOpenDrawCursor = function () {
        return isDrawPanelOpen() ? getActiveToolCursor() : null;
    };
    window.isOpenDrawPointerDown = function () {
        return !!(state.isPointerDown || state.movingSelected);
    };
    window.hideOpenDrawMeasure = hideLiveMeasure;


    window.setOpenDrawTool = setDrawTool;
    window.setOpenDrawSubTab = setDrawSubTab;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initOpenDraw);
    } else {
        initOpenDraw();
    }
})();
