/*************************************************************************
 * opensatellites.js
 * Offline Real-Time Satellite Tracker & Ground Tracks for MapLibre GL JS
 * Requires: opensatellites.js (SGP4) and opensatellites_data.js
 *************************************************************************/
let satInitialized = false;
let satEnabled = false;
let satActiveGroup = 'all'; // 'all' | 'stations' | 'weather' | 'gps-ops' | 'resource' | 'starlink'
let satSelectedId = null;
let satSpeed = 1; // 0 = paused, 1 = real time, 10 = 10x, 60 = 60x
let satSimTimeMs = Date.now();
let satLastTickMs = Date.now();
let satTimer = null;
let satPopup = null;
let satRecords = []; // [{ id, name, group, satrec, periodMin }]

const SAT_GROUP_COLORS = {
    'stations': '#facc15', // Gold
    'weather': '#38bdf8',  // Sky blue
    'gps-ops': '#22c55e',  // Bright green (GPS)
    'galileo': '#3b82f6',  // Royal blue (Galileo)
    'glo-ops': '#ef4444',  // Red (GLONASS)
    'beidou': '#f97316',   // Orange (BeiDou)
    'qzss': '#ec4899',     // Pink (QZSS)
    'navic': '#14b8a6',    // Teal (NavIC)
    'resource': '#a78bfa', // Violet
    'starlink': '#94a3b8'  // Muted slate
};

const NAV_GROUPS = ['gps-ops', 'galileo', 'glo-ops', 'beidou', 'qzss', 'navic'];


const SAT_ICON_NAMES = [
    'sat-stations',
    'sat-weather',
    'sat-gps-ops',
    'sat-galileo',
    'sat-glo-ops',
    'sat-beidou',
    'sat-qzss',
    'sat-navic',
    'sat-resource',
    'sat-starlink',
    'sat-default'
];

function createSatelliteIconCanvas(groupKey, fillColor, size = 32) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const cx = size / 2;
    const cy = size / 2;

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = fillColor;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;

    if (groupKey === 'stations') {
        // 4-point star / station marker
        const outerR = size * 0.42;
        const innerR = size * 0.17;
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
            const r = i % 2 === 0 ? outerR : innerR;
            const ang = (i * Math.PI) / 4 - Math.PI / 2;
            const x = cx + Math.cos(ang) * r;
            const y = cy + Math.sin(ang) * r;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        return canvas;
    }

    if (NAV_GROUPS.includes(groupKey)) {
        // Diamond marker for GNSS / GPS / navigation satellites
        const r = size * 0.36;
        ctx.beginPath();
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r);
        ctx.lineTo(cx - r, cy);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        return canvas;
    }

    if (groupKey === 'weather' || groupKey === 'resource') {
        // Rounded square / sensor tile for weather & earth observation
        const s = size * 0.62;
        const x0 = cx - s / 2;
        const y0 = cy - s / 2;
        ctx.beginPath();
        ctx.roundRect(x0, y0, s, s, 4);
        ctx.fill();
        ctx.stroke();
        return canvas;
    }

    // Circle marker for starlink & default
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    return canvas;
}

function ensureSatelliteIcons() {
    if (!map || typeof map.addImage !== 'function') return;

    for (const iconName of SAT_ICON_NAMES) {
        if (map.hasImage(iconName)) continue;
        const groupKey = iconName.replace(/^sat-/, '');
        const color = SAT_GROUP_COLORS[groupKey] || '#38bdf8';
        const canvas = createSatelliteIconCanvas(groupKey, color, 32);
        const imgData = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
        map.addImage(iconName, imgData, { pixelRatio: 2 });
    }
}

function getSatelliteIconName(group) {
    const candidate = `sat-${group || 'default'}`;
    return SAT_ICON_NAMES.includes(candidate) ? candidate : 'sat-default';
}


function normalizeLon(lon) {
    return ((lon + 540) % 360) - 180;
}

/**
 * Split a sequence of [lon, lat] points across the ±180° antimeridian
 * so lines never streak horizontally across 2D Mercator.
 */
function splitAntimeridianLine(pts) {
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

    if (parts.length === 1) {
        return { type: 'LineString', coordinates: parts[0] };
    }
    return { type: 'MultiLineString', coordinates: parts };
}

/**
 * Compute geodetic position & velocity for one satellite at a JS Date.
 */
function propagateSatellite(rec, dateObj) {
    const pv = satellite.propagate(rec.satrec, dateObj);
    if (!pv || !pv.position || pv.position === false) return null;

    const gmst = satellite.gstime(dateObj);
    const gd = satellite.eciToGeodetic(pv.position, gmst);

    const lon = normalizeLon(satellite.degreesLong(gd.longitude));
    const lat = satellite.degreesLat(gd.latitude);
    const altKm = gd.height;

    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(altKm)) {
        return null;
    }

    let speedKms = null;
    if (pv.velocity && pv.velocity !== false) {
        speedKms = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);
    }

    return { lon, lat, altKm, speedKms };
}

/**
 * Build one full ground-track orbit (15% behind, 85% ahead) for a satellite.
 */
function buildGroundTrackFeature(rec, baseTimeMs) {
    const periodMin = Number.isFinite(rec.periodMin) && rec.periodMin > 10
        ? Math.min(rec.periodMin, 1440)
        : 95;

    const steps = 110;
    const startOffsetMin = -periodMin * 0.15;
    const pts = [];

    for (let i = 0; i <= steps; i++) {
        const dtMin = startOffsetMin + (periodMin * i) / steps;
        const pos = propagateSatellite(rec, new Date(baseTimeMs + dtMin * 60000));
        if (pos) pts.push([pos.lon, pos.lat]);
    }

    const geom = splitAntimeridianLine(pts);
    if (!geom) return null;

    return {
        type: 'Feature',
        geometry: geom,
        properties: {
            id: rec.id,
            name: rec.name,
            group: rec.group,
            color: SAT_GROUP_COLORS[rec.group] || '#facc15'
        }
    };
}



/**
 * Build a short trailing tail behind a satellite.
 * Faster satellites get a longer lookback window and cover more ground.
 */
function buildSatelliteTailFeature(rec, simTimeMs, currentPos) {
    const speed = currentPos.speedKms || 3.5;
    // Scale lookback duration by speed (e.g., ~3.0 min for LEO ~7.7 km/s, ~1.2 min for GEO ~3.1 km/s)
    const tailMin = Math.max(0.5, (speed / 7.5) * 3.0);
    const segments = 3;
    const pts = [];

    for (let s = segments; s >= 1; s--) {
        const dtMs = (tailMin * (s / segments)) * 60000;
        const p = propagateSatellite(rec, new Date(simTimeMs - dtMs));
        if (p) pts.push([p.lon, p.lat]);
    }
    pts.push([currentPos.lon, currentPos.lat]);

    const geom = splitAntimeridianLine(pts);
    if (!geom) return null;

    return {
        type: 'Feature',
        geometry: geom,
        properties: {
            color: SAT_GROUP_COLORS[rec.group] || '#38bdf8'
        }
    };
}

const STARLINK_SHELLS = {
    'sl-shell-1':  { label: 'Starlink Group 1 (53°)',   incDeg: 53.0, planes: 72, color: '#ef4444' },
    'sl-shell-2':  { label: 'Starlink Group 2 (70°)',   incDeg: 70.0, planes: 36, color: '#f97316' },
    'sl-shell-3':  { label: 'Starlink Group 3 (97.6°)', incDeg: 97.6, planes: 6,  color: '#ec4899' },
    'sl-shell-43': { label: 'Starlink Gen2 (43°)',      incDeg: 43.0, planes: 28, color: '#f43f5e' }
};

function buildStarlinkShellFeatures(shellKey) {
    const keys = shellKey === 'sl-shell-all'
        ? ['sl-shell-1', 'sl-shell-2', 'sl-shell-3', 'sl-shell-43']
        : [shellKey];

    const toRad = Math.PI / 180;
    const toDeg = 180 / Math.PI;
    const features = [];

    for (const key of keys) {
        const cfg = STARLINK_SHELLS[key];
        if (!cfg) continue;

        const inc = cfg.incDeg * toRad;
        const cosI = Math.cos(inc);
        const sinI = Math.sin(inc);

        for (let p = 0; p < cfg.planes; p++) {
            const raan = (2 * Math.PI * p) / cfg.planes;
            const cosO = Math.cos(raan);
            const sinO = Math.sin(raan);
            const pts = [];

            const steps = 90;
            for (let s = 0; s <= steps; s++) {
                const u = (2 * Math.PI * s) / steps;
                const cosU = Math.cos(u);
                const sinU = Math.sin(u);

                // Orbital plane unit vector rotated by inclination & RAAN
                const x = cosO * cosU - sinO * sinU * cosI;
                const y = sinO * cosU + cosO * sinU * cosI;
                const z = sinU * sinI;

                const lat = Math.asin(Math.max(-1, Math.min(1, z))) * toDeg;
                const lon = Math.atan2(y, x) * toDeg;
                pts.push([lon, lat]);
            }

            const geom = splitAntimeridianLine(pts);
            if (geom) {
                features.push({
                    type: 'Feature',
                    geometry: geom,
                    properties: { color: cfg.color, shell: key }
                });
            }
        }
    }
    return features;
}



/**
 * Build the Earth-surface horizon visibility ring for a satellite at (lon, lat, altKm).
 */
function buildFootprintRingFeature(lon, lat, altKm, group) {
    if (!Number.isFinite(altKm) || altKm <= 50) return null;

    const R = 6371.0; // Earth mean radius (km)
    const psi = Math.acos(Math.min(1, R / (R + altKm))); // Horizon central angle (rad)
    const toRad = Math.PI / 180;
    const toDeg = 180 / Math.PI;

    const phi1 = lat * toRad;
    const lam1 = lon * toRad;
    const sinPhi1 = Math.sin(phi1);
    const cosPhi1 = Math.cos(phi1);
    const sinPsi = Math.sin(psi);
    const cosPsi = Math.cos(psi);

    const pts = [];
    const segments = 72;
    for (let i = 0; i <= segments; i++) {
        const bearing = (2 * Math.PI * i) / segments;
        const sinPhi2 = sinPhi1 * cosPsi + cosPhi1 * sinPsi * Math.cos(bearing);
        const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
        const y = Math.sin(bearing) * sinPsi * cosPhi1;
        const x = cosPsi - sinPhi1 * sinPhi2;
        const lam2 = lam1 + Math.atan2(y, x);
        pts.push([normalizeLon(lam2 * toDeg), phi2 * toDeg]);
    }

    const geom = splitAntimeridianLine(pts);
    if (!geom) return null;

    return {
        type: 'Feature',
        geometry: geom,
        properties: {
            color: SAT_GROUP_COLORS[group] || '#facc15'
        }
    };
}

function findSatelliteById(id) {
    return satRecords.find((r) => r.id === id) || null;
}

function findIssRecord() {
    return satRecords.find((r) => r.id === '25544') ||
           satRecords.find((r) => r.name.toUpperCase().includes('ISS (ZARYA)')) ||
           satRecords.find((r) => r.group === 'stations') ||
           null;
}


function getVisibleSatRecords() {
    if (satActiveGroup === 'all') return satRecords;
    if (satActiveGroup === 'nav-all') {
        return satRecords.filter((r) => NAV_GROUPS.includes(r.group));
    }
    return satRecords.filter((r) => r.group === satActiveGroup);
}


function initSatelliteLayers() {
    if (satInitialized) return true;
    ensureSatelliteIcons();
    
    if (typeof satellite === 'undefined') {
        showStatus('opensatellite.js library failed to load.', true);
        return false;
    }
    if (!window.SATELLITES_DATA || !window.SATELLITES_DATA.satellites) {
        showStatus('opensatellites_data.js not loaded. Run opensatellites_data_BUILD.py first.', true);
        return false;
    }

    satRecords = [];
    for (const entry of window.SATELLITES_DATA.satellites) {
        const [id, name, group, l1, l2] = entry;
        try {
            const satrec = satellite.twoline2satrec(l1, l2);
            const periodMin = satrec && satrec.no > 0 ? (2 * Math.PI) / satrec.no : 95;
            satRecords.push({ id: String(id), name, group, satrec, periodMin });
        } catch (_) {
            // Skip malformed TLE entries
        }
    }

    const emptyFc = { type: 'FeatureCollection', features: [] };
    map.addSource('src-sat-footprint', { type: 'geojson', data: emptyFc });
    map.addSource('src-sat-track', { type: 'geojson', data: emptyFc });
    map.addSource('src-sat-tails', { type: 'geojson', data: emptyFc }); // <-- ADD
    map.addSource('src-opensatellites', { type: 'geojson', data: emptyFc });



    map.addLayer({
        id: 'lyr-sat-footprint',
        type: 'line',
        source: 'src-sat-footprint',
        layout: { 'visibility': 'visible' },
        paint: {
            'line-color': ['get', 'color'],
            'line-width': 2.5,
            'line-dasharray': [4, 2],
            'line-opacity': 0.9
        }
    });

    map.addLayer({
        id: 'lyr-sat-track',
        type: 'line',
        source: 'src-sat-track',
        layout: { 'visibility': 'visible', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
            'line-color': ['get', 'color'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.5, 6, 2.2],
            'line-opacity': 0.85
        }
    });

    map.addLayer({
        id: 'lyr-sat-tails',
        type: 'line',
        source: 'src-sat-tails',
        layout: { 'visibility': 'visible', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
            'line-color': ['get', 'color'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.5, 6, 2.5],
            'line-opacity': 0.55
        }
    });

    map.addLayer({
        id: 'lyr-opensatellites',
        type: 'symbol',
        source: 'src-opensatellites',
        layout: {
            'visibility': 'visible',
            'icon-image': ['get', 'icon'],
            'icon-size': [
                'interpolate', ['linear'], ['zoom'],
                2, [
                    'case',
                    ['==', ['get', 'selected'], true], 1.15,
                    ['in', ['get', 'group'], ['literal', NAV_GROUPS]], 0.8,
                    ['==', ['get', 'group'], 'stations'], 0.85,
                    0.55
                ],
                7, [
                    'case',
                    ['==', ['get', 'selected'], true], 1.5,
                    ['in', ['get', 'group'], ['literal', NAV_GROUPS]], 1.1,
                    ['==', ['get', 'group'], 'stations'], 1.15,
                    0.8
                ]
            ],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true
        },
        paint: {
            'icon-opacity': [
                'case',
                ['==', ['get', 'selected'], true], 1.0,
                0.92
            ]
        }
    });


    map.on('click', (e) => {
        if (!satEnabled || !map.getLayer('lyr-opensatellites')) return;

        const pad = 20;
        const bbox = [
            [e.point.x - pad, e.point.y - pad],
            [e.point.x + pad, e.point.y + pad]
        ];
        const hits = map.queryRenderedFeatures(bbox, { layers: ['lyr-opensatellites'] });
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
            selectSatelliteById(closest.properties.id, false);
        }
    });

    map.on('mouseenter', 'lyr-opensatellites', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'lyr-opensatellites', () => { map.getCanvas().style.cursor = ''; });

    satInitialized = true;
    return true;
}

function updateSatellitePositions(redrawTrack = false) {
    if (!satInitialized || !satEnabled) return;


    // If a Starlink orbital-shell path mode is selected, draw only those orbital rings
    if (satActiveGroup.startsWith('sl-shell-')) {
        if (redrawTrack) {
            const shellFeatures = buildStarlinkShellFeatures(satActiveGroup);
            map.getSource('src-opensatellites').setData({ type: 'FeatureCollection', features: [] });

            map.getSource('src-sat-footprint').setData({ type: 'FeatureCollection', features: [] });
            map.getSource('src-sat-track').setData({ type: 'FeatureCollection', features: shellFeatures });
            map.getSource('src-sat-tails').setData({ type: 'FeatureCollection', features: [] });
            map.setPaintProperty('lyr-sat-track', 'line-opacity', satActiveGroup === 'sl-shell-all' ? 0.28 : 0.45);
            map.setPaintProperty('lyr-sat-track', 'line-width', 1.0);
        }
        return;
    } else if (redrawTrack) {
        map.setPaintProperty('lyr-sat-track', 'line-opacity', 0.85);
        map.setPaintProperty('lyr-sat-track', 'line-width', ['interpolate', ['linear'], ['zoom'], 1, 1.5, 6, 2.2]);
    }

    const nowMs = Date.now();
    if (satSpeed > 0) {
        const elapsedMs = nowMs - satLastTickMs;
        satSimTimeMs += elapsedMs * satSpeed;
    }
    satLastTickMs = nowMs;

    const simDate = new Date(satSimTimeMs);
    const visibleRecs = getVisibleSatRecords();
    const features = [];
    const tailFeatures = [];
    let selectedPos = null;
    let selectedRec = null;

    for (let i = 0; i < visibleRecs.length; i++) {
        const rec = visibleRecs[i];
        const pos = propagateSatellite(rec, simDate);
        if (!pos) continue;

        const isSel = rec.id === satSelectedId;
        if (isSel) {
            selectedPos = pos;
            selectedRec = rec;
        }

        features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [pos.lon, pos.lat] },
            properties: {
                id: rec.id,
                name: rec.name,
                group: rec.group,
                icon: getSatelliteIconName(rec.group),
                color: SAT_GROUP_COLORS[rec.group] || '#38bdf8',
                selected: isSel
            }
        });
        const tail = buildSatelliteTailFeature(rec, satSimTimeMs, pos);
        if (tail) tailFeatures.push(tail);

    }

    map.getSource('src-opensatellites').setData({ type: 'FeatureCollection', features });
    map.getSource('src-sat-tails').setData({ type: 'FeatureCollection', features: tailFeatures });

    // Update footprint ring and popup for selected satellite
    if (selectedRec && selectedPos) {
        const ring = buildFootprintRingFeature(
            selectedPos.lon,
            selectedPos.lat,
            selectedPos.altKm,
            selectedRec.group
        );
        map.getSource('src-sat-footprint').setData({
            type: 'FeatureCollection',
            features: ring ? [ring] : []
        });

        if (redrawTrack) {
            const track = buildGroundTrackFeature(selectedRec, satSimTimeMs);
            map.getSource('src-sat-track').setData({
                type: 'FeatureCollection',
                features: track ? [track] : []
            });
        }

        if (satPopup) {
            satPopup.setLngLat([selectedPos.lon, selectedPos.lat]);
            const altMi = Math.round(selectedPos.altKm * 0.621371);
            const spdTxt = selectedPos.speedKms != null
                ? `${selectedPos.speedKms.toFixed(2)} km/s (${Math.round(selectedPos.speedKms * 2236.94).toLocaleString()} mph)`
                : 'N/A';
            const timeEl = document.getElementById('sat-pop-telemetry');
            if (timeEl) {
                timeEl.innerHTML =
                    `<div>Alt: <b>${Math.round(selectedPos.altKm).toLocaleString()} km</b> (${altMi.toLocaleString()} mi)</div>` +
                    `<div>Speed: <b>${spdTxt}</b></div>` +
                    `<div>Period: <b>${Math.round(selectedRec.periodMin)} min</b> &middot; ${simDate.toUTCString().slice(17, 25)} UTC</div>`;
            }
        }
    } else if (redrawTrack) {
        map.getSource('src-sat-footprint').setData({ type: 'FeatureCollection', features: [] });
        map.getSource('src-sat-track').setData({ type: 'FeatureCollection', features: [] });
    }
}

function restartSatTimer() {
    if (satTimer) {
        clearInterval(satTimer);
        satTimer = null;
    }
    if (!satEnabled || satSpeed === 0) return;

    // 1 Hz for live 1x mode, 4 Hz for fast-forward (keeps CPU/GPU cool)
    const intervalMs = satSpeed === 1 ? 1000 : 250;
    satLastTickMs = Date.now();
    satTimer = setInterval(() => updateSatellitePositions(false), intervalMs);
}

function toggleSatellitesLayer(enabled) {
    const chk = document.getElementById('toggle-opensatellites');

    if (enabled) {
        if (!initSatelliteLayers()) {
            if (chk) chk.checked = false;
            return;
        }

        satEnabled = true;
        if (chk) chk.checked = true;

        const grpSelect = document.getElementById('sat-group-select');
        if (grpSelect) satActiveGroup = grpSelect.value;

        satSimTimeMs = Date.now();
        satLastTickMs = Date.now();

        // Auto-highlight ISS track on first enable if ISS is in the active group
        if (!satSelectedId) {
            const iss = findIssRecord();
            if (iss && (satActiveGroup === 'all' || satActiveGroup === iss.group)) {
                satSelectedId = iss.id;
            }
        }

        // Inside if (enabled):
        map.setLayoutProperty('lyr-sat-footprint', 'visibility', 'visible');
        map.setLayoutProperty('lyr-sat-track', 'visibility', 'visible');
        map.setLayoutProperty('lyr-sat-tails', 'visibility', 'visible'); // <-- ADD
        map.setLayoutProperty('lyr-opensatellites', 'visibility', 'visible');
        map.moveLayer('lyr-sat-footprint');
        map.moveLayer('lyr-sat-track');
        map.moveLayer('lyr-sat-tails');                                  // <-- ADD
        map.moveLayer('lyr-opensatellites');

        updateSatellitePositions(true);
        restartSatTimer();

        const count = getVisibleSatRecords().length;
        const stamp = window.SATELLITES_DATA?.generatedAt || '';
        showStatus(`Tracking ${count.toLocaleString()} opensatellites (TLE snapshot: ${stamp}). Click any dot for orbit & footprint.`);
    } else {
        satEnabled = false;
        if (satTimer) {
            clearInterval(satTimer);
            satTimer = null;
        }
        if (map.getLayer('lyr-sat-footprint')) map.setLayoutProperty('lyr-sat-footprint', 'visibility', 'none');
        if (map.getLayer('lyr-sat-track')) map.setLayoutProperty('lyr-sat-track', 'visibility', 'none');
        if (map.getLayer('lyr-sat-tails')) map.setLayoutProperty('lyr-sat-tails', 'visibility', 'none');
        if (map.getLayer('lyr-opensatellites')) map.setLayoutProperty('lyr-opensatellites', 'visibility', 'none');
        if (satPopup) {
            satPopup.remove();
            satPopup = null;
        }
    }
}

function setSatelliteGroup(group) {
    satActiveGroup = group;

    const grpSelect = document.getElementById('sat-group-select');
    if (grpSelect && grpSelect.value !== group) grpSelect.value = group;

    // Clear selection if the selected satellite is outside the new group
    if (satSelectedId) {
        const rec = findSatelliteById(satSelectedId);
        const inGroup = rec && (
            group === 'all' ||
            (group === 'nav-all' && NAV_GROUPS.includes(rec.group)) ||
            rec.group === group
        );
        if (!inGroup) {
            satSelectedId = null;
            if (satPopup) {
                satPopup.remove();
                satPopup = null;
            }
        }
    }

    if (!satEnabled) {
        toggleSatellitesLayer(true);
        return;
    }

    updateSatellitePositions(true);
    const label = group === 'all'
        ? 'All Featured'
        : (group === 'nav-all'
            ? 'All GPS & Navigation (GNSS)'
            : (window.SATELLITES_DATA?.groups?.[group] || group));
    showStatus(`Satellites (${label}): tracking ${getVisibleSatRecords().length.toLocaleString()} objects.`);
}


function setSatelliteSpeed(speedVal) {
    satSpeed = Number(speedVal);
    if (satSpeed === 1) {
        // Snap back to live current UTC clock when selecting 1x Real Time
        satSimTimeMs = Date.now();
    }
    satLastTickMs = Date.now();

    if (!satEnabled) {
        toggleSatellitesLayer(true);
        return;
    }

    updateSatellitePositions(true);
    restartSatTimer();
    const label = satSpeed === 0 ? 'Paused' : (satSpeed === 1 ? 'Live 1x' : `${satSpeed}x fast-forward`);
    showStatus(`Satellite simulation speed: ${label}.`);
}

function selectSatelliteById(id, flyToSat = false) {
    const rec = findSatelliteById(String(id));
    if (!rec) return;

    if (!satEnabled) {
        toggleSatellitesLayer(true);
    }

    satSelectedId = rec.id;
    const pos = propagateSatellite(rec, new Date(satSimTimeMs));
    if (!pos) return;

    updateSatellitePositions(true);

    if (flyToSat) {
        map.flyTo({ center: [pos.lon, pos.lat], zoom: Math.max(map.getZoom(), 3.2), essential: true });
    }

    const groupLabel = window.SATELLITES_DATA?.groups?.[rec.group] || rec.group;
    const altMi = Math.round(pos.altKm * 0.621371);
    const spdTxt = pos.speedKms != null
        ? `${pos.speedKms.toFixed(2)} km/s (${Math.round(pos.speedKms * 2236.94).toLocaleString()} mph)`
        : 'N/A';

    if (satPopup) satPopup.remove();
    satPopup = new maplibregl.Popup({ offset: 10 })
        .setLngLat([pos.lon, pos.lat])
        .setHTML(`
            <div class="text-xs text-slate-800">
                <div class="font-bold text-sm text-slate-900">
                    <i class="fa-solid fa-satellite text-amber-500 mr-1"></i>${rec.name}
                </div>
                <div class="text-slate-500 mb-1.5">${groupLabel} &middot; NORAD <span class="font-mono-code">${rec.id}</span></div>
                <div id="sat-pop-telemetry" class="font-mono-code text-[11px] bg-slate-100 px-2 py-1 rounded border border-slate-200 mb-2 space-y-0.5">
                    <div>Alt: <b>${Math.round(pos.altKm).toLocaleString()} km</b> (${altMi.toLocaleString()} mi)</div>
                    <div>Speed: <b>${spdTxt}</b></div>
                    <div>Period: <b>${Math.round(rec.periodMin)} min</b></div>
                </div>
                <button onclick="clearSatelliteSelection()"
                    class="w-full py-1 px-2 bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold rounded transition-colors">
                    Hide Orbit &amp; Footprint
                </button>
            </div>
        `)
        .addTo(map);

    showStatus(`Selected ${rec.name} (NORAD ${rec.id}) — Alt: ${Math.round(pos.altKm).toLocaleString()} km.`);
}

function clearSatelliteSelection() {
    satSelectedId = null;
    if (satPopup) {
        satPopup.remove();
        satPopup = null;
    }
    updateSatellitePositions(true);
}

function focusISS() {
    if (!satEnabled) {
        const grpSelect = document.getElementById('sat-group-select');
        if (grpSelect && grpSelect.value !== 'all' && grpSelect.value !== 'stations') {
            grpSelect.value = 'stations';
            satActiveGroup = 'stations';
        }
        toggleSatellitesLayer(true);
    } else if (satActiveGroup !== 'all' && satActiveGroup !== 'stations') {
        setSatelliteGroup('stations');
    }

    const iss = findIssRecord();
    if (!iss) {
        showStatus('ISS not found in current opensatellites_data.js snapshot.', true);
        return;
    }
    selectSatelliteById(iss.id, true);
}
