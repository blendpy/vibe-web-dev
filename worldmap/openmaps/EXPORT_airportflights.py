import csv
import io
import json
import os
import re
import threading
import urllib.parse
import urllib.request
import webbrowser
from collections import defaultdict
import tkinter as tk
from tkinter import messagebox, scrolledtext, ttk

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_URL = 'https://raw.githubusercontent.com/jpatokal/openflights/master/data'
REPO_WEB_URL = 'https://github.com/jpatokal/openflights/tree/master/data'
OURAIRPORTS_URL = 'https://davidmegginson.github.io/ourairports-data/airports.csv'
OURAIRPORTS_COUNTRIES_URL = 'https://davidmegginson.github.io/ourairports-data/countries.csv'

OUT_FILE = os.path.join(SCRIPT_DIR, 'airportflights_data.js')
EXTRA_OUT_FILE = os.path.join(SCRIPT_DIR, 'airportflights_minordata.js')
WIKI_CACHE_FILE = os.path.join(SCRIPT_DIR, 'airports_wiki_cache.json')

EXTRA_AIRPORT_FIELDS = ['lon', 'lat', 'name', 'city', 'country', 'type', 'iata', 'icao', 'wiki_slug']

OURAIRPORTS_TYPE_PRIORITY = {
    'large_airport': 5,
    'medium_airport': 4,
    'small_airport': 3,
    'seaplane_base': 2,
    'heliport': 1,
    'balloonport': 0,
    'closed': -1,
    'closed_airport': -1,
}


# ---------------------------------------------------------------------------
# Helpers: Wikipedia Slugs and Local Cache
# ---------------------------------------------------------------------------

def normalize_wiki_slug(value, require_en_url=False):
    """Normalize a Wikipedia URL, article title, or slug into a clean article slug."""
    if not value:
        return ''
    text = str(value).strip()
    if not text:
        return ''

    if re.match(r'^(?:https?://)?[a-z0-9.-]*wikipedia\.org/', text, re.IGNORECASE):
        url_str = text if re.match(r'^https?://', text, re.IGNORECASE) else 'https://' + text
        parsed = urllib.parse.urlparse(url_str)
        host = (parsed.netloc or '').lower()
        if require_en_url and host not in ('en.wikipedia.org', 'en.m.wikipedia.org', 'www.en.wikipedia.org'):
            return ''
        match = re.search(r'/wiki/([^?#]+)', parsed.path)
        if match:
            slug = urllib.parse.unquote(match.group(1))
        else:
            qs = urllib.parse.parse_qs(parsed.query)
            if 'title' in qs and qs['title']:
                slug = urllib.parse.unquote(qs['title'][0])
            else:
                return ''
    elif re.match(r'^https?://', text, re.IGNORECASE):
        return ''
    else:
        slug = urllib.parse.unquote(text.split('#', 1)[0].split('?', 1)[0])

    return slug.strip().strip('/').replace(' ', '_')


def wiki_url_from_slug(slug):
    clean = normalize_wiki_slug(slug)
    if not clean:
        return ''
    return 'https://en.wikipedia.org/wiki/' + urllib.parse.quote(clean, safe="/:()'-,._~")


def load_wiki_cache():
    if not os.path.isfile(WIKI_CACHE_FILE):
        return {}
    try:
        with open(WIKI_CACHE_FILE, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return {}
        cache = {}
        for iata, entry in raw.items():
            code = str(iata).strip().upper()
            if len(code) != 3:
                continue
            if isinstance(entry, str):
                cache[code] = {'slug': normalize_wiki_slug(entry), 'source': 'manual', 'manual': True}
            elif isinstance(entry, dict):
                cache[code] = {
                    'slug': normalize_wiki_slug(entry.get('slug', '')),
                    'source': str(entry.get('source', 'none') or 'none'),
                    'manual': bool(entry.get('manual', False)),
                }
        return cache
    except Exception:
        return {}


def save_wiki_cache(cache):
    tmp_path = WIKI_CACHE_FILE + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        json.dump(cache, f, indent=2, sort_keys=True, ensure_ascii=False)
        f.write('\n')
    os.replace(tmp_path, WIKI_CACHE_FILE)


# ---------------------------------------------------------------------------
# Downloads, OurAirports Matching & Extra Wiki Airports Extraction
# ---------------------------------------------------------------------------

def download_text(url, log_fn=print, timeout=45):
    log_fn(f'Downloading {url} ...')
    req = urllib.request.Request(url, headers={'User-Agent': 'OpenFlightsBuilder/2.1'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode('utf-8', errors='replace')


def download_csv_rows(filename, log_fn=print):
    text = download_text(f'{BASE_URL}/{filename}', log_fn=log_fn, timeout=30)
    rows = list(csv.reader(io.StringIO(text)))
    log_fn(f'  Loaded {len(rows):,} rows from {filename}')
    return rows


def download_ourairports_rows(log_fn=print):
    text = download_text(OURAIRPORTS_URL, log_fn=log_fn, timeout=45)
    rows = list(csv.DictReader(io.StringIO(text)))
    log_fn(f'  Loaded {len(rows):,} rows from OurAirports airports.csv')
    return rows


def download_ourairports_countries(log_fn=print):
    try:
        text = download_text(OURAIRPORTS_COUNTRIES_URL, log_fn=log_fn, timeout=30)
        countries = {}
        for row in csv.DictReader(io.StringIO(text)):
            code = (row.get('code') or '').strip().upper()
            name = (row.get('name') or '').strip()
            if code and name:
                countries[code] = name
        log_fn(f'  Loaded {len(countries):,} country names from OurAirports countries.csv')
        return countries
    except Exception as exc:
        log_fn(f'  WARNING: Could not load countries.csv ({exc}); using ISO country codes.')
        return {}


def match_via_ourairports(target_airports, airport_icao, oa_rows, log_fn=print):
    """Exact IATA/ICAO join against pre-loaded OurAirports airports.csv rows."""
    if not target_airports or not oa_rows:
        return {}

    log_fn(f'OurAirports lookup: Resolving {len(target_airports):,} airport(s)...')

    oa_by_iata = {}  # iata -> (priority_tuple, slug)
    oa_by_icao = {}  # icao -> (priority_tuple, slug)

    for row in oa_rows:
        slug = normalize_wiki_slug(row.get('wikipedia_link', ''), require_en_url=True)
        if not slug:
            continue

        atype = (row.get('type') or '').strip().lower()
        sched = 1 if (row.get('scheduled_service') or '').strip().lower() == 'yes' else 0
        prio = (OURAIRPORTS_TYPE_PRIORITY.get(atype, 0), sched)

        iata = (row.get('iata_code') or '').strip().upper()
        if len(iata) == 3:
            prev = oa_by_iata.get(iata)
            if prev is None or prio > prev[0]:
                oa_by_iata[iata] = (prio, slug)

        for col in ('icao_code', 'ident', 'gps_code'):
            code = (row.get(col) or '').strip().upper()
            if len(code) == 4:
                prev = oa_by_icao.get(code)
                if prev is None or prio > prev[0]:
                    oa_by_icao[code] = (prio, slug)

    log_fn(f'  Indexed {len(oa_by_iata):,} IATA and {len(oa_by_icao):,} ICAO Wikipedia links.')

    matched = {}
    for iata in target_airports:
        hit = oa_by_iata.get(iata)
        if hit:
            matched[iata] = hit[1]
            continue
        icao = airport_icao.get(iata, '')
        if icao and icao in oa_by_icao:
            matched[iata] = oa_by_icao[icao][1]

    log_fn(f'  Matched {len(matched):,} / {len(target_airports):,} airport(s) via OurAirports.')
    return matched


def build_extra_wiki_airports(
    oa_rows,
    countries_map,
    active_airports,
    active_icao_set,
    include_heliports=False,
    include_closed=False,
    log_fn=print,
):
    """
    Build a dictionary of OurAirports entries that have an English Wikipedia link
    and do not already exist in openflights_data.js.
    Keyed by unique OurAirports ident:
      ident: [lon, lat, name, city, country, type, iata, icao, wiki_slug]
    """
    active_iata_set = set(active_airports.keys())
    active_slug_set = {
        info[6].lower()
        for info in active_airports.values()
        if len(info) >= 7 and info[6]
    }

    # Deduplicate extra airports by lowercase wiki_slug, keeping highest priority row
    best_by_slug = {}
    skipped_in_openflights = 0
    skipped_by_type = 0
    skipped_invalid = 0

    for row in oa_rows:
        slug = normalize_wiki_slug(row.get('wikipedia_link', ''), require_en_url=True)
        if not slug:
            continue

        atype = (row.get('type') or '').strip().lower()
        is_closed = atype in ('closed', 'closed_airport')
        is_heli_or_balloon = atype in ('heliport', 'balloonport')

        if is_closed and not include_closed:
            skipped_by_type += 1
            continue
        if is_heli_or_balloon and not include_heliports:
            skipped_by_type += 1
            continue

        iata = (row.get('iata_code') or '').strip().upper()
        if len(iata) != 3:
            iata = ''

        icao = (row.get('icao_code') or '').strip().upper()
        if len(icao) != 4:
            icao = ''

        gps_code = (row.get('gps_code') or '').strip().upper()
        ident = (row.get('ident') or '').strip().upper()

        # Exclude airports already represented in openflights_data.js
        if (
            (iata and iata in active_iata_set)
            or (icao and icao in active_icao_set)
            or (ident and ident in active_icao_set)
            or (gps_code and gps_code in active_icao_set)
            or (slug.lower() in active_slug_set)
        ):
            skipped_in_openflights += 1
            continue

        try:
            lat = round(float(row.get('latitude_deg', '')), 4)
            lon = round(float(row.get('longitude_deg', '')), 4)
        except ValueError:
            skipped_invalid += 1
            continue

        name = (row.get('name') or '').strip()
        if not name or not ident:
            skipped_invalid += 1
            continue

        city = (row.get('municipality') or '').strip()
        iso_country = (row.get('iso_country') or '').strip().upper()
        country = countries_map.get(iso_country, iso_country)

        sched = 1 if (row.get('scheduled_service') or '').strip().lower() == 'yes' else 0
        has_codes = (1 if iata else 0) + (1 if icao else 0)
        prio = (OURAIRPORTS_TYPE_PRIORITY.get(atype, 0), sched, has_codes)

        slug_key = slug.lower()
        prev = best_by_slug.get(slug_key)
        record = [lon, lat, name, city, country, atype, iata, icao, slug]
        if prev is None or prio > prev[0]:
            best_by_slug[slug_key] = (prio, ident, record)

    # Order major airports first for readability and predictable sampling
    ordered_items = sorted(
        best_by_slug.values(),
        key=lambda item: (-item[0][0], -item[0][1], -item[0][2], item[1]),
    )

    extra_airports = {}
    type_counts = defaultdict(int)
    for _prio, ident, record in ordered_items:
        key = ident
        if key in extra_airports:
            suffix = 2
            while f'{ident}_{suffix}' in extra_airports:
                suffix += 1
            key = f'{ident}_{suffix}'
        extra_airports[key] = record
        type_counts[record[5]] += 1

    log_fn(
        f'Extra Wikipedia airports: {len(extra_airports):,} kept '
        f'(skipped {skipped_in_openflights:,} already in airportflights_data.js, '
        f'{skipped_by_type:,} excluded by type, {skipped_invalid:,} invalid).'
    )
    if type_counts:
        breakdown = ', '.join(f'{k}: {v:,}' for k, v in sorted(type_counts.items(), key=lambda kv: -kv[1]))
        log_fn(f'  Breakdown: {breakdown}')

    return {
        'fields': EXTRA_AIRPORT_FIELDS,
        'airports': extra_airports,
    }


# ---------------------------------------------------------------------------
# Payload I/O & Core Build Pipeline
# ---------------------------------------------------------------------------

def write_js_payload(file_path, global_var, payload, log_fn=None):
    if log_fn:
        log_fn(f'Writing {file_path} ...')
    tmp_path = file_path + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        f.write(f'window.{global_var} = ')
        json.dump(payload, f, separators=(',', ':'), ensure_ascii=False)
        f.write(';\n')
    os.replace(tmp_path, file_path)
    return os.path.getsize(file_path) / 1024.0


def write_openflights_js(payload, log_fn=None):
    return write_js_payload(OUT_FILE, 'OPENFLIGHTS_DATA', payload, log_fn=log_fn)


def write_extra_wiki_js(payload, log_fn=None):
    return write_js_payload(EXTRA_OUT_FILE, 'WIKI_AIRPORTS_DATA', payload, log_fn=log_fn)


def load_js_payload(file_path, global_var):
    if not os.path.isfile(file_path):
        return None
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            raw = f.read().strip()
        prefix = f'window.{global_var} ='
        if raw.startswith(prefix):
            raw = raw[len(prefix):].strip()
        if raw.endswith(';'):
            raw = raw[:-1].strip()
        payload = json.loads(raw)
        if not isinstance(payload, dict) or 'airports' not in payload:
            return None
        return payload
    except Exception:
        return None


def load_existing_payload():
    return load_js_payload(OUT_FILE, 'OPENFLIGHTS_DATA')


def inspect_existing_extra():
    payload = load_js_payload(EXTRA_OUT_FILE, 'WIKI_AIRPORTS_DATA')
    if not payload:
        return None
    return {
        'count': len(payload.get('airports', {})),
        'size_kb': os.path.getsize(EXTRA_OUT_FILE) / 1024.0,
    }


def compute_wiki_stats(airports, cache):
    total = len(airports)
    linked = 0
    manual = 0
    for iata, info in airports.items():
        entry = cache.get(iata)
        slug = entry['slug'] if entry is not None else (info[6] if len(info) >= 7 else '')
        if slug:
            linked += 1
        if entry and entry.get('manual'):
            manual += 1
    return total, linked, manual


def build_openflights_data(
    retry_unmatched=False,
    build_extra_js=True,
    include_heliports=False,
    include_closed=False,
    log_fn=print,
):
    airport_rows = download_csv_rows('airports.dat', log_fn=log_fn)
    route_rows = download_csv_rows('routes.dat', log_fn=log_fn)

    log_fn('Parsing airports with valid 3-letter IATA codes and coordinates...')
    all_airports = {}
    airport_icao = {}
    for row in airport_rows:
        if len(row) < 8:
            continue
        iata = row[4].strip().upper()
        if len(iata) != 3 or iata == r'\N':
            continue
        try:
            lat = round(float(row[6]), 4)
            lon = round(float(row[7]), 4)
        except ValueError:
            continue
        icao = row[5].strip().upper()
        if len(icao) == 4 and icao != r'\N':
            airport_icao[iata] = icao
        name = row[1].strip()
        city = row[2].strip()
        country = row[3].strip()
        all_airports[iata] = [lon, lat, name, city, country]

    log_fn(f'  Valid IATA airports parsed: {len(all_airports):,}')
    log_fn('Deduplicating undirected city-pair corridors and counting airlines...')

    pair_airlines = defaultdict(set)
    raw_valid_routes = 0

    for row in route_rows:
        if len(row) < 6:
            continue
        airline = row[0].strip().upper()
        src = row[2].strip().upper()
        dst = row[4].strip().upper()
        if src == dst or src not in all_airports or dst not in all_airports:
            continue
        raw_valid_routes += 1
        pair = (src, dst) if src < dst else (dst, src)
        pair_airlines[pair].add(airline)

    dest_count = defaultdict(int)
    for a, b in pair_airlines:
        dest_count[a] += 1
        dest_count[b] += 1

    # Active airports before Wikipedia enrichment
    active_base = {}
    for iata, info in all_airports.items():
        if dest_count[iata] > 0:
            active_base[iata] = info + [dest_count[iata]]

    # Load persistent Wikipedia cache and determine which airports need lookup
    wiki_cache = load_wiki_cache()
    log_fn(f'Loaded {len(wiki_cache):,} entries from {os.path.basename(WIKI_CACHE_FILE)}.')

    to_resolve = {}
    cached_hits = 0
    manual_locked = 0
    for iata, info in active_base.items():
        entry = wiki_cache.get(iata)
        if entry is None:
            to_resolve[iata] = info
        elif entry.get('manual'):
            manual_locked += 1
        elif entry.get('slug'):
            cached_hits += 1
        elif retry_unmatched:
            to_resolve[iata] = info
        else:
            cached_hits += 1

    log_fn(
        f'Wikipedia cache status: {cached_hits:,} reused, '
        f'{manual_locked:,} manual overrides protected, {len(to_resolve):,} to query.'
    )

    # Download OurAirports once if needed for Pass 1 OR for building wiki_airports_data.js
    oa_rows = None
    if to_resolve or build_extra_js:
        try:
            oa_rows = download_ourairports_rows(log_fn=log_fn)
        except Exception as exc:
            log_fn(f'  WARNING: Could not download OurAirports airports.csv: {exc}')

    if to_resolve and oa_rows:
        try:
            oa_matches = match_via_ourairports(to_resolve, airport_icao, oa_rows, log_fn=log_fn)
            for iata, slug in oa_matches.items():
                wiki_cache[iata] = {'slug': slug, 'source': 'ourairports', 'manual': False}
                to_resolve.pop(iata, None)
        except Exception as exc:
            log_fn(f'  WARNING: OurAirports lookup failed: {exc}')

    # Record remaining misses as checked so incremental runs skip them by default
    for iata in to_resolve:
        if iata not in wiki_cache or not wiki_cache[iata].get('manual'):
            wiki_cache[iata] = {'slug': '', 'source': 'none', 'manual': False}

    save_wiki_cache(wiki_cache)
    log_fn(f'Saved {WIKI_CACHE_FILE} ({len(wiki_cache):,} entries).')

    # Assemble final 7-element active airport records
    active_airports = {}
    for iata, info in active_base.items():
        slug = wiki_cache.get(iata, {}).get('slug', '')
        active_airports[iata] = info + [slug]

    routes_list = [
        [a, b, len(airlines)]
        for (a, b), airlines in sorted(pair_airlines.items(), key=lambda kv: -len(kv[1]))
    ]

    payload = {
        'airports': active_airports,
        'routes': routes_list,
    }

    size_kb = write_openflights_js(payload, log_fn=log_fn)
    inactive_skipped = len(all_airports) - len(active_airports)
    total_active, wiki_linked, manual_count = compute_wiki_stats(active_airports, wiki_cache)

    log_fn(f'Saved {OUT_FILE} ({size_kb:,.1f} KB)')
    log_fn(f'Active airports: {total_active:,} (skipped {inactive_skipped:,} without scheduled routes)')
    log_fn(f'Wikipedia links: {wiki_linked:,} / {total_active:,} ({manual_count:,} manual overrides)')
    log_fn(f'Unique corridors: {len(routes_list):,} (from {raw_valid_routes:,} route rows)')

    # Build optional extra Wikipedia airports JS (not present in airportflights_data.js)
    extra_count = None
    extra_size_kb = None
    if build_extra_js and oa_rows:
        countries_map = download_ourairports_countries(log_fn=log_fn)
        active_icao_set = {airport_icao[iata] for iata in active_airports if iata in airport_icao}
        extra_payload = build_extra_wiki_airports(
            oa_rows=oa_rows,
            countries_map=countries_map,
            active_airports=active_airports,
            active_icao_set=active_icao_set,
            include_heliports=include_heliports,
            include_closed=include_closed,
            log_fn=log_fn,
        )
        extra_size_kb = write_extra_wiki_js(extra_payload, log_fn=log_fn)
        extra_count = len(extra_payload['airports'])
        log_fn(f'Saved {EXTRA_OUT_FILE} ({extra_size_kb:,.1f} KB, {extra_count:,} extra airports)')

    return {
        'payload': payload,
        'wiki_cache': wiki_cache,
        'out_file': OUT_FILE,
        'size_kb': size_kb,
        'total_parsed_airports': len(all_airports),
        'active_airports': total_active,
        'inactive_skipped': inactive_skipped,
        'raw_valid_routes': raw_valid_routes,
        'unique_corridors': len(routes_list),
        'wiki_linked': wiki_linked,
        'manual_overrides': manual_count,
        'extra_count': extra_count,
        'extra_size_kb': extra_size_kb,
    }


# ---------------------------------------------------------------------------
# Modal Dialog: Manual Wikipedia Link Override Editor
# ---------------------------------------------------------------------------

class WikiOverrideDialog(tk.Toplevel):
    def __init__(self, parent, iata, info, cache_entry):
        super().__init__(parent)
        self.title(f'Edit Wikipedia Link — {iata}')
        self.resizable(False, False)
        self.transient(parent)
        self.grab_set()

        self.iata = iata
        self.info = info
        self.result = None

        lon, lat, name, city, country = info[0], info[1], info[2], info[3], info[4]
        cur_slug = cache_entry.get('slug', '') if cache_entry else (info[6] if len(info) >= 7 else '')
        cur_source = cache_entry.get('source', 'none') if cache_entry else ('embedded' if cur_slug else 'none')

        body = ttk.Frame(self, padding=14)
        body.pack(fill='both', expand=True)

        ttk.Label(
            body,
            text=f'{iata} — {name}',
            font=('TkDefaultFont', 11, 'bold'),
        ).pack(anchor='w')

        ttk.Label(
            body,
            text=f'{city}, {country}   •   Lat {lat:.4f}, Lon {lon:.4f}   •   Source: {cur_source}',
            foreground='#475569',
        ).pack(anchor='w', pady=(2, 10))

        ttk.Label(
            body,
            text='Wikipedia Article Slug or Full English Wikipedia URL:',
            font=('TkDefaultFont', 9, 'bold'),
        ).pack(anchor='w')

        self.slug_var = tk.StringVar(value=cur_slug)
        self.slug_entry = ttk.Entry(body, textvariable=self.slug_var, width=64)
        self.slug_entry.pack(fill='x', pady=(4, 4))
        self.slug_entry.focus_set()
        self.slug_entry.selection_range(0, 'end')

        self.preview_lbl = ttk.Label(body, text='', foreground='#0284c7')
        self.preview_lbl.pack(anchor='w', pady=(0, 8))
        self.slug_var.trace_add('write', lambda *_: self._update_preview())
        self._update_preview()

        self.manual_var = tk.BooleanVar(value=True)
        ttk.Checkbutton(
            body,
            text='Lock as manual override (protect from automated OurAirports rebuilds)',
            variable=self.manual_var,
        ).pack(anchor='w', pady=(0, 12))

        helper_row = ttk.Frame(body)
        helper_row.pack(fill='x', pady=(0, 10))

        ttk.Button(
            helper_row,
            text='Test / Open in Browser',
            command=self._open_in_browser,
        ).pack(side='left')

        ttk.Button(
            helper_row,
            text='Search Wikipedia',
            command=self._search_wikipedia,
        ).pack(side='left', padx=(6, 0))

        ttk.Button(
            helper_row,
            text='Clear Link',
            command=lambda: self.slug_var.set(''),
        ).pack(side='left', padx=(6, 0))

        ttk.Button(
            helper_row,
            text='Unlock / Reset to Auto',
            command=self._reset_auto,
        ).pack(side='right')

        ttk.Separator(body, orient='horizontal').pack(fill='x', pady=(0, 10))

        btn_row = ttk.Frame(body)
        btn_row.pack(fill='x')

        ttk.Button(btn_row, text='Cancel', command=self.destroy).pack(side='right')
        ttk.Button(btn_row, text='Save Override', command=self._save).pack(side='right', padx=(0, 8))

        self.bind('<Return>', lambda _e: self._save())
        self.bind('<Escape>', lambda _e: self.destroy())

        self.update_idletasks()
        px = parent.winfo_rootx() + (parent.winfo_width() - self.winfo_width()) // 2
        py = parent.winfo_rooty() + (parent.winfo_height() - self.winfo_height()) // 2
        self.geometry(f'+{max(20, px)}+{max(20, py)}')

    def _update_preview(self):
        raw = self.slug_var.get().strip()
        if not raw:
            self.preview_lbl.configure(text='Normalized slug: (empty — no Wikipedia link)', foreground='#64748b')
            return
        slug = normalize_wiki_slug(raw, require_en_url=False)
        if slug:
            self.preview_lbl.configure(text=f'Normalized slug: {slug}', foreground='#0284c7')
        else:
            self.preview_lbl.configure(text='Invalid URL — paste a Wikipedia URL or article title/slug', foreground='#b91c1c')

    def _open_in_browser(self):
        slug = normalize_wiki_slug(self.slug_var.get(), require_en_url=False)
        if slug:
            webbrowser.open(wiki_url_from_slug(slug))
        else:
            self._search_wikipedia()

    def _search_wikipedia(self):
        query = urllib.parse.quote(f'{self.info[2]} {self.iata} airport')
        webbrowser.open(f'https://en.wikipedia.org/w/index.php?search={query}')

    def _reset_auto(self):
        self.result = {'action': 'reset'}
        self.destroy()

    def _save(self):
        raw = self.slug_var.get().strip()
        slug = normalize_wiki_slug(raw, require_en_url=False) if raw else ''
        if raw and not slug:
            messagebox.showwarning(
                'Invalid Wikipedia Link',
                'Please enter an English Wikipedia URL, article title, or slug (or leave blank to clear).',
                parent=self,
            )
            return
        self.result = {
            'action': 'save',
            'slug': slug,
            'manual': bool(self.manual_var.get()),
        }
        self.destroy()


# ---------------------------------------------------------------------------
# Main GUI Application
# ---------------------------------------------------------------------------

class OpenFlightsBuilderApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('OpenFlights Airports, Routes & Wikipedia Link Builder')
        self.geometry('980x750')
        self.minsize(840, 650)

        self.is_running = False
        self.payload = None
        self.wiki_cache = load_wiki_cache()
        self.last_build_meta = {}
        self.ranked_airports = []  # [(rank, iata, info), ...]

        self._build_ui()
        self.show_setup_view()
        self._load_existing_summary()

    def _build_ui(self):
        self.main = ttk.Frame(self, padding=12)
        self.main.pack(fill='both', expand=True)

        # ===================================================================
        # VIEW 1: OVERVIEW, WIKIPEDIA CACHE & MANUAL EDITOR
        # ===================================================================
        self.setup_container = ttk.Frame(self.main)

        # --- 1. Data Sources ---
        src_frame = ttk.LabelFrame(
            self.setup_container,
            text='Data Sources & Wikipedia Link Enrichment (Standard Library Only)',
            padding=10,
        )
        src_frame.pack(fill='x', pady=(0, 8))

        src_desc = (
            'Builds airportflights_data.js (IATA: [lon, lat, name, city, country, dest_count, wiki_slug]) '
            'and caches Wikipedia slugs in airports_wiki_cache.json so manual edits survive rebuilds:\n'
            '  • Base Network — OpenFlights airports.dat & routes.dat (active IATA airports + undirected corridors).\n'
            '  • Wikipedia Links — Exact IATA/ICAO join against public-domain OurAirports airports.csv.\n'
            '  • Extra Wikipedia Airports — Optional wiki_airports_data.js (window.WIKI_AIRPORTS_DATA) containing '
            'OurAirports entries with English Wikipedia links not already present in airportflights_data.js.'
        )
        ttk.Label(src_frame, text=src_desc, justify='left', wraplength=920).pack(anchor='w')

        opts_row1 = ttk.Frame(src_frame)
        opts_row1.pack(fill='x', pady=(8, 0))

        self.retry_unmatched_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(
            opts_row1,
            text='Retry previously unmatched OpenFlights airports',
            variable=self.retry_unmatched_var,
        ).pack(side='left')

        link_lbl = tk.Label(
            opts_row1,
            text='OpenFlights Repo',
            fg='#0284c7',
            cursor='hand2',
            font=('TkDefaultFont', 9, 'underline'),
        )
        link_lbl.pack(side='right')
        link_lbl.bind('<Button-1>', lambda _e: webbrowser.open(REPO_WEB_URL))

        opts_row2 = ttk.Frame(src_frame)
        opts_row2.pack(fill='x', pady=(4, 0))

        self.build_extra_var = tk.BooleanVar(value=True)
        ttk.Checkbutton(
            opts_row2,
            text='Also generate wiki_airports_data.js (extra Wikipedia airports)',
            variable=self.build_extra_var,
            command=self._sync_extra_option_states,
        ).pack(side='left')

        self.include_heliports_var = tk.BooleanVar(value=False)
        self.heliports_chk = ttk.Checkbutton(
            opts_row2,
            text='Include heliports/balloonports',
            variable=self.include_heliports_var,
        )
        self.heliports_chk.pack(side='left', padx=(14, 0))

        self.include_closed_var = tk.BooleanVar(value=False)
        self.closed_chk = ttk.Checkbutton(
            opts_row2,
            text='Include closed airports',
            variable=self.include_closed_var,
        )
        self.closed_chk.pack(side='left', padx=(12, 0))

        # --- 2. Active Airports & Manual Wikipedia Override Editor ---
        stats_frame = ttk.LabelFrame(
            self.setup_container,
            text='Active Airports & Wikipedia Link Editor (double-click any row to edit/lock override)',
            padding=10,
        )
        stats_frame.pack(fill='both', expand=True, pady=(0, 10))

        self.file_status_lbl = ttk.Label(
            stats_frame,
            text='Checking for existing airportflights_data.js...',
            font=('TkDefaultFont', 9, 'bold'),
        )
        self.file_status_lbl.pack(anchor='w')

        self.metrics_lbl = ttk.Label(stats_frame, text='', foreground='#334155')
        self.metrics_lbl.pack(anchor='w', pady=(2, 8))

        # Filter & Editor Toolbar
        filter_row = ttk.Frame(stats_frame)
        filter_row.pack(fill='x', pady=(0, 8))

        ttk.Label(filter_row, text='Search:').pack(side='left')
        self.search_var = tk.StringVar()
        self.search_var.trace_add('write', lambda *_: self._refresh_table())
        ttk.Entry(filter_row, textvariable=self.search_var, width=28).pack(side='left', padx=(4, 10))

        ttk.Label(filter_row, text='Filter:').pack(side='left')
        self.filter_mode_var = tk.StringVar(value='All Airports')
        filter_combo = ttk.Combobox(
            filter_row,
            textvariable=self.filter_mode_var,
            state='readonly',
            width=18,
            values=('All Airports', 'Missing Wiki Link', 'Manual Overrides', 'Has Wiki Link', 'Top 50 Hubs'),
        )
        filter_combo.pack(side='left', padx=(4, 10))
        filter_combo.bind('<<ComboboxSelected>>', lambda _e: self._refresh_table())

        self.shown_count_lbl = ttk.Label(filter_row, text='', foreground='#64748b')
        self.shown_count_lbl.pack(side='left')

        self.open_wiki_btn = ttk.Button(
            filter_row,
            text='Open Wiki',
            command=self._open_selected_wiki,
            state='disabled',
        )
        self.open_wiki_btn.pack(side='right')

        self.edit_wiki_btn = ttk.Button(
            filter_row,
            text='Edit Wiki Link...',
            command=self._edit_selected_airport,
            state='disabled',
        )
        self.edit_wiki_btn.pack(side='right', padx=(0, 6))

        # Scrollable Active Airports Table
        tree_wrap = ttk.Frame(stats_frame)
        tree_wrap.pack(fill='both', expand=True)

        cols = ('rank', 'iata', 'name', 'city', 'country', 'dests', 'wiki_slug', 'wiki_src')
        self.hubs_tree = ttk.Treeview(tree_wrap, columns=cols, show='headings', height=12)
        self.hubs_tree.heading('rank', text='#')
        self.hubs_tree.heading('iata', text='IATA')
        self.hubs_tree.heading('name', text='Airport Name')
        self.hubs_tree.heading('city', text='City')
        self.hubs_tree.heading('country', text='Country')
        self.hubs_tree.heading('dests', text='Dests')
        self.hubs_tree.heading('wiki_slug', text='Wikipedia Slug')
        self.hubs_tree.heading('wiki_src', text='Source')

        self.hubs_tree.column('rank', width=40, anchor='center', stretch=False)
        self.hubs_tree.column('iata', width=50, anchor='center', stretch=False)
        self.hubs_tree.column('name', width=210, anchor='w')
        self.hubs_tree.column('city', width=110, anchor='w')
        self.hubs_tree.column('country', width=105, anchor='w')
        self.hubs_tree.column('dests', width=54, anchor='e', stretch=False)
        self.hubs_tree.column('wiki_slug', width=230, anchor='w')
        self.hubs_tree.column('wiki_src', width=92, anchor='center', stretch=False)

        self.hubs_tree.tag_configure('manual', foreground='#1d4ed8')
        self.hubs_tree.tag_configure('missing', foreground='#b45309')

        tree_scroll_y = ttk.Scrollbar(tree_wrap, orient='vertical', command=self.hubs_tree.yview)
        tree_scroll_x = ttk.Scrollbar(tree_wrap, orient='horizontal', command=self.hubs_tree.xview)
        self.hubs_tree.configure(yscrollcommand=tree_scroll_y.set, xscrollcommand=tree_scroll_x.set)

        self.hubs_tree.grid(row=0, column=0, sticky='nsew')
        tree_scroll_y.grid(row=0, column=1, sticky='ns')
        tree_scroll_x.grid(row=1, column=0, sticky='ew')
        tree_wrap.rowconfigure(0, weight=1)
        tree_wrap.columnconfigure(0, weight=1)

        self.hubs_tree.bind('<Double-1>', lambda _e: self._edit_selected_airport())
        self.hubs_tree.bind('<Return>', lambda _e: self._edit_selected_airport())
        self.hubs_tree.bind('<<TreeviewSelect>>', lambda _e: self._on_tree_select())

        # --- 3. Bottom Action Row ---
        act_row = ttk.Frame(self.setup_container)
        act_row.pack(fill='x')

        self.run_btn = ttk.Button(
            act_row,
            text='Download & Build JS Files',
            command=self.start_build,
        )
        self.run_btn.pack(side='left')

        self.reexport_btn = ttk.Button(
            act_row,
            text='Re-export JS from Cache',
            command=self._reexport_from_cache,
            state='disabled',
        )
        self.reexport_btn.pack(side='left', padx=(8, 0))

        ttk.Label(
            act_row,
            text=(
                f'Targets: {os.path.basename(OUT_FILE)}  •  '
                f'{os.path.basename(EXTRA_OUT_FILE)}  •  '
                f'{os.path.basename(WIKI_CACHE_FILE)}'
            ),
            foreground='#64748b',
        ).pack(side='right')

        # ===================================================================
        # VIEW 2: PROCESSING LOG (visible during build / build error)
        # ===================================================================
        self.log_container = ttk.Frame(self.main)

        log_top = ttk.Frame(self.log_container)
        log_top.pack(fill='x', pady=(0, 8))

        self.log_status_lbl = ttk.Label(
            log_top,
            text='Building airport JS datasets and resolving Wikipedia links...',
            font=('TkDefaultFont', 10, 'bold'),
        )
        self.log_status_lbl.pack(side='left')

        self.back_btn = ttk.Button(
            log_top,
            text='Back to Overview',
            command=self.show_setup_view,
            state='disabled',
        )
        self.back_btn.pack(side='right')

        self.progress = ttk.Progressbar(self.log_container, mode='indeterminate')
        self.progress.pack(fill='x', pady=(0, 8))

        log_frame = ttk.LabelFrame(self.log_container, text='Processing Log', padding=6)
        log_frame.pack(fill='both', expand=True)

        self.log_box = scrolledtext.ScrolledText(log_frame, height=20, state='disabled', wrap='word')
        self.log_box.pack(fill='both', expand=True)

        self._sync_extra_option_states()

    def _sync_extra_option_states(self):
        state = 'normal' if self.build_extra_var.get() else 'disabled'
        self.heliports_chk.configure(state=state)
        self.closed_chk.configure(state=state)

    # --- View Switching & Logging ---

    def show_setup_view(self):
        self.log_container.pack_forget()
        self.setup_container.pack(fill='both', expand=True)

    def show_log_view(self):
        self.setup_container.pack_forget()
        self.log_container.pack(fill='both', expand=True)

    def clear_log(self):
        self.log_box.configure(state='normal')
        self.log_box.delete('1.0', 'end')
        self.log_box.configure(state='disabled')

    def log(self, message):
        def _append():
            self.log_box.configure(state='normal')
            self.log_box.insert('end', message + '\n')
            self.log_box.see('end')
            self.log_box.configure(state='disabled')
        self.after(0, _append)

    # --- Data Loading, Metrics & Table Refresh ---

    def _load_existing_summary(self):
        payload = load_existing_payload()
        extra_info = inspect_existing_extra()
        self.wiki_cache = load_wiki_cache()
        if payload:
            self.payload = payload
            self.last_build_meta = {
                'size_kb': os.path.getsize(OUT_FILE) / 1024.0,
                'from_existing': True,
                'extra_count': extra_info['count'] if extra_info else None,
                'extra_size_kb': extra_info['size_kb'] if extra_info else None,
            }
            self._rebuild_ranked_index()
            self._update_metrics_labels()
            self._refresh_table()
            self.reexport_btn.configure(state='normal')
        else:
            self.file_status_lbl.configure(
                text='Status: airportflights_data.js has not been built yet.',
                foreground='#b45309',
            )
            self.metrics_lbl.configure(
                text='Click "Download & Build JS Files" below to generate the datasets and Wikipedia cache.'
            )
            self.reexport_btn.configure(state='disabled')

    def _rebuild_ranked_index(self):
        if not self.payload:
            self.ranked_airports = []
            return
        airports = self.payload.get('airports', {})
        ordered = sorted(
            ((iata, info) for iata, info in airports.items() if len(info) >= 6),
            key=lambda kv: (-int(kv[1][5]), kv[0]),
        )
        self.ranked_airports = [(idx, iata, info) for idx, (iata, info) in enumerate(ordered, start=1)]

    def _get_airport_wiki_display(self, iata, info):
        entry = self.wiki_cache.get(iata)
        if entry is not None:
            slug = entry.get('slug', '')
            src = entry.get('source', 'none')
            is_manual = bool(entry.get('manual', False))
            src_label = 'manual ★' if is_manual else src
            return slug, src_label, is_manual
        embedded = info[6] if len(info) >= 7 else ''
        return embedded, ('embedded' if embedded else 'none'), False

    def _update_metrics_labels(self):
        if not self.payload:
            return
        airports = self.payload.get('airports', {})
        routes = self.payload.get('routes', [])
        size_kb = self.last_build_meta.get('size_kb', 0.0)
        tag = 'Existing files loaded' if self.last_build_meta.get('from_existing') else 'Build complete'

        status_parts = [
            f'{tag}: {os.path.basename(OUT_FILE)} ({size_kb:,.1f} KB)',
            f'Cache: {len(self.wiki_cache):,} entries',
        ]
        if self.last_build_meta.get('extra_count') is not None:
            status_parts.append(
                f'{os.path.basename(EXTRA_OUT_FILE)}: '
                f'{self.last_build_meta["extra_count"]:,} airports ({self.last_build_meta["extra_size_kb"]:,.1f} KB)'
            )

        self.file_status_lbl.configure(text='   •   '.join(status_parts), foreground='#15803d')

        total, linked, manual = compute_wiki_stats(airports, self.wiki_cache)
        pct = (100.0 * linked / total) if total else 0.0
        parts = [
            f'Active Airports: {total:,}',
            f'Unique Corridors: {len(routes):,}',
            f'Wiki Links: {linked:,} / {total:,} ({pct:.1f}%)',
            f'Manual Overrides: {manual:,}',
        ]
        if self.last_build_meta.get('inactive_skipped') is not None:
            parts.append(f'Inactive Skipped: {self.last_build_meta["inactive_skipped"]:,}')

        self.metrics_lbl.configure(text='   •   '.join(parts))

    def _refresh_table(self, keep_iata=None):
        query = self.search_var.get().strip().lower()
        mode = self.filter_mode_var.get()

        for item in self.hubs_tree.get_children():
            self.hubs_tree.delete(item)

        shown = 0
        for rank, iata, info in self.ranked_airports:
            slug, src_label, is_manual = self._get_airport_wiki_display(iata, info)

            if mode == 'Missing Wiki Link' and slug:
                continue
            elif mode == 'Manual Overrides' and not is_manual:
                continue
            elif mode == 'Has Wiki Link' and not slug:
                continue
            elif mode == 'Top 50 Hubs' and rank > 50:
                continue

            if query:
                haystack = f'{iata} {info[2]} {info[3]} {info[4]} {slug} {src_label}'.lower()
                if query not in haystack:
                    continue

            tags = ()
            if is_manual:
                tags = ('manual',)
            elif not slug:
                tags = ('missing',)

            self.hubs_tree.insert(
                '',
                'end',
                iid=iata,
                values=(rank, iata, info[2], info[3], info[4], f'{int(info[5]):,}', slug, src_label),
                tags=tags,
            )
            shown += 1

        self.shown_count_lbl.configure(text=f'Showing {shown:,} of {len(self.ranked_airports):,}')

        if keep_iata and self.hubs_tree.exists(keep_iata):
            self.hubs_tree.selection_set(keep_iata)
            self.hubs_tree.see(keep_iata)
        self._on_tree_select()

    def _on_tree_select(self):
        sel = self.hubs_tree.selection()
        if not sel or not self.payload:
            self.edit_wiki_btn.configure(state='disabled')
            self.open_wiki_btn.configure(state='disabled')
            return
        iata = sel[0]
        info = self.payload.get('airports', {}).get(iata)
        self.edit_wiki_btn.configure(state='normal' if info else 'disabled')
        slug = self._get_airport_wiki_display(iata, info)[0] if info else ''
        self.open_wiki_btn.configure(state='normal' if slug else 'disabled')

    # --- Manual Override Editing & Re-export ---

    def _open_selected_wiki(self):
        sel = self.hubs_tree.selection()
        if not sel or not self.payload:
            return
        iata = sel[0]
        info = self.payload.get('airports', {}).get(iata)
        if not info:
            return
        slug = self._get_airport_wiki_display(iata, info)[0]
        if slug:
            webbrowser.open(wiki_url_from_slug(slug))

    def _edit_selected_airport(self):
        sel = self.hubs_tree.selection()
        if not sel or not self.payload:
            return
        iata = sel[0]
        info = self.payload.get('airports', {}).get(iata)
        if not info:
            return

        dlg = WikiOverrideDialog(self, iata, info, self.wiki_cache.get(iata))
        self.wait_window(dlg)
        if not dlg.result:
            return

        action = dlg.result['action']
        if action == 'reset':
            self.wiki_cache.pop(iata, None)
            new_slug = ''
        else:
            new_slug = dlg.result['slug']
            is_manual = dlg.result['manual']
            self.wiki_cache[iata] = {
                'slug': new_slug,
                'source': 'manual' if is_manual else ('manual' if new_slug else 'none'),
                'manual': is_manual,
            }

        save_wiki_cache(self.wiki_cache)

        updated_info = list(info[:6]) + [new_slug]
        self.payload['airports'][iata] = updated_info
        size_kb = write_openflights_js(self.payload)
        self.last_build_meta['size_kb'] = size_kb
        self.last_build_meta['from_existing'] = False

        self._rebuild_ranked_index()
        self._update_metrics_labels()
        self._refresh_table(keep_iata=iata)

    def _reexport_from_cache(self):
        if not self.payload:
            return
        self.wiki_cache = load_wiki_cache()
        airports = self.payload.get('airports', {})
        for iata, info in list(airports.items()):
            slug = self.wiki_cache.get(iata, {}).get('slug', info[6] if len(info) >= 7 else '')
            airports[iata] = list(info[:6]) + [slug]

        size_kb = write_openflights_js(self.payload)
        self.last_build_meta['size_kb'] = size_kb
        self.last_build_meta['from_existing'] = False

        self._rebuild_ranked_index()
        self._update_metrics_labels()
        self._refresh_table()
        messagebox.showinfo(
            'Export Complete',
            f'Re-exported airportflights_data.js ({size_kb:,.1f} KB) using {os.path.basename(WIKI_CACHE_FILE)}.',
            parent=self,
        )

    # --- Build Workflow ---

    def start_build(self):
        if self.is_running:
            return

        self.is_running = True
        self.run_btn.configure(state='disabled')
        self.reexport_btn.configure(state='disabled')
        self.back_btn.configure(state='disabled')
        self.log_status_lbl.configure(text='Downloading OpenFlights & OurAirports data...')
        self.clear_log()
        self.show_log_view()
        self.progress.start(12)

        retry_unmatched = bool(self.retry_unmatched_var.get())
        build_extra_js = bool(self.build_extra_var.get())
        include_heliports = bool(self.include_heliports_var.get())
        include_closed = bool(self.include_closed_var.get())

        worker = threading.Thread(
            target=self._run_worker,
            args=(retry_unmatched, build_extra_js, include_heliports, include_closed),
            daemon=True,
        )
        worker.start()

    def _run_worker(self, retry_unmatched, build_extra_js, include_heliports, include_closed):
        try:
            summary = build_openflights_data(
                retry_unmatched=retry_unmatched,
                build_extra_js=build_extra_js,
                include_heliports=include_heliports,
                include_closed=include_closed,
                log_fn=self.log,
            )
            self.after(0, lambda: self._on_build_success(summary))
        except Exception as exc:
            err_msg = str(exc)
            self.log(f'ERROR: {err_msg}')
            self.after(0, lambda: self._on_build_error(err_msg))

    def _on_build_success(self, summary):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        self.reexport_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build complete.')

        self.payload = summary['payload']
        self.wiki_cache = summary['wiki_cache']
        extra_info = inspect_existing_extra()
        self.last_build_meta = {
            'size_kb': summary['size_kb'],
            'inactive_skipped': summary['inactive_skipped'],
            'from_existing': False,
            'extra_count': (
                summary['extra_count']
                if summary['extra_count'] is not None
                else (extra_info['count'] if extra_info else None)
            ),
            'extra_size_kb': (
                summary['extra_size_kb']
                if summary['extra_size_kb'] is not None
                else (extra_info['size_kb'] if extra_info else None)
            ),
        }

        self._rebuild_ranked_index()
        self._update_metrics_labels()
        self._refresh_table()

        extra_line = ''
        if summary['extra_count'] is not None:
            extra_line = (
                f'\nSaved {os.path.basename(EXTRA_OUT_FILE)} '
                f'({summary["extra_size_kb"]:,.1f} KB, {summary["extra_count"]:,} extra Wikipedia airports)'
            )

        messagebox.showinfo(
            'Build Complete',
            (
                f'Saved {os.path.basename(OUT_FILE)} ({summary["size_kb"]:,.1f} KB)'
                f'{extra_line}\n'
                f'Cache saved to {os.path.basename(WIKI_CACHE_FILE)}\n\n'
                f'Active airports: {summary["active_airports"]:,} '
                f'(of {summary["total_parsed_airports"]:,} parsed IATA airports)\n'
                f'Wikipedia links: {summary["wiki_linked"]:,} / {summary["active_airports"]:,} '
                f'({summary["manual_overrides"]:,} manual overrides)\n'
                f'Unique corridors: {summary["unique_corridors"]:,} '
                f'(from {summary["raw_valid_routes"]:,} route rows)'
            ),
            parent=self,
        )
        self.show_setup_view()

    def _on_build_error(self, err_msg):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        if self.payload:
            self.reexport_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build failed — review log below.')
        self.back_btn.configure(state='normal')
        messagebox.showerror('Build Failed', err_msg, parent=self)


def main():
    app = OpenFlightsBuilderApp()
    app.mainloop()


if __name__ == '__main__':
    main()
