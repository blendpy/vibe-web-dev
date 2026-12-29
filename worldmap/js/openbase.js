/*************************************************************************
 * OPENBASE.JS — Live AWS Terrarium / MapTiler Terrain-RGB DEM & Hillshade
 *               + MapTiler Basemap Style Variants on Base Tab
 * - Base tab (#tab-panel-base):
 *     • Shaded Relief: Land/Ocean colormaps, High-Res Terrain (MapTiler),
 *       Sat/Brt, Stretch, Lowland Boost, Fit Land/Global/Auto-Fit,
 *       Flood/Sea Level, Opacity.
 *     • Dark Carto: Default Dark Carto + MapTiler Backdrop, Toner, Ocean, Aquarelle.
 *     • Imagery: Default Esri Imagery + Topo + MapTiler Satellite Hybrid, Satellite Plain.
 *     • Topo: Default OSM / 2020 Street / US Quad + MapTiler Topo.
 * - Overlays tab (#toggle-hillshade): Global DEM hillshade across all
 *   basemaps (paused over plain Esri Shaded Relief) with separate
 *   remembered strengths and Ocean shade masking when Shaded Relief +
 *   Color Elevation is active.
 *************************************************************************/
(function () {
    const panelMount = document.getElementById('tab-panel-base');
    if (!panelMount) return;

    // AWS Open Data Terrarium elevation endpoint (256 px, up to Z15) — default
    const AWS_TERRARIUM_URL =
        'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

    // MapTiler API key (shared by Terrain-RGB v2 & basemap style variants)
    const MAPTILER_API_KEY = '09VRpGX0eF0WUoTFdDNY';
    const MAPTILER_TERRAIN_URL =
        `https://api.maptiler.com/tiles/terrain-rgb-v2/{z}/{x}/{y}.webp?key=${MAPTILER_API_KEY}`;

    // MapTiler raster style endpoints (256px) for non-DEM basemap tabs
    const MAPTILER_STYLES = {
        darkCarto: {
            title: 'Minimalist View Styles',
            defaultLabel: 'Minimalist Dark (Default)',
            options: [
                { id: 'default', label: 'Minimalist Dark (Default)', desc: 'Current Esri Dark Gray Canvas' },
                { id: 'backdrop', label: 'Backdrop', desc: 'MapTiler neutral gray backdrop', url: `https://api.maptiler.com/maps/backdrop/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` },
                { id: 'toner', label: 'Toner', desc: 'MapTiler high-contrast B&W', url: `https://api.maptiler.com/maps/toner-v2/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` },
                { id: 'ocean', label: 'Ocean', desc: 'MapTiler ocean & bathymetry theme', url: `https://api.maptiler.com/maps/ocean/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` },
                { id: 'aquarelle', label: 'Aquarelle', desc: 'MapTiler watercolor artistic map', url: `https://api.maptiler.com/maps/aquarelle/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` },
                { id: 'winter-v2', label: 'Winter', desc: 'MapTiler clean winter theme', url: `https://api.maptiler.com/maps/winter-v2/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` },
                { id: 'base-v4', label: 'Base', desc: 'MapTiler minimalist base map', url: `https://api.maptiler.com/maps/base-v4/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` }
            ]
        },
        usgsImagery: {
            title: 'Imagery Styles',
            defaultLabel: 'Esri Imagery + Topo (Default)',
            options: [
                { id: 'default', label: 'Esri Imagery + Topo (Default)', desc: 'Current Esri hybrid + labels' },
                { id: 'hybrid', label: 'Satellite Hybrid', desc: 'MapTiler satellite with labels & roads', url: `https://api.maptiler.com/maps/hybrid/256/{z}/{x}/{y}.jpg?key=${MAPTILER_API_KEY}` },
                { id: 'satellite', label: 'Satellite Plain', desc: 'MapTiler clean imagery (no labels)', url: `https://api.maptiler.com/maps/satellite/256/{z}/{x}/{y}.jpg?key=${MAPTILER_API_KEY}` }
            ]
        },
        worldTopo: {
            title: 'Topographic Styles',
            defaultLabel: 'Standard Topo (Default)',
            options: [
                { id: 'default', label: 'Standard Topo (Default)', desc: 'Current OSM / 2020 Street / US Quad' },
                { id: 'topo-v2', label: 'Topo', desc: 'MapTiler global topographic map', url: `https://api.maptiler.com/maps/topo-v2/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` },
                { id: 'streets-v2', label: 'Streets', desc: 'MapTiler detailed street map', url: `https://api.maptiler.com/maps/streets-v2/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` },
                { id: 'outdoor-v2', label: 'Outdoor', desc: 'MapTiler hiking, trails & outdoor map', url: `https://api.maptiler.com/maps/outdoor-v2/256/{z}/{x}/{y}.png?key=${MAPTILER_API_KEY}` }
            ]
        }
    };

    const TILE_SIZE = 256;
    const MAX_NATIVE_ZOOM_AWS = 15;
    const MAX_NATIVE_ZOOM_MT = 14;

    // Full LUT domain (-11000 to 7630 m) scaled by 10 (0.1 m / decimeter bins)
    const ELEV_SCALE = 10;
    const LUT_MIN_M = -11000;
    const LUT_MAX_M = 7630;
    const LUT_MIN = LUT_MIN_M * ELEV_SCALE; // -110000
    const LUT_MAX = LUT_MAX_M * ELEV_SCALE; //  76300
    const LUT_LEN = LUT_MAX - LUT_MIN + 1;  // 186301
    const LAND_MIN = 0;
    const LAND_MAX = 7630;
    const SEA_MIN = -11000;
    const SEA_MAX = 0;
    const SEA_SPAN = SEA_MAX - SEA_MIN;
    const NODATA_SENTINEL = -2147483648;
    const MAX_CACHE_TILES = 300;
    const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;
    const ALL_TABS = ['base', 'overlays', 'wiki', 'draw'];

    function packRGBA(r, g, b, a) {
        return (IS_LITTLE_ENDIAN
            ? (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255))
            : (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8) | (a & 255))) >>> 0;
    }

    function normalizeRawStops(raw) {
        const sorted = raw.slice().sort((a, b) => a[0] - b[0]);
        const minV = sorted[0][0];
        const span = Math.max(1e-6, sorted[sorted.length - 1][0] - minV);
        return sorted.map(([v, r, g, b]) => [(v - minV) / span, [r, g, b]]);
    }

    // QGIS Land (>= 0 m)
    const QGIS_LAND_RAW = [
        [0,     0,  255,  255], [1,    50,  40,  73], [30,   73,  76, 129],
        [70,   88, 106, 166],   [110,  97, 127, 186], [150, 103, 146, 198],
        [200, 100, 171, 198],   [250,  99, 193, 189], [300, 105, 206, 182],
        [350, 135, 225, 167],   [400, 100, 225, 130], [500, 157, 232, 156],
        [600, 178, 236, 146],   [700, 198, 255, 137], [850, 211, 226, 134],
        [950, 217, 215, 132],   [1100,221, 193, 126], [1300,216, 175, 116],
        [1500,213, 166, 110],   [1750,208, 154, 102], [2000,192, 126,  82],
        [2400,180, 107,  69],   [2750,174,  98,  63], [3000,148,  67,  44],
        [3300,119,  42,  29],   [3800, 92,  25,  20], [4500, 88,  23,  19],
        [5000, 77,  18,  17],   [5600, 76,  17,  16], [5750,120, 113, 111],
        [5950,161, 160, 162],   [6200,200, 202, 206], [6500,228, 230, 233],
        [6950,243, 245, 247],   [7630,255, 255, 255]
    ];

    // QGIS Split (< 0 m)
    const QGIS_SEA_RAW = [
        [-11000,  4,   6,  12], [-9000,   9,  14,  26], [-7000,  16,  25,  44],
        [-5500,  26,  41,  67], [-4500,  37,  58,  89], [-3500,  51,  79, 113],
        [-2500,  68, 103, 136], [-1500,  88, 128, 158], [-800,  110, 151, 177],
        [-500,  130, 171, 193], [-450,  138, 179, 200], [-400,   65,  14,  54],
        [-300,   65,  14,  54], [-250,   58,  12,  48], [-150,   89,  19,  74],
        [-50,   107,  23,  89], [-10,   162,  34, 134], [-5,    182,  55, 155],
        [-0.01, 200,  85, 185]
    ];

    const LAND_PALETTES = {
        qgis: normalizeRawStops(QGIS_LAND_RAW),
        adaptive: [
            [0.00, [36, 92, 104]], [0.14, [58, 134, 92]], [0.32, [126, 178, 92]],
            [0.50, [218, 206, 128]], [0.68, [196, 142, 82]], [0.83, [148, 96, 70]],
            [0.93, [192, 186, 184]], [1.00, [248, 250, 252]]
        ],
        reliefContrast: [
            [0.00, [48, 96, 176]], [0.20, [52, 168, 190]], [0.42, [92, 200, 122]],
            [0.62, [238, 214, 96]], [0.82, [224, 118, 66]], [1.00, [180, 52, 62]]
        ],
        hypsometric: [
            [0.00, [34, 94, 108]], [0.05, [46, 139, 87]], [0.18, [120, 178, 92]],
            [0.35, [224, 214, 128]], [0.58, [179, 128, 76]], [0.78, [132, 94, 78]],
            [0.92, [215, 215, 220]], [1.00, [252, 252, 255]]
        ],
        viridis: [
            [0.00, [68, 1, 84]], [0.25, [59, 82, 139]], [0.50, [33, 145, 140]],
            [0.75, [94, 201, 98]], [1.00, [253, 231, 37]]
        ],
        grayscale: [
            [0.00, [20, 20, 20]], [1.00, [245, 245, 245]]
        ]
    };

    const LAND_ITEMS = [
        ['qgis', 'QGIS colormap'], ['adaptive', 'Adaptive Terrain'],
        ['reliefContrast', 'Relief Contrast'], ['hypsometric', 'Hypsometric'],
        ['viridis', 'Viridis'], ['grayscale', 'Grayscale']
    ];
    const LAND_BADGES = {
        qgis: 'Original', adaptive: 'Adaptive', reliefContrast: 'Contrast',
        hypsometric: 'Hypsometric', viridis: 'Viridis', grayscale: 'Gray'
    };

    const SEA_PALETTES = {
        bathyBlues: normalizeRawStops([
            [-11000, 4, 6, 12], [-9000, 9, 14, 26], [-7000, 16, 25, 44],
            [-5500, 26, 41, 67], [-4500, 37, 58, 89], [-3500, 51, 79, 113],
            [-2500, 68, 103, 136], [-1500, 88, 128, 158], [-800, 110, 151, 177],
            [-500, 130, 171, 193], [-200, 144, 185, 206], [0, 156, 196, 214]
        ]),
        gebco: normalizeRawStops([
            [-11000, 6, 12, 34], [-7000, 14, 34, 72], [-5000, 24, 58, 108],
            [-3500, 38, 88, 140], [-2000, 56, 124, 168], [-1000, 82, 158, 190],
            [-400, 114, 188, 208], [-200, 144, 210, 216], [-50, 176, 226, 222], [0, 198, 236, 228]
        ]),
        abyssalSlate: normalizeRawStops([
            [-11000, 15, 20, 28], [-6500, 28, 38, 52], [-4500, 44, 58, 76],
            [-3000, 64, 80, 98], [-1500, 88, 106, 124], [-500, 118, 136, 152],
            [-150, 148, 164, 178], [0, 172, 186, 198]
        ]),
        bathyGray: normalizeRawStops([
            [-11000, 12, 14, 18], [-5500, 46, 50, 56], [-3000, 86, 92, 98],
            [-1000, 134, 140, 146], [-200, 176, 182, 188], [0, 208, 212, 218]
        ]),
        qgisSea: normalizeRawStops(QGIS_SEA_RAW),
        flatOceanBlack: normalizeRawStops([[-11000, 0, 0, 0], [0, 0, 0, 0]]),
        flatOcean: normalizeRawStops([[-11000, 32, 74, 118], [0, 32, 74, 118]])
    };

    const SEA_ITEMS = [
        ['bathyBlues', 'Bathymetry Blues'], ['gebco', 'GEBCO Teal-Blue'],
        ['abyssalSlate', 'Abyssal Slate'], ['qgisSea', 'QGIS 450m Purple'],
        ['flatOceanBlack', 'Flat Ocean Black'], ['flatOcean', 'Flat Ocean Blue']
    ];
    const SEA_BADGES = {
        bathyBlues: 'Blues', gebco: 'GEBCO', abyssalSlate: 'Slate',
        qgisSea: 'Split', flatOceanBlack: 'Black', flatOcean: 'Flat Blue'
    };

    /*********************************************************************
     * 1. RENDER BASE TAB UI INTO #tab-panel-base
     *********************************************************************/
    panelMount.innerHTML = `
        <!-- Non-Shaded Relief Basemap Style Selector (Dark Carto / Imagery / Topo) -->
        <div id="base-style-panel" class="hidden p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <i class="fa-solid fa-layer-group text-sky-600 text-xs"></i>
                    <span id="base-style-title">Map Styles</span>
                </div>
                <span class="font-mono-code text-[9.5px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">MapTiler</span>
            </div>
            <div id="base-style-options" class="space-y-1.5"></div>
        </div>

        <!-- Shaded Relief Disabled Banner -->
        <div id="base-disabled-banner" class="hidden p-2.5 rounded-xl border border-amber-200 bg-amber-50 flex items-center justify-between gap-2 text-[11px] text-amber-900">
            <span><i class="fa-solid fa-circle-info mr-1 text-amber-600"></i><b>Color Elevation</b> is turned off on the Shaded Relief card.</span>
            <button type="button" id="base-btn-enable-dem" class="px-2 py-1 rounded-md bg-purple-600 hover:bg-purple-700 text-white text-[10px] font-semibold shrink-0 cursor-pointer">
                Turn On
            </button>
        </div>

        <!-- Shaded Relief DEM Controls -->
        <div id="base-dem-controls" class="space-y-3">
            <!-- Colormaps Card -->
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                        <i class="fa-solid fa-palette text-purple-600 text-xs"></i>
                        <span>Terrain &amp; Ocean Colormaps</span>
                    </div>
                    <button type="button" id="base-btn-reset" class="px-2 py-0.5 rounded bg-slate-200 hover:bg-slate-300 text-slate-700 text-[10px] font-semibold transition-colors cursor-pointer">
                        Reset
                    </button>
                </div>

                <!-- High-Res Terrain (MapTiler Terrain-RGB) toggle -->
                <label class="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50/80 text-[11px] font-semibold text-emerald-900 cursor-pointer"
                    title="Switch from default AWS Open Data Terrarium to MapTiler Terrain-RGB v2 tiles (uses your MapTiler API quota).">
                    <span class="flex items-center gap-1.5">
                        <input type="checkbox" id="base-chk-maptiler" class="w-3.5 h-3.5 accent-emerald-600 rounded cursor-pointer" />
                        <span>High-Res Terrain (MapTiler)</span>
                    </span>
                    <span id="base-dem-src-badge" class="font-mono-code text-[9.5px] px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-700">AWS</span>
                </label>

                <!-- Above Sea Level (>= 0 m) -->
                <div>
                    <div class="flex items-center justify-between mb-1">
                        <span class="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Above Sea Level (&ge; 0 m)</span>
                        <span id="base-land-mode" class="font-mono-code text-[10px] text-sky-700">Original</span>
                    </div>
                    <div class="base-cmap-select" id="base-land-cmap-select">
                        <button type="button" class="base-cmap-trigger" id="base-land-cmap-trigger" aria-haspopup="listbox" aria-expanded="false">
                            <span class="base-cmap-label" id="base-land-cmap-label">QGIS colormap</span>
                            <span class="base-cmap-bar" id="base-land-cmap-bar"></span>
                            <span class="base-cmap-arrow">&#9662;</span>
                        </button>
                        <div class="base-cmap-menu hidden" id="base-land-cmap-menu" role="listbox"></div>
                    </div>
                </div>

                <!-- Below Sea Level (< 0 m) -->
                <div id="base-sea-section">
                    <div class="flex items-center justify-between mb-1">
                        <span class="text-[10px] font-bold uppercase tracking-wider text-sky-700">Below Sea Level (&lt; 0 m)</span>
                        <span id="base-sea-mode" class="font-mono-code text-[10px] text-sky-700">Blues</span>
                    </div>
                    <div class="base-cmap-select" id="base-sea-cmap-select">
                        <button type="button" class="base-cmap-trigger" id="base-sea-cmap-trigger" aria-haspopup="listbox" aria-expanded="false">
                            <span class="base-cmap-label" id="base-sea-cmap-label">Bathymetry Blues</span>
                            <span class="base-cmap-bar" id="base-sea-cmap-bar"></span>
                            <span class="base-cmap-arrow">&#9662;</span>
                        </button>
                        <div class="base-cmap-menu hidden" id="base-sea-cmap-menu" role="listbox"></div>
                    </div>
                </div>

                <!-- Land Saturation & Brightness -->
                <div class="flex items-center gap-2 pt-0.5 text-[10px]">
                    <span class="font-semibold text-emerald-700 shrink-0">Land:</span>
                    <div class="flex items-center gap-1 flex-1 min-w-0">
                        <span class="text-slate-500">Sat</span>
                        <input type="range" id="base-land-sat" min="0" max="200" step="1" value="100" class="flex-1 min-w-0 accent-emerald-600 h-1 cursor-pointer" />
                        <span id="base-val-land-sat" class="font-mono-code text-slate-600 w-7 text-right">100%</span>
                    </div>
                    <div class="flex items-center gap-1 flex-1 min-w-0">
                        <span class="text-slate-500">Brt</span>
                        <input type="range" id="base-land-bright" min="10" max="200" step="1" value="100" class="flex-1 min-w-0 accent-emerald-600 h-1 cursor-pointer" />
                        <span id="base-val-land-bright" class="font-mono-code text-slate-600 w-7 text-right">100%</span>
                    </div>
                </div>
            </div>

            <!-- Land Stretch Card -->
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
                <div class="flex items-center justify-between text-xs">
                    <span class="font-bold text-slate-800">Land Stretch (Min &le; Max)</span>
                    <span id="base-val-land-stretch" class="font-mono-code text-[11px] text-sky-700">0 – 7630 m</span>
                </div>
                <div class="flex items-center gap-1.5 text-[10px] text-slate-500">
                    <span>Min</span>
                    <input type="range" id="base-land-stretch-min" min="0" max="7630" step="1" value="0" class="flex-1 min-w-0 accent-sky-600 h-1 cursor-pointer" />
                    <input type="range" id="base-land-stretch-max" min="0" max="7630" step="1" value="7630" class="flex-1 min-w-0 accent-sky-600 h-1 cursor-pointer" />
                    <span>Max</span>
                </div>
                <div class="flex items-center gap-1.5 flex-wrap pt-0.5">
                    <button type="button" id="base-btn-fit-land" class="px-2 py-1 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold cursor-pointer">Fit Land</button>
                    <button type="button" id="base-btn-fit-global" disabled class="px-2 py-1 rounded-md bg-teal-700 hover:bg-teal-800 disabled:opacity-40 disabled:cursor-not-allowed text-white text-[11px] font-semibold cursor-pointer">Fit Global</button>
                    <label class="flex items-center gap-1 text-[11px] text-slate-700 ml-0.5 cursor-pointer">
                        <input type="checkbox" id="base-chk-autofit" class="w-3.5 h-3.5 accent-sky-600 rounded cursor-pointer" />
                        Auto-Fit
                    </label>
                    <label class="flex items-center gap-1 text-[11px] text-slate-700 ml-0.5 cursor-pointer">
                        <input type="checkbox" id="base-chk-lowland" class="w-3.5 h-3.5 accent-emerald-600 rounded cursor-pointer" />
                        Lowland
                    </label>
                </div>
                <p id="base-land-stats" class="text-[10px] text-slate-500 leading-snug">Fits P2–P98 of visible land pixels (&ge; 0 m); ocean stays independent.</p>
            </div>

            <!-- Flood / Sea Level & Layer Opacity Card -->
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                <div>
                    <div class="flex items-center justify-between mb-1">
                        <label class="flex items-center gap-1.5 text-xs font-semibold text-slate-800 cursor-pointer">
                            <input type="checkbox" id="base-chk-flood" class="w-3.5 h-3.5 accent-sky-600 rounded cursor-pointer" />
                            Flood / Sea Level
                        </label>
                        <span id="base-val-flood" class="font-mono-code text-[11px] text-sky-700">0 m</span>
                    </div>
                    <input type="range" id="base-flood-level" min="-415" max="2000" step="5" value="0" class="w-full accent-sky-600 h-1 cursor-pointer" />
                </div>

                <div class="pt-1.5 border-t border-slate-200/80">
                    <div class="flex items-center justify-between mb-1 text-xs">
                        <span class="font-semibold text-slate-800">Layer Opacity</span>
                        <span id="base-val-opacity" class="font-mono-code text-[11px] text-sky-700">100%</span>
                    </div>
                    <input type="range" id="base-opacity" min="10" max="100" step="1" value="100" class="w-full accent-sky-600 h-1 cursor-pointer" />
                </div>
            </div>
        </div>
    `;

    /*********************************************************************
     * 2. STATE, LUT & TILE PROTOCOL HELPERS
     *********************************************************************/
    const lut = new Uint32Array(LUT_LEN);
    const tileCache = new Map();
    const inFlight = new Map();
    let emptyPngBuffer = null;
    let lutVersion = 0;
    let lastMaskVersion = 0;
    let redrawTimer = null;
    let pendingAutoFit = false;
    let currentDemHsLayerKey = null;
    let protocolsRegistered = false;
    let layersInitialized = false;

    const state = {
        landPalette: 'qgis',
        landScaleCurve: 'linear',
        landStretchMin: LAND_MIN,
        landStretchMax: LAND_MAX,
        seaPalette: 'bathyBlues',
        useMapTiler: false,
        autoFitScreen: false,
        isLandFitted: false,
        hillshadeOn: true,
        hillshadeStrengthDem: 100,
        hillshadeStrengthOther: 50,
        multidirectional: true,
        oceanShade: false,
        layerOpacity: 100,
        floodOn: false,
        floodLevel: 0,
        // Remembered MapTiler style per basemap card
        baseStyleVariant: {
            darkCarto: 'default',
            usgsImagery: 'default',
            worldTopo: 'default'
        }
    };

    function getDemSourceTag() { return state.useMapTiler ? 'mt' : 'aws'; }
    function getDemMaxZoom() { return state.useMapTiler ? MAX_NATIVE_ZOOM_MT : MAX_NATIVE_ZOOM_AWS; }
    function getActiveDemHsSourceId() { return state.useMapTiler ? 'dem-hillshade-mt' : 'dem-hillshade-aws'; }

    const landAdjust = {};
    for (const [key] of LAND_ITEMS) landAdjust[key] = { sat: 100, bright: 100 };
    function getLandAdjust(key) {
        if (!landAdjust[key]) landAdjust[key] = { sat: 100, bright: 100 };
        return landAdjust[key];
    }

    function getCurrentBaseLayer() {
        if (typeof currentActiveLayer !== 'undefined') return currentActiveLayer;
        const card = document.getElementById('btn-shadedRelief');
        return card && card.classList.contains('active-basemap') ? 'shadedRelief' : '';
    }

    function isLiveDemVisible() {
        const demChk = document.getElementById('toggle-shaded-dem');
        return getCurrentBaseLayer() === 'shadedRelief' && (!demChk || demChk.checked);
    }

    function getActiveHillshadeStrength() {
        return getCurrentBaseLayer() === 'shadedRelief'
            ? state.hillshadeStrengthDem
            : state.hillshadeStrengthOther;
    }

    function setActiveHillshadeStrength(pct) {
        if (getCurrentBaseLayer() === 'shadedRelief') state.hillshadeStrengthDem = pct;
        else state.hillshadeStrengthOther = pct;
    }

    /*********************************************************************
     * 2B. MAPTILER BASEMAP VARIANT LAYER MANAGEMENT
     *********************************************************************/
    function hideAllMapTilerStyleLayers() {
        if (typeof map === 'undefined' || !map) return;
        for (const [baseKey, cfg] of Object.entries(MAPTILER_STYLES)) {
            for (const opt of cfg.options) {
                if (opt.id === 'default') continue;
                const lyrId = `lyr-mt-${baseKey}-${opt.id}`;
                if (map.getLayer(lyrId)) {
                    map.setLayoutProperty(lyrId, 'visibility', 'none');
                }
            }
        }
    }

    function applyMapTilerBasemapVariant(baseKey) {
        if (typeof map === 'undefined' || !map) return;
        hideAllMapTilerStyleLayers();

        const cfg = MAPTILER_STYLES[baseKey];
        if (!cfg) return;

        const selectedId = state.baseStyleVariant[baseKey] || 'default';
        if (selectedId === 'default') return;

        const opt = cfg.options.find((o) => o.id === selectedId);
        if (!opt || !opt.url) return;

        if (MAPTILER_API_KEY === 'YOUR_MAPTILER_API_KEY') {
            alert('Please replace YOUR_MAPTILER_API_KEY in openbase.js with your MapTiler API key.');
            state.baseStyleVariant[baseKey] = 'default';
            renderBaseStylePanel(baseKey);
            return;
        }

        const srcId = `src-mt-${baseKey}-${opt.id}`;
        const lyrId = `lyr-mt-${baseKey}-${opt.id}`;

        if (!map.getSource(srcId)) {
            map.addSource(srcId, {
                type: 'raster',
                tiles: [opt.url],
                tileSize: 256,
                maxzoom: 20,
                attribution: '&copy; MapTiler &copy; OpenStreetMap contributors'
            });
        }
        if (!map.getLayer(lyrId)) {
            const beforeId = map.getLayer('active-dem-hillshade')
                ? 'active-dem-hillshade'
                : getOverlayAnchorId();
            map.addLayer({
                id: lyrId,
                type: 'raster',
                source: srcId,
                layout: { visibility: 'visible' }
            }, beforeId);
        } else {
            map.setLayoutProperty(lyrId, 'visibility', 'visible');
        }
    }

    function renderBaseStylePanel(baseKey) {
        const panel = document.getElementById('base-style-panel');
        const titleEl = document.getElementById('base-style-title');
        const listEl = document.getElementById('base-style-options');
        if (!panel || !titleEl || !listEl) return;

        const cfg = MAPTILER_STYLES[baseKey];
        if (!cfg) {
            panel.classList.add('hidden');
            return;
        }

        panel.classList.remove('hidden');
        titleEl.textContent = cfg.title;
        listEl.innerHTML = '';

        const activeId = state.baseStyleVariant[baseKey] || 'default';
        for (const opt of cfg.options) {
            const isActive = opt.id === activeId;
            const label = document.createElement('label');
            label.className = `flex items-start gap-2 p-2 rounded-lg border cursor-pointer transition-colors ${
                isActive ? 'border-sky-500 bg-sky-50/90' : 'border-slate-200 bg-white hover:bg-slate-50'
            }`;

            const radio = document.createElement('input');
            radio.type = 'radio';
            radio.name = `base-style-${baseKey}`;
            radio.value = opt.id;
            radio.checked = isActive;
            radio.className = 'mt-0.5 accent-sky-600 cursor-pointer';
            radio.addEventListener('change', () => {
                state.baseStyleVariant[baseKey] = opt.id;
                renderBaseStylePanel(baseKey);
                applyMapTilerBasemapVariant(baseKey);
            });

            const textWrap = document.createElement('div');
            textWrap.className = 'min-w-0';
            textWrap.innerHTML = `
                <div class="text-[11px] font-semibold text-slate-800 leading-tight">${opt.label}</div>
                <div class="text-[10px] text-slate-500 leading-tight mt-0.5">${opt.desc}</div>
            `;

            label.append(radio, textWrap);
            listEl.appendChild(label);
        }
    }

    function sampleRamp(stops, t) {
        if (t <= 0) return stops[0][1];
        if (t >= 1) return stops[stops.length - 1][1];
        for (let i = 1; i < stops.length; i++) {
            if (t <= stops[i][0]) {
                const [t0, c0] = stops[i - 1];
                const [t1, c1] = stops[i];
                const f = (t - t0) / Math.max(1e-6, t1 - t0);
                return [
                    Math.round(c0[0] + (c1[0] - c0[0]) * f),
                    Math.round(c0[1] + (c1[1] - c0[1]) * f),
                    Math.round(c0[2] + (c1[2] - c0[2]) * f)
                ];
            }
        }
        return stops[stops.length - 1][1];
    }

    function applyColorAdjust(rgb, satPct, brightPct) {
        if (satPct === 100 && brightPct === 100) return rgb;
        const s = satPct / 100;
        const br = brightPct / 100;
        let r = rgb[0], g = rgb[1], b = rgb[2];
        if (s !== 1) {
            const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r = luma + (r - luma) * s;
            g = luma + (g - luma) * s;
            b = luma + (b - luma) * s;
        }
        r = Math.round(r * br); g = Math.round(g * br); b = Math.round(b * br);
        return [r < 0 ? 0 : (r > 255 ? 255 : r), g < 0 ? 0 : (g > 255 ? 255 : g), b < 0 ? 0 : (b > 255 ? 255 : b)];
    }

    function buildGradientCSS(stops, satPct = 100, brightPct = 100) {
        const stride = Math.max(1, Math.ceil((stops.length - 1) / 48));
        const parts = [];
        for (let i = 0; i < stops.length; i += stride) {
            const [t, rawRgb] = stops[i];
            const [r, g, b] = applyColorAdjust(rawRgb, satPct, brightPct);
            parts.push(`rgb(${r},${g},${b}) ${(t * 100).toFixed(1)}%`);
        }
        const last = stops[stops.length - 1];
        if ((stops.length - 1) % stride !== 0) {
            const [r, g, b] = applyColorAdjust(last[1], satPct, brightPct);
            parts.push(`rgb(${r},${g},${b}) ${(last[0] * 100).toFixed(1)}%`);
        }
        return `linear-gradient(to right, ${parts.join(', ')})`;
    }

    function syncLandAdjustUI() {
        const la = getLandAdjust(state.landPalette);
        document.getElementById('base-land-sat').value = la.sat;
        document.getElementById('base-land-bright').value = la.bright;
        document.getElementById('base-val-land-sat').textContent = `${la.sat}%`;
        document.getElementById('base-val-land-bright').textContent = `${la.bright}%`;
    }

    function closeAllCmapMenus() {
        panelMount.querySelectorAll('.base-cmap-menu').forEach((m) => m.classList.add('hidden'));
        panelMount.querySelectorAll('.base-cmap-trigger').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    }

    function createCmapDropdown({ triggerId, labelId, barId, menuId, items, palettes, getAdjustFn, getActive, onSelect }) {
        const trigger = document.getElementById(triggerId);
        const labelEl = document.getElementById(labelId);
        const barEl = document.getElementById(barId);
        const menu = document.getElementById(menuId);
        const labelMap = Object.fromEntries(items);

        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            const wasHidden = menu.classList.contains('hidden');
            closeAllCmapMenus();
            if (wasHidden) {
                menu.classList.remove('hidden');
                trigger.setAttribute('aria-expanded', 'true');
                const activeBtn = menu.querySelector('.base-cmap-opt.active');
                if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest' });
            }
        });

        trigger.addEventListener('keydown', (e) => {
            const k = e.key;
            if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(k)) return;
            e.preventDefault();
            const curIdx = items.findIndex(([itemKey]) => itemKey === getActive());
            let nextIdx = curIdx >= 0 ? curIdx : 0;
            if (k === 'ArrowDown' || k === 'ArrowRight') nextIdx = Math.min(items.length - 1, nextIdx + 1);
            else if (k === 'ArrowUp' || k === 'ArrowLeft') nextIdx = Math.max(0, nextIdx - 1);
            else if (k === 'Home') nextIdx = 0;
            else if (k === 'End') nextIdx = items.length - 1;
            if (nextIdx !== curIdx) onSelect(items[nextIdx][0], e.repeat);
        });

        return function render() {
            const activeKey = getActive();
            const curAdj = getAdjustFn(activeKey);
            labelEl.textContent = labelMap[activeKey] || activeKey;
            barEl.style.background = buildGradientCSS(palettes[activeKey], curAdj.sat, curAdj.bright);
            menu.innerHTML = '';
            for (const [key, label] of items) {
                const adj = getAdjustFn(key);
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'base-cmap-opt' + (activeKey === key ? ' active' : '');
                btn.setAttribute('role', 'option');
                btn.setAttribute('aria-selected', String(activeKey === key));
                const lbl = document.createElement('span');
                lbl.className = 'base-cmap-label';
                lbl.textContent = label;
                const bar = document.createElement('span');
                bar.className = 'base-cmap-bar';
                bar.style.background = buildGradientCSS(palettes[key], adj.sat, adj.bright);
                btn.append(lbl, bar);
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    closeAllCmapMenus();
                    trigger.focus();
                    onSelect(key, false);
                });
                menu.appendChild(btn);
            }
        };
    }

    const noAdjust = () => ({ sat: 100, bright: 100 });
    const renderLandDropdown = createCmapDropdown({
        triggerId: 'base-land-cmap-trigger', labelId: 'base-land-cmap-label',
        barId: 'base-land-cmap-bar', menuId: 'base-land-cmap-menu',
        items: LAND_ITEMS, palettes: LAND_PALETTES, getAdjustFn: getLandAdjust,
        getActive: () => state.landPalette,
        onSelect: (key, isRepeat) => {
            state.landPalette = key;
            syncLandAdjustUI();
            if (!isRepeat && state.autoFitScreen) applyLandRange(false);
            else scheduleRedraw(!isRepeat);
        }
    });
    const renderSeaDropdown = createCmapDropdown({
        triggerId: 'base-sea-cmap-trigger', labelId: 'base-sea-cmap-label',
        barId: 'base-sea-cmap-bar', menuId: 'base-sea-cmap-menu',
        items: SEA_ITEMS, palettes: SEA_PALETTES, getAdjustFn: noAdjust,
        getActive: () => state.seaPalette,
        onSelect: (key, isRepeat) => {
            state.seaPalette = key;
            scheduleRedraw(!isRepeat);
        }
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.base-cmap-select')) closeAllCmapMenus();
    });

    function getFloodColorPacked() {
        if (state.seaPalette === 'flatOceanBlack') return packRGBA(0, 0, 0, 255);
        if (state.seaPalette === 'flatOcean') return packRGBA(32, 74, 118, 255);
        return packRGBA(37, 130, 210, 255);
    }

    function rebuildLUT() {
        const landStops = LAND_PALETTES[state.landPalette] || LAND_PALETTES.qgis;
        const seaStops = SEA_PALETTES[state.seaPalette] || SEA_PALETTES.abyssalSlate;
        const la = getLandAdjust(state.landPalette);
        const lMin = state.landStretchMin, lMax = state.landStretchMax;
        const lSpan = Math.max(1, lMax - lMin);
        const useSqrt = (state.landScaleCurve === 'sqrt');
        const floodCol = getFloodColorPacked();

        for (let i = 0; i < lut.length; i++) {
            const h = (LUT_MIN + i) / ELEV_SCALE;
            if (state.floodOn && h <= state.floodLevel) { lut[i] = floodCol; continue; }
            let rgb;
            if (h < 0.1) {
                let t = Math.max(0, Math.min(1, (h - SEA_MIN) / SEA_SPAN));
                rgb = sampleRamp(seaStops, t);
            } else {
                let t = (lMin === lMax) ? (h < lMin ? 0 : 1) : ((h - lMin) / lSpan);
                t = Math.max(0, Math.min(1, t));
                if (useSqrt) t = Math.sqrt(t);
                rgb = applyColorAdjust(sampleRamp(landStops, t), la.sat, la.bright);
            }
            lut[i] = packRGBA(rgb[0], rgb[1], rgb[2], 255);
        }

        document.getElementById('base-land-mode').textContent = LAND_BADGES[state.landPalette] || state.landPalette;
        document.getElementById('base-sea-mode').textContent = SEA_BADGES[state.seaPalette] || state.seaPalette;
        renderLandDropdown();
        renderSeaDropdown();
    }

    async function getEmptyPngCopy() {
        if (!emptyPngBuffer) {
            const c = document.createElement('canvas'); c.width = 1; c.height = 1;
            const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
            emptyPngBuffer = await blob.arrayBuffer();
        }
        return emptyPngBuffer.slice(0);
    }

    function cacheSet(key, entry) {
        if (tileCache.has(key)) tileCache.delete(key);
        tileCache.set(key, entry);
        if (tileCache.size > MAX_CACHE_TILES) tileCache.delete(tileCache.keys().next().value);
    }

    function fetchAndDecodeTile(z, x, y) {
        const srcTag = getDemSourceTag();
        const key = `${srcTag}:${z}/${x}/${y}`;
        if (tileCache.has(key)) return Promise.resolve(tileCache.get(key));
        if (inFlight.has(key)) return inFlight.get(key);

        const realUrl = (state.useMapTiler ? MAPTILER_TERRAIN_URL : AWS_TERRARIUM_URL)
            .replace('{z}', z).replace('{x}', x).replace('{y}', y);

        const p = (async () => {
            try {
                const resp = await fetch(realUrl);
                if (!resp.ok) { cacheSet(key, null); return null; }
                const blob = await resp.blob();
                const bitmap = await createImageBitmap(blob);
                const w = bitmap.width, h = bitmap.height;
                const c = document.createElement('canvas'); c.width = w; c.height = h;
                const ctx = c.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(bitmap, 0, 0);
                if (typeof bitmap.close === 'function') bitmap.close();
                const rgba = ctx.getImageData(0, 0, w, h).data;
                const count = w * h;
                const elev = new Int32Array(count);
                if (srcTag === 'mt') {
                    for (let i = 0; i < count; i++) {
                        const idx = i * 4;
                        elev[i] = rgba[idx + 3] === 0 ? NODATA_SENTINEL : Math.round((-10000 + (((rgba[idx] << 16) + (rgba[idx + 1] << 8) + rgba[idx + 2]) * 0.1)) * ELEV_SCALE);
                    }
                } else {
                    for (let i = 0; i < count; i++) {
                        const idx = i * 4, r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
                        elev[i] = (r === 0 && g === 0 && b === 0) ? NODATA_SENTINEL : Math.round(((((r << 8) + g) - 32768) + (b / 256)) * ELEV_SCALE);
                    }
                }
                const entry = { w, h, data: elev };
                cacheSet(key, entry);
                return entry;
            } catch (err) {
                console.warn('DEM tile load error:', realUrl, err);
                return null;
            } finally { inFlight.delete(key); }
        })();
        inFlight.set(key, p);
        return p;
    }

    async function renderEntryToPngBuffer(entry) {
        const c = document.createElement('canvas'); c.width = entry.w; c.height = entry.h;
        const ctx = c.getContext('2d');
        const imgData = ctx.createImageData(entry.w, entry.h);
        const buf32 = new Uint32Array(imgData.data.buffer);
        const elev = entry.data, maxIdx = lut.length - 1;
        for (let i = 0; i < elev.length; i++) {
            const h = elev[i];
            buf32[i] = h === NODATA_SENTINEL ? 0 : lut[Math.max(0, Math.min(maxIdx, h - LUT_MIN))];
        }
        ctx.putImageData(imgData, 0, 0);
        return await (await new Promise((res) => c.toBlob(res, 'image/png'))).arrayBuffer();
    }

    async function renderEntryToOceanMaskPngBuffer(entry) {
        const elev = entry.data, floodOn = state.floodOn, cutoff = state.floodLevel * ELEV_SCALE;
        let hasMasked = false;
        for (let i = 0; i < elev.length; i++) {
            const h = elev[i];
            if (h !== NODATA_SENTINEL && (floodOn ? h <= cutoff : h < 1)) { hasMasked = true; break; }
        }
        if (!hasMasked) return await getEmptyPngCopy();
        const c = document.createElement('canvas'); c.width = entry.w; c.height = entry.h;
        const ctx = c.getContext('2d');
        const imgData = ctx.createImageData(entry.w, entry.h);
        const buf32 = new Uint32Array(imgData.data.buffer);
        const maxIdx = lut.length - 1;
        for (let i = 0; i < elev.length; i++) {
            const h = elev[i];
            if (h !== NODATA_SENTINEL && (floodOn ? h <= cutoff : h < 1)) {
                buf32[i] = lut[Math.max(0, Math.min(maxIdx, h - LUT_MIN))];
            }
        }
        ctx.putImageData(imgData, 0, 0);
        return await (await new Promise((res) => c.toBlob(res, 'image/png'))).arrayBuffer();
    }

    function registerProtocols() {
        if (protocolsRegistered || typeof maplibregl === 'undefined') return;
        protocolsRegistered = true;
        maplibregl.addProtocol('demlut', async (params) => {
            const m = params.url.match(/^demlut:\/\/v\d+\/(\d+)\/(\d+)\/(\d+)$/);
            const entry = m ? await fetchAndDecodeTile(+m[1], +m[2], +m[3]) : null;
            return { data: entry ? await renderEntryToPngBuffer(entry) : await getEmptyPngCopy() };
        });
        maplibregl.addProtocol('demmask', async (params) => {
            const m = params.url.match(/^demmask:\/\/v\d+\/(\d+)\/(\d+)\/(\d+)$/);
            const entry = m ? await fetchAndDecodeTile(+m[1], +m[2], +m[3]) : null;
            return { data: entry ? await renderEntryToOceanMaskPngBuffer(entry) : await getEmptyPngCopy() };
        });
    }

    function buildDemHillshadePaint(exag, isMulti) {
        return isMulti ? {
            'hillshade-method': 'multidirectional', 'hillshade-exaggeration': exag,
            'hillshade-illumination-direction': [270, 315, 0, 45],
            'hillshade-illumination-altitude': [30, 30, 30, 30],
            'hillshade-highlight-color': ['#ffffff', '#ffffff', '#ffffff', '#ffffff'],
            'hillshade-shadow-color': ['#1e293b', '#1e293b', '#1e293b', '#1e293b']
        } : {
            'hillshade-method': 'standard', 'hillshade-exaggeration': exag,
            'hillshade-shadow-color': '#1e293b', 'hillshade-highlight-color': '#ffffff',
            'hillshade-accent-color': '#334155'
        };
    }

    function getOverlayAnchorId() {
        if (typeof map === 'undefined' || !map) return undefined;
        if (map.getLayer('lyr-ref-transport')) return 'lyr-ref-transport';
        if (map.getLayer('lyr-ref-boundaries')) return 'lyr-ref-boundaries';
        if (map.getLayer('lyr-ovl-hydro')) return 'lyr-ovl-hydro';
        return undefined;
    }

    function ensureDemHillshadeLayer(visible, exag, isMulti) {
        if (typeof map === 'undefined' || !map) return;
        const sourceId = getActiveDemHsSourceId();
        if (!map.getSource(sourceId)) return;
        const desiredKey = `${sourceId}:${isMulti ? 'multi' : 'std'}`;
        const exists = !!map.getLayer('active-dem-hillshade');
        if (!exists || currentDemHsLayerKey !== desiredKey) {
            if (exists) map.removeLayer('active-dem-hillshade');
            const beforeMask = map.getLayer('dem-ocean-mask') ? 'dem-ocean-mask' : getOverlayAnchorId();
            map.addLayer({
                id: 'active-dem-hillshade', type: 'hillshade', source: sourceId,
                layout: { visibility: visible ? 'visible' : 'none' },
                paint: buildDemHillshadePaint(exag, isMulti)
            }, beforeMask);
            currentDemHsLayerKey = desiredKey;
        } else {
            map.setLayoutProperty('active-dem-hillshade', 'visibility', visible ? 'visible' : 'none');
            map.setPaintProperty('active-dem-hillshade', 'hillshade-exaggeration', exag);
        }
    }

    function scheduleRedraw(immediate = false) {
        const apply = () => {
            redrawTimer = null;
            rebuildLUT();
            if (typeof map === 'undefined' || !map) return;
            const src = map.getSource('dem-lut');
            if (!src) return;
            lutVersion++;
            src.setTiles([`demlut://v${lutVersion}/{z}/{x}/{y}`]);
            const maskSrc = map.getSource('dem-ocean-mask');
            if (maskSrc && isLiveDemVisible() && state.hillshadeOn && !state.oceanShade) {
                maskSrc.setTiles([`demmask://v${lutVersion}/{z}/{x}/{y}`]);
                lastMaskVersion = lutVersion;
            }
        };
        if (immediate) { if (redrawTimer) clearTimeout(redrawTimer); apply(); }
        else if (!redrawTimer) redrawTimer = setTimeout(apply, 60);
    }

    /*********************************************************************
     * 3. HEADER CURSOR ELEVATION & OVERLAY HILLSHADE UI
     *********************************************************************/
    function setHeaderElev(elevMeters) {
        const divEl = document.getElementById('track-elev-divider');
        const wrapEl = document.getElementById('track-elev-wrap');
        const valEl = document.getElementById('track-elev');
        if (!divEl || !wrapEl || !valEl) return;
        if (!isLiveDemVisible()) {
            divEl.classList.add('hidden'); wrapEl.classList.add('hidden'); wrapEl.classList.remove('flex');
            divEl.classList.remove('invisible'); wrapEl.classList.remove('invisible');
            return;
        }
        divEl.classList.remove('hidden'); wrapEl.classList.remove('hidden'); wrapEl.classList.add('flex');
        if (elevMeters === undefined || elevMeters === null) {
            divEl.classList.add('invisible'); wrapEl.classList.add('invisible');
        } else {
            const showDec = Math.abs(elevMeters - Math.round(elevMeters)) >= 0.05;
            valEl.textContent = `${showDec ? elevMeters.toFixed(1) : Math.round(elevMeters)} m`;
            divEl.classList.remove('invisible'); wrapEl.classList.remove('invisible');
        }
    }

    function syncHillshadeControlsUI() {
        const chkHs = document.getElementById('toggle-hillshade');
        const slider = document.getElementById('hs-opacity-slider');
        const lbl = document.getElementById('hs-opacity-label');
        const chkMd = document.getElementById('toggle-hs-multidir');
        const chkOcean = document.getElementById('toggle-hs-ocean');
        const oceanWrap = document.getElementById('hs-ocean-wrap');
        const noteEl = document.getElementById('hs-note');

        const isShaded = getCurrentBaseLayer() === 'shadedRelief';
        const activeStrength = getActiveHillshadeStrength();
        const oceanAllowed = isLiveDemVisible();
        const hsSuppressedByEsri = isShaded && !oceanAllowed;

        if (chkHs) chkHs.checked = state.hillshadeOn;
        if (slider) slider.value = activeStrength;
        if (lbl) lbl.textContent = `${activeStrength}%`;
        if (chkMd) chkMd.checked = state.multidirectional;
        if (chkOcean) { chkOcean.checked = oceanAllowed ? state.oceanShade : false; chkOcean.disabled = !oceanAllowed; }
        if (oceanWrap) {
            oceanWrap.classList.toggle('opacity-50', !oceanAllowed);
            oceanWrap.classList.toggle('cursor-not-allowed', !oceanAllowed);
            oceanWrap.classList.toggle('cursor-pointer', oceanAllowed);
        }
        if (noteEl) {
            if (hsSuppressedByEsri) {
                noteEl.textContent = 'Paused while Color Elevation is off (Esri relief already shaded).';
            } else {
                const srcLabel = state.useMapTiler ? 'MapTiler Terrain-RGB (Z0–14)' : 'AWS Terrarium (Z0–15)';
                const mdTag = state.multidirectional ? ' · 4-light dir' : '';
                const scopeTag = isShaded ? 'Shaded Relief' : 'Other basemaps';
                const oceanTag = !oceanAllowed
                    ? 'Ocean mask active on Shaded Relief + Color Elevation only'
                    : (state.oceanShade ? 'Ocean shade on' : (state.floodOn ? `Shade hidden ≤ ${state.floodLevel} m` : 'Ocean shade hidden ≤ 0 m'));
                noteEl.textContent = `${srcLabel} · ${scopeTag}: ${activeStrength}%${mdTag} · ${oceanTag}.`;
            }
        }
    }

    /*********************************************************************
     * 4. TAB INTEGRATION & BASEMAP VISIBILITY SYNC
     *********************************************************************/
    function setActiveTab(tabName) {
        ALL_TABS.forEach((t) => {
            const panel = document.getElementById(`tab-panel-${t}`);
            const btn = document.getElementById(`tab-btn-${t}`);
            if (panel) panel.classList.toggle('hidden', t !== tabName);
            if (btn) {
                btn.classList.toggle('bg-white', t === tabName);
                btn.classList.toggle('text-slate-900', t === tabName);
                btn.classList.toggle('shadow-sm', t === tabName);
            }
        });
    }

    function syncBaseTabAndLayers() {
        const baseLayer = getCurrentBaseLayer();
        const isShaded = baseLayer === 'shadedRelief';
        const hasStyleVariants = !!MAPTILER_STYLES[baseLayer];
        const tabBtn = document.getElementById('tab-btn-base');
        const demChk = document.getElementById('toggle-shaded-dem');
        const colorElevOn = !demChk || demChk.checked;
        const showLiveDem = isShaded && colorElevOn;
        const hsAllowed = !isShaded || colorElevOn;

        // Keep Base tab visible for Shaded Relief, Dark Carto, Imagery, and Topo
        if (tabBtn) tabBtn.classList.toggle('hidden', !(isShaded || hasStyleVariants));

        const disabledBanner = document.getElementById('base-disabled-banner');
        if (disabledBanner) disabledBanner.classList.toggle('hidden', !(isShaded && !colorElevOn));

        const demControls = document.getElementById('base-dem-controls');
        if (demControls) demControls.classList.toggle('hidden', !(isShaded && colorElevOn));

        const srcBadge = document.getElementById('base-dem-src-badge');
        if (srcBadge) srcBadge.textContent = state.useMapTiler ? 'MapTiler' : 'AWS';

        renderBaseStylePanel(baseLayer);
        syncHillshadeControlsUI();
        if (!showLiveDem) setHeaderElev(undefined);

        if (typeof map === 'undefined' || !map) return;

        // Update MapTiler variant layer visibility for Dark Carto / Imagery / Topo
        if (hasStyleVariants) applyMapTilerBasemapVariant(baseLayer);
        else hideAllMapTilerStyleLayers();

        if (isShaded && map.getLayer('lyr-esri-shaded-relief')) {
            map.setLayoutProperty('lyr-esri-shaded-relief', 'visibility', showLiveDem ? 'none' : 'visible');
            if (!showLiveDem) map.setPaintProperty('lyr-esri-shaded-relief', 'raster-opacity', 1.0);
        }

        if (map.getLayer('dem-lut-layer')) {
            map.setLayoutProperty('dem-lut-layer', 'visibility', showLiveDem ? 'visible' : 'none');
            map.setPaintProperty('dem-lut-layer', 'raster-opacity', state.layerOpacity / 100);
        }

        ensureDemHillshadeLayer(state.hillshadeOn && hsAllowed, getActiveHillshadeStrength() / 100, state.multidirectional);

        const showMask = showLiveDem && state.hillshadeOn && !state.oceanShade;
        const maskSrc = map.getSource('dem-ocean-mask');
        if (showMask && maskSrc && lastMaskVersion !== lutVersion) {
            maskSrc.setTiles([`demmask://v${lutVersion}/{z}/{x}/{y}`]);
            lastMaskVersion = lutVersion;
        }
        if (map.getLayer('dem-ocean-mask')) {
            map.setLayoutProperty('dem-ocean-mask', 'visibility', showMask ? 'visible' : 'none');
            map.setPaintProperty('dem-ocean-mask', 'raster-opacity', state.layerOpacity / 100);
        }
    }

    const origSwitchTab = typeof window.switchTab === 'function' ? window.switchTab : null;
    window.switchTab = function (tabName) {
        setActiveTab(tabName);
        if (origSwitchTab && tabName !== 'base' && !ALL_TABS.includes(tabName)) origSwitchTab(tabName);
    };
    if (typeof window.switchLayer === 'function') {
        const origSwitchLayer = window.switchLayer;
        window.switchLayer = function (layerKey) { const res = origSwitchLayer(layerKey); syncBaseTabAndLayers(); return res; };
    }
    if (typeof window.updateShadedReliefSubLayers === 'function') {
        const origUpdateShaded = window.updateShadedReliefSubLayers;
        window.updateShadedReliefSubLayers = function () { const res = origUpdateShaded(); syncBaseTabAndLayers(); return res; };
    }
    if (typeof window.toggleShadedReliefDem === 'function') {
        const origToggleDem = window.toggleShadedReliefDem;
        window.toggleShadedReliefDem = function () { const res = origToggleDem(); syncBaseTabAndLayers(); return res; };
    }
    window.openBaseTab = function (e) {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (typeof window.setLeftPanelCollapsed === 'function') window.setLeftPanelCollapsed(false);
        syncBaseTabAndLayers();
        window.switchTab('base');
    };

    /*********************************************************************
     * 5. LAND FIT STATS & HOVER ELEVATION LOOKUP
     *********************************************************************/
    function lonToTileXf(lon, n) { return ((lon + 180) / 360) * n; }
    function latToTileYf(lat, n) {
        const c = Math.max(-85.05112878, Math.min(85.05112878, lat)), r = (c * Math.PI) / 180;
        return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
    }
    function normLon(lon) { return ((((lon + 180) % 360) + 360) % 360) - 180; }
    function candidateZooms() {
        const maxZ = getDemMaxZoom(), z = (typeof map !== 'undefined' && map) ? map.getZoom() : 2;
        const out = [];
        for (const c of [Math.floor(z) + 1, Math.round(z), Math.floor(z), Math.floor(z) + 2, Math.floor(z) - 1]) {
            if (c >= 0 && c <= maxZ && !out.includes(c)) out.push(c);
        }
        return out;
    }

    function computeLandStats() {
        if (typeof map === 'undefined' || !map) return null;
        const srcTag = getDemSourceTag(), bounds = map.getBounds();
        const rawW = bounds.getWest(), rawE = bounds.getEast();
        const lonRanges = (rawE - rawW >= 360) ? [[-180, 179.999999]] : (normLon(rawE) >= normLon(rawW) ? [[normLon(rawW), normLon(rawE)]] : [[normLon(rawW), 179.999999], [-180, normLon(rawE)]]);
        const histLen = LAND_MAX - LAND_MIN + 1;
        let best = null;
        for (const z of candidateZooms()) {
            const hist = new Uint32Array(histLen), n = 1 << z;
            const yf0 = latToTileYf(bounds.getNorth(), n), yf1 = latToTileYf(bounds.getSouth(), n);
            const ty0 = Math.max(0, Math.min(n - 1, Math.floor(yf0))), ty1 = Math.max(0, Math.min(n - 1, Math.floor(yf1)));
            let count = 0, minV = Infinity, maxV = -Infinity, tilesHit = 0;
            for (const [lo, hi] of lonRanges) {
                const xf0 = lonToTileXf(lo, n), xf1 = lonToTileXf(hi, n);
                const tx0 = Math.max(0, Math.min(n - 1, Math.floor(xf0))), tx1 = Math.max(0, Math.min(n - 1, Math.floor(xf1)));
                for (let ty = ty0; ty <= ty1; ty++) {
                    for (let tx = tx0; tx <= tx1; tx++) {
                        const entry = tileCache.get(`${srcTag}:${z}/${tx}/${ty}`);
                        if (!entry) continue;
                        const { w, h, data } = entry;
                        const px0 = tx === tx0 ? Math.max(0, Math.min(w - 1, Math.floor((xf0 - tx) * w))) : 0;
                        const px1 = tx === tx1 ? Math.max(0, Math.min(w - 1, Math.floor((xf1 - tx) * w))) : w - 1;
                        const py0 = ty === ty0 ? Math.max(0, Math.min(h - 1, Math.floor((yf0 - ty) * h))) : 0;
                        const py1 = ty === ty1 ? Math.max(0, Math.min(h - 1, Math.floor((yf1 - ty) * h))) : h - 1;
                        tilesHit++;
                        for (let py = py0; py <= py1; py++) {
                            const row = py * w;
                            for (let px = px0; px <= px1; px++) {
                                const v = data[row + px];
                                if (v === NODATA_SENTINEL || v < 1) continue;
                                const m = Math.round(v / ELEV_SCALE);
                                if (m < minV) minV = m; if (m > maxV) maxV = m;
                                hist[m > LAND_MAX ? LAND_MAX - LAND_MIN : (m - LAND_MIN)]++;
                                count++;
                            }
                        }
                    }
                }
            }
            if (tilesHit > 0 && count > 0 && (!best || count > best.count)) best = { hist, min: minV, max: maxV, count, zoom: z, tiles: tilesHit };
        }
        if (!best) return null;
        const loTarget = Math.floor(best.count * 0.02), hiTarget = Math.floor(best.count * 0.98);
        let running = 0, p2 = best.min, p98 = best.max, foundP2 = false;
        for (let i = 0; i < histLen; i++) {
            if (best.hist[i] === 0) continue;
            running += best.hist[i];
            if (!foundP2 && running > loTarget) { p2 = LAND_MIN + i; foundP2 = true; }
            if (running >= hiTarget) { p98 = LAND_MIN + i; break; }
        }
        return { min: best.min, max: best.max, p2, p98, count: best.count, zoom: best.zoom, tiles: best.tiles };
    }

    function lookupElevation(lng, lat) {
        const srcTag = getDemSourceTag(), clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
        for (const z of candidateZooms()) {
            const n = 1 << z, xf = lonToTileXf(normLon(lng), n), yf = latToTileYf(clampedLat, n);
            const tx = ((Math.floor(xf) % n) + n) % n, ty = Math.max(0, Math.min(n - 1, Math.floor(yf)));
            const entry = tileCache.get(`${srcTag}:${z}/${tx}/${ty}`);
            if (!entry) continue;
            const px = Math.min(entry.w - 1, Math.max(0, Math.floor((xf - Math.floor(xf)) * entry.w)));
            const py = Math.min(entry.h - 1, Math.max(0, Math.floor((yf - Math.floor(yf)) * entry.h)));
            const h = entry.data[py * entry.w + px];
            return h === NODATA_SENTINEL ? null : h / ELEV_SCALE;
        }
        return undefined;
    }

    /*********************************************************************
     * 6. WIRE BASE TAB & OVERLAY HILLSHADE CONTROLS
     *********************************************************************/
    function syncLabels() {
        document.getElementById('base-val-land-stretch').textContent = `${state.landStretchMin} – ${state.landStretchMax} m`;
        document.getElementById('base-val-flood').textContent = `${state.floodLevel} m`;
    }
    function setLandStretch(minVal, maxVal) {
        const cMin = Math.max(LAND_MIN, Math.min(LAND_MAX, Math.round(minVal)));
        const cMax = Math.max(cMin, Math.min(LAND_MAX, Math.round(maxVal)));
        state.landStretchMin = cMin; state.landStretchMax = cMax;
        document.getElementById('base-land-stretch-min').value = cMin;
        document.getElementById('base-land-stretch-max').value = cMax;
        syncLabels();
    }
    function syncFitButtons() {
        const globalBtn = document.getElementById('base-btn-fit-global');
        if (globalBtn) globalBtn.disabled = !state.isLandFitted;
    }
    function disableAutoFit() {
        if (!state.autoFitScreen) return;
        state.autoFitScreen = false; pendingAutoFit = false;
        document.getElementById('base-chk-autofit').checked = false;
    }
    function resetLandToGlobal(statusText) {
        disableAutoFit(); state.isLandFitted = false; setLandStretch(LAND_MIN, LAND_MAX);
        syncFitButtons(); document.getElementById('base-land-stats').textContent = statusText;
        scheduleRedraw(true);
    }
    function applyLandRange(silentIfSame = false) {
        const stats = computeLandStats(), statsEl = document.getElementById('base-land-stats');
        if (!stats) { statsEl.textContent = 'No land pixels (>= 0 m) cached in the current view yet.'; return; }
        const nextMin = Math.max(LAND_MIN, Math.min(LAND_MAX, stats.p2));
        const nextMax = Math.max(nextMin, Math.min(LAND_MAX, stats.p98));
        statsEl.textContent = `Z${stats.zoom} (${stats.tiles} tiles) | Land: ${stats.min}–${stats.max} m | P2–P98: ${stats.p2}–${stats.p98} m`;
        state.isLandFitted = true; syncFitButtons();
        if (silentIfSame && nextMin === state.landStretchMin && nextMax === state.landStretchMax) return;
        setLandStretch(nextMin, nextMax); scheduleRedraw(true);
    }

    document.getElementById('base-btn-enable-dem').addEventListener('click', () => {
        const demChk = document.getElementById('toggle-shaded-dem');
        if (demChk) { demChk.checked = true; if (typeof window.toggleShadedReliefDem === 'function') window.toggleShadedReliefDem(); else syncBaseTabAndLayers(); }
    });
    document.getElementById('base-chk-maptiler').addEventListener('change', (e) => {
        state.useMapTiler = e.target.checked;
        if (state.useMapTiler && MAPTILER_API_KEY === 'YOUR_MAPTILER_API_KEY') {
            alert('Please replace YOUR_MAPTILER_API_KEY in openbase.js with your MapTiler API key.');
            state.useMapTiler = false; e.target.checked = false; return;
        }
        syncBaseTabAndLayers(); scheduleRedraw(true);
    });

    const landSatEl = document.getElementById('base-land-sat'), landBrtEl = document.getElementById('base-land-bright');
    landSatEl.addEventListener('input', () => { getLandAdjust(state.landPalette).sat = parseInt(landSatEl.value, 10); syncLandAdjustUI(); scheduleRedraw(false); });
    landSatEl.addEventListener('change', () => scheduleRedraw(true));
    landBrtEl.addEventListener('input', () => { getLandAdjust(state.landPalette).bright = parseInt(landBrtEl.value, 10); syncLandAdjustUI(); scheduleRedraw(false); });
    landBrtEl.addEventListener('change', () => scheduleRedraw(true));

    const landMinEl = document.getElementById('base-land-stretch-min'), landMaxEl = document.getElementById('base-land-stretch-max');
    landMinEl.addEventListener('input', () => {
        disableAutoFit(); let v = parseInt(landMinEl.value, 10);
        if (v > state.landStretchMax) { v = state.landStretchMax; landMinEl.value = v; }
        state.landStretchMin = v; state.isLandFitted = (state.landStretchMin !== LAND_MIN || state.landStretchMax !== LAND_MAX);
        syncFitButtons(); syncLabels(); scheduleRedraw(false);
    });
    landMaxEl.addEventListener('input', () => {
        disableAutoFit(); let v = parseInt(landMaxEl.value, 10);
        if (v < state.landStretchMin) { v = state.landStretchMin; landMaxEl.value = v; }
        state.landStretchMax = v; state.isLandFitted = (state.landStretchMin !== LAND_MIN || state.landStretchMax !== LAND_MAX);
        syncFitButtons(); syncLabels(); scheduleRedraw(false);
    });

    document.getElementById('base-chk-lowland').addEventListener('change', (e) => { state.landScaleCurve = e.target.checked ? 'sqrt' : 'linear'; scheduleRedraw(true); });
    document.getElementById('base-btn-fit-land').addEventListener('click', () => applyLandRange(false));
    document.getElementById('base-btn-fit-global').addEventListener('click', () => resetLandToGlobal(`Global land range restored (${LAND_MIN}–${LAND_MAX} m).`));
    document.getElementById('base-chk-autofit').addEventListener('change', (e) => {
        state.autoFitScreen = e.target.checked; pendingAutoFit = false;
        if (state.autoFitScreen) applyLandRange(false);
        else resetLandToGlobal(`Auto-Fit off — land range restored to ${LAND_MIN}–${LAND_MAX} m.`);
    });

    const floodSliderEl = document.getElementById('base-flood-level');
    floodSliderEl.addEventListener('input', () => { state.floodLevel = parseInt(floodSliderEl.value, 10); syncLabels(); syncHillshadeControlsUI(); scheduleRedraw(false); });
    document.getElementById('base-chk-flood').addEventListener('change', (e) => {
        state.floodOn = e.target.checked;
        if (!state.floodOn) { state.floodLevel = 0; floodSliderEl.value = 0; syncLabels(); }
        syncHillshadeControlsUI(); scheduleRedraw(true);
    });

    const opacitySliderEl = document.getElementById('base-opacity');
    opacitySliderEl.addEventListener('input', (e) => {
        const pct = parseInt(e.target.value, 10); state.layerOpacity = pct;
        document.getElementById('base-val-opacity').textContent = `${pct}%`;
        if (typeof map !== 'undefined' && map) {
            if (map.getLayer('dem-lut-layer')) map.setPaintProperty('dem-lut-layer', 'raster-opacity', pct / 100);
            if (map.getLayer('dem-ocean-mask')) map.setPaintProperty('dem-ocean-mask', 'raster-opacity', pct / 100);
        }
    });

    document.getElementById('base-btn-reset').addEventListener('click', () => {
        disableAutoFit(); state.isLandFitted = false; state.landScaleCurve = 'linear';
        document.getElementById('base-chk-lowland').checked = false;
        setLandStretch(LAND_MIN, LAND_MAX); syncFitButtons();
        landAdjust[state.landPalette] = { sat: 100, bright: 100 }; syncLandAdjustUI();
        document.getElementById('base-land-stats').textContent = 'Fits P2–P98 of visible land pixels (>= 0 m); ocean stays independent.';
        state.floodOn = false; state.floodLevel = 0; document.getElementById('base-chk-flood').checked = false; floodSliderEl.value = 0;
        state.layerOpacity = 100; opacitySliderEl.value = 100; document.getElementById('base-val-opacity').textContent = '100%';
        if (typeof map !== 'undefined' && map) {
            if (map.getLayer('dem-lut-layer')) map.setPaintProperty('dem-lut-layer', 'raster-opacity', 1);
            if (map.getLayer('dem-ocean-mask')) map.setPaintProperty('dem-ocean-mask', 'raster-opacity', 1);
        }
        syncLabels(); syncHillshadeControlsUI(); scheduleRedraw(true);
    });

    const hsChkEl = document.getElementById('toggle-hillshade');
    const hsSliderEl = document.getElementById('hs-opacity-slider');
    const hsMdChkEl = document.getElementById('toggle-hs-multidir');
    const hsOceanChkEl = document.getElementById('toggle-hs-ocean');
    if (hsChkEl) hsChkEl.addEventListener('change', (e) => { state.hillshadeOn = e.target.checked; syncBaseTabAndLayers(); });
    if (hsSliderEl) hsSliderEl.addEventListener('input', (e) => { setActiveHillshadeStrength(parseInt(e.target.value, 10)); syncBaseTabAndLayers(); });
    if (hsMdChkEl) hsMdChkEl.addEventListener('change', (e) => { state.multidirectional = e.target.checked; syncBaseTabAndLayers(); });
    if (hsOceanChkEl) hsOceanChkEl.addEventListener('change', (e) => { state.oceanShade = e.target.checked; syncBaseTabAndLayers(); });

    /*********************************************************************
     * 7. INITIALIZE PROTOCOLS, SOURCES, LAYERS & MAP EVENTS
     *********************************************************************/
    registerProtocols();
    rebuildLUT();
    syncLandAdjustUI();
    syncLabels();
    syncFitButtons();
    syncHillshadeControlsUI();
    setHeaderElev(undefined);

    function initBaseLayers() {
        if (layersInitialized || typeof map === 'undefined' || !map) return;
        layersInitialized = true;

        if (!map.getSource('dem-lut')) {
            map.addSource('dem-lut', { type: 'raster', tiles: [`demlut://v${lutVersion}/{z}/{x}/{y}`], tileSize: TILE_SIZE, maxzoom: MAX_NATIVE_ZOOM_AWS });
        }
        if (!map.getSource('dem-hillshade-aws')) {
            map.addSource('dem-hillshade-aws', { type: 'raster-dem', tiles: [AWS_TERRARIUM_URL], tileSize: TILE_SIZE, maxzoom: MAX_NATIVE_ZOOM_AWS, encoding: 'terrarium', attribution: 'Terrain Tiles &copy; Mapzen / AWS Open Data' });
        }
        if (!map.getSource('dem-hillshade-mt')) {
            map.addSource('dem-hillshade-mt', { type: 'raster-dem', tiles: [MAPTILER_TERRAIN_URL], tileSize: TILE_SIZE, maxzoom: MAX_NATIVE_ZOOM_MT, encoding: 'mapbox', attribution: '&copy; MapTiler' });
        }
        if (!map.getSource('dem-ocean-mask')) {
            map.addSource('dem-ocean-mask', { type: 'raster', tiles: [`demmask://v${lutVersion}/{z}/{x}/{y}`], tileSize: TILE_SIZE, maxzoom: MAX_NATIVE_ZOOM_AWS });
        }

        const beforeId = getOverlayAnchorId();
        if (!map.getLayer('dem-lut-layer')) {
            map.addLayer({ id: 'dem-lut-layer', type: 'raster', source: 'dem-lut', layout: { visibility: 'none' }, paint: { 'raster-opacity': state.layerOpacity / 100, 'raster-fade-duration': 0 } }, beforeId);
        }
        if (!map.getLayer('active-dem-hillshade')) {
            const initSource = getActiveDemHsSourceId();
            map.addLayer({ id: 'active-dem-hillshade', type: 'hillshade', source: initSource, layout: { visibility: 'none' }, paint: buildDemHillshadePaint(getActiveHillshadeStrength() / 100, state.multidirectional) }, beforeId);
            currentDemHsLayerKey = `${initSource}:${state.multidirectional ? 'multi' : 'std'}`;
        }
        if (!map.getLayer('dem-ocean-mask')) {
            map.addLayer({ id: 'dem-ocean-mask', type: 'raster', source: 'dem-ocean-mask', layout: { visibility: 'none' }, paint: { 'raster-opacity': state.layerOpacity / 100, 'raster-fade-duration': 0 } }, beforeId);
        }

        syncBaseTabAndLayers();

        map.on('mousemove', (e) => { if (!isLiveDemVisible()) { setHeaderElev(undefined); return; } setHeaderElev(lookupElevation(e.lngLat.lng, e.lngLat.lat)); });
        map.getCanvasContainer().addEventListener('mouseleave', () => setHeaderElev(undefined));
        map.on('moveend', () => { if (state.autoFitScreen && isLiveDemVisible()) pendingAutoFit = true; });
        map.on('idle', () => { if (state.autoFitScreen && pendingAutoFit && isLiveDemVisible()) { pendingAutoFit = false; applyLandRange(true); } });
    }

    if (typeof map !== 'undefined' && map) {
        if (map.loaded()) initBaseLayers();
        else map.once('load', initBaseLayers);
    }
})();
