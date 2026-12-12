/*************************************************************************
 * bettermaps.js
 * Categorized, searchable "Better Maps" directory modal for Global GIS Flow Map
 * - Groups multi-map sites (Zoom Earth, NOAA, Radio Garden) with compact sub-links
 * - 12 categories arranged in 2 even rows of 6 (no horizontal scrollbar)
 * - Integer 5-star ratings, full-card clickable panels, Top Rated sort & US filter
 *************************************************************************/
(function () {
    'use strict';

    const CATEGORIES = [
        { id: 'all',        label: 'All',             icon: 'fa-globe' },
        { id: 'base',       label: 'Base Maps',       icon: 'fa-map' },
        { id: 'trails',     label: 'Trails',          icon: 'fa-person-hiking' },
        { id: 'weather',    label: 'Weather',         icon: 'fa-cloud-sun-rain' },
        { id: 'aviation',   label: 'Aviation & Sea',  icon: 'fa-plane' },
        { id: 'terrain',    label: 'Terrain & Water', icon: 'fa-mountain-sun' },
        { id: 'hazards',    label: 'Hazards & Fires', icon: 'fa-fire' },
        { id: 'space',      label: 'Space',           icon: 'fa-rocket' },
        { id: 'infra',      label: 'Infrastructure',  icon: 'fa-tower-cell' },
        { id: 'data',       label: 'Data & Census',   icon: 'fa-chart-area' },
        { id: 'realestate', label: 'Real Estate',     icon: 'fa-house' },
        { id: 'fun',        label: 'Audio & Puzzles', icon: 'fa-puzzle-piece' }
    ];

    const MAP_SITES = [
        // --- BASE MAPS & ROUTING ---
        {
            name: 'Google Maps',
            url: 'https://www.google.com/maps',
            category: 'base',
            rating: 5,
            desc: 'Global street maps, Street View, live traffic, transit directions, and local business data.'
        },
        {
            name: 'OpenStreetMap',
            url: 'https://www.openstreetmap.org/',
            category: 'base',
            rating: 5,
            desc: 'Open, community-built world map with detailed trails, buildings, and editable GIS vector data.'
        },
        {
            name: 'Bing Maps',
            url: 'https://www.bing.com/maps',
            category: 'base',
            rating: 5,
            desc: 'Road and aerial maps featuring 45-degree Bird\'s Eye oblique imagery in major cities.'
        },
        {
            name: 'HERE WeGo',
            url: 'https://wego.here.com/',
            category: 'base',
            rating: 3,
            desc: 'Clean global navigation map with turn-by-turn routing, traffic, and public transit layers.'
        },
        {
            name: 'MapQuest',
            url: 'https://www.mapquest.com/',
            category: 'base',
            rating: 2,
            desc: 'Classic multi-stop route planner with fuel-cost estimates and points of interest.'
        },

        // --- TRAILS & CYCLING ---
        {
            name: 'AllTrails',
            url: 'https://www.alltrails.com/',
            category: 'trails',
            rating: 4,
            desc: 'Hiking, biking, and trail maps with elevation profiles, difficulty ratings, and user photos.'
        },
        {
            name: 'Smappen',
            url: 'https://www.smappen.com/app/',
            category: 'trails',
            rating: 4,
            desc: 'Isochrone travel-time map showing everywhere reachable within a set drive, bike, or walk time.'
        },
        {
            name: 'MapMyRide',
            url: 'https://www.mapmyride.com/routes',
            category: 'trails',
            rating: 3,
            desc: 'Cycling route finder and planner featuring community-mapped rides and climb profiles.'
        },

        // --- WEATHER & CLIMATE ---
        {
            name: 'Zoom Earth',
            url: 'https://zoom.earth/',
            category: 'weather',
            rating: 4,
            desc: 'Interactive live weather satellite, storm tracker, and forecast layers with date-selectable imagery.',
            sublinks: [
                { label: 'Radar',                      url: 'https://zoom.earth/maps/radar/' },
                { label: 'Wind',                       url: 'https://zoom.earth/maps/wind/' },
                { label: 'Temperature',                url: 'https://zoom.earth/maps/temperature/' },
                { label: 'Humidity',                   url: 'https://zoom.earth/maps/humidity/' },
                { label: 'Pressure',                   url: 'https://zoom.earth/maps/pressure/' },
                { label: 'Precipitation',              url: 'https://zoom.earth/maps/precipitation/' },
                { label: 'Satellite Clouds',           url: 'https://zoom.earth/maps/satellite/' }
            ]
        },
        {
            name: 'Windy',
            url: 'https://www.windy.com/',
            category: 'weather',
            rating: 5,
            desc: 'Animated wind, rain, wave, and multi-model forecast maps (ECMWF, GFS, NAM) with altitude sliders.'
        },
        {
            name: 'earth.nullschool',
            url: 'https://earth.nullschool.net/',
            category: 'weather',
            rating: 5,
            desc: 'Animated 3D globe visualizing global wind streams, ocean currents, sea temperature, and particulates.'
        },
        {
            name: 'Ventusky',
            url: 'https://www.ventusky.com/',
            category: 'weather',
            rating: 4,
            desc: 'Smooth animated weather model maps for wind, precipitation, fronts, snow cover, and air quality.'
        },
        {
            name: 'LightningMaps.org',
            url: 'https://www.lightningmaps.org/',
            category: 'weather',
            rating: 4,
            desc: 'Real-time global lightning strike detections with expanding thunder-wave rings.'
        },
        {
            name: 'NOAA Storm Prediction Center',
            url: 'https://www.spc.noaa.gov/',
            category: 'weather',
            rating: 4,
            usOnly: true,
            desc: 'Official U.S. severe thunderstorm, tornado, hail, and fire-weather outlooks and watches.'
        },
        {
            name: 'AccuWeather National Radar',
            url: 'https://www.accuweather.com/en/us/national/weather-radar',
            category: 'weather',
            rating: 2,
            usOnly: true,
            desc: 'U.S. national Doppler radar with animated precipitation, storm tracks, and winter mix overlays.'
        },

        // --- AVIATION & MARITIME ---
        {
            name: 'Flightradar24',
            url: 'https://www.flightradar24.com/',
            category: 'aviation',
            rating: 5,
            desc: 'Live global aircraft tracker with flight paths, aircraft specs, airport boards, and playback.'
        },
        {
            name: 'ADS-B Exchange',
            url: 'https://globe.adsbexchange.com/',
            category: 'aviation',
            rating: 4,
            desc: 'Unfiltered live ADS-B flight radar including military, general aviation, and private aircraft.'
        },
        {
            name: 'GodsView AI',
            url: 'https://godsviewai.com/',
            category: 'aviation',
            rating: 3,
            desc: 'Live global tracking map combining real-time flights, ships, satellites, earthquakes, wildfires, weather, and public webcams (free tier is ad-supported).'
        },
        {
            name: 'CrashAtlas',
            url: 'https://crashatlas.com/',
            category: 'aviation',
            rating: 2,
            desc: 'Interactive map and searchable database of 18,500+ historical aviation accidents worldwide since 1908.'
        },
        {
            name: 'Sky Incident Map',
            url: 'https://www.skyincidentmap.com/',
            category: 'aviation',
            rating: 3,
            desc: 'Global plane crash map covering 10,000+ aviation incidents since 1919 with investigation summaries.'
        },
        {
            name: 'MarineTraffic',
            url: 'https://www.marinetraffic.com/',
            category: 'aviation',
            rating: 4,
            desc: 'Real-time AIS global ship tracker showing cargo vessels, tankers, ferries, ports, and vessel tracks.'
        },

        // --- TERRAIN, WATER & 3D ---
        {
            name: 'Global Watersheds (mghydro)',
            url: 'https://mghydro.com/watersheds/',
            category: 'terrain',
            rating: 4,
            desc: 'Click anywhere on Earth to delineate upstream watersheds, trace downstream river flow, and export GIS files.'
        },
        {
            name: 'USGS National Map Viewer',
            url: 'https://apps.nationalmap.gov/viewer/',
            category: 'terrain',
            rating: 4,
            usOnly: true,
            desc: 'Official USGS topographic, 3DEP LiDAR elevation, hydrography, and high-res basemap explorer.'
        },
        {
            name: 'ShadeMap',
            url: 'https://shademap.app/',
            category: 'terrain',
            rating: 4,
            desc: 'Global sunlight and terrain/building shadow simulator for any date, time, and season.'
        },
        {
            name: 'Cityweft 3D Showcase',
            url: 'https://cityweft.com/#showcase',
            category: 'terrain',
            rating: 3,
            desc: '3D city models combining terrain, surveyed building footprints, vegetation, and public GIS layers.'
        },

        // --- HAZARDS, FIRES & FLOODING ---
        {
            name: 'NASA FIRMS Fire Map',
            url: 'https://firms.modaps.eosdis.nasa.gov/usfs/map',
            category: 'hazards',
            rating: 4,
            usOnly: true,
            desc: 'Near real-time MODIS and VIIRS satellite active fire and thermal anomaly detections with USFS layers.'
        },
        {
            name: 'AirNow Fire & Smoke Map',
            url: 'https://fire.airnow.gov/',
            category: 'hazards',
            rating: 4,
            usOnly: true,
            desc: 'U.S. wildfire locations, smoke plumes, and real-time EPA/AirNow particulate air-quality sensors.'
        },
        {
            name: 'NOAA Office for Coastal Management',
            url: 'https://coast.noaa.gov/',
            category: 'hazards',
            rating: 4,
            usOnly: true,
            desc: 'U.S. coastal flooding, sea-level rise scenarios, and coastal hazard mapping tools.',
            sublinks: [
                { label: 'Coastal Portal',        url: 'https://coast.noaa.gov/' },
                { label: 'Sea Level Rise Viewer', url: 'https://coast.noaa.gov/slr/' }
            ]
        },
        {
            name: 'USGS Latest Earthquakes',
            url: 'https://earthquake.usgs.gov/earthquakes/map/',
            category: 'hazards',
            rating: 5,
            desc: 'Real-time global earthquake map with magnitude filters, tectonic plate boundaries, and ShakeMaps.'
        },

        // --- SPACE & EARTH OBSERVATION ---
        {
            name: 'CSIS Spaceports of the World',
            url: 'https://aerospace.csis.org/data/spaceports-of-the-world/',
            category: 'space',
            rating: 3,
            desc: 'Interactive map and dataset of orbital launch sites and spaceports around the globe.'
        },
        {
            name: 'NASA Worldview',
            url: 'https://worldview.earthdata.nasa.gov/',
            category: 'space',
            rating: 5,
            desc: 'Browse full-resolution daily global NASA satellite imagery, aerosols, ice cover, and historical archives.'
        },

        // --- INFRASTRUCTURE & TELECOM ---
        {
            name: 'CellMapper',
            url: 'https://www.cellmapper.net/',
            category: 'infra',
            rating: 4,
            desc: 'Crowdsourced cellular tower locations, frequency bands, and 4G/5G signal coverage maps.'
        },
        {
            name: 'Ubiquiti ISP Design Center',
            url: 'https://ispdesign.ui.com/',
            category: 'infra',
            rating: 4,
            usOnly: true,
            desc: 'Wireless line-of-sight RF link planner with high-resolution U.S. LiDAR terrain and canopy overlays.'
        },
        {
            name: 'OpenRailwayMap',
            url: 'https://www.openrailwaymap.org/',
            category: 'infra',
            rating: 4,
            desc: 'Detailed worldwide railway map showing tracks, gauges, electrification, max speeds, and signals.'
        },
        {
            name: 'Submarine Cable Map',
            url: 'https://www.submarinecablemap.com/',
            category: 'infra',
            rating: 4,
            desc: 'TeleGeography\'s interactive map of undersea fiber-optic cables and landing stations powering the internet.'
        },
        {
            name: 'Open Infrastructure Map',
            url: 'https://openinframap.org/',
            category: 'infra',
            rating: 4,
            desc: 'Global high-voltage power grids, power plants, pipelines, and telecom infrastructure from OSM.'
        },

        // --- DATA, DEMOGRAPHICS & BOUNDARIES ---
        {
            name: 'Our World in Data',
            url: 'https://ourworldindata.org/',
            category: 'data',
            rating: 5,
            desc: 'Research-backed interactive world choropleth maps and charts covering climate, health, energy, and demographics.'
        },
        {
            name: 'US Census Demographic Map Viewer',
            url: 'https://maps.geo.census.gov/ddmv/map.html',
            category: 'data',
            rating: 3,
            usOnly: true,
            desc: 'Official U.S. Census Bureau interactive map for population, housing, and demographic distributions.'
        },
        {
            name: 'County Electoral Map (Land vs. Population)',
            url: 'https://engaging-data.com/county-electoral-map-land-vs-population/',
            category: 'data',
            rating: 4,
            usOnly: true,
            desc: 'Interactive cartogram morphing U.S. county election results between geographic land area and population.'
        },
        {
            name: 'United States ZIP Codes',
            url: 'https://www.unitedstateszipcodes.org/',
            category: 'data',
            rating: 3,
            usOnly: true,
            desc: 'Searchable U.S. ZIP code boundary maps with population, income, and post-office lookups.'
        },

        // --- REAL ESTATE (US) ---
        {
            name: 'Zillow',
            url: 'https://www.zillow.com/',
            category: 'realestate',
            rating: 4,
            usOnly: true,
            desc: 'U.S. real estate map with homes for sale/rent, parcel history, and Zestimate home values.'
        },
        {
            name: 'Redfin',
            url: 'https://www.redfin.com/',
            category: 'realestate',
            rating: 4,
            usOnly: true,
            desc: 'MLS-synced U.S. property map with school boundaries, climate risk overlays, and recent sales.'
        },
        {
            name: 'Realtor.com',
            url: 'https://www.realtor.com/',
            category: 'realestate',
            rating: 3,
            usOnly: true,
            desc: 'U.S. home listings map featuring neighborhood noise, flood, wildfire, and commute layers.'
        },

        // --- AUDIO & MAP PUZZLES ---
        {
            name: 'Radio Garden',
            url: 'https://radio.garden/',
            category: 'fun',
            rating: 5,
            desc: 'Spin a 3D globe to tune into live local radio stations streaming from cities worldwide.',
            sublinks: [
                { label: 'Open Globe',          url: 'https://radio.garden/' },
                { label: 'Psychedelic Jukebox', url: 'https://radio.garden/listen/psychedelic-jukebox/WZ83EmYA' }
            ]
        },
        {
            name: 'GeoSlice',
            url: 'https://geoslice.net/',
            category: 'fun',
            rating: 3,
            desc: 'Daily geography map puzzle where you slice real regions into equal halves, thirds, or quarters by population.'
        }
    ];

    const state = {
        mounted: false,
        open: false,
        category: 'all',
        usOnly: false,
        sortBy: 'default', // 'default' | 'rating' | 'name'
        query: ''
    };

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function getCategoryMeta(id) {
        return CATEGORIES.find((c) => c.id === id) || CATEGORIES[0];
    }

    function renderStarsHtml(rating) {
        const stars = Math.max(0, Math.min(5, Math.round(rating || 0)));
        if (!stars) return '';
        let icons = '';
        for (let i = 1; i <= 5; i++) {
            icons += `<i class="fa-solid fa-star text-[9px] ${i <= stars ? 'text-amber-400' : 'text-slate-200'}"></i>`;
        }
        return `<span title="${stars} / 5 stars" aria-label="${stars} out of 5 stars" class="inline-flex items-center gap-[1px] px-1.5 py-0.5 rounded bg-amber-50/80 border border-amber-200/80 shrink-0">${icons}</span>`;
    }

    function getFilteredSites() {
        const q = state.query.trim().toLowerCase();
        const filtered = MAP_SITES.filter((site) => {
            if (state.category !== 'all' && site.category !== state.category) return false;
            if (state.usOnly && !site.usOnly) return false;
            if (!q) return true;

            const inName = site.name.toLowerCase().includes(q);
            const inDesc = site.desc.toLowerCase().includes(q);
            const inCat  = getCategoryMeta(site.category).label.toLowerCase().includes(q);
            const inSub  = Array.isArray(site.sublinks) && site.sublinks.some((s) => s.label.toLowerCase().includes(q));
            return inName || inDesc || inCat || inSub;
        });

        if (state.sortBy === 'rating') {
            return filtered.slice().sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name));
        }
        if (state.sortBy === 'name') {
            return filtered.slice().sort((a, b) => a.name.localeCompare(b.name));
        }
        return filtered;
    }

    function renderCategoryBar() {
        const bar = document.getElementById('bm-cat-bar');
        if (!bar) return;

        bar.innerHTML = CATEGORIES.map((cat) => {
            const count = cat.id === 'all'
                ? MAP_SITES.length
                : MAP_SITES.filter((s) => s.category === cat.id).length;
            const active = state.category === cat.id;
            const cls = active
                ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100';
            return `
                <button type="button" data-bm-cat="${cat.id}"
                    class="w-full px-2 py-1 rounded-lg border text-[11px] font-semibold flex items-center justify-between gap-1 whitespace-nowrap transition-colors cursor-pointer ${cls}">
                    <span class="flex items-center gap-1.5 min-w-0">
                        <i class="fa-solid ${cat.icon} text-[10px] shrink-0"></i>
                        <span class="truncate">${cat.label}</span>
                    </span>
                    <span class="text-[10px] opacity-75 font-mono-code shrink-0">${count}</span>
                </button>
            `;
        }).join('');

        bar.querySelectorAll('[data-bm-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.category = btn.dataset.bmCat;
                renderCategoryBar();
                renderSiteGrid();
            });
        });
    }

    function renderSiteGrid() {
        const grid = document.getElementById('bm-site-grid');
        const countEl = document.getElementById('bm-result-count');
        if (!grid) return;

        const items = getFilteredSites();
        if (countEl) {
            countEl.textContent = `${items.length} of ${MAP_SITES.length} sites`;
        }

        if (!items.length) {
            grid.innerHTML = `
                <div class="col-span-full py-10 text-center text-slate-400 text-sm">
                    <i class="fa-solid fa-map-location-dot text-2xl mb-2 block opacity-50"></i>
                    No map sites match your filter.
                </div>
            `;
            return;
        }

        grid.innerHTML = items.map((site) => {
            const cat = getCategoryMeta(site.category);
            let host = '';
            try { host = new URL(site.url).hostname.replace(/^www\./, ''); } catch {}

            const ratingBadge = renderStarsHtml(site.rating);
            const usBadge = site.usOnly
                ? '<span class="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[9px] font-bold uppercase tracking-wide shrink-0">US</span>'
                : '';

            const sublinksHtml = Array.isArray(site.sublinks) && site.sublinks.length
                ? `
                    <div class="flex flex-wrap gap-1.5 pt-2 mt-2 border-t border-slate-100">
                        ${site.sublinks.map((sub) => `
                            <a href="${escapeHtml(sub.url)}" target="_blank" rel="noopener noreferrer"
                                class="relative z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 hover:bg-sky-600 text-sky-800 hover:text-white border border-sky-200 hover:border-sky-600 text-[10px] font-semibold transition-colors">
                                <span>${escapeHtml(sub.label)}</span>
                                <i class="fa-solid fa-arrow-up-right-from-square text-[8px] opacity-75"></i>
                            </a>
                        `).join('')}
                    </div>
                `
                : '';

            return `
                <div class="relative group cursor-pointer p-3 rounded-xl border border-slate-200 hover:border-sky-400 bg-white hover:shadow-md focus-within:ring-2 focus-within:ring-sky-500/40 transition-all flex flex-col justify-between">
                    <div>
                        <div class="flex items-start justify-between gap-2">
                            <a href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer"
                                class="inline-flex items-center gap-1.5 font-bold text-xs md:text-sm text-slate-900 group-hover:text-sky-600 transition-colors leading-snug focus:outline-none after:content-[''] after:absolute after:inset-0 after:rounded-xl">
                                <span>${escapeHtml(site.name)}</span>
                                <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-slate-400 group-hover:text-sky-500"></i>
                            </a>
                            <div class="flex items-center gap-1 shrink-0">
                                ${ratingBadge}
                                ${usBadge}
                            </div>
                        </div>
                        <div class="flex items-center gap-2 mt-0.5 text-[10px] text-slate-400">
                            <span class="font-mono-code truncate">${escapeHtml(host)}</span>
                            <span>&middot;</span>
                            <span class="inline-flex items-center gap-1 text-slate-500 font-medium">
                                <i class="fa-solid ${cat.icon} text-[9px]"></i>${escapeHtml(cat.label)}
                            </span>
                        </div>
                        <p class="text-[11px] text-slate-600 leading-relaxed mt-1.5">${escapeHtml(site.desc)}</p>
                    </div>
                    ${sublinksHtml}
                </div>
            `;
        }).join('');
    }

    function mountModal() {
        if (state.mounted) return;
        state.mounted = true;

        const overlay = document.createElement('div');
        overlay.id = 'better-maps-modal';
        overlay.className = 'hidden fixed inset-0 z-[2000] bg-slate-950/70 backdrop-blur-xs flex items-stretch justify-center p-2 sm:p-4 select-text';

        overlay.innerHTML = `
            <div class="bg-slate-50 w-full max-w-5xl max-h-[88vh] rounded-2xl shadow-2xl border border-slate-300 flex flex-col overflow-hidden">
                <!-- Modal Header -->
                <div class="bg-slate-900 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
                    <div class="flex items-center gap-2.5">
                        <div class="w-8 h-8 rounded-lg bg-gradient-to-br from-amber-400 to-sky-500 flex items-center justify-center text-slate-950">
                            <i class="fa-solid fa-compass text-base"></i>
                        </div>
                        <div>
                            <div class="flex items-center gap-2">
                                <h2 class="font-bold text-sm md:text-base tracking-tight">Better Maps Directory</h2>
                                <span id="bm-result-count" class="text-[10px] font-mono-code px-2 py-0.5 rounded-full bg-slate-800 text-sky-300 border border-slate-700"></span>
                            </div>
                            <p class="text-[11px] text-slate-400">Curated global &amp; U.S. interactive map sites (opens in a new tab)</p>
                        </div>
                    </div>

                    <div class="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
                        <div class="relative flex-1 sm:w-48">
                            <i class="fa-solid fa-magnifying-glass absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[11px] pointer-events-none"></i>
                            <input type="text" id="bm-search-input" placeholder="Filter maps..."
                                class="w-full pl-7 pr-2.5 py-1 bg-slate-800 focus:bg-white text-slate-100 focus:text-slate-900 placeholder-slate-400 text-xs rounded-lg border border-slate-700 focus:border-sky-400 focus:outline-none transition-colors" />
                        </div>
                        <select id="bm-sort-select" title="Sort map sites"
                            class="px-2 py-1 bg-slate-800 text-slate-200 text-[11px] font-semibold rounded-lg border border-slate-700 focus:border-sky-400 focus:outline-none cursor-pointer">
                            <option value="default">Sort: Default</option>
                            <option value="rating">Sort: Top Rated</option>
                            <option value="name">Sort: A–Z</option>
                        </select>
                        <label class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-200 cursor-pointer select-none whitespace-nowrap">
                            <input type="checkbox" id="bm-us-only" class="w-3.5 h-3.5 accent-sky-500 rounded cursor-pointer" />
                            <span>US Only</span>
                        </label>
                        <button type="button" id="bm-close-btn" title="Close (Esc)"
                            class="w-8 h-8 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0">
                            <i class="fa-solid fa-xmark text-sm"></i>
                        </button>
                    </div>
                </div>

                <!-- Category Filter Pills (2 even rows of 6 on desktop, no horizontal scrollbar) -->
                <div id="bm-cat-bar" class="px-4 py-2.5 bg-slate-100 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-1.5 shrink-0"></div>

                <!-- Scrollable Cards Grid -->
                <div class="flex-1 overflow-y-auto p-4">
                    <div id="bm-site-grid" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3"></div>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeBetterMapsModal();
        });
        document.getElementById('bm-close-btn').addEventListener('click', closeBetterMapsModal);

        document.getElementById('bm-search-input').addEventListener('input', (e) => {
            state.query = e.target.value;
            renderSiteGrid();
        });

        document.getElementById('bm-sort-select').addEventListener('change', (e) => {
            state.sortBy = e.target.value;
            renderSiteGrid();
        });

        document.getElementById('bm-us-only').addEventListener('change', (e) => {
            state.usOnly = e.target.checked;
            renderSiteGrid();
        });

        window.addEventListener('keydown', (e) => {
            if (!state.open) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                closeBetterMapsModal();
            }
        });
    }

    function openBetterMapsModal() {
        mountModal();
        state.open = true;
        renderCategoryBar();
        renderSiteGrid();
        document.getElementById('better-maps-modal')?.classList.remove('hidden');
        requestAnimationFrame(() => {
            document.getElementById('bm-search-input')?.focus();
        });
    }

    function closeBetterMapsModal() {
        state.open = false;
        document.getElementById('better-maps-modal')?.classList.add('hidden');
    }

    window.openBetterMapsModal = openBetterMapsModal;
    window.closeBetterMapsModal = closeBetterMapsModal;
})();
