/*************************************************************************
 * OPENWIKI — Wiki-Place Viewer (PMTiles + Lazy GeoParquet)
 * Mounts inside #wiki-place-panel in the "Wiki-Place" sidebar tab.
 * Renders Wikipedia REST summaries in the sidebar without covering the map.
 *************************************************************************/
(function () {
    const SRC_GEOJSON  = 'src-openwiki-geojson';
    const SRC_PMTILES  = 'src-openwiki-pmtiles';
    const SRC_SELECTED = 'src-openwiki-selected';

    const LYR_GEOJSON  = 'lyr-openwiki-geojson';
    const LYR_PMTILES  = 'lyr-openwiki-pmtiles';
    const LYR_SELECTED = 'lyr-openwiki-selected';

    const HIT_LAYERS = [LYR_GEOJSON, LYR_PMTILES];
    const HIT_PAD = 8; // px tolerance around cursor for easy clicking

    const DEMO_PLACES = [
        ['Grand Canyon', -112.1129, 36.1069],
        ['Niagara Falls', -79.0742, 43.0828],
        ['Mount Rainier', -121.7603, 46.8523],
        ['Yosemite Valley', -119.5936, 37.7456],
        ['Yellowstone National Park', -110.5885, 44.4280],
        ['Glacier National Park (U.S.)', -113.7870, 48.7596],
        ['Great Smoky Mountains National Park', -83.5070, 35.6118],
        ['Raleigh, North Carolina', -78.6382, 35.7796],
        ['Statue of Liberty', -74.0445, 40.6892],
        ['Golden Gate Bridge', -122.4783, 37.8199],
        ['Banff National Park', -115.5708, 51.4968],
        ['Chichen Itza', -88.5678, 20.6843],
        ['Machu Picchu', -72.5450, -13.1631],
        ['Iguazu Falls', -54.4367, -25.6953],
        ['Torres del Paine National Park', -73.4068, -50.9423],
        ['Eiffel Tower', 2.2945, 48.8584],
        ['Colosseum', 12.4922, 41.8902],
        ['Stonehenge', -1.8262, 51.1789],
        ['Matterhorn', 7.6586, 45.9763],
        ['Acropolis of Athens', 23.7257, 37.9715],
        ['Alhambra', -3.5881, 37.1761],
        ['Geirangerfjord', 7.0941, 62.1048],
        ['Great Pyramid of Giza', 31.1342, 29.9792],
        ['Serengeti National Park', 34.8333, -2.3333],
        ['Victoria Falls', 25.8572, -17.9243],
        ['Table Mountain', 18.4098, -33.9628],
        ['Petra', 35.4444, 30.3285],
        ['Taj Mahal', 78.0421, 27.1751],
        ['Mount Everest', 86.9250, 27.9881],
        ['Angkor Wat', 103.8670, 13.4125],
        ['Mount Fuji', 138.7274, 35.3606],
        ['Great Wall of China', 116.5704, 40.4319],
        ['Sydney Opera House', 151.2153, -33.8568],
        ['Uluru', 131.0369, -25.3444],
        ['Milford Sound', 167.9274, -44.6716],
        ['Galápagos Islands', -90.9656, -0.9538]
    ];

    const state = {
        visible: false,
        mode: 'demo',
        pmtilesProtocol: null,
        pmtilesUrl: '',
        pmtilesSourceLayer: '',
        pmtilesLayers: [],
        parquetSource: null,
        hyparquetMod: null,
        compressors: null,
        summaryCache: new Map(),
        activeReqId: 0,
        mapEventsBound: false,
        hovering: false
    };

    /*********************************************************************
     * 1. HIT-TESTING HELPER (SHARED WITH map_app.js)
     *********************************************************************/
    function queryWikiAtPoint(point) {
        if (!state.visible || typeof map === 'undefined' || !map) return [];
        const activeLayers = HIT_LAYERS.filter(
            (id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none'
        );
        if (!activeLayers.length) return [];
        const bbox = [
            [point.x - HIT_PAD, point.y - HIT_PAD],
            [point.x + HIT_PAD, point.y + HIT_PAD]
        ];
        return map.queryRenderedFeatures(bbox, { layers: activeLayers });
    }

    window.isOpenWikiHit = function (point) {
        return queryWikiAtPoint(point).length > 0;
    };

    /*********************************************************************
     * 2. UI BUILDER (MOUNTS INTO #wiki-place-panel)
     *********************************************************************/
    function buildPanelUI() {
        const container = document.getElementById('wiki-place-panel');
        if (!container) return;

        container.innerHTML = `
            <!-- Main Controls Card -->
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/80 space-y-2.5">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                        <i class="fa-solid fa-book-atlas text-amber-600 text-xs"></i>
                        <span class="text-xs font-bold text-slate-800">Wiki-Place Layer</span>
                        <span id="wiki-status-badge" class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-200 text-slate-600">Off</span>
                    </div>
                    <label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer">
                        <span>Show</span>
                        <input type="checkbox" id="toggle-wiki-layer" class="w-4 h-4 accent-amber-600 rounded cursor-pointer" />
                    </label>
                </div>

                <!-- Source Mode Selector -->
                <div class="grid grid-cols-3 gap-1 bg-slate-200/70 p-0.5 rounded-lg text-[11px] font-semibold">
                    <button type="button" id="wiki-mode-demo" class="py-1 rounded-md bg-white text-slate-900 shadow-sm transition-all">Starter</button>
                    <button type="button" id="wiki-mode-pmtiles" class="py-1 rounded-md text-slate-600 hover:text-slate-900 transition-all">PMTiles</button>
                    <button type="button" id="wiki-mode-parquet" class="py-1 rounded-md text-slate-600 hover:text-slate-900 transition-all">GeoParquet</button>
                </div>

                <!-- PMTiles Controls -->
                <div id="wiki-cfg-pmtiles" class="hidden space-y-2 pt-1 border-t border-slate-200">
                    <div class="flex gap-1.5">
                        <input type="text" id="wiki-pmtiles-url"
    value="https://pub-016504dd3a4d419a9c17a8939840935e.r2.dev/v2/wikipedia_geotagged.pmtiles"
    placeholder="https://.../wiki.pmtiles"
    class="flex-1 min-w-0 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-amber-500" />
                        <button type="button" id="wiki-pmtiles-load-url"
                            class="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold rounded-md shrink-0">Load</button>
                    </div>
                    <div class="flex items-center justify-between gap-2">
                        <label class="flex-1 text-center py-1 px-2 rounded-md bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-semibold text-slate-700 cursor-pointer">
                            <i class="fa-solid fa-folder-open text-amber-600 mr-1"></i>Open Local .pmtiles
                            <input type="file" id="wiki-pmtiles-file" accept=".pmtiles" class="hidden" />
                        </label>
                        <select id="wiki-pmtiles-layer-sel" class="hidden max-w-[130px] px-1.5 py-1 text-[11px] bg-white border border-slate-300 rounded-md"></select>
                    </div>
                </div>

                <!-- Lazy GeoParquet Controls -->
                <div id="wiki-cfg-parquet" class="hidden space-y-2 pt-1 border-t border-slate-200">
                    <div class="flex gap-1.5">
                        <input type="text" id="wiki-parquet-url" placeholder="https://.../wiki.parquet"
                            class="flex-1 min-w-0 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-amber-500" />
                        <button type="button" id="wiki-parquet-load-url"
                            class="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold rounded-md shrink-0">Query</button>
                    </div>
                    <label class="block text-center py-1 px-2 rounded-md bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-semibold text-slate-700 cursor-pointer">
                        <i class="fa-solid fa-file-arrow-up text-amber-600 mr-1"></i>Open Local .parquet (Lazy Load)
                        <input type="file" id="wiki-parquet-file" accept=".parquet,.geoparquet" class="hidden" />
                    </label>
                    <div class="flex gap-1.5 items-center">
                        <input type="text" id="wiki-parquet-filter" placeholder="Filter title keyword..."
                            class="flex-1 min-w-0 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-amber-500" />
                        <label class="flex items-center gap-1 text-[10px] text-slate-600 shrink-0 cursor-pointer" title="Limit results to current map viewport">
                            <input type="checkbox" id="wiki-parquet-viewport" checked class="accent-amber-600" />
                            In View
                        </label>
                    </div>
                    <button type="button" id="wiki-parquet-rerun" class="hidden w-full py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold">
                        <i class="fa-solid fa-arrows-rotate mr-1"></i>Re-query Loaded Parquet
                    </button>
                </div>

                <div id="wiki-meta-line" class="text-[10px] text-slate-500">
                    Click any amber marker on the map to read its Wikipedia summary below.
                </div>
            </div>

            <!-- Wikipedia REST Summary Card (Rendered in Sidebar) -->
            <div id="wiki-summary-card" class="p-3.5 rounded-xl border border-slate-200 bg-white shadow-sm space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-amber-600">Wikipedia Summary</span>
                    <button type="button" id="wiki-clear-selection" class="hidden text-[10px] text-slate-400 hover:text-slate-700">Clear</button>
                </div>
                <div id="wiki-summary-body" class="text-xs text-slate-500 leading-relaxed">
                    Turn on <b>Show</b> above and click a marker on the map to view its Wikipedia article summary here.
                </div>
            </div>
        `;

        bindUIEvents();
    }

    function bindUIEvents() {
        document.getElementById('toggle-wiki-layer')?.addEventListener('change', (e) => {
            setWikiVisible(e.target.checked);
        });

['demo', 'pmtiles', 'parquet'].forEach((m) => {
    document.getElementById(`wiki-mode-${m}`)?.addEventListener('click', () => {
        setSourceModeUI(m);
        if (m === 'demo') {
            loadDemoData();
        } else if (m === 'pmtiles') {
            const url = document.getElementById('wiki-pmtiles-url')?.value.trim();
            if (url && state.pmtilesUrl !== `pmtiles://${url}`) {
                loadPMTilesFromUrl(url);
            } else if (state.pmtilesUrl) {
                state.mode = 'pmtiles';
                setWikiVisible(true);
            }
        }
    });
});

        document.getElementById('wiki-pmtiles-load-url')?.addEventListener('click', () => {
            const url = document.getElementById('wiki-pmtiles-url')?.value.trim();
            if (url) loadPMTilesFromUrl(url);
        });

        document.getElementById('wiki-pmtiles-file')?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) loadPMTilesFromFile(file);
        });

        document.getElementById('wiki-pmtiles-layer-sel')?.addEventListener('change', (e) => {
            if (e.target.value && state.pmtilesUrl) {
                mountPMTilesLayer(state.pmtilesUrl, e.target.value);
            }
        });

        document.getElementById('wiki-parquet-load-url')?.addEventListener('click', () => {
            const url = document.getElementById('wiki-parquet-url')?.value.trim();
            if (url) {
                state.parquetSource = { type: 'url', value: url, name: url.split('/').pop() || 'remote.parquet' };
                queryGeoParquet();
            }
        });

        document.getElementById('wiki-parquet-file')?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) {
                state.parquetSource = { type: 'file', value: file, name: file.name };
                queryGeoParquet();
            }
        });

        document.getElementById('wiki-parquet-rerun')?.addEventListener('click', () => {
            if (state.parquetSource) queryGeoParquet();
        });

        document.getElementById('wiki-parquet-filter')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && state.parquetSource) queryGeoParquet();
        });

        document.getElementById('wiki-clear-selection')?.addEventListener('click', clearSelection);
    }

    function setSourceModeUI(mode) {
        ['demo', 'pmtiles', 'parquet'].forEach((m) => {
            const btn = document.getElementById(`wiki-mode-${m}`);
            if (!btn) return;
            const active = m === mode;
            btn.classList.toggle('bg-white', active);
            btn.classList.toggle('text-slate-900', active);
            btn.classList.toggle('shadow-sm', active);
            btn.classList.toggle('text-slate-600', !active);
        });
        document.getElementById('wiki-cfg-pmtiles')?.classList.toggle('hidden', mode !== 'pmtiles');
        document.getElementById('wiki-cfg-parquet')?.classList.toggle('hidden', mode !== 'parquet');
    }

    function setBadge(text, active = true) {
        const badge = document.getElementById('wiki-status-badge');
        if (!badge) return;
        badge.textContent = text;
        badge.className = active
            ? 'text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-800'
            : 'text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-200 text-slate-600';
    }

    function setMetaLine(text) {
        const el = document.getElementById('wiki-meta-line');
        if (el) el.textContent = text;
    }

    /*********************************************************************
     * 3. MAPLIBRE SOURCES, LAYERS & UNIFIED CLICK HANDLER
     *********************************************************************/
    function ensurePMTilesProtocol() {
        if (state.pmtilesProtocol || typeof pmtiles === 'undefined') return;
        state.pmtilesProtocol = new pmtiles.Protocol();
        maplibregl.addProtocol('pmtiles', state.pmtilesProtocol.tile);
    }

    function bindMapEventsOnce() {
        if (state.mapEventsBound || typeof map === 'undefined' || !map) return;
        state.mapEventsBound = true;

        map.on('mousemove', (e) => {
            if (!state.visible || (typeof isOpenDrawActive === 'function' && isOpenDrawActive())) {
                if (state.hovering) {
                    state.hovering = false;
                    map.getCanvas().style.cursor = '';
                }
                return;
            }
            const hit = queryWikiAtPoint(e.point).length > 0;
            if (hit !== state.hovering) {
                state.hovering = hit;
                map.getCanvas().style.cursor = hit ? 'pointer' : '';
            }
        });

        map.on('click', (e) => {
            if (!state.visible) return;
            if (typeof isOpenDrawActive === 'function' && isOpenDrawActive()) return;

            const hits = queryWikiAtPoint(e.point);
            if (!hits.length) return;

            if (e.originalEvent) e.originalEvent._skipMapInspect = true;

            const feat = hits[0];
            const title = extractWikiTitle(feat.properties || {});
            if (!title) {
                console.warn('Wiki-Place: clicked feature has no recognized title property:', feat.properties);
                return;
            }

            const coords = feat.geometry?.type === 'Point'
                ? feat.geometry.coordinates
                : [e.lngLat.lng, e.lngLat.lat];

            selectWikiFeature(title, coords);
        });
    }

    function ensureBaseSourcesAndLayers() {
        bindMapEventsOnce();

        if (!map.getSource(SRC_SELECTED)) {
            map.addSource(SRC_SELECTED, {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: [] }
            });
        }
        if (!map.getSource(SRC_GEOJSON)) {
            map.addSource(SRC_GEOJSON, {
                type: 'geojson',
                data: buildDemoGeoJSON()
            });
        }

        // Halo sits underneath points so it never intercepts clicks
        if (!map.getLayer(LYR_SELECTED)) {
            map.addLayer({
                id: LYR_SELECTED,
                type: 'circle',
                source: SRC_SELECTED,
                layout: { visibility: 'none' },
                paint: {
                    'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 10, 8, 13, 14, 16],
                    'circle-color': 'rgba(14, 165, 233, 0.28)',
                    'circle-stroke-color': '#0ea5e9',
                    'circle-stroke-width': 2.5
                }
            });
        }

        if (!map.getLayer(LYR_GEOJSON)) {
            map.addLayer({
                id: LYR_GEOJSON,
                type: 'circle',
                source: SRC_GEOJSON,
                layout: { visibility: 'none' },
                paint: {
                    'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 5, 8, 7.5, 14, 10],
                    'circle-color': '#f59e0b',
                    'circle-stroke-color': '#ffffff',
                    'circle-stroke-width': 1.5,
                    'circle-opacity': 0.95
                }
            });
        }
    }

    function setWikiVisible(visible) {
        state.visible = !!visible;
        const cb = document.getElementById('toggle-wiki-layer');
        if (cb && cb.checked !== state.visible) cb.checked = state.visible;

        ensureBaseSourcesAndLayers();

        const showGeoJson = state.visible && (state.mode === 'demo' || state.mode === 'parquet');
        const showPMTiles = state.visible && state.mode === 'pmtiles';

        if (map.getLayer(LYR_GEOJSON)) {
            map.setLayoutProperty(LYR_GEOJSON, 'visibility', showGeoJson ? 'visible' : 'none');
        }
        if (map.getLayer(LYR_PMTILES)) {
            map.setLayoutProperty(LYR_PMTILES, 'visibility', showPMTiles ? 'visible' : 'none');
        }
        if (map.getLayer(LYR_SELECTED)) {
            map.setLayoutProperty(LYR_SELECTED, 'visibility', state.visible ? 'visible' : 'none');
        }

        if (!state.visible) {
            setBadge('Off', false);
            if (state.hovering) {
                state.hovering = false;
                map.getCanvas().style.cursor = '';
            }
        } else if (state.mode === 'demo') {
            setBadge('Starter', true);
        } else if (state.mode === 'pmtiles') {
            setBadge('PMTiles', true);
        } else {
            setBadge('GeoParquet', true);
        }
    }

    function buildDemoGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: DEMO_PLACES.map(([title, lon, lat]) => ({
                type: 'Feature',
                properties: { title },
                geometry: { type: 'Point', coordinates: [lon, lat] }
            }))
        };
    }

    function loadDemoData() {
        ensureBaseSourcesAndLayers();
        state.mode = 'demo';
        map.getSource(SRC_GEOJSON).setData(buildDemoGeoJSON());
        setMetaLine(`Showing ${DEMO_PLACES.length} starter Wikipedia landmarks.`);
        setWikiVisible(true);
    }

    /*********************************************************************
     * 4. PMTILES LOADER (REMOTE URL OR LOCAL FILE)
     *********************************************************************/
    async function loadPMTilesArchive(archive, pmtilesUrl, label) {
        ensurePMTilesProtocol();
        ensureBaseSourcesAndLayers();

        setMetaLine(`Inspecting ${label}...`);
        const header = await archive.getHeader();
        const metadata = await archive.getMetadata().catch(() => ({}));
        const vectorLayers = (metadata?.vector_layers || []).map((l) => l.id).filter(Boolean);

        const defaultLayer =
            vectorLayers.find((id) => /wiki|place|point|article/i.test(id)) ||
            vectorLayers[0] ||
            'places';

        state.pmtilesUrl = pmtilesUrl;
        state.pmtilesLayers = vectorLayers;
        state.mode = 'pmtiles';

        const sel = document.getElementById('wiki-pmtiles-layer-sel');
        if (sel) {
            sel.innerHTML = '';
            const opts = vectorLayers.length ? vectorLayers : [defaultLayer];
            opts.forEach((id) => {
                const o = document.createElement('option');
                o.value = id;
                o.textContent = id;
                if (id === defaultLayer) o.selected = true;
                sel.appendChild(o);
            });
            sel.classList.toggle('hidden', opts.length <= 1);
        }

        mountPMTilesLayer(pmtilesUrl, defaultLayer, header);
        setMetaLine(`Loaded PMTiles (${label}) · layer "${defaultLayer}" · z${header.minZoom}–${header.maxZoom}`);
        setWikiVisible(true);

        if (typeof header.minLon === 'number' && typeof header.maxLon === 'number') {
            const spanLon = Math.abs(header.maxLon - header.minLon);
            if (spanLon > 0 && spanLon < 300) {
                map.fitBounds([[header.minLon, header.minLat], [header.maxLon, header.maxLat]], {
                    padding: 40,
                    maxZoom: 10
                });
            }
        }
    }

    function mountPMTilesLayer(pmtilesUrl, sourceLayer, header) {
        if (map.getLayer(LYR_PMTILES)) map.removeLayer(LYR_PMTILES);
        if (map.getSource(SRC_PMTILES)) map.removeSource(SRC_PMTILES);

        const srcDef = { type: 'vector', url: pmtilesUrl };
        if (header) {
            srcDef.minzoom = header.minZoom ?? 0;
            srcDef.maxzoom = header.maxZoom ?? 14;
        }
        map.addSource(SRC_PMTILES, srcDef);

        map.addLayer({
            id: LYR_PMTILES,
            type: 'circle',
            source: SRC_PMTILES,
            'source-layer': sourceLayer,
            layout: { visibility: state.visible ? 'visible' : 'none' },
            paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 4, 7, 6, 13, 9],
                'circle-color': '#f59e0b',
                'circle-stroke-color': '#ffffff',
                'circle-stroke-width': 1.25,
                'circle-opacity': 0.92
            }
        });

        state.pmtilesSourceLayer = sourceLayer;
    }

    async function loadPMTilesFromUrl(url) {
        try {
            ensurePMTilesProtocol();
            const archive = new pmtiles.PMTiles(url);
            state.pmtilesProtocol.add(archive);
            await loadPMTilesArchive(archive, `pmtiles://${url}`, url.split('/').pop() || 'remote.pmtiles');
        } catch (err) {
            setMetaLine(`PMTiles error: ${err.message}`);
            if (typeof showStatus === 'function') showStatus(`Failed to load PMTiles: ${err.message}`, true);
        }
    }

    async function loadPMTilesFromFile(file) {
        try {
            ensurePMTilesProtocol();
            const archive = new pmtiles.PMTiles(new pmtiles.FileSource(file));
            state.pmtilesProtocol.add(archive);
            await loadPMTilesArchive(archive, `pmtiles://${archive.source.getKey()}`, file.name);
        } catch (err) {
            setMetaLine(`Local PMTiles error: ${err.message}`);
            if (typeof showStatus === 'function') showStatus(`Failed to open .pmtiles: ${err.message}`, true);
        }
    }

    /*********************************************************************
     * 5. LAZY GEOPARQUET LOADER (DYNAMIC ESM IMPORT ON DEMAND)
     *********************************************************************/
    async function ensureHyparquet() {
        if (state.hyparquetMod) return state.hyparquetMod;
        setMetaLine('Loading hyparquet engine on demand...');
        const [hp, comp] = await Promise.all([
            import('https://cdn.jsdelivr.net/npm/hyparquet@1.34.2/+esm'),
            import('https://cdn.jsdelivr.net/npm/hyparquet-compressors@1.1.3/+esm').catch(() => null)
        ]);
        state.hyparquetMod = hp;
        state.compressors = comp?.compressors || undefined;
        return hp;
    }

    function parseWKBPoint(bytes) {
        if (!bytes) return null;
        const u8 = bytes instanceof Uint8Array
            ? bytes
            : ArrayBuffer.isView(bytes)
                ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
                : bytes instanceof ArrayBuffer
                    ? new Uint8Array(bytes)
                    : null;
        if (!u8 || u8.byteLength < 21) return null;

        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const le = dv.getUint8(0) === 1;
        const rawType = dv.getUint32(1, le);
        const hasSRID = (rawType & 0x20000000) !== 0;
        const baseType = rawType & 0xFF;
        if (baseType !== 1) return null;

        const offset = hasSRID ? 9 : 5;
        if (u8.byteLength < offset + 16) return null;
        const lon = dv.getFloat64(offset, le);
        const lat = dv.getFloat64(offset + 8, le);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
        return [lon, lat];
    }

    async function queryGeoParquet() {
        if (!state.parquetSource) return;
        try {
            const hp = await ensureHyparquet();
            ensureBaseSourcesAndLayers();

            setMetaLine(`Reading schema from ${state.parquetSource.name}...`);
            const asyncBuffer = state.parquetSource.type === 'url'
                ? await hp.asyncBufferFromUrl({ url: state.parquetSource.value })
                : {
                    byteLength: state.parquetSource.value.size,
                    slice: (start, end) => state.parquetSource.value.slice(start, end).arrayBuffer()
                };

            const meta = await hp.parquetMetadataAsync(asyncBuffer);
            const allCols = (meta.schema || []).map((s) => s.name).filter(Boolean);
            const findCol = (candidates) =>
                allCols.find((c) => candidates.includes(c.toLowerCase()));

            const titleCol = findCol(['title', 'page_title', 'enwiki', 'name', 'label', 'wiki_title']);
            const geomCol  = findCol(['geometry', 'geom', 'wkb_geometry']);
            const latCol   = findCol(['lat', 'latitude', 'gt_lat', 'y']);
            const lonCol   = findCol(['lon', 'lng', 'longitude', 'gt_lon', 'x']);

            const neededCols = [titleCol, geomCol, latCol, lonCol].filter(Boolean);
            if (!titleCol || (!geomCol && (!latCol || !lonCol))) {
                throw new Error('Could not detect title and geometry/lat-lon columns in Parquet.');
            }

            const filterText = (document.getElementById('wiki-parquet-filter')?.value || '').trim().toLowerCase();
            const useViewport = !!document.getElementById('wiki-parquet-viewport')?.checked;
            const bounds = useViewport ? map.getBounds() : null;

            const MAX_POINTS = 5000;
            const CHUNK_SIZE = 25000;
            const totalRows = Number(meta.num_rows || 0);
            const features = [];

            for (let rowStart = 0; rowStart < totalRows && features.length < MAX_POINTS; rowStart += CHUNK_SIZE) {
                const rowEnd = Math.min(totalRows, rowStart + CHUNK_SIZE);
                setMetaLine(`Scanning ${state.parquetSource.name}: ${rowEnd.toLocaleString()} / ${totalRows.toLocaleString()} rows (${features.length} matches)...`);

                const rows = await hp.parquetReadObjects({
                    file: asyncBuffer,
                    columns: neededCols,
                    rowStart,
                    rowEnd,
                    compressors: state.compressors
                });

                for (const row of rows) {
                    const title = String(row[titleCol] ?? '').trim();
                    if (!title) continue;
                    if (filterText && !title.toLowerCase().includes(filterText)) continue;

                    let coords = null;
                    if (geomCol && row[geomCol]) {
                        coords = parseWKBPoint(row[geomCol]);
                    } else if (latCol && lonCol) {
                        const lat = Number(row[latCol]);
                        const lon = Number(row[lonCol]);
                        if (Number.isFinite(lat) && Number.isFinite(lon)) coords = [lon, lat];
                    }
                    if (!coords) continue;

                    const [lon, lat] = coords;
                    if (bounds && (lon < bounds.getWest() || lon > bounds.getEast() || lat < bounds.getSouth() || lat > bounds.getNorth())) {
                        continue;
                    }

                    features.push({
                        type: 'Feature',
                        properties: { title },
                        geometry: { type: 'Point', coordinates: [lon, lat] }
                    });
                    if (features.length >= MAX_POINTS) break;
                }
            }

            state.mode = 'parquet';
            map.getSource(SRC_GEOJSON).setData({ type: 'FeatureCollection', features });
            document.getElementById('wiki-parquet-rerun')?.classList.remove('hidden');
            setMetaLine(`Loaded ${features.length.toLocaleString()} place(s) from ${state.parquetSource.name}.`);
            setWikiVisible(true);
        } catch (err) {
            setMetaLine(`GeoParquet error: ${err.message}`);
            if (typeof showStatus === 'function') showStatus(`GeoParquet failed: ${err.message}`, true);
        }
    }

    /*********************************************************************
     * 6. SIDEBAR WIKIPEDIA REST SUMMARY RENDERER
     *********************************************************************/
    function extractWikiTitle(props) {
        const direct = props.title || props.page_title || props.enwiki || props.wiki_title || props.name || props.label;
        if (direct) return String(direct).replace(/_/g, ' ').trim();
        const url = props.url || props.wikipedia || '';
        const match = String(url).match(/\/wiki\/([^?#]+)/i);
        return match ? decodeURIComponent(match[1]).replace(/_/g, ' ') : '';
    }

    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function clearSelection() {
        if (map.getSource(SRC_SELECTED)) {
            map.getSource(SRC_SELECTED).setData({ type: 'FeatureCollection', features: [] });
        }
        document.getElementById('wiki-clear-selection')?.classList.add('hidden');
        const body = document.getElementById('wiki-summary-body');
        if (body) {
            body.innerHTML = 'Click a marker on the map to view its Wikipedia article summary here.';
        }
    }

    async function selectWikiFeature(title, coords) {
        if (!title) return;

        if (typeof setLeftPanelCollapsed === 'function') setLeftPanelCollapsed(false);
        if (typeof switchTab === 'function') switchTab('wiki');

        if (coords && map.getSource(SRC_SELECTED)) {
            map.getSource(SRC_SELECTED).setData({
                type: 'FeatureCollection',
                features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: coords }, properties: { title } }]
            });
        }

        const card = document.getElementById('wiki-summary-card');
        const body = document.getElementById('wiki-summary-body');
        const clearBtn = document.getElementById('wiki-clear-selection');
        if (clearBtn) clearBtn.classList.remove('hidden');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (!body) return;

        const reqId = ++state.activeReqId;
        const slug = title.replace(/ /g, '_');
        const fallbackUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(slug)}`;

        if (state.summaryCache.has(slug)) {
            renderSummaryCard(body, state.summaryCache.get(slug), fallbackUrl);
            return;
        }

        body.innerHTML = `
            <div class="font-bold text-slate-900 text-sm">${escapeHtml(title)}</div>
            <div class="text-[11px] text-slate-400 mt-1">
                <i class="fa-solid fa-spinner fa-spin mr-1"></i>Loading Wikipedia summary...
            </div>
        `;

        try {
            const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(slug)}`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (reqId !== state.activeReqId) return;
            state.summaryCache.set(slug, data);
            renderSummaryCard(body, data, fallbackUrl);
        } catch {
            if (reqId !== state.activeReqId) return;
            body.innerHTML = `
                <div class="font-bold text-slate-900 text-sm">${escapeHtml(title)}</div>
                <p class="text-xs text-slate-500 mt-1">Could not fetch summary right now.</p>
                <a href="${fallbackUrl}" target="_blank" rel="noopener noreferrer"
                    class="inline-flex items-center gap-1 mt-2 text-xs font-semibold text-sky-600 hover:underline">
                    Open on Wikipedia <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
                </a>
            `;
        }
    }

    function renderSummaryCard(container, data, fallbackUrl) {
        const displayTitle = data.title || 'Wikipedia Article';
        const extract = data.extract || 'No summary text available for this article.';
        const pageUrl = data.content_urls?.desktop?.page || fallbackUrl;
        const thumbUrl = data.thumbnail?.source || '';
        const fullImgUrl = data.originalimage?.source || thumbUrl;

        const isPortrait =
            data.thumbnail?.height && data.thumbnail?.width &&
            data.thumbnail.height > data.thumbnail.width * 1.15;

        const imgClass = isPortrait
            ? 'mx-auto max-h-56 w-auto max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]'
            : 'w-full max-h-44 object-cover transition-transform duration-200 group-hover:scale-[1.02]';

        const thumbHtml = thumbUrl ? `
            <a href="${escapeHtml(fullImgUrl)}" target="_blank" rel="noopener noreferrer"
                title="Click to open full-size image"
                class="wiki-thumb-wrap group relative block overflow-hidden rounded-lg border border-slate-200 ${isPortrait ? 'bg-slate-900/95 p-1' : 'bg-slate-100'}">
                <img src="${escapeHtml(thumbUrl)}" alt="${escapeHtml(displayTitle)}" loading="lazy"
                    onerror="this.closest('.wiki-thumb-wrap')?.remove()"
                    class="${imgClass}" />
                <span class="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-medium opacity-0 group-hover:opacity-100 transition-opacity">
                    <i class="fa-solid fa-up-right-from-square mr-1"></i>Full size
                </span>
            </a>
        ` : '';


        container.innerHTML = `
            <div class="space-y-2">
                ${thumbHtml}
                <a href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener noreferrer"
                    class="block font-bold text-sm text-slate-900 hover:text-sky-600 transition-colors leading-snug">
                    ${escapeHtml(displayTitle)}
                </a>
                <p class="text-xs text-slate-600 leading-relaxed select-text">${escapeHtml(extract)}</p>
                <div class="pt-1">
                    <a href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener noreferrer"
                        class="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 hover:text-sky-700 hover:underline">
                        Read full article on Wikipedia
                        <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
                    </a>
                </div>
            </div>
        `;
    }



    /*********************************************************************
     * 7. INITIALIZATION
     *********************************************************************/
    function init() {
        buildPanelUI();
        if (typeof map !== 'undefined' && map) {
            if (map.loaded()) {
                ensureBaseSourcesAndLayers();
            } else {
                map.once('load', ensureBaseSourcesAndLayers);
            }
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
