/*************************************************************************
 * OPENWIKI — Wiki-Place Viewer (PMTiles + Lazy GeoParquet)
 * - 11 toggleable categories (Building & Other default OFF; Airports hidden)
 * - Emoji Markers toggle checkbox (offline canvas sprites)
 * - Name-Keyword Rescue toggle checkbox + live rescued count report
 * - Embedded airport wikiSlug lookup + non-stop flights display & fallback
 * - Shared Wikipedia Summary / Elevation switcher across all tabs
 * - Uncropped thumbnails + automatic B&W / graphic photo replacement
 * - Multilingual (en/es/pt/fr) waterfall & major dam summary cards
 *************************************************************************/
(function () {
    const SRC_GEOJSON  = 'src-openwiki-geojson';
    const SRC_PMTILES  = 'src-openwiki-pmtiles';
    const SRC_SELECTED = 'src-openwiki-selected';

    const LYR_GEOJSON        = 'lyr-openwiki-geojson';
    const LYR_GEOJSON_EMOJI  = 'lyr-openwiki-geojson-emoji';
    const LYR_PMTILES        = 'lyr-openwiki-pmtiles';
    const LYR_PMTILES_EMOJI  = 'lyr-openwiki-pmtiles-emoji';
    const LYR_SELECTED       = 'lyr-openwiki-selected';

    const HIT_LAYERS = [LYR_GEOJSON, LYR_GEOJSON_EMOJI, LYR_PMTILES, LYR_PMTILES_EMOJI];
    const HIT_PAD = 8;

    const DEFAULT_PMTILES_URL =
        'https://pub-016504dd3a4d419a9c17a8939840935e.r2.dev/v2/wikipedia_geotagged.pmtiles';

    // Airports are excluded from Wiki-Place pins, but searched directly by openWikiForAirport()
    const AIRPORT_QIDS = [
        'Q1248784',  // airport
        'Q644371',   // international airport
        'Q62447',    // aerodrome
        'Q1311670',  // airfield
        'Q94993988', // commercial airport
        'Q695850'    // air base
    ];
    const AIRPORT_QID_SET = new Set(AIRPORT_QIDS);
    const AIRPORT_NAME_RE = /\b(?:airport|airfield|aerodrome|heliport|air\s*base)\b/i;

    // Graphic / non-photo detection for Wikipedia images
    const GRAPHIC_EXT_RE = /\.(?:svg|gif)(?:\.png)?(?:[?#]|$)/i;
    const PHOTO_EXT_RE   = /\.(?:jpe?g|webp)(?:[?#]|$)/i;
    const GRAPHIC_NAME_RE =
        /(?:flag[_ -]?of|coat[_ -]?of[_ -]?arms|seal[_ -]?of|arms[_ -]?of|blason|wappen|escudo|emblem|crest|insignia|logo|wordmark|locator|location[_ -]?map|blank[_ -]?map|relief[_ -]?location|adm[_ -]?location|[_ -]map(?:\.|[_ -])|map[_ -]?of|karte|carte|diagram|chart|graph|icon|symbol|shield|badge|route[_ -]?marker|highway|interstate|outline|in[_ -]?the[_ -]?world|on[_ -]?the[_ -]?globe|subdivisions|districts|panorama[_ -]?diagram|wikivoyage|commons-logo|question[_ -]?book)/i;

    // 11 Categories: QIDs, colors, emojis, default visibility, and rescue keywords
    const CATEGORIES = {
        mountain: {
            label: 'Mountain',
            color: '#a855f7',
            emoji: '⛰️',
            defaultOn: true,
            importanceScale: 0.2,
            qids: [
                'Q8502',     // mountain
                'Q46831',    // mountain range
                'Q8072',     // volcano
                'Q169358',   // stratovolcano
                'Q54050',    // hill
                'Q207326',   // mountain peak
                'Q133056',   // mountain pass
                'Q39816',    // valley
                'Q35666',    // glacier
                'Q150784'    // canyon
            ],
            keywords: ['mount ', 'mt. ', ' mountain', ' peak', 'volcano']
        },
        park: {
            label: 'Park',
            color: '#10b981',
            emoji: '🌲',
            defaultOn: true,
            importanceScale: 0.2,
            qids: [
                'Q46169',    // national park
                'Q22698',    // park
                'Q22746',    // urban park
                'Q16023747', // state park of the United States
                'Q473972',   // protected area
                'Q179049',   // nature reserve
                'Q167346',   // botanical garden
                'Q1107656',  // garden
                'Q43501',    // zoo
                'Q4421'      // forest
            ],
            keywords: ['national park', 'state park', 'nature reserve', 'botanical garden']
        },
        lake: {
            label: 'Lake',
            color: '#0ea5e9',
            emoji: '💧',
            defaultOn: true,
            importanceScale: 0.2,
            qids: [
                'Q23397',    // lake
                'Q131681',   // reservoir
                'Q187223',   // lagoon
                'Q45776'     // fjord
            ],
            keywords: ['lake ', ' lake', 'loch ', 'lough ', 'reservoir']
        },
        river: {
            label: 'River',
            color: '#2563eb',
            emoji: '🌊',
            defaultOn: true,
            importanceScale: 0.2,
            qids: [
                'Q4022',     // river
                'Q355304',   // watercourse
                'Q47521'     // stream
            ],
            keywords: [' river', 'river ']
        },
        waterfall: {
            label: 'Waterfall',
            color: '#06b6d4',
            emoji: '💦',
            defaultOn: true,
            importanceScale: 0,
            qids: ['Q34038'],
            keywords: [
                'waterfall', ' falls', 'foss', 'fossen', 'wasserfall',
                'catarata', 'cascada', 'cascade', 'cachoeira', 'quedas ',
                'salto de', 'salto do', 'salto da', 'saltos ', 'chorro ',
                'chutes ', 'chute d', 'waterval'
            ]
        },
        city: {
            label: 'City',
            color: '#991b1b',
            emoji: '🏙️',
            defaultOn: true,
            importanceScale: 1.0,
            qids: [
                'Q515',      // city
                'Q1549591',  // big city
                'Q1093829',  // city in the United States
                'Q5119',     // capital city
                'Q1637706',  // city with millions of inhabitants
                'Q3957',     // town
                'Q532',      // village
                'Q486972',   // human settlement
                'Q15284',    // municipality
                'Q200250'    // metropolis
            ],
            keywords: []
        },
        university: {
            label: 'University',
            color: '#4f46e5',
            emoji: '🎓',
            defaultOn: true,
            importanceScale: 0.3,
            qids: [
                'Q3918',     // university
                'Q875538',   // public university
                'Q902104',   // private university
                'Q189004',   // college
                'Q15936437', // research university
                'Q38723',    // higher education institution
                'Q1365560'   // institute of technology
            ],
            keywords: ['university', 'college']
        },
        museum: {
            label: 'Museum',
            color: '#d97706',
            emoji: '🏛️',
            defaultOn: true,
            importanceScale: 0.3,
            qids: [
                'Q33506',    // museum
                'Q207694',   // art museum
                'Q1970365',  // natural history museum
                'Q16735822', // history museum
                'Q588140'    // science museum
            ],
            keywords: ['museum', 'art gallery']
        },
        religious: {
            label: 'Religious',
            color: '#c026d3',
            emoji: '⛪',
            defaultOn: true,
            importanceScale: 0.3,
            qids: [
                'Q16970',    // church building
                'Q2977',     // cathedral
                'Q317557',   // parish church
                'Q163687',   // basilica
                'Q120560',   // minor basilica
                'Q108325',   // chapel
                'Q160742',   // abbey
                'Q44613',    // monastery
                'Q32815',    // mosque
                'Q34627',    // synagogue
                'Q44539',    // temple
                'Q5393308',  // Buddhist temple
                'Q842402',   // Hindu temple
                'Q845945',   // Shinto shrine
                'Q697295',   // shrine
                'Q199451',   // pagoda
                'Q337986',   // gurdwara
                'Q24398318', // religious building
                'Q1370598'   // structure of worship
            ],
            keywords: [
                'church', 'cathedral', 'basilica', 'abbey', 'chapel',
                'monastery', 'mosque', 'synagogue', 'temple', 'shrine',
                'pagoda', 'gurdwara'
            ]
        },
        building: {
            label: 'Building',
            color: '#f43f5e',
            emoji: '🏢',
            defaultOn: false,
            importanceScale: 0.3,
            qids: [
                'Q41176',    // building
                'Q11303',    // skyscraper
                'Q23413',    // castle
                'Q16560',    // palace
                'Q12280',    // bridge
                'Q12518',    // tower
                'Q4989906',  // monument
                'Q839954',   // archaeological site
                'Q570116',   // tourist attraction
                'Q483110',   // stadium
                'Q55488',    // railway station
                'Q39715'     // lighthouse
            ],
            keywords: []
        },
        other: {
            label: 'Other',
            color: '#f59e0b',
            emoji: '📍',
            defaultOn: false,
            importanceScale: 1.0,
            qids: [],
            keywords: []
        }
    };

    const CAT_KEYS = Object.keys(CATEGORIES);
    const NAMED_CAT_KEYS = CAT_KEYS.filter((k) => k !== 'other');

    // Keyword-rescue precedence (specific cultural/institutional terms first)
    const RESCUE_ORDER = ['museum', 'university', 'religious', 'waterfall', 'lake', 'river', 'mountain', 'park'];

    // Fast JS lookup map: QID -> category key
    const QID_TO_CAT = new Map();
    for (const key of NAMED_CAT_KEYS) {
        for (const qid of CATEGORIES[key].qids) {
            if (!QID_TO_CAT.has(qid)) QID_TO_CAT.set(qid, key);
        }
    }

    // Calibrated zoom -> minimum inlink_count tiers (base threshold for cities/other)
    const DENSITY_TIERS = {
        major: [
            [3.0, 18000],
            [4.5, 8000],
            [6.0, 3000],
            [7.5, 1000],
            [9.0, 300],
            [10.5, 80],
            [12.0, 15],
            [99, 0]
        ],
        balanced: [
            [2.5, 8000],
            [4.0, 3000],
            [5.5, 1000],
            [7.0, 300],
            [8.5, 90],
            [10.0, 25],
            [11.5, 5],
            [99, 0]
        ],
        all: [
            [99, 0]
        ]
    };

    // Starter landmarks [title, lon, lat, instance_of_qid, approx_inlinks]
    const DEMO_PLACES = [
        ['Grand Canyon', -112.1129, 36.1069, 'Q150784', 2400],
        ['Niagara Falls', -79.0742, 43.0828, 'Q34038', 2600],
        ['Mount Rainier', -121.7603, 46.8523, 'Q8072', 1800],
        ['Yosemite Valley', -119.5936, 37.7456, 'Q39816', 1600],
        ['Yellowstone National Park', -110.5885, 44.4280, 'Q46169', 3000],
        ['Glacier National Park (U.S.)', -113.7870, 48.7596, 'Q46169', 1500],
        ['Great Smoky Mountains National Park', -83.5070, 35.6118, 'Q46169', 1500],
        ['Raleigh, North Carolina', -78.6382, 35.7796, 'Q1093829', 14500],
        ['Harvard University', -71.1167, 42.3770, 'Q3918', 18000],
        ['Smithsonian Institution', -77.0260, 38.8888, 'Q33506', 8500],
        ['Mississippi River', -90.0715, 29.9511, 'Q4022', 9000],
        ['Lake Superior', -87.5000, 47.7000, 'Q23397', 4200],
        ['Banff National Park', -115.5708, 51.4968, 'Q46169', 1700],
        ['Iguazu Falls', -54.4367, -25.6953, 'Q34038', 1600],
        ['Amazon River', -60.0217, -3.1190, 'Q4022', 11000],
        ['Notre-Dame de Paris', 2.3499, 48.8530, 'Q2977', 5200],
        ['Louvre', 2.3376, 48.8606, 'Q207694', 7800],
        ['University of Oxford', -1.2544, 51.7548, 'Q3918', 22000],
        ['Matterhorn', 7.6586, 45.9763, 'Q8502', 1700],
        ['St. Peter\'s Basilica', 12.4539, 41.9022, 'Q163687', 5600],
        ['Hagia Sophia', 28.9802, 41.0086, 'Q32815', 4900],
        ['Geirangerfjord', 7.0941, 62.1048, 'Q45776', 1500],
        ['Nile', 31.2357, 30.0444, 'Q4022', 12000],
        ['Victoria Falls', 25.8572, -17.9243, 'Q34038', 1900],
        ['Serengeti National Park', 34.8333, -2.3333, 'Q46169', 1700],
        ['Table Mountain', 18.4098, -33.9628, 'Q8502', 1600],
        ['Mount Everest', 86.9250, 27.9881, 'Q8502', 4100],
        ['Angkor Wat', 103.8670, 13.4125, 'Q44539', 2300],
        ['Mount Fuji', 138.7274, 35.3606, 'Q8072', 3100],
        ['Eiffel Tower', 2.2945, 48.8584, 'Q12518', 4200],
        ['Colosseum', 12.4922, 41.8902, 'Q41176', 3500],
        ['Sydney Opera House', 151.2153, -33.8568, 'Q41176', 3300],
        ['Uluru', 131.0369, -25.3444, 'Q8502', 1900]
    ];

    const state = {
        visible: false,
        mode: 'demo',
        density: 'balanced',
        useEmoji: false,
        useKeywordRescue: true,
        activeCats: Object.fromEntries(CAT_KEYS.map((k) => [k, CATEGORIES[k].defaultOn])),
        lastAppliedMinInlinks: null,
        pmtilesProtocol: null,
        pmtilesArchive: null,
        pmtilesHeader: null,
        pmtilesUrl: '',
        pmtilesSourceLayer: 'wikipedia',
        pmtilesLayers: [],
        parquetSource: null,
        hyparquetMod: null,
        compressors: null,
        vtDeps: null,
        summaryCache: new Map(),
        mediaCache: new Map(),
        activeArticle: null,
        activeReqId: 0,
        mapEventsBound: false,
        emojiIconsReady: false,
        hovering: false,
        autoScrollSummary: true,
        rescueReportTimer: null
    };

    /*********************************************************************
     * 1. GLOBAL HELPERS FOR map_app.js & openflights.js
     *********************************************************************/
    function getActiveInteractiveLayers() {
        if (!state.visible || typeof map === 'undefined' || !map) return [];
        return HIT_LAYERS.filter(
            (id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none'
        );
    }

    function queryWikiAtPoint(point) {
        const activeLayers = getActiveInteractiveLayers();
        if (!activeLayers.length) return [];
        const bbox = [
            [point.x - HIT_PAD, point.y - HIT_PAD],
            [point.x + HIT_PAD, point.y + HIT_PAD]
        ];
        return map.queryRenderedFeatures(bbox, { layers: activeLayers });
    }

    window.setInspectorMode = function (mode) {
        const elevCard = document.getElementById('elevation-inspector-card');
        const wikiCard = document.getElementById('wiki-summary-card');
        if (!elevCard || !wikiCard) return;

        const showWiki = mode === 'wiki';
        elevCard.classList.toggle('hidden', showWiki);
        wikiCard.classList.toggle('hidden', !showWiki);
    };

    function scrollSummaryIntoView(behavior = 'smooth') {
        const card = document.getElementById('merged-inspector-card') || document.getElementById('wiki-summary-card');
        if (!card || card.classList.contains('hidden')) return;

        const scroller = card.closest('.overflow-y-auto');
        if (!scroller) {
            card.scrollIntoView({ behavior, block: 'nearest' });
            return;
        }

        requestAnimationFrame(() => {
            const scrollerRect = scroller.getBoundingClientRect();
            const cardRect = card.getBoundingClientRect();
            const pad = 12;

            const cardTop = cardRect.top - scrollerRect.top + scroller.scrollTop;
            const cardBottom = cardTop + cardRect.height;
            const viewHeight = scroller.clientHeight;

            let targetTop;
            if (cardRect.height + pad * 2 <= viewHeight) {
                // Entire panel fits: scroll just enough so both top and bottom are visible
                if (cardBottom + pad > scroller.scrollTop + viewHeight) {
                    targetTop = cardBottom + pad - viewHeight;
                } else if (cardTop - pad < scroller.scrollTop) {
                    targetTop = cardTop - pad;
                } else {
                    return; // Already completely visible
                }
            } else {
                // Panel is taller than the sidebar viewport: align the top cleanly
                targetTop = cardTop - pad;
            }

            scroller.scrollTo({
                top: Math.max(0, targetTop),
                behavior
            });
        });
    }

    function revealSummaryCard(shouldReveal = true) {
        window.setInspectorMode('wiki');
        state.autoScrollSummary = !!shouldReveal;
        if (!shouldReveal) return;
        if (typeof setLeftPanelCollapsed === 'function') setLeftPanelCollapsed(false);

        const card = document.getElementById('wiki-summary-card');
        if (card && card.closest('#tab-panel-wiki') && typeof switchTab === 'function') {
            switchTab('wiki');
        }
        scrollSummaryIntoView('smooth');
    }

    window.isOpenWikiHit = function (point) {
        return queryWikiAtPoint(point).length > 0;
    };

    window.isOpenWikiVisible = function () {
        return !!state.visible;
    };

    /*********************************************************************
     * 2. CLASSIFICATION, KEYWORD RESCUE & FILTER EXPRESSIONS
     *********************************************************************/
    function classifyFeatureJS(props) {
        const qid = String(props?.instance_of_qid || '');
        const baseCat = QID_TO_CAT.get(qid) || 'other';
        if (baseCat !== 'building' && baseCat !== 'other') {
            return { baseCat, rescuedCat: baseCat, rescued: false };
        }
        const nameLower = String(props?.label || props?.title || '').toLowerCase();
        if (nameLower) {
            for (const catKey of RESCUE_ORDER) {
                if (CATEGORIES[catKey].keywords.some((kw) => nameLower.includes(kw))) {
                    return { baseCat, rescuedCat: catKey, rescued: catKey !== baseCat };
                }
            }
        }
        return { baseCat, rescuedCat: baseCat, rescued: false };
    }

    function buildBaseCategoryExpr() {
        const args = ['match', ['coalesce', ['get', 'instance_of_qid'], '']];
        for (const key of NAMED_CAT_KEYS) {
            if (CATEGORIES[key].qids.length) {
                args.push(CATEGORIES[key].qids, key);
            }
        }
        args.push('other');
        return args;
    }

    function buildEffectiveCategoryExpr(useRescue) {
        const baseExpr = buildBaseCategoryExpr();
        if (!useRescue) return baseExpr;

        const rescueCase = ['case'];
        for (const catKey of RESCUE_ORDER) {
            const kws = CATEGORIES[catKey].keywords;
            if (!kws.length) continue;
            const cond = kws.length === 1
                ? ['in', kws[0], ['var', 'nm']]
                : ['any', ...kws.map((kw) => ['in', kw, ['var', 'nm']])];
            rescueCase.push(cond, catKey);
        }
        rescueCase.push(['var', 'base']);

        return [
            'let',
            'base', baseExpr,
            'nm', ['downcase', ['coalesce', ['get', 'label'], ['get', 'title'], '']],
            [
                'case',
                ['any', ['==', ['var', 'base'], 'building'], ['==', ['var', 'base'], 'other']],
                rescueCase,
                ['var', 'base']
            ]
        ];
    }

    function buildAirportExcludeExpr() {
        const qidExpr = ['coalesce', ['get', 'instance_of_qid'], ''];
        const nmExpr  = ['downcase', ['coalesce', ['get', 'label'], ['get', 'title'], '']];
        const baseExpr = buildBaseCategoryExpr();
        return [
            'all',
            ['!', ['match', qidExpr, AIRPORT_QIDS, true, false]],
            [
                '!',
                [
                    'all',
                    ['any', ['==', baseExpr, 'building'], ['==', baseExpr, 'other']],
                    [
                        'any',
                        ['in', 'airport', nmExpr],
                        ['in', 'airfield', nmExpr],
                        ['in', 'aerodrome', nmExpr],
                        ['in', 'heliport', nmExpr],
                        ['in', 'air base', nmExpr]
                    ]
                ]
            ]
        ];
    }

    function buildCategoryColorExpr(useRescue) {
        const args = ['match', buildEffectiveCategoryExpr(useRescue)];
        for (const key of CAT_KEYS) {
            args.push(key, CATEGORIES[key].color);
        }
        args.push(CATEGORIES.other.color);
        return args;
    }

    function buildEmojiIconExpr(useRescue) {
        const args = ['match', buildEffectiveCategoryExpr(useRescue)];
        for (const key of CAT_KEYS) {
            args.push(key, `wiki-emoji-${key}`);
        }
        args.push('wiki-emoji-other');
        return args;
    }

    function buildRadiusExpr(isPMTiles) {
        return isPMTiles
            ? [
                'interpolate', ['linear'], ['zoom'],
                2,  ['interpolate', ['linear'], ['to-number', ['get', 'inlink_count'], 0], 0, 3.2, 25000, 7.0],
                7,  ['interpolate', ['linear'], ['to-number', ['get', 'inlink_count'], 0], 0, 4.5, 15000, 8.5],
                13, ['interpolate', ['linear'], ['to-number', ['get', 'inlink_count'], 0], 0, 6.0, 5000, 10.5]
            ]
            : [
                'interpolate', ['linear'], ['zoom'],
                2, 5,
                8, 7.5,
                14, 10
            ];
    }

    function computeMinInlinksForZoom(zoom) {
        const tiers = DENSITY_TIERS[state.density] || DENSITY_TIERS.balanced;
        for (const [maxZoom, threshold] of tiers) {
            if (zoom < maxZoom) return threshold;
        }
        return 0;
    }

    function buildImportanceFilterExpr(minInlinks, useRescue) {
        if (minInlinks <= 0) return null;
        const inlinkExpr = ['to-number', ['get', 'inlink_count'], 0];
        const effCatExpr = buildEffectiveCategoryExpr(useRescue);
        const matchArgs = ['match', effCatExpr];
        for (const key of CAT_KEYS) {
            matchArgs.push(key, Math.round(minInlinks * CATEGORIES[key].importanceScale));
        }
        matchArgs.push(minInlinks);
        return ['>=', inlinkExpr, matchArgs];
    }

    function buildCategoryFilterExpr(useRescue) {
        const selectedKeys = CAT_KEYS.filter((k) => state.activeCats[k]);
        if (selectedKeys.length === 0) return ['==', ['get', 'instance_of_qid'], '__NONE__'];
        if (selectedKeys.length === CAT_KEYS.length) return null;

        const effCatExpr = buildEffectiveCategoryExpr(useRescue);
        return ['match', effCatExpr, selectedKeys, true, false];
    }

    function combineFilters(clauses) {
        const valid = clauses.filter(Boolean);
        if (valid.length === 0) return null;
        return valid.length === 1 ? valid[0] : ['all', ...valid];
    }

    function ensureEmojiIcons() {
        if (state.emojiIconsReady || typeof map === 'undefined' || !map) return;
        const size = 48;
        for (const key of CAT_KEYS) {
            const imgId = `wiki-emoji-${key}`;
            if (map.hasImage(imgId)) continue;

            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');

            ctx.beginPath();
            ctx.arc(size / 2, size / 2, 20, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
            ctx.fill();
            ctx.lineWidth = 3;
            ctx.strokeStyle = CATEGORIES[key].color;
            ctx.stroke();

            ctx.font = '24px "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(CATEGORIES[key].emoji, size / 2, size / 2 + 1.5);

            const imgData = ctx.getImageData(0, 0, size, size);
            map.addImage(imgId, imgData, { pixelRatio: 2 });
        }
        state.emojiIconsReady = true;
    }

    function refreshLayerStyling() {
        const colorExpr = buildCategoryColorExpr(state.useKeywordRescue);
        const iconExpr  = buildEmojiIconExpr(state.useKeywordRescue);

        if (map.getLayer(LYR_GEOJSON))       map.setPaintProperty(LYR_GEOJSON, 'circle-color', colorExpr);
        if (map.getLayer(LYR_PMTILES))       map.setPaintProperty(LYR_PMTILES, 'circle-color', colorExpr);
        if (map.getLayer(LYR_GEOJSON_EMOJI)) map.setLayoutProperty(LYR_GEOJSON_EMOJI, 'icon-image', iconExpr);
        if (map.getLayer(LYR_PMTILES_EMOJI)) map.setLayoutProperty(LYR_PMTILES_EMOJI, 'icon-image', iconExpr);
    }

    function applyFilters(force = false) {
        if (typeof map === 'undefined' || !map) return;

        const zoom = map.getZoom();
        const minInlinks = computeMinInlinksForZoom(zoom);

        if (!force && minInlinks === state.lastAppliedMinInlinks) {
            updateFilterHint(zoom, minInlinks);
            return;
        }
        state.lastAppliedMinInlinks = minInlinks;

        const airportExcl = buildAirportExcludeExpr();
        const catFilter   = buildCategoryFilterExpr(state.useKeywordRescue);
        const impFilter   = buildImportanceFilterExpr(minInlinks, state.useKeywordRescue);

        const pmFilter = combineFilters([airportExcl, impFilter, catFilter]);
        if (map.getLayer(LYR_PMTILES))       map.setFilter(LYR_PMTILES, pmFilter);
        if (map.getLayer(LYR_PMTILES_EMOJI)) map.setFilter(LYR_PMTILES_EMOJI, pmFilter);

        const geoFilter = combineFilters(
            state.mode === 'parquet'
                ? [airportExcl, impFilter, catFilter]
                : [airportExcl, catFilter]
        );
        if (map.getLayer(LYR_GEOJSON))       map.setFilter(LYR_GEOJSON, geoFilter);
        if (map.getLayer(LYR_GEOJSON_EMOJI)) map.setFilter(LYR_GEOJSON_EMOJI, geoFilter);

        updateFilterHint(zoom, minInlinks);
        scheduleRescueCountUpdate();
    }

    function updateFilterHint(zoom, minInlinks) {
        const el = document.getElementById('wiki-filter-hint');
        if (!el) return;
        if (state.mode === 'demo') {
            el.textContent = `Starter set · ${state.useEmoji ? 'emoji icons' : 'circle markers'}`;
        } else if (minInlinks > 0) {
            const natureMin = Math.round(minInlinks * 0.2);
            el.textContent = `z${zoom.toFixed(1)} · cities ≥ ${minInlinks.toLocaleString()} (nature ≥ ${natureMin.toLocaleString()}, all waterfalls)`;
        } else {
            el.textContent = `z${zoom.toFixed(1)} · showing all places in selected categories`;
        }
    }

    function scheduleRescueCountUpdate() {
        if (state.rescueReportTimer) clearTimeout(state.rescueReportTimer);
        state.rescueReportTimer = setTimeout(updateRescueCountReport, 180);
    }

    function updateRescueCountReport() {
        const badge = document.getElementById('wiki-rescue-count');
        if (!badge) return;

        if (!state.useKeywordRescue) {
            badge.textContent = 'Off';
            badge.title = 'Enable Name-Keyword Rescue to reclassify generic Building/Other points by name';
            badge.className = 'text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-slate-200 text-slate-500';
            return;
        }

        const activeLayers = getActiveInteractiveLayers();
        if (!activeLayers.length) {
            badge.textContent = '0 rescued';
            badge.title = 'Turn on Show to count rescued points in view';
            badge.className = 'text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-slate-100 text-slate-500';
            return;
        }

        const rendered = map.queryRenderedFeatures({ layers: activeLayers });
        const seen = new Set();
        const byCat = {};
        let rescuedTotal = 0;

        for (const f of rendered) {
            const props = f.properties || {};
            const uid = props.page_id || props.label || props.title;
            if (!uid || seen.has(uid)) continue;
            seen.add(uid);

            const { rescuedCat, rescued } = classifyFeatureJS(props);
            if (rescued) {
                rescuedTotal++;
                const lbl = CATEGORIES[rescuedCat]?.label || rescuedCat;
                byCat[lbl] = (byCat[lbl] || 0) + 1;
            }
        }

        badge.textContent = `${rescuedTotal} rescued`;
        badge.className = rescuedTotal > 0
            ? 'text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold'
            : 'text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-slate-100 text-slate-500';

        const breakdown = Object.entries(byCat)
            .sort((a, b) => b[1] - a[1])
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ');
        badge.title = breakdown
            ? `Rescued in current view (${seen.size} visible): ${breakdown}`
            : `No points rescued in current view (${seen.size} visible)`;
    }

    /*********************************************************************
     * 3. UI BUILDER (MOUNTS CONTROLS INTO #wiki-place-panel)
     *********************************************************************/
    function buildPanelUI() {
        const container = document.getElementById('wiki-place-panel');
        if (!container) return;

        const catChipsHtml = CAT_KEYS.map((key) => {
            const cfg = CATEGORIES[key];
            const checkedAttr = state.activeCats[key] ? 'checked' : '';
            return `
                <label class="flex items-center gap-1.5 px-2 py-1 rounded-md bg-white border border-slate-200 hover:border-slate-300 text-[10px] font-semibold text-slate-700 cursor-pointer select-none">
                    <input type="checkbox" data-wiki-cat="${key}" ${checkedAttr} class="w-3 h-3 accent-amber-600 rounded cursor-pointer shrink-0" />
                    <span class="w-2 h-2 rounded-full shrink-0" style="background:${cfg.color}"></span>
                    <span class="truncate">${cfg.emoji} ${cfg.label}</span>
                </label>
            `;
        }).join('');

        // Reuse the shared #wiki-summary-card in index.html if present; fall back otherwise
        const hasSharedSummary = !!document.getElementById('wiki-summary-card');
        const fallbackSummaryHtml = hasSharedSummary ? '' : `
            <!-- Fallback Wikipedia REST Summary Card -->
            <div id="wiki-summary-card" class="p-3.5 rounded-xl border border-slate-200 bg-white shadow-sm space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-amber-600">Wikipedia Summary</span>
                    <button type="button" id="wiki-clear-selection" class="hidden text-[10px] text-slate-400 hover:text-slate-700 cursor-pointer">Clear</button>
                </div>
                <div id="wiki-summary-body" class="text-xs text-slate-500 leading-relaxed">
                    Click an airport, waterfall, dam, or Wiki-Place marker on the map to view its Wikipedia summary here.
                </div>
            </div>
        `;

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

                <!-- Display Options: Zoom Detail, Emoji Toggle, Name-Keyword Rescue -->
                <div class="space-y-2 pt-1.5 border-t border-slate-200">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Detail by Zoom</span>
                        <select id="wiki-density-select"
                            class="px-2 py-0.5 text-[11px] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-amber-500">
                            <option value="balanced" selected>Balanced (Auto)</option>
                            <option value="major">Major Landmarks Only</option>
                            <option value="all">Show All Points</option>
                        </select>
                    </div>

                    <div class="flex items-center justify-between gap-2 text-[11px]">
                        <label class="flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer select-none">
                            <input type="checkbox" id="toggle-wiki-emoji" class="w-3.5 h-3.5 accent-amber-600 rounded cursor-pointer" />
                            <span>Emoji Markers</span>
                        </label>
                        <div class="flex items-center gap-1.5">
                            <label class="flex items-center gap-1 font-semibold text-slate-700 cursor-pointer select-none"
                                title="Reclassify generic Building/Other points whose names contain museum, university, church, lake, etc.">
                                <input type="checkbox" id="toggle-wiki-rescue" checked class="w-3.5 h-3.5 accent-emerald-600 rounded cursor-pointer" />
                                <span>Name Rescue</span>
                            </label>
                            <span id="wiki-rescue-count" class="text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">0 rescued</span>
                        </div>
                    </div>

                    <!-- Category Checkboxes -->
                    <div class="flex items-center justify-between pt-0.5">
                        <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Categories</span>
                        <div class="flex items-center gap-2 text-[10px] font-semibold">
                            <button type="button" id="wiki-cats-all" class="text-sky-600 hover:underline">All</button>
                            <button type="button" id="wiki-cats-default" class="text-sky-600 hover:underline">Default</button>
                            <button type="button" id="wiki-cats-none" class="text-slate-500 hover:underline">None</button>
                        </div>
                    </div>
                    <div class="grid grid-cols-2 gap-1">
                        ${catChipsHtml}
                    </div>
                    <div id="wiki-filter-hint" class="text-[10px] font-mono-code text-slate-500">
                        Starter set · circle markers
                    </div>
                </div>

                <!-- PMTiles Controls -->
                <div id="wiki-cfg-pmtiles" class="hidden space-y-2 pt-1.5 border-t border-slate-200">
                    <div class="flex gap-1.5">
                        <input type="text" id="wiki-pmtiles-url"
                            value="${DEFAULT_PMTILES_URL}"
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
                <div id="wiki-cfg-parquet" class="hidden space-y-2 pt-1.5 border-t border-slate-200">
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
                    Click any marker on the map to read its Wikipedia summary below.
                </div>
            </div>
            ${fallbackSummaryHtml}
        `;

        bindUIEvents();
    }

    function syncCategoryCheckboxes() {
        document.querySelectorAll('[data-wiki-cat]').forEach((cb) => {
            const key = cb.dataset.wikiCat;
            if (key in state.activeCats) cb.checked = !!state.activeCats[key];
        });
    }

    function bindUIEvents() {
        document.getElementById('toggle-wiki-layer')?.addEventListener('change', (e) => {
            setWikiVisible(e.target.checked);
        });

        document.getElementById('toggle-wiki-emoji')?.addEventListener('change', (e) => {
            state.useEmoji = e.target.checked;
            ensureEmojiIcons();
            updateLayerVisibilities();
            applyFilters(true);
        });

        document.getElementById('toggle-wiki-rescue')?.addEventListener('change', (e) => {
            state.useKeywordRescue = e.target.checked;
            refreshLayerStyling();
            applyFilters(true);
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
                        applyFilters(true);
                    }
                }
            });
        });

        document.getElementById('wiki-density-select')?.addEventListener('change', (e) => {
            state.density = e.target.value;
            applyFilters(true);
        });

        document.querySelectorAll('[data-wiki-cat]').forEach((cb) => {
            cb.addEventListener('change', (e) => {
                const key = e.target.dataset.wikiCat;
                if (key in state.activeCats) {
                    state.activeCats[key] = e.target.checked;
                    applyFilters(true);
                }
            });
        });

        document.getElementById('wiki-cats-all')?.addEventListener('click', () => {
            CAT_KEYS.forEach((k) => { state.activeCats[k] = true; });
            syncCategoryCheckboxes();
            applyFilters(true);
        });
        document.getElementById('wiki-cats-default')?.addEventListener('click', () => {
            CAT_KEYS.forEach((k) => { state.activeCats[k] = CATEGORIES[k].defaultOn; });
            syncCategoryCheckboxes();
            applyFilters(true);
        });
        document.getElementById('wiki-cats-none')?.addEventListener('click', () => {
            CAT_KEYS.forEach((k) => { state.activeCats[k] = false; });
            syncCategoryCheckboxes();
            applyFilters(true);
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
                mountPMTilesLayer(state.pmtilesUrl, e.target.value, state.pmtilesHeader);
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
     * 4. MAPLIBRE SOURCES, LAYERS & UNIFIED EVENTS
     *********************************************************************/
    function ensurePMTilesProtocol() {
        if (state.pmtilesProtocol || typeof pmtiles === 'undefined') return;
        if (!window.__sharedPMTilesProtocol) {
            window.__sharedPMTilesProtocol = new pmtiles.Protocol();
            maplibregl.addProtocol('pmtiles', window.__sharedPMTilesProtocol.tile);
        }
        state.pmtilesProtocol = window.__sharedPMTilesProtocol;
    }

    function bindMapEventsOnce() {
        if (state.mapEventsBound || typeof map === 'undefined' || !map) return;
        state.mapEventsBound = true;

        const handleZoom = () => {
            if (state.visible && state.mode !== 'demo') {
                applyFilters(false);
            }
        };
        map.on('zoom', handleZoom);
        map.on('zoomend', handleZoom);

        map.on('idle', () => {
            if (state.visible && state.useKeywordRescue) {
                scheduleRescueCountUpdate();
            }
        });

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

            hits.sort((a, b) => (Number(b.properties?.inlink_count) || 0) - (Number(a.properties?.inlink_count) || 0));
            const feat = hits[0];
            const props = feat.properties || {};
            const title = extractWikiTitle(props);
            if (!title) return;

            const coords = feat.geometry?.type === 'Point'
                ? feat.geometry.coordinates
                : [e.lngLat.lng, e.lngLat.lat];

            selectWikiFeature(title, coords, props.page_id);
        });
    }

    function ensureBaseSourcesAndLayers() {
        bindMapEventsOnce();
        ensureEmojiIcons();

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

        if (!map.getLayer(LYR_SELECTED)) {
            map.addLayer({
                id: LYR_SELECTED,
                type: 'circle',
                source: SRC_SELECTED,
                layout: { visibility: 'none' },
                paint: {
                    'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 11, 8, 15, 14, 18],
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
                layout: {
                    visibility: 'none',
                    'circle-sort-key': ['to-number', ['get', 'inlink_count'], 0]
                },
                paint: {
                    'circle-radius': buildRadiusExpr(false),
                    'circle-color': buildCategoryColorExpr(state.useKeywordRescue),
                    'circle-stroke-color': '#ffffff',
                    'circle-stroke-width': 1.5,
                    'circle-opacity': 0.95
                }
            });
        }

        if (!map.getLayer(LYR_GEOJSON_EMOJI)) {
            map.addLayer({
                id: LYR_GEOJSON_EMOJI,
                type: 'symbol',
                source: SRC_GEOJSON,
                layout: {
                    visibility: 'none',
                    'icon-image': buildEmojiIconExpr(state.useKeywordRescue),
                    'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.65, 7, 0.85, 13, 1.05],
                    'icon-allow-overlap': false,
                    'icon-padding': 1,
                    'symbol-sort-key': ['-', 0, ['to-number', ['get', 'inlink_count'], 0]]
                }
            });
        }
    }

    function updateLayerVisibilities() {
        const isGeoMode = state.mode === 'demo' || state.mode === 'parquet';
        const isPmMode  = state.mode === 'pmtiles';

        const setVis = (id, on) => {
            if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
        };

        setVis(LYR_GEOJSON,       state.visible && isGeoMode && !state.useEmoji);
        setVis(LYR_GEOJSON_EMOJI, state.visible && isGeoMode && state.useEmoji);
        setVis(LYR_PMTILES,       state.visible && isPmMode  && !state.useEmoji);
        setVis(LYR_PMTILES_EMOJI, state.visible && isPmMode  && state.useEmoji);
        setVis(LYR_SELECTED,      state.visible);
    }

    function setWikiVisible(visible) {
        state.visible = !!visible;
        const cb = document.getElementById('toggle-wiki-layer');
        if (cb && cb.checked !== state.visible) cb.checked = state.visible;

        ensureBaseSourcesAndLayers();
        updateLayerVisibilities();

        if (!state.visible) {
            setBadge('Off', false);
            if (state.hovering) {
                state.hovering = false;
                map.getCanvas().style.cursor = '';
            }
            updateRescueCountReport();
        } else {
            setBadge(state.mode === 'demo' ? 'Starter' : state.mode === 'pmtiles' ? 'PMTiles' : 'GeoParquet', true);
            applyFilters(true);
        }
    }

    function buildDemoGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: DEMO_PLACES.map(([title, lon, lat, qid, inlinks]) => ({
                type: 'Feature',
                properties: { label: title, instance_of_qid: qid, inlink_count: inlinks },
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
     * 5. PMTILES LOADER (REMOTE URL OR LOCAL FILE)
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
            'wikipedia';

        state.pmtilesArchive = archive;
        state.pmtilesHeader  = header;
        state.pmtilesUrl     = pmtilesUrl;
        state.pmtilesLayers  = vectorLayers;
        state.mode           = 'pmtiles';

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
        applyFilters(true);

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
        if (map.getLayer(LYR_PMTILES))       map.removeLayer(LYR_PMTILES);
        if (map.getLayer(LYR_PMTILES_EMOJI)) map.removeLayer(LYR_PMTILES_EMOJI);
        if (map.getSource(SRC_PMTILES))      map.removeSource(SRC_PMTILES);

        ensureEmojiIcons();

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
            layout: {
                visibility: state.visible && !state.useEmoji ? 'visible' : 'none',
                'circle-sort-key': ['to-number', ['get', 'inlink_count'], 0]
            },
            paint: {
                'circle-radius': buildRadiusExpr(true),
                'circle-color': buildCategoryColorExpr(state.useKeywordRescue),
                'circle-stroke-color': '#ffffff',
                'circle-stroke-width': 1.25,
                'circle-opacity': 0.92
            }
        });

        map.addLayer({
            id: LYR_PMTILES_EMOJI,
            type: 'symbol',
            source: SRC_PMTILES,
            'source-layer': sourceLayer,
            layout: {
                visibility: state.visible && state.useEmoji ? 'visible' : 'none',
                'icon-image': buildEmojiIconExpr(state.useKeywordRescue),
                'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.58, 7, 0.8, 13, 1.02],
                'icon-allow-overlap': false,
                'icon-padding': 1,
                'symbol-sort-key': ['-', 0, ['to-number', ['get', 'inlink_count'], 0]]
            }
        });

        state.pmtilesSourceLayer = sourceLayer;
        applyFilters(true);
    }

    async function loadPMTilesFromUrl(url) {
        try {
            if (typeof pmtiles === 'undefined') {
                throw new Error('pmtiles.js library is not loaded in index.html');
            }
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
            if (typeof pmtiles === 'undefined') {
                throw new Error('pmtiles.js library is not loaded in index.html');
            }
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
     * 6. AIRPORT LOOKUP (EMBEDDED SLUG FIRST, PMTILES/GEOSEARCH FALLBACK)
     *********************************************************************/
    function haversineKm(lon1, lat1, lon2, lat2) {
        const toRad = (d) => (d * Math.PI) / 180;
        const dLat = toRad(lat2 - lat1);
        const dLon = toRad(lon2 - lon1);
        const a =
            Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
        return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function lonLatToTile(lon, lat, z) {
        const n = Math.pow(2, z);
        const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
        const x = Math.floor(((lon + 180) / 360) * n);
        const rad = (clampedLat * Math.PI) / 180;
        const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
        return { x: ((x % n) + n) % n, y: Math.max(0, Math.min(n - 1, y)), n };
    }

    async function ensureVectorTileDeps() {
        if (state.vtDeps) return state.vtDeps;
        const [vtMod, pbfMod] = await Promise.all([
            import('https://cdn.jsdelivr.net/npm/@mapbox/vector-tile@2.0.3/+esm'),
            import('https://cdn.jsdelivr.net/npm/pbf@4.0.1/+esm')
        ]);
        const VectorTile = vtMod.VectorTile || vtMod.default;
        const PbfCtor = pbfMod.default || pbfMod.Pbf || pbfMod.PbfReader;
        if (!VectorTile || !PbfCtor) throw new Error('Vector tile decoder failed to initialize.');
        state.vtDeps = { VectorTile, PbfCtor };
        return state.vtDeps;
    }

    async function maybeGunzip(arrayBuffer) {
        const u8 = new Uint8Array(arrayBuffer);
        if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
            const ds = new DecompressionStream('gzip');
            const stream = new Blob([u8]).stream().pipeThrough(ds);
            return await new Response(stream).arrayBuffer();
        }
        return arrayBuffer;
    }

    function isAirportProps(props) {
        const qid = String(props?.instance_of_qid || '');
        if (AIRPORT_QID_SET.has(qid)) return true;
        const title = extractWikiTitle(props || {});
        return AIRPORT_NAME_RE.test(title);
    }

    async function findClosestAirportInPMTiles(lon, lat, airportName = '', iata = '') {
        if (typeof pmtiles === 'undefined') return null;

        const url = document.getElementById('wiki-pmtiles-url')?.value.trim() || DEFAULT_PMTILES_URL;
        const archive = state.pmtilesArchive || new pmtiles.PMTiles(url);
        const header = state.pmtilesHeader || (await archive.getHeader());
        const metadata = await archive.getMetadata().catch(() => ({}));
        const vectorLayers = (metadata?.vector_layers || []).map((l) => l.id).filter(Boolean);
        const layerName =
            state.pmtilesSourceLayer ||
            vectorLayers.find((id) => /wiki|place|point|article/i.test(id)) ||
            vectorLayers[0] ||
            'wikipedia';

        if (!state.pmtilesArchive) {
            state.pmtilesArchive = archive;
            state.pmtilesHeader = header;
            state.pmtilesSourceLayer = layerName;
        }

        const { VectorTile, PbfCtor } = await ensureVectorTileDeps();
        const z = header.maxZoom ?? 12;
        const { x, y, n } = lonLatToTile(lon, lat, z);

        const scanTile = async (tx, ty) => {
            const res = await archive.getZxy(z, tx, ty);
            if (!res || !res.data) return [];
            const raw = await maybeGunzip(res.data);
            const tile = new VectorTile(new PbfCtor(new Uint8Array(raw)));
            const lyr = tile.layers[layerName] || Object.values(tile.layers)[0];
            if (!lyr) return [];

            const hits = [];
            for (let i = 0; i < lyr.length; i++) {
                const feat = lyr.feature(i);
                const props = feat.properties || {};
                if (!isAirportProps(props)) continue;

                const title = extractWikiTitle(props);
                if (!title) continue;

                const gj = feat.toGeoJSON(tx, ty, z);
                const pt = gj.geometry?.type === 'Point'
                    ? gj.geometry.coordinates
                    : gj.geometry?.type === 'MultiPoint'
                        ? gj.geometry.coordinates[0]
                        : null;
                if (!pt) continue;

                const distKm = haversineKm(lon, lat, pt[0], pt[1]);
                hits.push({
                    title,
                    lon: pt[0],
                    lat: pt[1],
                    pageId: props.page_id,
                    inlinks: Number(props.inlink_count || 0),
                    distKm
                });
            }
            return hits;
        };

        let candidates = await scanTile(x, y);

        const hasCloseHit = candidates.some((c) => c.distKm <= 12);
        if (!hasCloseHit) {
            const neighborJobs = [];
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    if (dx === 0 && dy === 0) continue;
                    const nx = ((x + dx) % n + n) % n;
                    const ny = y + dy;
                    if (ny >= 0 && ny < n) neighborJobs.push(scanTile(nx, ny));
                }
            }
            const extra = await Promise.all(neighborJobs);
            for (const list of extra) candidates.push(...list);
        }

        if (!candidates.length) return null;

        const nameTokens = new Set(
            `${airportName} ${iata}`.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3)
        );
        candidates.sort((a, b) => {
            const aMatch = a.distKm <= 5 && [...nameTokens].some((t) => a.title.toLowerCase().includes(t)) ? -1.5 : 0;
            const bMatch = b.distKm <= 5 && [...nameTokens].some((t) => b.title.toLowerCase().includes(t)) ? -1.5 : 0;
            return (a.distKm + aMatch) - (b.distKm + bMatch);
        });

        const best = candidates[0];
        return best.distKm <= 35 ? best : null;
    }

    function findClosestAirportInLoadedSource(lon, lat) {
        if (!map.getSource(SRC_PMTILES)) return null;
        try {
            const feats = map.querySourceFeatures(SRC_PMTILES, {
                sourceLayer: state.pmtilesSourceLayer || 'wikipedia'
            });
            let best = null;
            for (const f of feats) {
                const props = f.properties || {};
                if (!isAirportProps(props)) continue;
                const pt = f.geometry?.type === 'Point' ? f.geometry.coordinates : null;
                if (!pt) continue;
                const distKm = haversineKm(lon, lat, pt[0], pt[1]);
                if (distKm <= 35 && (!best || distKm < best.distKm)) {
                    best = {
                        title: extractWikiTitle(props),
                        lon: pt[0],
                        lat: pt[1],
                        pageId: props.page_id,
                        distKm
                    };
                }
            }
            return best;
        } catch {
            return null;
        }
    }

    function resolveEmbeddedAirportTitle(wikiSlug, iata) {
        let raw = typeof wikiSlug === 'string' ? wikiSlug.trim() : '';
        if (!raw && iata && typeof window !== 'undefined' && window.OPENFLIGHTS_DATA?.airports) {
            const code = String(iata).trim().toUpperCase();
            const rec = window.OPENFLIGHTS_DATA.airports[code];
            if (Array.isArray(rec) && typeof rec[6] === 'string') {
                raw = rec[6].trim();
            }
        }
        if (!raw) return '';

        const urlMatch = raw.match(/\/wiki\/([^?#]+)/i);
        if (urlMatch) {
            raw = urlMatch[1];
        } else {
            raw = raw.split('#')[0].split('?')[0];
        }

        try {
            raw = decodeURIComponent(raw);
        } catch {}

        return raw.replace(/^\/+|\/+$/g, '').replace(/_/g, ' ').trim();
    }

    function normalizeAirportMeta(airportName, iata, extraMeta) {
        const meta = extraMeta && typeof extraMeta === 'object' ? extraMeta : {};
        const upperCode = String(meta.code || iata || '').trim().toUpperCase();
        const ofRec = upperCode && typeof window !== 'undefined'
            ? window.OPENFLIGHTS_DATA?.airports?.[upperCode]
            : null;

        let nonstopFlights = null;
        if (meta.nonstopFlights !== null && meta.nonstopFlights !== undefined && Number.isFinite(Number(meta.nonstopFlights))) {
            nonstopFlights = Number(meta.nonstopFlights);
        } else if (Array.isArray(ofRec) && Number.isFinite(Number(ofRec[5]))) {
            nonstopFlights = Number(ofRec[5]);
        }

        return {
            name: String(meta.name || airportName || (Array.isArray(ofRec) ? ofRec[2] : '') || upperCode || 'Airport').trim(),
            code: upperCode,
            city: String(meta.city || (Array.isArray(ofRec) ? ofRec[3] : '') || '').trim(),
            country: String(meta.country || (Array.isArray(ofRec) ? ofRec[4] : '') || '').trim(),
            nonstopFlights,
            switchToWiki: meta.switchToWiki !== false
        };
    }

    function buildNonstopBannerHtml(airportMeta) {
        if (!airportMeta || !Number.isFinite(airportMeta.nonstopFlights)) return '';
        const count = airportMeta.nonstopFlights;
        const unit = count === 1 ? 'flight' : 'flights';
        const codeTag = airportMeta.code
            ? `<span class="font-mono-code font-bold text-sky-800">${escapeHtml(airportMeta.code)}</span> &middot; `
            : '';
        const clearRoutesBtn = typeof window.setOpenFlightsMode === 'function'
            ? `<button type="button" onclick="setOpenFlightsMode('airport', true)"
                    class="text-[10px] font-semibold text-sky-700 hover:text-sky-900 hover:underline shrink-0 cursor-pointer">
                    Clear routes
               </button>`
            : '';

        return `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-50 border border-sky-200/80 text-[11px] text-sky-900">
                <span class="flex items-center gap-1.5 font-medium">
                    <i class="fa-solid fa-plane-departure text-sky-600 text-[10px]"></i>
                    <span>${codeTag}Non-stop ${unit}: <b class="font-mono-code">${count.toLocaleString()}</b></span>
                </span>
                ${clearRoutesBtn}
            </div>
        `;
    }

    function renderAirportFallbackCard(container, airportMeta) {
        if (!container) return;
        const title = airportMeta.code && !airportMeta.name.toUpperCase().includes(airportMeta.code)
            ? `${airportMeta.code} — ${airportMeta.name}`
            : airportMeta.name;
        const locationLine = [airportMeta.city, airportMeta.country].filter(Boolean).join(', ');
        const nonstopHtml = buildNonstopBannerHtml(airportMeta);
        const searchUrl = `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(airportMeta.name)}`;

        container.innerHTML = `
            <div class="space-y-2">
                <div class="font-bold text-sm text-slate-900 leading-snug">${escapeHtml(title)}</div>
                ${locationLine ? `<div class="text-[11px] text-slate-500">${escapeHtml(locationLine)}</div>` : ''}
                ${nonstopHtml}
                <p class="text-[11px] text-slate-400">No Wikipedia summary available for this airport.</p>
                <div class="pt-0.5">
                    <a href="${escapeHtml(searchUrl)}" target="_blank" rel="noopener noreferrer"
                        class="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 hover:text-sky-700 hover:underline">
                        Search on Wikipedia
                        <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
                    </a>
                </div>
            </div>
        `;
        if (state.autoScrollSummary) scrollSummaryIntoView('smooth');
    }

    /**
     * Public hook for openflights.js airport clicks:
     *   openWikiForAirport(name, lon, lat, iata, wikiSlug, airportMeta)
     * Uses the embedded wikiSlug first, falls back to PMTiles/geosearch/name,
     * and if Wikipedia is unavailable shows the airport name + non-stop flight count.
     */
    window.openWikiForAirport = async function (airportName, lon, lat, iata = '', wikiSlug = '', extraMeta = null) {
        const airportMeta = normalizeAirportMeta(airportName, iata, extraMeta);

        revealSummaryCard(airportMeta.switchToWiki);

        const hasCoords = Number.isFinite(Number(lon)) && Number.isFinite(Number(lat));
        const numLon = Number(lon);
        const numLat = Number(lat);
        const coords = hasCoords ? [numLon, numLat] : null;

        if (coords && map.getSource(SRC_SELECTED)) {
            map.getSource(SRC_SELECTED).setData({
                type: 'FeatureCollection',
                features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: coords }, properties: { label: airportMeta.name } }]
            });
        }

        const body = document.getElementById('wiki-summary-body');
        const clearBtn = document.getElementById('wiki-clear-selection');
        if (clearBtn) clearBtn.classList.remove('hidden');
        setHeaderZoomTarget(null, null);
        if (!body) return;

        const reqId = ++state.activeReqId;
        state.activeArticle = null;

        const showLoading = (msg) => {
            body.innerHTML = `
                <div class="space-y-2">
                    <div class="font-bold text-slate-900 text-sm">${escapeHtml(airportMeta.name)}</div>
                    ${buildNonstopBannerHtml(airportMeta)}
                    <div class="text-[11px] text-slate-400">
                        <i class="fa-solid fa-spinner fa-spin mr-1"></i>${escapeHtml(msg)}
                    </div>
                </div>
            `;
        };

        const tryLoadTitle = async (candidateTitle, candidateCoords, pageId, sourceNote) => {
            if (!candidateTitle) return false;
            const slug = candidateTitle.replace(/ /g, '_');
            const data = await fetchWikiSummary(slug);
            if (reqId !== state.activeReqId) return true; // Superseded by newer click
            if (!data) return false;

            if (sourceNote) setMetaLine(sourceNote);
            const fallbackUrl = pageId
                ? `https://en.wikipedia.org/?curid=${encodeURIComponent(pageId)}`
                : `https://en.wikipedia.org/wiki/${encodeURIComponent(slug)}`;

            await hydrateWikiArticle(body, slug, candidateCoords || coords, data, fallbackUrl, reqId, airportMeta);
            return true;
        };

        // 1. Fast path: embedded Wikipedia slug from openflights_data.js or wiki_airports_data.js
        const embeddedTitle = resolveEmbeddedAirportTitle(wikiSlug, iata);
        if (embeddedTitle) {
            showLoading('Loading Wikipedia summary...');
            const ok = await tryLoadTitle(
                embeddedTitle,
                coords,
                undefined,
                `Airport matched from embedded database: "${embeddedTitle}"`
            );
            if (ok || reqId !== state.activeReqId) return;
        }

        // 2. Fallback: direct PMTiles tile lookup
        showLoading('Searching Wikipedia for this airport...');
        let match = null;
        if (hasCoords) {
            try {
                match = await findClosestAirportInPMTiles(numLon, numLat, airportMeta.name, airportMeta.code);
            } catch (err) {
                console.warn('Direct PMTiles airport tile lookup failed:', err);
            }
            if (reqId !== state.activeReqId) return;
            if (!match) {
                match = findClosestAirportInLoadedSource(numLon, numLat);
            }
        }

        if (match && match.title) {
            const ok = await tryLoadTitle(
                match.title,
                [match.lon, match.lat],
                match.pageId,
                `Airport matched in Wiki PMTiles: "${match.title}" (${match.distKm.toFixed(1)} km)`
            );
            if (ok || reqId !== state.activeReqId) return;
        }

        // 3. Fallback: English Wikipedia geosearch near the airport coordinates
        if (hasCoords) {
            try {
                const geoUrl =
                    `https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${numLat}|${numLon}&gsradius=5000&gslimit=10&format=json&origin=*`;
                const res = await fetch(geoUrl);
                if (reqId !== state.activeReqId) return;
                if (res.ok) {
                    const geoData = await res.json();
                    const hits = geoData.query?.geosearch || [];
                    const airportHit = hits.find((h) => AIRPORT_NAME_RE.test(h.title)) || hits[0];
                    if (airportHit?.title) {
                        const ok = await tryLoadTitle(
                            airportHit.title,
                            [airportHit.lon, airportHit.lat],
                            airportHit.pageid,
                            `Airport matched via Wikipedia geosearch: "${airportHit.title}"`
                        );
                        if (ok || reqId !== state.activeReqId) return;
                    }
                }
            } catch {}
        }

        // 4. Last Wikipedia attempt: direct airport name lookup
        if (airportMeta.name && airportMeta.name !== embeddedTitle) {
            const ok = await tryLoadTitle(
                airportMeta.name,
                coords,
                undefined,
                `Airport matched by name: "${airportMeta.name}"`
            );
            if (ok || reqId !== state.activeReqId) return;
        }

        // 5. Wikipedia unavailable: show airport name and non-stop flight count
        if (reqId !== state.activeReqId) return;
        setMetaLine(`Wikipedia summary unavailable for "${airportMeta.name}".`);
        renderAirportFallbackCard(body, airportMeta);
    };

    /*********************************************************************
     * 7. LAZY GEOPARQUET LOADER (DYNAMIC ESM IMPORT ON DEMAND)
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

            const titleCol  = findCol(['label', 'title', 'page_title', 'enwiki', 'name', 'wiki_title']);
            const geomCol   = findCol(['geometry', 'geom', 'wkb_geometry']);
            const latCol    = findCol(['lat', 'latitude', 'gt_lat', 'y']);
            const lonCol    = findCol(['lon', 'lng', 'longitude', 'gt_lon', 'x']);
            const qidCol    = findCol(['instance_of_qid']);
            const inlinkCol = findCol(['inlink_count', 'inlinks']);
            const pageIdCol = findCol(['page_id']);

            const neededCols = [titleCol, geomCol, latCol, lonCol, qidCol, inlinkCol, pageIdCol].filter(Boolean);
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
                        properties: {
                            label: title,
                            instance_of_qid: qidCol ? String(row[qidCol] ?? '') : '',
                            inlink_count: inlinkCol ? Number(row[inlinkCol] || 0) : 0,
                            page_id: pageIdCol ? row[pageIdCol] : undefined
                        },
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
            applyFilters(true);
        } catch (err) {
            setMetaLine(`GeoParquet error: ${err.message}`);
            if (typeof showStatus === 'function') showStatus(`Failed to query GeoParquet: ${err.message}`, true);
        }
    }

    /*********************************************************************
     * 8. PHOTO DETECTION, PIXEL ANALYSIS (B&W / LIMITED COLORS) & FALLBACK
     *********************************************************************/
    const pixelCheckCache = new Map();

    const PIXEL_RULES = {
        sampleSize: 48,
        maxTransparentRatio: 0.10,
        chromaThreshold: 20,
        minColoredRatio: 0.04,
        minAvgChroma: 8,
        maxUniqueColors: 24,
        maxSignificantColors: 10,
        maxTop5Share: 0.82
    };

    function normalizeProtoUrl(url) {
        if (!url) return '';
        return url.startsWith('//') ? 'https:' + url : url;
    }

    function isLikelyGraphic(urlOrTitle) {
        if (!urlOrTitle) return true;
        let decoded = urlOrTitle;
        try { decoded = decodeURIComponent(urlOrTitle); } catch {}
        if (GRAPHIC_EXT_RE.test(decoded)) return true;
        if (GRAPHIC_NAME_RE.test(decoded)) return true;
        if (/\.png(?:[?#]|$)/i.test(decoded) && !PHOTO_EXT_RE.test(decoded)) return true;
        return false;
    }

    function analyzeImagePixels(url) {
        if (!url) return Promise.resolve({ isPhoto: false, reason: 'missing' });
        if (pixelCheckCache.has(url)) return Promise.resolve(pixelCheckCache.get(url));

        return new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';

            const finish = (result) => {
                pixelCheckCache.set(url, result);
                resolve(result);
            };

            img.onload = () => {
                try {
                    const size = PIXEL_RULES.sampleSize;
                    const canvas = document.createElement('canvas');
                    canvas.width = size;
                    canvas.height = size;
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    ctx.imageSmoothingEnabled = false;
                    ctx.drawImage(img, 0, 0, size, size);

                    const { data } = ctx.getImageData(0, 0, size, size);
                    const totalPx = size * size;
                    const buckets = new Map();

                    let opaquePx = 0;
                    let transparentPx = 0;
                    let coloredPx = 0;
                    let chromaSum = 0;

                    for (let i = 0; i < data.length; i += 4) {
                        const r = data[i];
                        const g = data[i + 1];
                        const b = data[i + 2];
                        const a = data[i + 3];

                        if (a < 235) {
                            transparentPx++;
                            continue;
                        }
                        opaquePx++;

                        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
                        chromaSum += chroma;
                        if (chroma >= PIXEL_RULES.chromaThreshold) coloredPx++;

                        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
                        buckets.set(key, (buckets.get(key) || 0) + 1);
                    }

                    if (transparentPx / totalPx > PIXEL_RULES.maxTransparentRatio || opaquePx < 64) {
                        return finish({ isPhoto: false, reason: 'transparent-graphic', colors: buckets.size });
                    }

                    const coloredRatio = coloredPx / opaquePx;
                    const avgChroma = chromaSum / opaquePx;
                    if (coloredRatio < PIXEL_RULES.minColoredRatio || avgChroma < PIXEL_RULES.minAvgChroma) {
                        return finish({ isPhoto: false, reason: 'black-and-white', colors: buckets.size });
                    }

                    const counts = Array.from(buckets.values()).sort((a, b) => b - a);
                    const uniqueColors = counts.length;
                    const minBucket = opaquePx * 0.005;
                    const significantColors = counts.filter((c) => c >= minBucket).length;
                    const top5Share = counts.slice(0, 5).reduce((sum, c) => sum + c, 0) / opaquePx;

                    if (
                        uniqueColors <= PIXEL_RULES.maxUniqueColors ||
                        (significantColors <= PIXEL_RULES.maxSignificantColors && top5Share >= PIXEL_RULES.maxTop5Share)
                    ) {
                        return finish({ isPhoto: false, reason: 'limited-colors', colors: uniqueColors });
                    }

                    return finish({ isPhoto: true, reason: 'color-photo', colors: uniqueColors });
                } catch {
                    return finish({ isPhoto: true, reason: 'cors-unreadable' });
                }
            };

            img.onerror = () => finish({ isPhoto: false, reason: 'load-error' });
            img.src = url;
        });
    }

    function parseWikiLangSlug(rawSlug) {
        const str = String(rawSlug || '').trim();
        const m = str.match(/^(en|es|pt|fr):(.+)$/i);
        if (m) {
            return { lang: m[1].toLowerCase(), slug: m[2].trim().replace(/ /g, '_') };
        }
        return { lang: 'en', slug: str.replace(/ /g, '_') };
    }

    async function fetchArticlePhotoList(slug, lang = 'en') {
        const cacheKey = `${lang}:${slug}`;
        if (state.mediaCache.has(cacheKey)) return state.mediaCache.get(cacheKey);

        try {
            const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/media-list/${encodeURIComponent(slug)}`);
            if (!res.ok) return [];
            const payload = await res.json();
            const items = Array.isArray(payload.items) ? payload.items : [];

            const photos = [];
            const seenFiles = new Set();

            for (const item of items) {
                if (item.type !== 'image' || item.showInGallery === false) continue;
                const fileTitle = String(item.title || '');
                const cleanFile = fileTitle.replace(/^File:/i, '').trim();
                if (!cleanFile || seenFiles.has(cleanFile.toLowerCase())) continue;

                if (!PHOTO_EXT_RE.test(cleanFile) || GRAPHIC_NAME_RE.test(cleanFile)) continue;

                const srcset = Array.isArray(item.srcset) ? item.srcset : [];
                const pick = srcset.find((s) => s.scale === '2x') || srcset[srcset.length - 1] || srcset[0];
                const thumbUrl = normalizeProtoUrl(pick?.src || '');
                if (!thumbUrl) continue;

                const fullUrl =
                    `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(cleanFile.replace(/ /g, '_'))}?width=1600`;

                seenFiles.add(cleanFile.toLowerCase());
                photos.push({ thumbUrl, fullUrl, file: cleanFile });
                if (photos.length >= 8) break;
            }

            state.mediaCache.set(cacheKey, photos);
            return photos;
        } catch {
            return [];
        }
    }

    /*********************************************************************
     * 9. SIDEBAR WIKIPEDIA REST SUMMARY + UNCROPPED SMART PHOTO SWITCHER
     *********************************************************************/
    function extractWikiTitle(props) {
        const direct = props.label || props.title || props.page_title || props.enwiki || props.wiki_title || props.name;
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

    async function fetchWikiSummary(slug, lang = 'en') {
        if (!slug) return null;
        const cacheKey = `${lang}:${slug}`;
        if (state.summaryCache.has(cacheKey)) return state.summaryCache.get(cacheKey);
        try {
            const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(slug)}`);
            if (!res.ok) return null;
            const data = await res.json();
            if (!data || data.type === 'https://mediawiki.org/wiki/HyperSwitch/errors/not_found') {
                return null;
            }
            state.summaryCache.set(cacheKey, data);
            return data;
        } catch {
            return null;
        }
    }

    function setHeaderZoomTarget(lon, lat) {
        const zoomBtn = document.getElementById('wiki-zoom-selection');
        if (!zoomBtn) return;

        const valid =
            lon !== null && lon !== undefined && lon !== '' &&
            lat !== null && lat !== undefined && lat !== '' &&
            Number.isFinite(Number(lon)) && Number.isFinite(Number(lat));

        if (!valid) {
            zoomBtn.classList.add('hidden');
            zoomBtn.onclick = null;
            return;
        }

        const targetLon = Number(lon);
        const targetLat = Number(lat);
        zoomBtn.classList.remove('hidden');
        zoomBtn.onclick = () => {
            if (typeof flyToWatershedPoint === 'function') {
                flyToWatershedPoint(targetLon, targetLat);
            }
        };
    }

    function clearSelectedWikiRing() {
        if (typeof map !== 'undefined' && map && map.getSource(SRC_SELECTED)) {
            map.getSource(SRC_SELECTED).setData({ type: 'FeatureCollection', features: [] });
        }
    }

    function clearSelection() {
        state.activeReqId++;
        state.activeArticle = null;
        clearSelectedWikiRing();
        setHeaderZoomTarget(null, null);
        document.getElementById('wiki-clear-selection')?.classList.add('hidden');
        const body = document.getElementById('wiki-summary-body');
        if (body) {
            body.innerHTML = 'Click an airport, waterfall, dam, or Wiki-Place marker on the map to view its Wikipedia summary here.';
        }
        window.setInspectorMode('elevation');
    }

    async function hydrateWikiArticle(body, slug, coords, data, fallbackUrl, reqId, airportMeta = null, lang = 'en', waterfallMeta = null) {
        if (coords && map.getSource(SRC_SELECTED)) {
            map.getSource(SRC_SELECTED).setData({
                type: 'FeatureCollection',
                features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: coords }, properties: { label: data.title || slug } }]
            });
        }

        const leadThumb = normalizeProtoUrl(data.thumbnail?.source || '');
        const leadFull  = normalizeProtoUrl(data.originalimage?.source || leadThumb);
        const leadNameIsGraphic = !leadThumb || isLikelyGraphic(leadFull || leadThumb);

        const articleState = {
            slug,
            lang,
            data,
            fallbackUrl,
            airportMeta,
            waterfallMeta,
            photos: leadThumb ? [{ thumbUrl: leadThumb, fullUrl: leadFull }] : [],
            photoIdx: 0,
            mediaLoaded: false
        };
        state.activeArticle = articleState;

        renderSummaryCard(body, articleState);

        let needsReplacement = leadNameIsGraphic;
        if (!needsReplacement && leadThumb) {
            const check = await analyzeImagePixels(leadThumb);
            if (reqId !== state.activeReqId || state.activeArticle !== articleState) return;
            needsReplacement = !check.isPhoto;
        }

        if (needsReplacement) {
            const altPhotos = await fetchArticlePhotoList(slug, lang);
            if (reqId !== state.activeReqId || state.activeArticle !== articleState) return;
            articleState.mediaLoaded = true;

            const leadKey = leadFull.toLowerCase();
            const candidates = altPhotos.filter(
                (p) => p.fullUrl.toLowerCase() !== leadKey && p.thumbUrl.toLowerCase() !== leadThumb.toLowerCase()
            );

            let bestIdx = -1;
            const maxChecks = Math.min(candidates.length, 6);
            for (let i = 0; i < maxChecks; i++) {
                const res = await analyzeImagePixels(candidates[i].thumbUrl);
                if (reqId !== state.activeReqId || state.activeArticle !== articleState) return;
                if (res.isPhoto) {
                    bestIdx = i;
                    break;
                }
            }

            if (bestIdx !== -1) {
                const winner = candidates[bestIdx];
                const remaining = candidates.filter((_, idx) => idx !== bestIdx);
                articleState.photos = leadThumb
                    ? [winner, ...remaining, { thumbUrl: leadThumb, fullUrl: leadFull }]
                    : [winner, ...remaining];
                articleState.photoIdx = 0;
                renderSummaryCard(body, articleState);
            } else if (candidates.length && !leadThumb) {
                articleState.photos = candidates;
                articleState.photoIdx = 0;
                renderSummaryCard(body, articleState);
            }
        }
    }

    async function selectWikiFeature(title, coords, pageId, airportMeta = null) {
        if (!title) return;

        revealSummaryCard(!airportMeta || airportMeta.switchToWiki !== false);

        if (coords && map.getSource(SRC_SELECTED)) {
            map.getSource(SRC_SELECTED).setData({
                type: 'FeatureCollection',
                features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: coords }, properties: { label: title } }]
            });
        }

        const body = document.getElementById('wiki-summary-body');
        const clearBtn = document.getElementById('wiki-clear-selection');
        if (clearBtn) clearBtn.classList.remove('hidden');
        setHeaderZoomTarget(null, null);
        if (!body) return;

        const reqId = ++state.activeReqId;
        const slug = title.replace(/ /g, '_');
        const fallbackUrl = pageId
            ? `https://en.wikipedia.org/?curid=${encodeURIComponent(pageId)}`
            : `https://en.wikipedia.org/wiki/${encodeURIComponent(slug)}`;

        let data = state.summaryCache.get(`en:${slug}`);
        if (!data) {
            body.innerHTML = `
                <div class="space-y-2">
                    <div class="font-bold text-slate-900 text-sm">${escapeHtml(title)}</div>
                    ${buildNonstopBannerHtml(airportMeta)}
                    <div class="text-[11px] text-slate-400">
                        <i class="fa-solid fa-spinner fa-spin mr-1"></i>Loading Wikipedia summary...
                    </div>
                </div>
            `;
            data = await fetchWikiSummary(slug);
            if (reqId !== state.activeReqId) return;
            if (!data) {
                if (airportMeta) {
                    renderAirportFallbackCard(body, airportMeta);
                } else {
                    body.innerHTML = `
                        <div class="font-bold text-slate-900 text-sm">${escapeHtml(title)}</div>
                        <p class="text-xs text-slate-500 mt-1">Could not fetch summary right now.</p>
                        <a href="${escapeHtml(fallbackUrl)}" target="_blank" rel="noopener noreferrer"
                            class="inline-flex items-center gap-1 mt-2 text-xs font-semibold text-sky-600 hover:underline">
                            Open on Wikipedia <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
                        </a>
                    `;
                }
                return;
            }
        }

        await hydrateWikiArticle(body, slug, coords, data, fallbackUrl, reqId, airportMeta);
    }

    async function cycleNextPhoto() {
        const art = state.activeArticle;
        const body = document.getElementById('wiki-summary-body');
        if (!art || !body) return;

        if (!art.mediaLoaded) {
            const btn = document.getElementById('wiki-next-photo-btn');
            if (btn) btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
            const extra = await fetchArticlePhotoList(art.slug, art.lang || 'en');
            art.mediaLoaded = true;
            const seen = new Set(art.photos.map((p) => (p.file || p.thumbUrl).toLowerCase()));
            for (const p of extra) {
                const key = (p.file || p.thumbUrl).toLowerCase();
                if (!seen.has(key)) {
                    seen.add(key);
                    art.photos.push(p);
                }
            }
        }

        if (art.photos.length > 1) {
            art.photoIdx = (art.photoIdx + 1) % art.photos.length;
            renderSummaryCard(body, art);
        } else {
            const btn = document.getElementById('wiki-next-photo-btn');
            if (btn) btn.textContent = 'Only photo';
        }
    }

    function buildDamBannerHtml(damMeta, lang = 'en') {
        if (!damMeta) return '';
        const parts = [];
        if (damMeta.capacity_mw !== null && damMeta.capacity_mw !== undefined && Number.isFinite(Number(damMeta.capacity_mw))) {
            parts.push(`<b class="font-mono-code">${Number(damMeta.capacity_mw).toLocaleString()} MW</b>`);
        }
        if (damMeta.cap_mcm !== null && damMeta.cap_mcm !== undefined && Number(damMeta.cap_mcm) > 0) {
            const mcm = Number(damMeta.cap_mcm);
            const stTxt = mcm >= 1000
                ? `${(mcm >= 100000 ? Math.round(mcm / 1000).toLocaleString() : (mcm / 1000).toFixed(1).replace(/\.0$/, ''))} km&sup3;`
                : `${Math.round(mcm).toLocaleString()} MCM`;
            parts.push(`Storage: <b class="font-mono-code">${stTxt}</b>`);
        }
        if (damMeta.area_skm !== null && damMeta.area_skm !== undefined && Number(damMeta.area_skm) > 0) {
            parts.push(`Area: <b class="font-mono-code">${Number(damMeta.area_skm).toLocaleString()} km&sup2;</b>`);
        }
        if (damMeta.height_m !== null && damMeta.height_m !== undefined && Number.isFinite(Number(damMeta.height_m))) {
            parts.push(`Height: <b class="font-mono-code">${Number(damMeta.height_m)} m</b>`);
        }
        if (damMeta.year !== null && damMeta.year !== undefined && Number(damMeta.year) > 0) {
            parts.push(`Built: <b class="font-mono-code">${Math.round(Number(damMeta.year))}</b>`);
        }

        if (damMeta.hasStream) {
            const dis = Number(damMeta.dischargeCms);
            const up = Number(damMeta.uplandSkm);
            if (Number.isFinite(dis) && dis > 0) {
                parts.push(`Flow: <b class="font-mono-code">${dis.toLocaleString()} m&sup3;/s</b>`);
            }
            if (Number.isFinite(up) && up > 0) {
                parts.push(`Basin: <b class="font-mono-code">${up.toLocaleString()} km&sup2;</b>`);
            }
        }
        const subParts = [damMeta.country].filter(Boolean);
        if (damMeta.gdw_id) subParts.push(`GDW ${damMeta.gdw_id}`);
        const tierBadge = damMeta.tier
            ? `<span class="px-1 py-0.5 rounded bg-amber-500/20 text-amber-900 border border-amber-400/70 font-mono-code text-[9px] font-bold shrink-0">T${escapeHtml(damMeta.tier)}</span>`
            : '';
        const langBadge = lang && lang !== 'en' && damMeta.wikiSlug
            ? `<span class="px-1 py-0.5 rounded bg-teal-600 text-white font-mono-code text-[9px] font-bold uppercase shrink-0">${escapeHtml(lang)}</span>`
            : '';

        const rawUrl = String(damMeta.url || damMeta.URL || '').trim();
        const safeUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
        const urlHtml = safeUrl
            ? `<div class="pt-0.5">
                    <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer"
                        class="inline-flex items-center gap-1 text-[10px] font-semibold text-sky-700 hover:text-sky-900 hover:underline break-all">
                        Source link
                        <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i>
                    </a>
               </div>`
            : '';

        return `
            <div class="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200/90 text-[11px] text-slate-900 space-y-0.5">
                <div class="flex items-center gap-1.5 font-medium flex-wrap">
                    <span class="inline-block w-2.5 h-2.5 rounded-[2px] bg-slate-800 border border-amber-400 shrink-0"></span>
                    <span>${parts.length ? parts.join(' &middot; ') : 'Dam'}</span>
                    ${tierBadge}
                    ${langBadge}
                </div>
                ${subParts.length ? `<div class="text-[10px] text-slate-600">${escapeHtml(subParts.join(' · '))}</div>` : ''}
                ${urlHtml}
            </div>
        `;

    }






    function renderWaterfallFallbackCard(container, wfMeta, lang = 'en') {
        if (!container) return;
        const isDam = !!wfMeta.isDam;
        const label = isDam ? 'Dam' : 'Waterfall';
        const hasLinkedSlug = !isDam || !!String(wfMeta.wikiSlug || '').trim();
        const isUnnamed = /^Unnamed Dam\b/i.test(wfMeta.name || '');
        const msg = hasLinkedSlug
            ? 'No Wikipedia summary available right now.'
            : 'No Wikipedia article linked for this GDW barrier.';
        const searchHtml = isUnnamed ? '' : `
                <div class="pt-0.5">
                    <a href="${escapeHtml(`https://${lang}.wikipedia.org/w/index.php?search=${encodeURIComponent(wfMeta.name || label)}`)}" target="_blank" rel="noopener noreferrer"
                        class="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 hover:text-sky-700 hover:underline">
                        Search on Wikipedia
                        <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
                    </a>
                </div>`;
        container.innerHTML = `
            <div class="space-y-2">
                <div class="font-bold text-sm text-slate-900 leading-snug">${escapeHtml(wfMeta.name || label)}</div>
                ${buildWaterfallBannerHtml(wfMeta, lang)}
                <p class="text-[11px] text-slate-400">${msg}</p>
                ${searchHtml}
            </div>
        `;
        if (state.autoScrollSummary) scrollSummaryIntoView('smooth');
    }

    window.openWikiForDam = async function (damMeta) {
        if (!damMeta) return;
        const tagged = { ...damMeta, isDam: true };
        window.setInspectorMode('wiki');
        state.autoScrollSummary = true;
        if (typeof setLeftPanelCollapsed === 'function') setLeftPanelCollapsed(false);
        scrollSummaryIntoView('smooth');
        clearSelectedWikiRing();

        const body = document.getElementById('wiki-summary-body');
        const clearBtn = document.getElementById('wiki-clear-selection');
        if (clearBtn) clearBtn.classList.remove('hidden');
        setHeaderZoomTarget(tagged.lon, tagged.lat);
        if (!body) return;

        const reqId = ++state.activeReqId;
        state.activeArticle = null;

        // Skip Wikipedia fetch for GDW-only dams without a linked wikiSlug
        const rawSlug = String(tagged.wikiSlug || '').trim();
        if (!rawSlug) {
            renderWaterfallFallbackCard(body, tagged, 'en');
            return;
        }

        const { lang, slug } = parseWikiLangSlug(rawSlug);
        const bannerHtml = buildDamBannerHtml(tagged, lang);

        body.innerHTML = `
            <div class="space-y-2">
                <div class="font-bold text-slate-900 text-sm">${escapeHtml(tagged.name || 'Dam')}</div>
                ${bannerHtml}
                <div class="text-[11px] text-slate-400">
                    <i class="fa-solid fa-spinner fa-spin mr-1"></i>Loading Wikipedia summary...
                </div>
            </div>
        `;

        const data = await fetchWikiSummary(slug, lang);
        if (reqId !== state.activeReqId) return;
        if (!data) {
            renderWaterfallFallbackCard(body, tagged, lang);
            return;
        }

        const fallbackUrl = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(slug)}`;
        await hydrateWikiArticle(body, slug, null, data, fallbackUrl, reqId, null, lang, tagged);
    };



    function buildLakeBannerHtml(lakeMeta) {
        if (!lakeMeta) return '';
        const parts = [];
        if (lakeMeta.area_skm !== null && lakeMeta.area_skm !== undefined && Number(lakeMeta.area_skm) > 0) {
            parts.push(`Area: <b class="font-mono-code">${Number(lakeMeta.area_skm).toLocaleString()} km&sup2;</b>`);
        }
        return `
            <div class="px-2.5 py-1.5 rounded-lg bg-sky-50 border border-sky-200/90 text-[11px] text-slate-900">
                <div class="flex items-center gap-1.5 font-medium flex-wrap">
                    <span class="inline-block w-2.5 h-2.5 rounded-[2px] bg-sky-400 border border-sky-600 shrink-0"></span>
                    <span>${parts.length ? parts.join(' &middot; ') : 'Natural Lake'}</span>
                </div>
                <div class="text-[10px] text-slate-600 mt-0.5">HydroLAKES natural water body</div>
            </div>
        `;
    }

    window.openWikiForLake = function (lakeMeta) {
        if (!lakeMeta) return;
        window.setInspectorMode('wiki');
        state.autoScrollSummary = true;
        if (typeof setLeftPanelCollapsed === 'function') setLeftPanelCollapsed(false);
        scrollSummaryIntoView('smooth');
        clearSelectedWikiRing();

        const body = document.getElementById('wiki-summary-body');
        const clearBtn = document.getElementById('wiki-clear-selection');
        if (clearBtn) clearBtn.classList.remove('hidden');
        setHeaderZoomTarget(lakeMeta.lon, lakeMeta.lat);
        if (!body) return;

        ++state.activeReqId;
        state.activeArticle = null;

        const name = String(lakeMeta.name || 'Unnamed Lake').trim();
        const isNamed = !!lakeMeta.isNamed && !/^Unnamed Lake\b/i.test(name);
        const searchHtml = isNamed
            ? `<div class="pt-0.5">
                    <a href="${escapeHtml(`https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(name)}`)}" target="_blank" rel="noopener noreferrer"
                        class="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 hover:text-sky-700 hover:underline">
                        Search on Wikipedia
                        <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
                    </a>
                </div>`
            : `<p class="text-[11px] text-slate-400">No lake name recorded in HydroLAKES.</p>`;

        body.innerHTML = `
            <div class="space-y-2">
                <div class="font-bold text-sm text-slate-900 leading-snug">${escapeHtml(name)}</div>
                ${buildLakeBannerHtml(lakeMeta)}
                ${searchHtml}
            </div>
        `;
        if (state.autoScrollSummary) scrollSummaryIntoView('smooth');
    };


    function buildWaterfallBannerHtml(wfMeta, lang = 'en') {
        if (!wfMeta) return '';
        if (wfMeta.isDam) return buildDamBannerHtml(wfMeta, lang);

        const parts = [];
        if (wfMeta.height_m !== null && wfMeta.height_m !== undefined && Number.isFinite(Number(wfMeta.height_m))) {
            parts.push(`Height: <b class="font-mono-code">${Number(wfMeta.height_m)} m</b>`);
        }
        if (wfMeta.hasStream) {
            const dis = Number(wfMeta.dischargeCms);
            const up = Number(wfMeta.uplandSkm);
            if (Number.isFinite(dis) && dis > 0) {
                parts.push(`Flow: <b class="font-mono-code">${dis.toLocaleString()} m&sup3;/s</b>`);
            }
            if (Number.isFinite(up) && up > 0) {
                parts.push(`Basin: <b class="font-mono-code">${up.toLocaleString()} km&sup2;</b>`);
            }
        } else if (wfMeta.hasBasin) {
            parts.push('Enclosing basin');
        }
        const subParts = [wfMeta.country, wfMeta.type].filter(Boolean);
        const tierBadge = wfMeta.tier
            ? `<span class="px-1 py-0.5 rounded bg-cyan-600/15 text-cyan-800 border border-cyan-300 font-mono-code text-[9px] font-bold shrink-0">T${escapeHtml(wfMeta.tier)}</span>`
            : '';
        const langBadge = lang && lang !== 'en'
            ? `<span class="px-1 py-0.5 rounded bg-teal-600 text-white font-mono-code text-[9px] font-bold uppercase shrink-0">${escapeHtml(lang)}</span>`
            : '';

        return `
            <div class="px-2.5 py-1.5 rounded-lg bg-cyan-50 border border-cyan-200/80 text-[11px] text-cyan-950 space-y-0.5">
                <div class="flex items-center gap-1.5 font-medium flex-wrap">
                    <i class="fa-solid fa-droplet text-cyan-600 text-[10px]"></i>
                    <span>${parts.length ? parts.join(' &middot; ') : 'Waterfall'}</span>
                    ${tierBadge}
                    ${langBadge}
                </div>
                ${subParts.length ? `<div class="text-[10px] text-cyan-800/80">${escapeHtml(subParts.join(' · '))}</div>` : ''}
            </div>
        `;
    }

    

    

    window.openWikiForWaterfall = async function (wfMeta) {
        if (!wfMeta) return;
        window.setInspectorMode('wiki');
        state.autoScrollSummary = true;
        if (typeof setLeftPanelCollapsed === 'function') setLeftPanelCollapsed(false);
        scrollSummaryIntoView('smooth');
        clearSelectedWikiRing();

        const body = document.getElementById('wiki-summary-body');
        const clearBtn = document.getElementById('wiki-clear-selection');
        if (clearBtn) clearBtn.classList.remove('hidden');
        setHeaderZoomTarget(wfMeta.lon, wfMeta.lat);
        if (!body) return;

        const reqId = ++state.activeReqId;
        state.activeArticle = null;

        const { lang, slug } = parseWikiLangSlug(wfMeta.wikiSlug || wfMeta.name || '');
        const bannerHtml = buildWaterfallBannerHtml(wfMeta, lang);

        body.innerHTML = `
            <div class="space-y-2">
                <div class="font-bold text-slate-900 text-sm">${escapeHtml(wfMeta.name || 'Waterfall')}</div>
                ${bannerHtml}
                <div class="text-[11px] text-slate-400">
                    <i class="fa-solid fa-spinner fa-spin mr-1"></i>Loading Wikipedia summary...
                </div>
            </div>
        `;

        const data = await fetchWikiSummary(slug, lang);
        if (reqId !== state.activeReqId) return;
        if (!data) {
            renderWaterfallFallbackCard(body, wfMeta, lang);
            return;
        }

        const fallbackUrl = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(slug)}`;
        await hydrateWikiArticle(body, slug, null, data, fallbackUrl, reqId, null, lang, wfMeta);
    };

    function renderSummaryCard(container, art) {
        const { data, fallbackUrl, photos, photoIdx, airportMeta, waterfallMeta, lang = 'en' } = art;
        const displayTitle = data.title || 'Wikipedia Article';
        const extract = data.extract || 'No summary text available for this article.';
        const pageUrl = data.content_urls?.desktop?.page || fallbackUrl;
        const curPhoto = photos[photoIdx] || null;
        const topBannerHtml = buildNonstopBannerHtml(airportMeta) || buildWaterfallBannerHtml(waterfallMeta, lang);

        const thumbHtml = curPhoto ? `
            <div class="wiki-thumb-wrap group relative flex items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                <a href="${escapeHtml(curPhoto.fullUrl)}" target="_blank" rel="noopener noreferrer"
                    title="Click to open full-size image" class="block w-full">
                    <img id="wiki-active-thumb" crossorigin="anonymous" src="${escapeHtml(curPhoto.thumbUrl)}" alt="${escapeHtml(displayTitle)}" loading="lazy"
                        class="mx-auto block w-auto h-auto max-w-full max-h-56 object-contain transition-transform duration-200 group-hover:scale-[1.02]" />
                </a>
                <div class="absolute bottom-1.5 right-1.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button type="button" id="wiki-next-photo-btn" title="Try another photo from this article"
                        class="px-1.5 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 text-white text-[10px] font-medium cursor-pointer">
                        <i class="fa-solid fa-images mr-1"></i>${photos.length > 1 ? `Next (${photoIdx + 1}/${photos.length})` : 'Next photo'}
                    </button>
                    <a href="${escapeHtml(curPhoto.fullUrl)}" target="_blank" rel="noopener noreferrer"
                        class="px-1.5 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 text-white text-[10px] font-medium">
                        <i class="fa-solid fa-up-right-from-square"></i>
                    </a>
                </div>
            </div>
        ` : '';

        container.innerHTML = `
            <div class="space-y-2">
                ${topBannerHtml}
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

        document.getElementById('wiki-next-photo-btn')?.addEventListener('click', cycleNextPhoto);

        const imgEl = document.getElementById('wiki-active-thumb');
        if (imgEl) {
            const onSettled = () => {
                if (state.autoScrollSummary) scrollSummaryIntoView('smooth');
            };
            imgEl.addEventListener('load', onSettled);
            imgEl.addEventListener('error', () => {
                imgEl.closest('.wiki-thumb-wrap')?.remove();
                onSettled();
            });
            if (imgEl.complete) onSettled();
        }

        if (state.autoScrollSummary) scrollSummaryIntoView('smooth');
    }

    /*********************************************************************
     * 10. INITIALIZATION
     *********************************************************************/
    function init() {
        buildPanelUI();
        if (typeof map !== 'undefined' && map) {
            if (window.__mapLoaded || map.loaded()) {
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
