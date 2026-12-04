/*************************************************************************
 * openclouds.js
 * Live Global Cloud Layer for MapLibre GL JS (3D Globe & 2D Mercator)
 * Reprojects Equirectangular cloud textures into transparent Web Mercator
 * raster tiles via maplibregl.addProtocol.
 *************************************************************************/
const LIVE_CLOUD_URL = 'https://clouds.matteason.co.uk/images/4096x2048/clouds.jpg';
const CDN_FALLBACK_URL = 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@dev/examples/textures/planets/earth_clouds_2048.png';

const CLOUD_SOURCE_ID = 'src-openclouds';
const CLOUD_LAYER_ID = 'lyr-openclouds';

let cloudsProtocolRegistered = false;
let cloudsEnabled = false;
let cloudsLoading = false;
let cloudsOpacity = 0.75;
let cloudsRevision = 0;

let cloudAlphaData = null; // Uint8Array (1 byte per pixel: 0 = clear, 255 = dense cloud)
let cloudSrcW = 0;
let cloudSrcH = 0;
let cloudSourceLabel = '';

function setCloudStatus(msg, isError = false) {
    if (typeof showStatus === 'function') {
        showStatus(msg, isError);
    }
}

function updateCloudBadge(text, tone = 'slate') {
    const badge = document.getElementById('clouds-source-badge');
    if (!badge) return;
    badge.textContent = text;
    badge.className = 'text-[10px] font-medium px-1.5 py-0.5 rounded ' + (
        tone === 'green' ? 'bg-emerald-100 text-emerald-700' :
        tone === 'amber' ? 'bg-amber-100 text-amber-700' :
        tone === 'red'   ? 'bg-rose-100 text-rose-700' :
                           'bg-slate-200 text-slate-600'
    );
}

/**
 * Load an external image with CORS enabled.
 */
function loadCorsImage(url) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`Failed to load ${url}`));
        img.src = url;
    });
}

/**
 * Decode an Equirectangular cloud image into a compact 8-bit alpha map.
 * Automatically handles both opaque black-background JPEGs (clouds.jpg)
 * and transparent PNGs (earth_clouds_2048.png / clouds-alpha.png).
 */
function extractCloudAlphaMap(img) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);

    const rgba = ctx.getImageData(0, 0, w, h).data;
    const totalPixels = w * h;

    // Detect whether the source image already uses an alpha channel
    let hasTransparency = false;
    const step = Math.max(1, Math.floor(totalPixels / 4096));
    for (let p = 0; p < totalPixels; p += step) {
        if (rgba[p * 4 + 3] < 250) {
            hasTransparency = true;
            break;
        }
    }

    const alphaMap = new Uint8Array(totalPixels);
    if (hasTransparency) {
        for (let p = 0; p < totalPixels; p++) {
            const i = p * 4;
            const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
            const a = rgba[i + 3];
            // Combine native alpha with brightness so dark fringes stay clean
            alphaMap[p] = Math.round((a * Math.max(lum, a)) / 255);
        }
    } else {
        // Greyscale / black-background JPEG: map luminance to alpha with a low-end noise floor
        for (let p = 0; p < totalPixels; p++) {
            const i = p * 4;
            const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
            if (lum <= 14) {
                alphaMap[p] = 0;
            } else {
                alphaMap[p] = Math.min(255, Math.round(((lum - 14) / 241) * 255));
            }
        }
    }

    cloudAlphaData = alphaMap;
    cloudSrcW = w;
    cloudSrcH = h;
}

/**
 * Fetch the live EUMETSAT cloud map first, falling back to the Three.js CDN texture.
 */
async function loadCloudTexture(forceRefresh = false) {
    if (cloudAlphaData && !forceRefresh) return true;

    const cacheBust = forceRefresh ? `?t=${Date.now()}` : '';
    try {
        updateCloudBadge('Loading live...', 'slate');
        const img = await loadCorsImage(LIVE_CLOUD_URL + cacheBust);
        extractCloudAlphaMap(img);
        cloudSourceLabel = 'Live EUMETSAT (3-hr)';
        updateCloudBadge('Live', 'green');
        return true;
    } catch (_) {
        try {
            updateCloudBadge('Trying fallback...', 'amber');
            const img = await loadCorsImage(CDN_FALLBACK_URL);
            extractCloudAlphaMap(img);
            cloudSourceLabel = 'Static CDN Fallback';
            updateCloudBadge('Fallback', 'amber');
            return true;
        } catch (err) {
            updateCloudBadge('Unavailable', 'red');
            throw err;
        }
    }
}

/**
 * Render one 256x256 Web Mercator XYZ tile by bilinearly sampling the
 * Equirectangular cloud alpha map.
 */
async function renderCloudTilePng(z, x, y) {
    const tileSize = 256;
    const canvas = document.createElement('canvas');
    canvas.width = tileSize;
    canvas.height = tileSize;
    const ctx = canvas.getContext('2d');

    if (!cloudAlphaData || !cloudSrcW || !cloudSrcH) {
        const emptyBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        return emptyBlob.arrayBuffer();
    }

    const imgData = ctx.createImageData(tileSize, tileSize);
    const out = imgData.data;
    const n = Math.pow(2, z);
    const srcW = cloudSrcW;
    const srcH = cloudSrcH;
    const src = cloudAlphaData;

    // Precompute source X indices & horizontal blend weights for this tile's columns
    const x0Arr = new Int32Array(tileSize);
    const x1Arr = new Int32Array(tileSize);
    const fxArr = new Float32Array(tileSize);

    for (let px = 0; px < tileSize; px++) {
        const lonNorm = (x + (px + 0.5) / tileSize) / n; // 0..1 across -180..+180
        const sx = lonNorm * srcW - 0.5;
        const ix0 = Math.floor(sx);
        fxArr[px] = sx - ix0;
        x0Arr[px] = ((ix0 % srcW) + srcW) % srcW;
        x1Arr[px] = (x0Arr[px] + 1) % srcW;
    }

    for (let py = 0; py < tileSize; py++) {
        const my = (y + (py + 0.5) / tileSize) / n;
        const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * my)));
        const latDeg = (latRad * 180) / Math.PI;

        const sy = Math.max(0, Math.min(srcH - 1, ((90 - latDeg) / 180) * (srcH - 1)));
        const y0 = Math.floor(sy);
        const y1 = Math.min(srcH - 1, y0 + 1);
        const fy = sy - y0;
        const invFy = 1 - fy;

        const row0 = y0 * srcW;
        const row1 = y1 * srcW;
        const outRow = py * tileSize * 4;

        for (let px = 0; px < tileSize; px++) {
            const x0 = x0Arr[px];
            const x1 = x1Arr[px];
            const fx = fxArr[px];
            const invFx = 1 - fx;

            const a =
                (src[row0 + x0] * invFx + src[row0 + x1] * fx) * invFy +
                (src[row1 + x0] * invFx + src[row1 + x1] * fx) * fy;

            if (a > 0.5) {
                const di = outRow + px * 4;
                out[di] = 255;
                out[di + 1] = 255;
                out[di + 2] = 255;
                out[di + 3] = a > 255 ? 255 : (a + 0.5) | 0;
            }
        }
    }

    ctx.putImageData(imgData, 0, 0);
    const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Cloud tile encode failed'))), 'image/png');
    });
    return blob.arrayBuffer();
}

function registerCloudsProtocol() {
    if (cloudsProtocolRegistered) return;
    maplibregl.addProtocol('openclouds', async (params) => {
        const match = params.url.match(/openclouds:\/\/\d+\/(\d+)\/(\d+)\/(\d+)/);
        if (!match) throw new Error(`Invalid cloud tile URL: ${params.url}`);
        const z = Number(match[1]);
        const x = Number(match[2]);
        const y = Number(match[3]);
        const data = await renderCloudTilePng(z, x, y);
        return { data };
    });
    cloudsProtocolRegistered = true;
}

/**
 * Keep the cloud layer above basemaps/hillshade/labels, but below vector
 * overlays like satellites, orbits, and flight corridors.
 */
function findCloudInsertBeforeId() {
    const vectorOverlayIds = [
        'lyr-of-routes',
        'lyr-openflights-routes',
        'lyr-of-airports',
        'lyr-openflights-airports',
        'lyr-sat-footprint',
        'lyr-sat-track',
        'lyr-sat-track-dashed',
        'lyr-sat-tails',
        'lyr-starlink-sats',
        'lyr-opensatellites'
    ];
    for (const id of vectorOverlayIds) {
        if (map.getLayer(id)) return id;
    }
    return undefined;
}

function mountCloudsLayer() {
    registerCloudsProtocol();

    if (map.getLayer(CLOUD_LAYER_ID)) map.removeLayer(CLOUD_LAYER_ID);
    if (map.getSource(CLOUD_SOURCE_ID)) map.removeSource(CLOUD_SOURCE_ID);

    cloudsRevision += 1;
    map.addSource(CLOUD_SOURCE_ID, {
        type: 'raster',
        tiles: [`openclouds://${cloudsRevision}/{z}/{x}/{y}`],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 4,
        attribution: 'Contains modified EUMETSAT data'
    });

    map.addLayer(
        {
            id: CLOUD_LAYER_ID,
            type: 'raster',
            source: CLOUD_SOURCE_ID,
            layout: { visibility: 'visible' },
            paint: {
                'raster-opacity': cloudsOpacity,
                'raster-fade-duration': 200,
                'raster-resampling': 'linear'
            }
        },
        findCloudInsertBeforeId()
    );
}

async function toggleCloudsLayer(enabled) {
    const chk = document.getElementById('toggle-clouds');

    if (!enabled) {
        cloudsEnabled = false;
        if (map.getLayer(CLOUD_LAYER_ID)) {
            map.setLayoutProperty(CLOUD_LAYER_ID, 'visibility', 'none');
        }
        return;
    }

    if (cloudsLoading) return;
    cloudsLoading = true;
    if (chk) chk.disabled = true;

    try {
        await loadCloudTexture(false);
        cloudsEnabled = true;

        if (map.getLayer(CLOUD_LAYER_ID)) {
            map.setLayoutProperty(CLOUD_LAYER_ID, 'visibility', 'visible');
            map.setPaintProperty(CLOUD_LAYER_ID, 'raster-opacity', cloudsOpacity);
        } else {
            mountCloudsLayer();
        }

        setCloudStatus(`Global Cloud Cover enabled (${cloudSourceLabel}, ${cloudSrcW}×${cloudSrcH}).`);
    } catch (err) {
        cloudsEnabled = false;
        if (chk) chk.checked = false;
        setCloudStatus('Unable to load live or fallback cloud imagery (check network connection).', true);
    } finally {
        cloudsLoading = false;
        if (chk) chk.disabled = false;
    }
}

function updateCloudsOpacity(val) {
    const pct = Math.max(10, Math.min(100, Number(val) || 75));
    cloudsOpacity = pct / 100;

    const lbl = document.getElementById('clouds-opacity-label');
    if (lbl) lbl.textContent = `${pct}%`;

    if (map.getLayer(CLOUD_LAYER_ID)) {
        map.setPaintProperty(CLOUD_LAYER_ID, 'raster-opacity', cloudsOpacity);
    }
}

async function refreshCloudsLayer() {
    if (cloudsLoading) return;
    const chk = document.getElementById('toggle-clouds');
    cloudsLoading = true;
    if (chk) chk.disabled = true;

    try {
        await loadCloudTexture(true);
        cloudsEnabled = true;
        if (chk) chk.checked = true;
        mountCloudsLayer();
        setCloudStatus(`Refreshed Global Cloud Cover (${cloudSourceLabel}).`);
    } catch (_) {
        setCloudStatus('Failed to refresh cloud imagery.', true);
    } finally {
        cloudsLoading = false;
        if (chk) chk.disabled = false;
    }
}