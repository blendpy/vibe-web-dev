/*************************************************************************
 * opensatellites.js
 * Offline Real-Time Satellite Tracker & Ground Tracks for MapLibre GL JS
 * Requires: satellite.js (SGP4) and opensatellites_data.js
 *************************************************************************/
let satInitialized = false;
let satEnabled = false;
let satActiveGroup = 'all'; // 'all' | 'stations' | 'weather' | 'nav-all' | 'gps-ops' | ... | 'sl-shell-*' | 'alt-*'
let satSelectedId = null;
let satSpeed = 1; // 0 = paused, 1 = real time, 10 = 10x, 60 = 60x
let satSimTimeMs = Date.now();
let satLastTickMs = Date.now();
let satTimer = null;
let satPopup = null;
let satRecords = []; // [{ id, name, group, satrec, periodMin }]

const EARTH_RADIUS_KM = 6371.0;
const EARTH_MU_KM3_S2 = 398600.4418;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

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
    'sat-iss',
    'sat-css',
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

function drawIssSilhouette(ctx, size) {
    const cx = size / 2;
    const cy = size / 2;
    const s = size / 64;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(s, s);
    ctx.rotate(-26 * Math.PI / 180);

    // Subtle dark glow so the icon pops on both light and dark basemaps
    ctx.shadowColor = 'rgba(15, 23, 42, 0.9)';
    ctx.shadowBlur = 4;

    // 4 pairs of golden-copper solar array wings
    const wingXs = [-23, -15, 8, 16];
    ctx.fillStyle = '#f59e0b';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;
    for (const wx of wingXs) {
        // Upper wing
        ctx.fillRect(wx, -21, 6.2, 16.5);
        ctx.strokeRect(wx, -21, 6.2, 16.5);
        // Lower wing
        ctx.fillRect(wx, 4.5, 6.2, 16.5);
        ctx.strokeRect(wx, 4.5, 6.2, 16.5);

        // Bright solar cell glint
        ctx.fillStyle = '#fde68a';
        ctx.fillRect(wx + 1.2, -19.5, 1.4, 13.5);
        ctx.fillRect(wx + 1.2, 6.0, 1.4, 13.5);
        ctx.fillStyle = '#f59e0b';
    }

    // Main horizontal integrated truss
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(-25, -2.2, 50, 4.4);
    ctx.strokeRect(-25, -2.2, 50, 4.4);

    // Central pressurized habitat spine & lab modules
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-3.4, -12, 6.8, 24);
    ctx.strokeRect(-3.4, -12, 6.8, 24);
    ctx.fillRect(-7.5, -3.6, 15, 7.2);
    ctx.strokeRect(-7.5, -3.6, 15, 7.2);

    ctx.restore();
}

function drawCssSilhouette(ctx, size) {
    const cx = size / 2;
    const cy = size / 2;
    const s = size / 64;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(s, s);
    ctx.rotate(-22 * Math.PI / 180);

    ctx.shadowColor = 'rgba(15, 23, 42, 0.9)';
    ctx.shadowBlur = 4;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;

    // Large dual solar wings at tips of Wentian & Mengtian lab modules
    ctx.fillStyle = '#38bdf8';
    const labWings = [
        [-24, -22, 6.5, 15],
        [-24, -4,  6.5, 15],
        [17.5, -22, 6.5, 15],
        [17.5, -4,  6.5, 15]
    ];
    for (const [x, y, w, h] of labWings) {
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = '#bae6fd';
        ctx.fillRect(x + 1.3, y + 1.5, 1.4, h - 3);
        ctx.fillStyle = '#38bdf8';
    }

    // Smaller aft solar wings on Tianhe core module
    ctx.fillRect(-13.5, 8.5, 9.5, 4.8);
    ctx.strokeRect(-13.5, 8.5, 9.5, 4.8);
    ctx.fillRect(4.0, 8.5, 9.5, 4.8);
    ctx.strokeRect(4.0, 8.5, 9.5, 4.8);

    // T-shaped pressurized structure: Wentian & Mengtian cross-bar + Tianhe core
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-18, -9.2, 36, 6.4);
    ctx.strokeRect(-18, -9.2, 36, 6.4);

    ctx.fillRect(-3.6, -12, 7.2, 28);
    ctx.strokeRect(-3.6, -12, 7.2, 28);

    // Docking hub red accent so Tiangong is distinct at low zoom
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-2.6, -8.0, 5.2, 4.0);

    ctx.restore();
}

function createSatelliteIconCanvas(groupKey, fillColor, size = 32) {
    const isHeroStation = groupKey === 'iss' || groupKey === 'css';
    const canvasSize = isHeroStation ? 64 : size;
    const canvas = document.createElement('canvas');
    canvas.width = canvasSize;
    canvas.height = canvasSize;
    const ctx = canvas.getContext('2d');
    const cx = canvasSize / 2;
    const cy = canvasSize / 2;

    ctx.clearRect(0, 0, canvasSize, canvasSize);

    if (groupKey === 'iss') {
        drawIssSilhouette(ctx, canvasSize);
        return canvas;
    }
    if (groupKey === 'css') {
        drawCssSilhouette(ctx, canvasSize);
        return canvas;
    }

    ctx.fillStyle = fillColor;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;

    if (groupKey === 'stations') {
        // 4-point star / visiting spacecraft marker
        const outerR = canvasSize * 0.42;
        const innerR = canvasSize * 0.17;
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
        const r = canvasSize * 0.36;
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
        const s = canvasSize * 0.62;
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
    ctx.arc(cx, cy, canvasSize * 0.32, 0, Math.PI * 2);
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

function getSatelliteIconName(rec) {
    if (rec && typeof rec === 'object') {
        const id = String(rec.id || '');
        const upper = String(rec.name || '').toUpperCase();
        if (id === '25544' || upper.includes('ISS (ZARYA)')) return 'sat-iss';
        if (id === '48274' || upper.includes('CSS (TIANHE)') || upper.includes('TIANGONG')) return 'sat-css';
        const candidate = `sat-${rec.group || 'default'}`;
        return SAT_ICON_NAMES.includes(candidate) ? candidate : 'sat-default';
    }
    const candidate = `sat-${rec || 'default'}`;
    return SAT_ICON_NAMES.includes(candidate) ? candidate : 'sat-default';
}

function normalizeLon(lon) {
    return ((lon + 540) % 360) - 180;
}

function formatLonSlot(lon) {
    const abs = Math.abs(lon).toFixed(1);
    return lon < 0 ? `${abs}°W` : `${abs}°E`;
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
            color: SAT_GROUP_COLORS[rec.group] || '#facc15',
            dashed: false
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

// =========================================================================
// Synthetic Orbital Shells: Starlink + Existing & Future Alternatives
// =========================================================================
const STARLINK_SHELLS = {
    // 4 Core Starlink Shells (solid lines, included in "All Active Shells")
    'sl-shell-1': {
        label: 'Starlink Group 1 (53°, 550 km)',
        incDeg: 53.0, planes: 72, satsPerPlane: 22, altKm: 550, walkerF: 17,
        color: '#ef4444', includeInAll: true, dashed: false, statusTag: 'Uniform Shell'
    },
    'sl-shell-2': {
        label: 'Starlink Group 2 (70°, 570 km)',
        incDeg: 70.0, planes: 36, satsPerPlane: 20, altKm: 570, walkerF: 11,
        color: '#f97316', includeInAll: true, dashed: false, statusTag: 'Uniform Shell'
    },
    'sl-shell-3': {
        label: 'Starlink Group 3 (97.6°, 560 km)',
        incDeg: 97.6, planes: 6, satsPerPlane: 58, altKm: 560, walkerF: 1,
        color: '#ec4899', includeInAll: true, dashed: false, statusTag: 'Uniform Shell'
    },
    'sl-shell-43': {
        label: 'Starlink Gen2 (43°, 530 km)',
        incDeg: 43.0, planes: 28, satsPerPlane: 120, altKm: 530, walkerF: 7,
        color: '#f43f5e', includeInAll: true, dashed: false, statusTag: 'Uniform Shell'
    },

    // 5th Starlink Shell (excluded from "All Active Shells", dashed line)
    'sl-shell-53g2': {
        label: 'Starlink Gen2 / Grp 4 (53°, 525 km)',
        incDeg: 53.0, planes: 28, satsPerPlane: 120, altKm: 525, walkerF: 9,
        color: '#fb7185', includeInAll: false, dashed: true, statusTag: 'Uniform Shell'
    },

    // Future Starlink Gen2 & VLEO Shells (excluded from "All Active Shells", dashed lines)
    'sl-shell-fut-33': {
        label: 'Future Gen2 Low-Lat (33°, 535 km)',
        incDeg: 33.0, planes: 28, satsPerPlane: 120, altKm: 535, walkerF: 7,
        color: '#06b6d4', includeInAll: false, dashed: true, statusTag: 'Planned Future Shell'
    },
    'sl-shell-fut-340': {
        label: 'Future VLEO (53°, 340 km)',
        incDeg: 53.0, planes: 48, satsPerPlane: 60, altKm: 340, walkerF: 13,
        color: '#8b5cf6', includeInAll: false, dashed: true, statusTag: 'Planned Future Shell'
    },
    'sl-shell-fut-345': {
        label: 'Future VLEO (48°, 345 km)',
        incDeg: 48.0, planes: 48, satsPerPlane: 52, altKm: 345, walkerF: 11,
        color: '#a855f7', includeInAll: false, dashed: true, statusTag: 'Planned Future Shell'
    },
    'sl-shell-fut-350': {
        label: 'Future VLEO (38°, 350 km)',
        incDeg: 38.0, planes: 48, satsPerPlane: 52, altKm: 350, walkerF: 11,
        color: '#d946ef', includeInAll: false, dashed: true, statusTag: 'Planned Future Shell'
    },
    'sl-shell-fut-360': {
        label: 'Future VLEO Polar (96.9°, 360 km)',
        incDeg: 96.9, planes: 12, satsPerPlane: 60, altKm: 360, walkerF: 3,
        color: '#10b981', includeInAll: false, dashed: true, statusTag: 'Planned Future Shell'
    }
};

// Starlink Alternatives (Active networks = solid lines; Ramping/Future = dashed lines)
const ALT_CONSTELLATIONS = {
    'alt-oneweb': {
        label: 'Eutelsat OneWeb (86.4°, 1,200 km)',
        includeInAll: true,
        shells: [
            {
                shellKey: 'alt-oneweb',
                label: 'Eutelsat OneWeb (86.4°, 1,200 km)',
                incDeg: 86.4, planes: 12, satsPerPlane: 54, altKm: 1200, walkerF: 5,
                color: '#22c55e', dashed: false,
                statusTag: 'Active Enterprise / Maritime / Gov LEO'
            }
        ]
    },
    'alt-iridium': {
        label: 'Iridium NEXT (86.4°, 780 km)',
        includeInAll: true,
        shells: [
            {
                shellKey: 'alt-iridium',
                label: 'Iridium NEXT (86.4°, 780 km)',
                incDeg: 86.4, planes: 6, satsPerPlane: 11, altKm: 780, walkerF: 2,
                color: '#eab308', dashed: false,
                statusTag: 'Active Global Safety / Aviation / Maritime LEO'
            }
        ]
    },
    'alt-viasat-hughes': {
        label: 'Viasat & HughesNet (0° GEO, 35,786 km)',
        includeInAll: true,
        shells: [
            {
                shellKey: 'alt-viasat-hughes',
                label: 'Viasat & HughesNet GEO Belt (35,786 km)',
                isGeo: true,
                altKm: 35786,
                color: '#a855f7',
                dashed: false,
                statusTag: 'Active Geostationary Broadband (GEO)',
                geoSats: [
                    { name: 'ViaSat-1',                     provider: 'Viasat',    lon: -115.1, color: '#a855f7', note: 'North America rural & aviation broadband' },
                    { name: 'ViaSat-3 F1',                  provider: 'Viasat',    lon: -88.9,  color: '#a855f7', note: 'Americas in-flight & mobility broadband' },
                    { name: 'ViaSat-3 F2',                  provider: 'Viasat',    lon: -79.0,  color: '#a855f7', note: 'Americas 1+ Tbps GEO broadband' },
                    { name: 'ViaSat-2',                     provider: 'Viasat',    lon: -69.9,  color: '#a855f7', note: 'Americas & North Atlantic broadband' },
                    { name: 'ViaSat-3 F3',                  provider: 'Viasat',    lon: 158.6,  color: '#a855f7', note: 'Asia-Pacific 1+ Tbps GEO broadband' },
                    { name: 'Hughes JUPITER 1 (EchoStar XVII)', provider: 'HughesNet', lon: -107.1, color: '#06b6d4', note: 'North America consumer & enterprise' },
                    { name: 'Hughes JUPITER 2 (EchoStar XIX)',  provider: 'HughesNet', lon: -97.1,  color: '#06b6d4', note: 'North & Central America broadband' },
                    { name: 'Hughes JUPITER 3 (EchoStar XXIV)', provider: 'HughesNet', lon: -95.0,  color: '#06b6d4', note: 'Americas 500+ Gbps flagship broadband' },
                    { name: 'Hughes 65W (Eutelsat 65W)',    provider: 'HughesNet', lon: -65.0,  color: '#06b6d4', note: 'Brazil & Latin America payload' },
                    { name: 'Hughes 63W (Telstar 19V)',     provider: 'HughesNet', lon: -63.0,  color: '#06b6d4', note: 'South America broadband payload' },
                    { name: 'Hughes 20W (Al Yah 3)',        provider: 'HughesNet', lon: -20.0,  color: '#06b6d4', note: 'Brazil & Atlantic broadband payload' }
                ]
            }
        ]
    },
    'alt-amazon-leo': {
        label: 'Amazon Leo / Kuiper (33°–51.9°, 590–630 km)',
        includeInAll: false,
        shells: [
            {
                shellKey: 'alt-amazon-leo-630',
                label: 'Amazon Leo Shell 1 (51.9°, 630 km)',
                incDeg: 51.9, planes: 34, satsPerPlane: 34, altKm: 630, walkerF: 11,
                color: '#f59e0b', dashed: true,
                statusTag: 'Ramping Gen1 Shell (Amazon Leo / Kuiper)'
            },
            {
                shellKey: 'alt-amazon-leo-610',
                label: 'Amazon Leo Shell 2 (42°, 610 km)',
                incDeg: 42.0, planes: 36, satsPerPlane: 36, altKm: 610, walkerF: 13,
                color: '#fb923c', dashed: true,
                statusTag: 'Ramping Gen1 Shell (Amazon Leo / Kuiper)'
            },
            {
                shellKey: 'alt-amazon-leo-590',
                label: 'Amazon Leo Shell 3 (33°, 590 km)',
                incDeg: 33.0, planes: 28, satsPerPlane: 28, altKm: 590, walkerF: 9,
                color: '#fbbf24', dashed: true,
                statusTag: 'Ramping Gen1 Shell (Amazon Leo / Kuiper)'
            }
        ]
    },
    'alt-ast': {
        label: 'AST SpaceMobile (53°, 520 km)',
        includeInAll: false,
        shells: [
            {
                shellKey: 'alt-ast',
                label: 'AST SpaceMobile BlueBird (53°, 520 km)',
                incDeg: 53.0, planes: 8, satsPerPlane: 31, altKm: 520, walkerF: 3,
                color: '#38bdf8', dashed: true,
                statusTag: 'Ramping Direct-to-Smartphone (248 FCC Authorized)'
            }
        ]
    }
};

function enrichShellPhysics(cfg) {
    const r = EARTH_RADIUS_KM + cfg.altKm;
    cfg.speedKms = Math.sqrt(EARTH_MU_KM3_S2 / r);
    cfg.periodSec = 2 * Math.PI * Math.sqrt((r * r * r) / EARTH_MU_KM3_S2);
    cfg.periodMin = cfg.periodSec / 60;
    cfg.omegaRadPerSec = (2 * Math.PI) / cfg.periodSec;
    cfg.totalSats = cfg.isGeo ? cfg.geoSats.length : (cfg.planes * cfg.satsPerPlane);
    cfg.planeCount = cfg.isGeo ? 1 : cfg.planes;
}

// Precompute orbital speed, period, and angular rate for every Starlink & Alternative shell
for (const key in STARLINK_SHELLS) {
    STARLINK_SHELLS[key].shellKey = key;
    enrichShellPhysics(STARLINK_SHELLS[key]);
}
for (const key in ALT_CONSTELLATIONS) {
    for (const sh of ALT_CONSTELLATIONS[key].shells) {
        enrichShellPhysics(sh);
    }
}

const syntheticSatCache = {};
const syntheticSatById = {};

function isSyntheticGroup(group) {
    return typeof group === 'string' && (group.startsWith('sl-shell-') || group.startsWith('alt-'));
}

function getSyntheticShellConfigs(group) {
    if (group === 'sl-shell-all') {
        return Object.keys(STARLINK_SHELLS)
            .filter((k) => STARLINK_SHELLS[k].includeInAll)
            .map((k) => STARLINK_SHELLS[k]);
    }
    if (STARLINK_SHELLS[group]) {
        return [STARLINK_SHELLS[group]];
    }
    if (group === 'alt-all') {
        const list = [];
        for (const key in ALT_CONSTELLATIONS) {
            if (ALT_CONSTELLATIONS[key].includeInAll) {
                list.push(...ALT_CONSTELLATIONS[key].shells);
            }
        }
        return list;
    }
    if (ALT_CONSTELLATIONS[group]) {
        return ALT_CONSTELLATIONS[group].shells;
    }
    return [];
}

/**
 * Lazily build and cache evenly spaced Walker-Delta (or GEO slot) descriptors for a synthetic group.
 */
function getSyntheticSats(group) {
    if (syntheticSatCache[group]) return syntheticSatCache[group];

    const configs = getSyntheticShellConfigs(group);
    const list = [];

    for (const cfg of configs) {
        const key = cfg.shellKey;

        if (cfg.isGeo) {
            for (let idx = 0; idx < cfg.geoSats.length; idx++) {
                const gs = cfg.geoSats[idx];
                const id = `${key}:geo${idx + 1}`;
                const entry = {
                    id,
                    shellKey: key,
                    isGeo: true,
                    geoLon: gs.lon,
                    name: gs.name,
                    provider: gs.provider,
                    note: gs.note,
                    statusTag: cfg.statusTag,
                    color: gs.color || cfg.color,
                    altKm: cfg.altKm,
                    speedKms: cfg.speedKms,
                    periodMin: cfg.periodMin,
                    periodMs: cfg.periodSec * 1000
                };
                list.push(entry);
                syntheticSatById[id] = entry;
            }
            continue;
        }

        const inc = cfg.incDeg * DEG2RAD;
        const cosI = Math.cos(inc);
        const sinI = Math.sin(inc);
        const total = cfg.planes * cfg.satsPerPlane;

        for (let p = 0; p < cfg.planes; p++) {
            const raan = (2 * Math.PI * p) / cfg.planes;
            const cosO = Math.cos(raan);
            const sinO = Math.sin(raan);
            const sinO_cosI = sinO * cosI;
            const cosO_cosI = cosO * cosI;
            const planePhase = (2 * Math.PI * cfg.walkerF * p) / total;

            for (let k = 0; k < cfg.satsPerPlane; k++) {
                const u0 = (2 * Math.PI * k) / cfg.satsPerPlane + planePhase;
                const id = `${key}:p${p + 1}:s${k + 1}`;
                const entry = {
                    id,
                    shellKey: key,
                    isGeo: false,
                    name: `${cfg.label} — P${p + 1} #${k + 1}`,
                    plane: p + 1,
                    slot: k + 1,
                    planes: cfg.planes,
                    satsPerPlane: cfg.satsPerPlane,
                    color: cfg.color,
                    statusTag: cfg.statusTag || 'Uniform Shell',
                    altKm: cfg.altKm,
                    speedKms: cfg.speedKms,
                    periodMin: cfg.periodMin,
                    periodMs: cfg.periodSec * 1000,
                    omega: cfg.omegaRadPerSec,
                    cosO,
                    sinO,
                    sinO_cosI,
                    cosO_cosI,
                    sinI,
                    u0
                };
                list.push(entry);
                syntheticSatById[id] = entry;
            }
        }
    }

    syntheticSatCache[group] = list;
    return list;
}

/**
 * Evaluate the current [lon, lat] of one synthetic shell or GEO satellite at simTimeMs.
 */
function evaluateSyntheticSatPos(s, simTimeMs) {
    if (s.isGeo) {
        return { lon: s.geoLon, lat: 0.0, altKm: s.altKm, speedKms: s.speedKms };
    }

    const tSec = (((simTimeMs % s.periodMs) + s.periodMs) % s.periodMs) / 1000;
    const u = s.u0 + s.omega * tSec;
    const cosU = Math.cos(u);
    const sinU = Math.sin(u);

    const x = s.cosO * cosU - s.sinO_cosI * sinU;
    const y = s.sinO * cosU + s.cosO_cosI * sinU;
    const z = sinU * s.sinI;

    const lat = Math.asin(Math.max(-1, Math.min(1, z))) * RAD2DEG;
    const lon = Math.atan2(y, x) * RAD2DEG;
    return { lon, lat, altKm: s.altKm, speedKms: s.speedKms };
}

function getSyntheticGroupSummary(group) {
    const configs = getSyntheticShellConfigs(group);
    let totalPlanes = 0;
    let totalSats = 0;
    let hasGeo = false;
    for (const cfg of configs) {
        totalPlanes += cfg.planeCount;
        totalSats += cfg.totalSats;
        if (cfg.isGeo) hasGeo = true;
    }

    let label = group;
    if (group === 'sl-shell-all') label = 'Starlink: All Active Shells (4 Core)';
    else if (group === 'alt-all') label = 'All Active Alternatives (OneWeb, Iridium, Viasat/HughesNet)';
    else if (STARLINK_SHELLS[group]) label = STARLINK_SHELLS[group].label;
    else if (ALT_CONSTELLATIONS[group]) label = ALT_CONSTELLATIONS[group].label;

    return { label, totalPlanes, totalSats, hasGeo };
}

function buildSyntheticTrackFeatures(group) {
    const configs = getSyntheticShellConfigs(group);
    const features = [];

    for (const cfg of configs) {
        if (cfg.isGeo) {
            // Equatorial geostationary belt ring (0° latitude)
            const pts = [];
            for (let lon = -180; lon <= 180; lon += 5) {
                pts.push([lon, 0]);
            }
            features.push({
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: pts },
                properties: {
                    color: cfg.color,
                    shell: cfg.shellKey,
                    dashed: !!cfg.dashed
                }
            });
            continue;
        }

        const inc = cfg.incDeg * DEG2RAD;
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

                const lat = Math.asin(Math.max(-1, Math.min(1, z))) * RAD2DEG;
                const lon = Math.atan2(y, x) * RAD2DEG;
                pts.push([lon, lat]);
            }

            const geom = splitAntimeridianLine(pts);
            if (geom) {
                features.push({
                    type: 'Feature',
                    geometry: geom,
                    properties: {
                        color: cfg.color,
                        shell: cfg.shellKey,
                        dashed: !!cfg.dashed
                    }
                });
            }
        }
    }
    return features;
}

/**
 * Build the Earth-surface horizon visibility ring for a satellite at (lon, lat, altKm).
 */
function buildFootprintRingFeature(lon, lat, altKm, colorOrGroup) {
    if (!Number.isFinite(altKm) || altKm <= 50) return null;

    const R = EARTH_RADIUS_KM;
    const psi = Math.acos(Math.min(1, R / (R + altKm))); // Horizon central angle (rad)

    const phi1 = lat * DEG2RAD;
    const lam1 = lon * DEG2RAD;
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
        pts.push([normalizeLon(lam2 * RAD2DEG), phi2 * RAD2DEG]);
    }

    const geom = splitAntimeridianLine(pts);
    if (!geom) return null;

    const color = (typeof colorOrGroup === 'string' && colorOrGroup.startsWith('#'))
        ? colorOrGroup
        : (SAT_GROUP_COLORS[colorOrGroup] || '#facc15');

    return {
        type: 'Feature',
        geometry: geom,
        properties: { color }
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
        showStatus('satellite.js library failed to load.', true);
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
    map.addSource('src-sat-tails', { type: 'geojson', data: emptyFc });
    map.addSource('src-opensatellites', { type: 'geojson', data: emptyFc });
    map.addSource('src-starlink-sats', { type: 'geojson', data: emptyFc });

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

    // Solid orbital tracks (TLE ground tracks + core Starlink shells + active alternatives)
    map.addLayer({
        id: 'lyr-sat-track',
        type: 'line',
        source: 'src-sat-track',
        filter: ['!=', ['get', 'dashed'], true],
        layout: { 'visibility': 'visible', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
            'line-color': ['get', 'color'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.5, 6, 2.2],
            'line-opacity': 0.85
        }
    });

    // Dashed orbital tracks (5th Starlink shell + future Starlink shells + ramping alternatives)
    map.addLayer({
        id: 'lyr-sat-track-dashed',
        type: 'line',
        source: 'src-sat-track',
        filter: ['==', ['get', 'dashed'], true],
        layout: { 'visibility': 'visible', 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
            'line-color': ['get', 'color'],
            'line-width': 1.0,
            'line-dasharray': [5, 4],
            'line-opacity': 0.45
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

    // Lightweight GPU circle layer for synthetic LEO shells & GEO broadband satellites
    map.addLayer({
        id: 'lyr-starlink-sats',
        type: 'circle',
        source: 'src-starlink-sats',
        layout: { 'visibility': 'visible' },
        paint: {
            'circle-radius': [
                'interpolate', ['linear'], ['zoom'],
                1, [
                    'case',
                    ['==', ['get', 'selected'], true], 7.0,
                    ['==', ['get', 'isGeo'], true], 5.2,
                    1.8
                ],
                4, [
                    'case',
                    ['==', ['get', 'selected'], true], 8.0,
                    ['==', ['get', 'isGeo'], true], 6.5,
                    2.8
                ],
                8, [
                    'case',
                    ['==', ['get', 'selected'], true], 9.5,
                    ['==', ['get', 'isGeo'], true], 8.0,
                    4.2
                ]
            ],
            'circle-color': ['get', 'color'],
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': [
                'case',
                ['==', ['get', 'selected'], true], 2.2,
                ['==', ['get', 'isGeo'], true], 1.5,
                0.5
            ],
            'circle-opacity': ['case', ['==', ['get', 'selected'], true], 1.0, 0.92]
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
        if (!satEnabled) return;

        const pickLayers = [];
        if (map.getLayer('lyr-opensatellites')) pickLayers.push('lyr-opensatellites');
        if (map.getLayer('lyr-starlink-sats')) pickLayers.push('lyr-starlink-sats');
        if (!pickLayers.length) return;

        const pad = 20;
        const bbox = [
            [e.point.x - pad, e.point.y - pad],
            [e.point.x + pad, e.point.y + pad]
        ];
        const hits = map.queryRenderedFeatures(bbox, { layers: pickLayers });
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
    map.on('mouseenter', 'lyr-starlink-sats', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'lyr-starlink-sats', () => { map.getCanvas().style.cursor = ''; });

    satInitialized = true;
    return true;
}

function updateSatellitePositions(redrawTrack = false) {
    if (!satInitialized || !satEnabled) return;

    const nowMs = Date.now();
    if (satSpeed > 0) {
        const elapsedMs = nowMs - satLastTickMs;
        satSimTimeMs += elapsedMs * satSpeed;
    }
    satLastTickMs = nowMs;

    const simDate = new Date(satSimTimeMs);

    // Synthetic shell mode: Starlink shells + Starlink alternatives (LEO & GEO)
    if (isSyntheticGroup(satActiveGroup)) {
        if (redrawTrack) {
            const shellFeatures = buildSyntheticTrackFeatures(satActiveGroup);
            map.getSource('src-opensatellites').setData({ type: 'FeatureCollection', features: [] });
            map.getSource('src-sat-tails').setData({ type: 'FeatureCollection', features: [] });
            map.getSource('src-sat-track').setData({ type: 'FeatureCollection', features: shellFeatures });

            const isDense = satActiveGroup === 'sl-shell-all' || satActiveGroup === 'alt-amazon-leo';
            const solidOpacity = satActiveGroup === 'sl-shell-all'
                ? 0.20
                : (satActiveGroup === 'alt-viasat-hughes' || satActiveGroup === 'alt-iridium' ? 0.65 : 0.42);
            const solidWidth = satActiveGroup === 'alt-viasat-hughes' ? 1.5 : 0.95;

            map.setPaintProperty('lyr-sat-track', 'line-opacity', solidOpacity);
            map.setPaintProperty('lyr-sat-track', 'line-width', solidWidth);
            map.setPaintProperty('lyr-sat-track-dashed', 'line-opacity', isDense ? 0.30 : 0.48);
            map.setPaintProperty('lyr-sat-track-dashed', 'line-width', 1.0);
        }

        const shellSats = getSyntheticSats(satActiveGroup);
        const satFeatures = new Array(shellSats.length);
        let selectedSat = null;
        let selectedPos = null;

        for (let i = 0; i < shellSats.length; i++) {
            const s = shellSats[i];
            const pos = evaluateSyntheticSatPos(s, satSimTimeMs);
            const isSel = s.id === satSelectedId;
            if (isSel) {
                selectedSat = s;
                selectedPos = pos;
            }

            satFeatures[i] = {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [pos.lon, pos.lat] },
                properties: {
                    id: s.id,
                    color: s.color,
                    isGeo: !!s.isGeo,
                    selected: isSel
                }
            };
        }

        map.getSource('src-starlink-sats').setData({ type: 'FeatureCollection', features: satFeatures });

        if (selectedSat && selectedPos) {
            const ring = buildFootprintRingFeature(
                selectedPos.lon,
                selectedPos.lat,
                selectedPos.altKm,
                selectedSat.color
            );
            map.getSource('src-sat-footprint').setData({
                type: 'FeatureCollection',
                features: ring ? [ring] : []
            });

            if (satPopup) {
                satPopup.setLngLat([selectedPos.lon, selectedPos.lat]);
                const altMi = Math.round(selectedPos.altKm * 0.621371);
                const spdTxt = selectedSat.isGeo
                    ? `${selectedPos.speedKms.toFixed(2)} km/s ECI (Stationary over ground)`
                    : `${selectedPos.speedKms.toFixed(2)} km/s (${Math.round(selectedPos.speedKms * 2236.94).toLocaleString()} mph)`;
                const timeEl = document.getElementById('sat-pop-telemetry');
                if (timeEl) {
                    timeEl.innerHTML =
                        `<div>Alt: <b>${Math.round(selectedPos.altKm).toLocaleString()} km</b> (${altMi.toLocaleString()} mi)</div>` +
                        `<div>Speed: <b>${spdTxt}</b></div>` +
                        `<div>Period: <b>${selectedSat.periodMin.toFixed(1)} min</b> &middot; ${simDate.toUTCString().slice(17, 25)} UTC</div>`;
                }
            }
        } else if (redrawTrack) {
            map.getSource('src-sat-footprint').setData({ type: 'FeatureCollection', features: [] });
        }
        return;
    }

    if (redrawTrack) {
        map.getSource('src-starlink-sats').setData({ type: 'FeatureCollection', features: [] });
        map.setPaintProperty('lyr-sat-track', 'line-opacity', 0.85);
        map.setPaintProperty('lyr-sat-track', 'line-width', ['interpolate', ['linear'], ['zoom'], 1, 1.5, 6, 2.2]);
    }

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
                icon: getSatelliteIconName(rec),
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
    const chk = document.getElementById('toggle-opensatellites') || document.getElementById('toggle-satellites');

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
        if (!satSelectedId && !isSyntheticGroup(satActiveGroup)) {
            const iss = findIssRecord();
            if (iss && (satActiveGroup === 'all' || satActiveGroup === iss.group)) {
                satSelectedId = iss.id;
            }
        }

        map.setLayoutProperty('lyr-sat-footprint', 'visibility', 'visible');
        map.setLayoutProperty('lyr-sat-track', 'visibility', 'visible');
        map.setLayoutProperty('lyr-sat-track-dashed', 'visibility', 'visible');
        map.setLayoutProperty('lyr-sat-tails', 'visibility', 'visible');
        map.setLayoutProperty('lyr-starlink-sats', 'visibility', 'visible');
        map.setLayoutProperty('lyr-opensatellites', 'visibility', 'visible');
        map.moveLayer('lyr-sat-footprint');
        map.moveLayer('lyr-sat-track');
        map.moveLayer('lyr-sat-track-dashed');
        map.moveLayer('lyr-sat-tails');
        map.moveLayer('lyr-starlink-sats');
        map.moveLayer('lyr-opensatellites');

        updateSatellitePositions(true);
        restartSatTimer();

        if (isSyntheticGroup(satActiveGroup)) {
            const info = getSyntheticGroupSummary(satActiveGroup);
            const scope = satActiveGroup === 'alt-viasat-hughes'
                ? `${info.totalSats} geostationary broadband satellites along the equatorial belt`
                : `${info.totalSats.toLocaleString()} satellites across ${info.totalPlanes} orbital planes`;
            showStatus(`${info.label}: showing ${scope}. Click any satellite for footprint.`);
        } else {
            const count = getVisibleSatRecords().length;
            const stamp = window.SATELLITES_DATA?.generatedAt || '';
            showStatus(`Tracking ${count.toLocaleString()} satellites (TLE snapshot: ${stamp}). Click any satellite for orbit & footprint.`);
        }
    } else {
        satEnabled = false;
        if (satTimer) {
            clearInterval(satTimer);
            satTimer = null;
        }
        if (map.getLayer('lyr-sat-footprint')) map.setLayoutProperty('lyr-sat-footprint', 'visibility', 'none');
        if (map.getLayer('lyr-sat-track')) map.setLayoutProperty('lyr-sat-track', 'visibility', 'none');
        if (map.getLayer('lyr-sat-track-dashed')) map.setLayoutProperty('lyr-sat-track-dashed', 'visibility', 'none');
        if (map.getLayer('lyr-sat-tails')) map.setLayoutProperty('lyr-sat-tails', 'visibility', 'none');
        if (map.getLayer('lyr-starlink-sats')) map.setLayoutProperty('lyr-starlink-sats', 'visibility', 'none');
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
        let inGroup = false;
        if (isSyntheticGroup(group)) {
            const syn = syntheticSatById[satSelectedId];
            if (syn) {
                const activeKeys = getSyntheticShellConfigs(group).map((c) => c.shellKey);
                inGroup = activeKeys.includes(syn.shellKey);
            }
        } else {
            const rec = findSatelliteById(satSelectedId);
            inGroup = !!rec && (
                group === 'all' ||
                (group === 'nav-all' && NAV_GROUPS.includes(rec.group)) ||
                rec.group === group
            );
        }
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

    if (isSyntheticGroup(group)) {
        const info = getSyntheticGroupSummary(group);
        const scope = group === 'alt-viasat-hughes'
            ? `${info.totalSats} geostationary broadband satellites along the equatorial belt`
            : `${info.totalSats.toLocaleString()} satellites across ${info.totalPlanes} orbital planes`;
        showStatus(`${info.label}: showing ${scope}. Click any satellite for footprint.`);
        return;
    }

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
    const strId = String(id);

    // Handle synthetic Starlink & Alternative satellite clicks (LEO & GEO)
    const syn = syntheticSatById[strId];
    if (syn) {
        if (!satEnabled) {
            toggleSatellitesLayer(true);
        }

        satSelectedId = syn.id;
        const pos = evaluateSyntheticSatPos(syn, satSimTimeMs);
        updateSatellitePositions(false);

        if (flyToSat) {
            map.flyTo({ center: [pos.lon, pos.lat], zoom: Math.max(map.getZoom(), 3.2), essential: true });
        }

        const altMi = Math.round(pos.altKm * 0.621371);
        const spdTxt = syn.isGeo
            ? `${pos.speedKms.toFixed(2)} km/s ECI (Stationary over ground)`
            : `${pos.speedKms.toFixed(2)} km/s (${Math.round(pos.speedKms * 2236.94).toLocaleString()} mph)`;
        const subtitle = syn.isGeo
            ? `${syn.provider} &middot; GEO Slot ${formatLonSlot(syn.geoLon)} &middot; ${syn.note}`
            : `Plane ${syn.plane}/${syn.planes} &middot; Slot ${syn.slot}/${syn.satsPerPlane} (${syn.statusTag})`;

        if (satPopup) satPopup.remove();
        satPopup = new maplibregl.Popup({ offset: 10 })
            .setLngLat([pos.lon, pos.lat])
            .setHTML(`
                <div class="text-xs text-slate-800">
                    <div class="font-bold text-sm text-slate-900">
                        <i class="fa-solid fa-satellite mr-1" style="color:${syn.color}"></i>${syn.name}
                    </div>
                    <div class="text-slate-500 mb-1.5">${subtitle}</div>
                    <div id="sat-pop-telemetry" class="font-mono-code text-[11px] bg-slate-100 px-2 py-1 rounded border border-slate-200 mb-2 space-y-0.5">
                        <div>Alt: <b>${Math.round(pos.altKm).toLocaleString()} km</b> (${altMi.toLocaleString()} mi)</div>
                        <div>Speed: <b>${spdTxt}</b></div>
                        <div>Period: <b>${syn.periodMin.toFixed(1)} min</b></div>
                    </div>
                    <button onclick="clearSatelliteSelection()"
                        class="w-full py-1 px-2 bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold rounded transition-colors">
                        Hide Footprint
                    </button>
                </div>
            `)
            .addTo(map);

        const statusExtra = syn.isGeo
            ? `GEO Slot ${formatLonSlot(syn.geoLon)}, Alt: ${syn.altKm.toLocaleString()} km`
            : `Alt: ${syn.altKm.toLocaleString()} km, Speed: ${pos.speedKms.toFixed(2)} km/s`;
        showStatus(`Selected ${syn.name} — ${statusExtra}.`);
        return;
    }

    const rec = findSatelliteById(strId);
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
