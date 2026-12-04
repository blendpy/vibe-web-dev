/*************************************************************************
 * openoceancurrents.js
 * Offline Ocean Currents with Directional Line Arrows (Low GPU Load)
 * Requires: openoceancurrents_data.js
 *************************************************************************/
let ocInitialized = false;
let ocEnabled = false;
let ocSeason = 'summer';
let ocFilter = 'all';
let ocSelectedId = null;
let ocPopup = null;
let ocActiveCount = 0;

const OC_COLORS = {
    warm: '#f97316',
    mod:  '#eab308',
    cold: '#38bdf8'
};

function ocNormalizeLon(lon) {
    return ((lon + 540) % 360) - 180;
}

function ocUnwrapCoords(coords) {
    if (!coords || coords.length === 0) return [];
    const out = [[coords[0][0], coords[0][1]]];
    for (let i = 1; i < coords.length; i++) {
        let lon = coords[i][0];
        const prevLon = out[i - 1][0];
        while (lon - prevLon > 180) lon -= 360;
        while (lon - prevLon < -180) lon += 360;
        out.push([lon, coords[i][1]]);
    }
    return out;
}

function ocSmoothCoords(rawCoords, subdivisions = 2) {
    const pts = ocUnwrapCoords(rawCoords);
    if (pts.length < 3 || subdivisions <= 1) return pts;

    const smooth = [];
    for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[Math.min(pts.length - 1, i + 2)];

        for (let s = 0; s < subdivisions; s++) {
            const t = s / subdivisions;
            const t2 = t * t;
            const t3 = t2 * t;

            const lon = 0.5 * (
                (2 * p1[0]) +
                (-p0[0] + p2[0]) * t +
                (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
                (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3
            );
            const lat = 0.5 * (
                (2 * p1[1]) +
                (-p0[1] + p2[1]) * t +
                (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
                (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3
            );
            smooth.push([ocNormalizeLon(lon), Math.max(-85, Math.min(85, lat))]);
        }
    }
    const last = pts[pts.length - 1];
    smooth.push([ocNormalizeLon(last[0]), last[1]]);
    return smooth;
}

function ocSplitAntimeridian(pts) {
    if (!pts || pts.length < 2) return null;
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

    return parts.length === 1
        ? { type: 'LineString', coordinates: parts[0] }
        : { type: 'MultiLineString', coordinates: parts };
}

function getFilteredOceanCurrents() {
    if (!window.OCEAN_CURRENTS_DATA?.currents) return [];
    return window.OCEAN_CURRENTS_DATA.currents;
}

function rebuildOceanCurrentsData() {
    if (!ocInitialized) return;

    const list = getFilteredOceanCurrents();
    const features = [];

    for (const raw of list) {
        const c = ocHydrateCurrent(raw);
        const smoothPts = ocSmoothCoords(c.coords, 2);
        const geom = ocSplitAntimeridian(smoothPts);
        if (!geom) continue;

        const isSel = c.id === ocSelectedId;
        features.push({
            type: 'Feature',
            geometry: geom,
            properties: {
                id: c.id,
                name: c.name,
                type: c.type,
                basin: c.basin,
                speed: ocFormatSpeed(c),
                strength: c.strength || 2,
                note: c.note,
                color: OC_COLORS[c.type] || '#38bdf8',
                selected: isSel,
                dimmed: !!ocSelectedId && !isSel
            }
        });
    }

    ocActiveCount = features.length;
    map.getSource('src-oc-lines').setData({ type: 'FeatureCollection', features });
}

function ocHydrateCurrent(c) {
    const num = c.n ?? c.id;
    const id = typeof c.id === 'string' ? c.id : `oscar-${num}`;
    const name = c.name || `OSCAR Surface Flow #${num}`;
    const note = c.note || `NASA OSCAR 0.25° surface current streamline (mean speed ${c.speed || ''}).`;
    return { ...c, id, name, note };
}

function ocFormatSpeed(c) {
    if (typeof c.speedMs === 'number' && Number.isFinite(c.speedMs)) {
        const ms = c.speedMs;
        const kt = (ms * 1.94384).toFixed(1);
        return `${ms.toFixed(2)} m/s (${kt} kt)`;
    }
    return c.speed || 'N/A';
}


function ensureOceanArrowImage() {
    if (map.hasImage('oc-arrow')) return;

    const size = 24;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.moveTo(5, 5);
    ctx.lineTo(20, 12);
    ctx.lineTo(5, 19);
    ctx.lineTo(9, 12);
    ctx.closePath();

    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();

    map.addImage('oc-arrow', {
        width: size,
        height: size,
        data: ctx.getImageData(0, 0, size, size).data
    });
}


function initOceanCurrentsLayers() {
    if (ocInitialized) return true;

    if (!window.OCEAN_CURRENTS_DATA?.currents) {
        showStatus('openoceancurrents_data.js not loaded.', true);
        return false;
    }

    const emptyFc = { type: 'FeatureCollection', features: [] };
    map.addSource('src-oc-lines', { type: 'geojson', data: emptyFc });

    ensureOceanArrowImage();

    map.addLayer({
        id: 'lyr-oc-lines',
        type: 'line',
        source: 'src-oc-lines',
        layout: {
            'visibility': 'visible',
            'line-cap': 'round',
            'line-join': 'round'
        },
        paint: {
            'line-color': ['coalesce', ['get', 'color'], '#38bdf8'],
            'line-width': [
                'interpolate', ['linear'], ['zoom'],
                1, ['case', ['==', ['get', 'selected'], true], 6.0, ['*', ['coalesce', ['get', 'strength'], 2], 1.5]],
                6, ['case', ['==', ['get', 'selected'], true], 9.5, ['*', ['coalesce', ['get', 'strength'], 2], 2.4]]
            ],
            'line-opacity': [
                'case',
                ['==', ['get', 'selected'], true], 0.96,
                ['==', ['get', 'dimmed'], true], 0.15,
                [
                    'interpolate', ['linear'], ['coalesce', ['get', 'strength'], 2],
                    1, 0.1,
                    2, 0.22,
                    3, 0.68,
                    4, 0.90
                ]
            ]
        }
    });

    ensureOceanArrowImage();

    map.addLayer({
        id: 'lyr-oc-arrows',
        type: 'symbol',
        source: 'src-oc-lines',
        layout: {
            'visibility': 'visible',
            'symbol-placement': 'line',
            'symbol-spacing': 260,
            'icon-image': 'oc-arrow',
            'icon-size': ['interpolate', ['linear'], ['zoom'], 1, 0.4, 6, 0.65],
            'icon-allow-overlap': false,
            'icon-ignore-placement': false,
            'icon-rotation-alignment': 'map'
        },
        paint: {
            'icon-opacity': [
                'case',
                ['==', ['get', 'dimmed'], true], 0.15,
                0.9
            ]
        }
    });

    map.on('mouseenter', 'lyr-oc-lines', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'lyr-oc-lines', () => { map.getCanvas().style.cursor = ''; });

    map.on('click', (e) => {
        if (!ocEnabled || !map.getLayer('lyr-oc-lines')) return;

        const pad = 14;
        const bbox = [
            [e.point.x - pad, e.point.y - pad],
            [e.point.x + pad, e.point.y + pad]
        ];
        const hits = map.queryRenderedFeatures(bbox, { layers: ['lyr-oc-lines'] });
        if (!hits.length) return;

        e.preventDefault();
        if (e.originalEvent) e.originalEvent._skipMapInspect = true;

        const p = hits[0].properties;
        selectOceanCurrent(p.id, e.lngLat);
    });

    ocInitialized = true;
    return true;
}

function selectOceanCurrent(id, clickLngLat) {
    const raw = window.OCEAN_CURRENTS_DATA?.currents?.find((item) => ocHydrateCurrent(item).id === id);
    if (!raw) return;
    const c = ocHydrateCurrent(raw);

    if (!c) return;

    ocSelectedId = c.id;
    rebuildOceanCurrentsData();

    const isWarm = c.type === 'warm';
    const isModerate = c.type === 'moderate';
    const badgeClass = isWarm
        ? 'bg-orange-100 text-orange-800 border-orange-200'
        : isModerate
            ? 'bg-amber-100 text-amber-800 border-amber-200'
            : 'bg-sky-100 text-sky-800 border-sky-200';
    const iconClass = isWarm
        ? 'text-orange-500'
        : isModerate
            ? 'text-amber-500'
            : 'text-sky-500';

    const seasonLabel = window.OCEAN_CURRENTS_DATA.seasons?.[ocSeason] || 'Summer Solstice (Jun)';

    if (ocPopup) ocPopup.remove();
    ocPopup = new maplibregl.Popup({ offset: 10 })
        .setLngLat(clickLngLat)
        .setHTML(`
            <div class="text-xs text-slate-800 max-w-[240px]">
                <div class="font-bold text-sm text-slate-900 mb-1">
                  
                    <i class="fa-solid fa-water ${iconClass} mr-1"></i>
                </div>
                <div class="flex items-center gap-1.5 mb-1.5">
                    <span class="px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase ${badgeClass}">
                        ${c.type} Current
                    </span>
                    <span class="text-[11px] text-slate-500 capitalize">${c.basin} Ocean</span>
                </div>
                <div class="font-mono-code text-[11px] bg-slate-100 px-2 py-1 rounded border border-slate-200 mb-1.5">
                    <div>Speed: <b>${ocFormatSpeed(c)}</b></div>
                    <div>Mode: <b>${seasonLabel}</b></div>
                </div>
                <p class="text-[11px] text-slate-600 leading-snug mb-2">${c.note}</p>
                <button onclick="clearOceanCurrentSelection()"
                    class="w-full py-1 px-2 bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold rounded transition-colors">
                    Show All Currents
                </button>
            </div>
        `)
        .addTo(map);

    showStatus(`${c.name} (${c.type}, ${ocFormatSpeed(c)}).`);
}

function clearOceanCurrentSelection() {
    ocSelectedId = null;
    if (ocPopup) {
        ocPopup.remove();
        ocPopup = null;
    }
    rebuildOceanCurrentsData();
}

function toggleOceanCurrentsLayer(enabled) {
    const chk = document.getElementById('toggle-oceancurrents');

    if (enabled) {
        if (!initOceanCurrentsLayers()) {
            if (chk) chk.checked = false;
            return;
        }
        ocEnabled = true;
        if (chk) chk.checked = true;

        map.setLayoutProperty('lyr-oc-lines', 'visibility', 'visible');
        map.setLayoutProperty('lyr-oc-arrows', 'visibility', 'visible');
        map.moveLayer('lyr-oc-lines');
        map.moveLayer('lyr-oc-arrows');

        ensureOceanArrowImage();
        rebuildOceanCurrentsData();
        showStatus(`Ocean Currents (Summer Solstice): showing ${ocActiveCount} streamlines. Click any current for details.`);
    } else {
        ocEnabled = false;
        if (map.getLayer('lyr-oc-lines')) map.setLayoutProperty('lyr-oc-lines', 'visibility', 'none');
        if (map.getLayer('lyr-oc-arrows')) map.setLayoutProperty('lyr-oc-arrows', 'visibility', 'none');
        if (ocPopup) {
            ocPopup.remove();
            ocPopup = null;
        }
    }
}
