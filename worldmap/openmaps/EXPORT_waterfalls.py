import datetime
import json
import math
import os
import re
import sqlite3
import struct
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from collections import defaultdict, deque
import tkinter as tk
from tkinter import filedialog, messagebox, scrolledtext, ttk

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

OUT_FILE = os.path.join(SCRIPT_DIR, 'waterfalls_data.js')
WIKI_CACHE_FILE = os.path.join(SCRIPT_DIR, 'waterfalls_wiki_cache.json')
CONFIG_FILE = os.path.join(SCRIPT_DIR, 'waterfalls_build_config.json')

WIKIDATA_SPARQL_URL = 'https://query.wikidata.org/sparql'
ENWIKI_API_URL = 'https://en.wikipedia.org/w/api.php'
USER_AGENT = 'GlobalGISFlowMap-WaterfallBuilder/2.1 (https://blendpy.github.io/vibe-web-dev/)'

FALLBACK_LANGS = ('es', 'pt', 'fr')
ALLOWED_LANGS = ('en', 'es', 'pt', 'fr')

SKIP_SUBCAT_RE = re.compile(
    r'\b(?:lists?\s+of|films?|movies?|songs?|albums?|music|paintings?|books?|novels?|'
    r'people|templates?|stubs?|commons|redirects?|images?|categories|companies|'
    r'fictional|video\s+games?|disasters?|accidents?|television|poems?|artworks?|'
    r'stamps?|railways?|bridges?|dams?|hydroelectric|municipalities|towns|villages|'
    r'cities|populated\s+places)\b',
    re.IGNORECASE,
)

# Restrict to actual list/overview prefixes so real es/pt/fr waterfall titles are preserved
LIST_OR_OVERVIEW_RE = re.compile(
    r'^(?:lists?\s+of\b|waterfalls\s+(?:of|in)\b|geography\s+of\b|'
    r'liste\s+d(?:e\b|es\b|[\'\u2019])|'
    r'lista\s+d(?:e\b|a\b|o\b|as\b|os\b|el\b)|'
    r'anexo:)',
    re.IGNORECASE,
)

COORD_WKT_RE = re.compile(r'Point\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)', re.IGNORECASE)


# ---------------------------------------------------------------------------
# Helpers: Language-Prefixed Wikipedia Slugs, Tier Scoring, Cache & Config
# ---------------------------------------------------------------------------

def split_lang_slug(value):
    """Split a stored slug like 'pt:Cachoeira_da_Fumaca' or 'Niagara_Falls' into (lang, bare_slug)."""
    if not value:
        return 'en', ''
    text = str(value).strip()
    m = re.match(r'^(en|es|pt|fr):(.+)$', text, re.IGNORECASE)
    if m:
        return m.group(1).lower(), m.group(2).strip().strip('/').replace(' ', '_')
    return 'en', text.strip('/').replace(' ', '_')


def format_lang_slug(lang, bare_slug):
    clean = str(bare_slug or '').strip().strip('/').replace(' ', '_')
    if not clean:
        return ''
    lang_l = (lang or 'en').lower()
    if lang_l not in ALLOWED_LANGS:
        lang_l = 'en'
    return clean if lang_l == 'en' else f'{lang_l}:{clean}'


def normalize_wiki_slug(value):
    if not value:
        return ''
    text = str(value).strip()
    if not text:
        return ''

    if re.match(r'^(?:https?://)?[a-z0-9.-]*wikipedia\.org/', text, re.IGNORECASE):
        url_str = text if re.match(r'^https?://', text, re.IGNORECASE) else 'https://' + text
        parsed = urllib.parse.urlparse(url_str)
        host = (parsed.netloc or '').lower()
        lang_m = re.match(r'^(?:www\.)?(en|es|pt|fr)(?:\.m)?\.wikipedia\.org$', host)
        if not lang_m:
            return ''
        lang = lang_m.group(1).lower()
        match = re.search(r'/wiki/([^?#]+)', parsed.path)
        if match:
            bare = urllib.parse.unquote(match.group(1))
        else:
            qs = urllib.parse.parse_qs(parsed.query)
            if 'title' in qs and qs['title']:
                bare = urllib.parse.unquote(qs['title'][0])
            else:
                return ''
        return format_lang_slug(lang, bare)

    if re.match(r'^https?://', text, re.IGNORECASE):
        return ''

    lang, bare = split_lang_slug(text)
    bare = urllib.parse.unquote(bare.split('#', 1)[0].split('?', 1)[0])
    return format_lang_slug(lang, bare)


def wiki_url_from_slug(slug):
    norm = normalize_wiki_slug(slug)
    if not norm:
        return ''
    lang, bare = split_lang_slug(norm)
    return f'https://{lang}.wikipedia.org/wiki/' + urllib.parse.quote(bare, safe="/:()'-,._~")


def clean_dis_value(raw_val):
    if raw_val is None:
        return 0
    try:
        dv = float(raw_val)
    except (ValueError, TypeError):
        return 0
    if dv <= 0:
        return 0
    return round(dv, 1) if dv < 10 else int(round(dv))


def normalize_stream_ws(raw_ws, has_dis=True):
    """
    Normalize ws arrays to [min_w, max_w, up, dis] or None.
    Pass has_dis=False when reading legacy 3/6/7-element arrays so old L5 basin IDs
    at index 3 are never mistaken for DIS_AV_CMS discharge.
    """
    if not isinstance(raw_ws, (list, tuple)) or len(raw_ws) < 2:
        return None
    try:
        min_w = int(raw_ws[0] or 0)
        max_w = int(raw_ws[1] or 0)
        up = int(round(float(raw_ws[2]))) if len(raw_ws) >= 3 and raw_ws[2] is not None else 0
        dis = clean_dis_value(raw_ws[3]) if (has_dis and len(raw_ws) >= 4) else 0
    except (ValueError, TypeError):
        return None
    if min_w > 0 and max_w > 0:
        return [min_w, max_w, up, dis]
    return None


def compute_waterfall_tier(wf):
    """
    3-level zoom visibility tier combining DIS_AV_CMS, UPLAND_SKM, sitelinks, and height_m:
      1 = Global / Major (z1-z3)
      2 = Regional (z4-z5)
      3 = Local / All Remaining (z6+)
    """
    ws = normalize_stream_ws(wf.get('ws'), has_dis=True)
    up = ws[2] if ws else 0
    dis = ws[3] if ws else 0
    raw_h = wf.get('height_m')
    height_m = float(raw_h) if raw_h is not None else 0.0
    sitelinks = int(wf.get('sitelinks') or 0)

    if dis >= 500 or up >= 50000 or sitelinks >= 15 or height_m >= 250:
        return 1
    if dis >= 100 or up >= 10000 or sitelinks >= 8 or height_m >= 100:
        return 2
    return 3


def load_wiki_cache():
    if not os.path.isfile(WIKI_CACHE_FILE):
        return {}
    try:
        with open(WIKI_CACHE_FILE, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def save_wiki_cache(cache):
    tmp_path = WIKI_CACHE_FILE + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        json.dump(cache, f, indent=2, sort_keys=True, ensure_ascii=False)
        f.write('\n')
    os.replace(tmp_path, WIKI_CACHE_FILE)


def load_build_config():
    defaults = {
        'use_hybrid': False,
        'use_fallback_langs': True,
        'include_type': True,
        'filter_redirects': True,
        'use_stream_snap': True,
        'streams_path': '',
        'snap_km': 3.5,
    }
    if not os.path.isfile(CONFIG_FILE):
        return defaults
    try:
        with open(CONFIG_FILE, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        if isinstance(raw, dict):
            if 'use_stream_snap' not in raw and 'use_prejoin' in raw:
                defaults['use_stream_snap'] = bool(raw['use_prejoin'])
            for k in defaults:
                if k in raw:
                    defaults[k] = raw[k]
    except Exception:
        pass
    return defaults


def save_build_config(cfg):
    tmp_path = CONFIG_FILE + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, indent=2, sort_keys=True, ensure_ascii=False)
        f.write('\n')
    os.replace(tmp_path, CONFIG_FILE)


# ---------------------------------------------------------------------------
# HTTP Helpers: Wikidata SPARQL, MediaWiki Sweep & Redirect Deduplication
# ---------------------------------------------------------------------------

def http_get_json(url, headers=None, timeout=60, retries=3, log_fn=print):
    req_headers = {'User-Agent': USER_AGENT, 'Accept': 'application/json'}
    if headers:
        req_headers.update(headers)
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode('utf-8', errors='replace')
            return json.loads(raw)
        except urllib.error.HTTPError as exc:
            last_err = exc
            if exc.code in (429, 502, 503, 504) and attempt < retries:
                wait_s = 2.5 * attempt
                log_fn(f'  HTTP {exc.code}, retrying in {wait_s:.1f}s (attempt {attempt}/{retries})...')
                time.sleep(wait_s)
                continue
            raise
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                wait_s = 2.0 * attempt
                log_fn(f'  Request error ({exc}), retrying in {wait_s:.1f}s...')
                time.sleep(wait_s)
                continue
            raise
    raise last_err


def clean_waterfall_type(raw_types):
    if not raw_types:
        return ''
    items = []
    for part in str(raw_types).split('|'):
        t = part.strip().lower()
        if not t or t == 'waterfall':
            continue
        t = re.sub(r'\s+waterfalls?$', '', t).strip()
        if t and t not in items:
            items.append(t)
    return ', '.join(items[:2])


def fetch_wikidata_waterfalls_for_lang(lang, include_type=True, log_fn=print):
    """Fetch geotagged Wikidata waterfalls (wd:Q34038 + subclasses), excluding redirect-badged sitelinks."""
    type_select = '(GROUP_CONCAT(DISTINCT ?typeLabel; separator="|") AS ?types)' if include_type else ''
    type_where = (
        """
        OPTIONAL {
          ?item wdt:P31 ?typeItem .
          ?typeItem wdt:P279* wd:Q34038 .
          FILTER(?typeItem != wd:Q34038)
          ?typeItem rdfs:label ?typeLabel .
          FILTER(LANG(?typeLabel) = "en")
        }
        """
        if include_type
        else ''
    )

    query = f"""
SELECT ?item ?enLabel ?localLabel ?coord ?article ?sitelinks
       (MAX(?heightM) AS ?height)
       (GROUP_CONCAT(DISTINCT ?countryLabel; separator=" / ") AS ?countries)
       {type_select}
WHERE {{
  ?item wdt:P31/wdt:P279* wd:Q34038 .
  ?item wdt:P625 ?coord .
  ?article schema:about ?item ;
           schema:isPartOf <https://{lang}.wikipedia.org/> .
  FILTER NOT EXISTS {{ ?article wikibase:badge wd:Q70893996 . }}
  FILTER NOT EXISTS {{ ?article wikibase:badge wd:Q70894304 . }}
  OPTIONAL {{ ?item wikibase:sitelinks ?sitelinks . }}
  OPTIONAL {{ ?item p:P2048/psn:P2048/wikibase:quantityAmount ?heightM . }}
  OPTIONAL {{
    ?item wdt:P17 ?country .
    ?country rdfs:label ?countryLabel .
    FILTER(LANG(?countryLabel) = "en")
  }}
  OPTIONAL {{
    ?item rdfs:label ?enLabel .
    FILTER(LANG(?enLabel) = "en")
  }}
  OPTIONAL {{
    ?item rdfs:label ?localLabel .
    FILTER(LANG(?localLabel) = "{lang}")
  }}
  {type_where}
}}
GROUP BY ?item ?enLabel ?localLabel ?coord ?article ?sitelinks
"""
    url = WIKIDATA_SPARQL_URL + '?' + urllib.parse.urlencode({'query': query, 'format': 'json'})
    t0 = time.time()
    log_fn(f'Wikidata SPARQL ({lang}.wikipedia.org)...')
    data = http_get_json(
        url,
        headers={'Accept': 'application/sparql-results+json'},
        timeout=90,
        retries=3,
        log_fn=log_fn,
    )
    bindings = data.get('results', {}).get('bindings', [])
    dt = time.time() - t0
    log_fn(f'  Received {len(bindings):,} rows for [{lang}] in {dt:.1f}s')

    records = {}
    for row in bindings:
        item_uri = row.get('item', {}).get('value', '')
        qid_m = re.search(r'(Q\d+)$', item_uri)
        if not qid_m:
            continue
        qid = qid_m.group(1)

        coord_str = row.get('coord', {}).get('value', '')
        cm = COORD_WKT_RE.search(coord_str)
        if not cm:
            continue
        lon = round(float(cm.group(1)), 4)
        lat = round(float(cm.group(2)), 4)
        if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
            continue

        article_url = row.get('article', {}).get('value', '')
        slug = normalize_wiki_slug(article_url)
        if not slug:
            continue

        _l, bare_slug = split_lang_slug(slug)
        if LIST_OR_OVERVIEW_RE.match(bare_slug.replace('_', ' ')):
            continue

        en_lbl = row.get('enLabel', {}).get('value', '').strip()
        loc_lbl = row.get('localLabel', {}).get('value', '').strip()
        name = en_lbl or loc_lbl or bare_slug.replace('_', ' ')

        country = row.get('countries', {}).get('value', '').strip()
        height_raw = row.get('height', {}).get('value', '')
        height_m = None
        if height_raw:
            try:
                hv = float(height_raw)
                if 0.5 <= hv <= 1500.0:
                    height_m = round(hv, 1) if hv < 10 else int(round(hv))
            except ValueError:
                pass

        sitelinks = 0
        sl_raw = row.get('sitelinks', {}).get('value', '')
        if sl_raw:
            try:
                sitelinks = int(float(sl_raw))
            except ValueError:
                pass

        wtype = clean_waterfall_type(row.get('types', {}).get('value', '')) if include_type else ''

        prev = records.get(qid)
        if prev is None or (prev['height_m'] is None and height_m is not None):
            records[qid] = {
                'qid': qid,
                'lon': lon,
                'lat': lat,
                'name': name,
                'country': country,
                'height_m': height_m,
                'sitelinks': sitelinks,
                'wiki_slug': slug,
                'lang': lang,
                'type': wtype,
                'source': f'wikidata-{lang}',
                'ws': None,
            }
    return records


def sweep_enwiki_waterfalls(existing_qids, existing_en_slugs, max_depth=3, max_subcats=350, log_fn=print):
    log_fn('Hybrid Pass 2: Sweeping English Wikipedia Category:Waterfalls...')
    visited_cats = set()
    queue = deque([('Category:Waterfalls', 0)])
    candidate_titles = set()

    while queue and len(visited_cats) < max_subcats:
        cat_title, depth = queue.popleft()
        if cat_title in visited_cats:
            continue
        visited_cats.add(cat_title)

        cmcontinue = None
        while True:
            params = {
                'action': 'query',
                'list': 'categorymembers',
                'cmtitle': cat_title,
                'cmtype': 'page|subcat',
                'cmlimit': '500',
                'format': 'json',
            }
            if cmcontinue:
                params['cmcontinue'] = cmcontinue
            url = ENWIKI_API_URL + '?' + urllib.parse.urlencode(params)
            try:
                data = http_get_json(url, timeout=30, retries=2, log_fn=log_fn)
            except Exception as exc:
                log_fn(f'  Skipping category {cat_title}: {exc}')
                break

            members = data.get('query', {}).get('categorymembers', [])
            for m in members:
                ns = m.get('ns')
                title = (m.get('title') or '').strip()
                if not title:
                    continue
                if ns == 0:
                    if not LIST_OR_OVERVIEW_RE.match(title):
                        slug = format_lang_slug('en', title)
                        if slug.lower() not in existing_en_slugs:
                            candidate_titles.add(title)
                elif ns == 14 and depth < max_depth:
                    if not SKIP_SUBCAT_RE.search(title) and title not in visited_cats:
                        queue.append((title, depth + 1))

            cmcontinue = data.get('continue', {}).get('cmcontinue')
            if not cmcontinue:
                break

        if len(visited_cats) % 50 == 0:
            log_fn(f'  Scanned {len(visited_cats):,} categories, {len(candidate_titles):,} candidate pages...')

    titles_list = sorted(candidate_titles)
    log_fn(
        f'  Category crawl complete: {len(visited_cats):,} categories -> '
        f'{len(titles_list):,} new candidate pages to check for coordinates.'
    )

    added = {}
    batch_size = 50
    for start in range(0, len(titles_list), batch_size):
        batch = titles_list[start:start + batch_size]
        params = {
            'action': 'query',
            'prop': 'coordinates|pageprops',
            'ppprop': 'wikibase_item',
            'colimit': 'max',
            'titles': '|'.join(batch),
            'format': 'json',
        }
        url = ENWIKI_API_URL + '?' + urllib.parse.urlencode(params)
        try:
            data = http_get_json(url, timeout=30, retries=2, log_fn=log_fn)
        except Exception as exc:
            log_fn(f'  Coordinate batch error at {start}: {exc}')
            continue

        pages = data.get('query', {}).get('pages', {})
        for page in pages.values():
            if not isinstance(page, dict) or 'missing' in page:
                continue
            coords = page.get('coordinates')
            if not coords:
                continue
            lat = coords[0].get('lat')
            lon = coords[0].get('lon')
            if lat is None or lon is None:
                continue

            title = (page.get('title') or '').strip()
            slug = format_lang_slug('en', title)
            if not slug or slug.lower() in existing_en_slugs:
                continue

            qid = (page.get('pageprops', {}).get('wikibase_item') or '').strip()
            if qid and qid in existing_qids:
                continue

            key = qid if qid else f'ENWIKI_{slug}'
            if key in added:
                continue

            added[key] = {
                'qid': key,
                'lon': round(float(lon), 4),
                'lat': round(float(lat), 4),
                'name': title,
                'country': '',
                'height_m': None,
                'sitelinks': 1,
                'wiki_slug': slug,
                'lang': 'en',
                'type': '',
                'source': 'enwiki-cat',
                'ws': None,
            }

        if (start // batch_size + 1) % 20 == 0:
            log_fn(f'  Checked {min(start + batch_size, len(titles_list)):,} / {len(titles_list):,} pages ({len(added):,} geotagged)...')

    log_fn(f'  Hybrid Pass 2 added {len(added):,} geotagged English Wikipedia waterfalls.')
    return added


def resolve_and_dedupe_wiki_targets(waterfalls, log_fn=print):
    """
    Resolve Wikipedia redirects via MediaWiki API in batches of 50 per language.
    Drops dead links, disambiguation pages, redirects to list/overview pages
    (e.g. 'List of waterfalls in Hamilton, Ontario'), and duplicate entries
    pointing to the same resolved article. Protects manual overrides.
    """
    t0 = time.time()
    by_lang = defaultdict(list)
    for qid, wf in waterfalls.items():
        if wf.get('excluded') or not wf.get('wiki_slug'):
            continue
        lang, bare = split_lang_slug(wf['wiki_slug'])
        if bare:
            by_lang[lang].append((qid, bare))

    resolved_info = {}
    batch_size = 50

    for lang, items in by_lang.items():
        api_url = f'https://{lang}.wikipedia.org/w/api.php'
        log_fn(f'Checking Wikipedia redirects for [{lang}] ({len(items):,} articles)...')

        for start in range(0, len(items), batch_size):
            batch = items[start:start + batch_size]
            titles_param = '|'.join(bare for _qid, bare in batch)
            params = {
                'action': 'query',
                'redirects': '1',
                'prop': 'pageprops',
                'ppprop': 'disambiguation',
                'titles': titles_param,
                'format': 'json',
            }
            url = api_url + '?' + urllib.parse.urlencode(params)
            try:
                data = http_get_json(url, timeout=30, retries=2, log_fn=log_fn)
            except Exception as exc:
                log_fn(f'  [{lang}] redirect batch error at {start}: {exc}')
                continue

            qobj = data.get('query', {})
            norm_map = {n['from']: n['to'] for n in qobj.get('normalized', []) if 'from' in n and 'to' in n}
            redir_map = {}
            for r in qobj.get('redirects', []):
                if 'from' in r and 'to' in r:
                    redir_map[r['from']] = (r['to'], bool(r.get('tofragment')))

            pages_by_title = {}
            for page in qobj.get('pages', {}).values():
                if isinstance(page, dict) and 'title' in page:
                    pages_by_title[page['title']] = page

            for qid, bare in batch:
                cur = norm_map.get(bare, bare.replace('_', ' '))
                was_redirect = False
                has_fragment = False
                for _ in range(5):
                    if cur in redir_map:
                        nxt, frag = redir_map[cur]
                        was_redirect = True
                        if frag:
                            has_fragment = True
                        cur = nxt
                    else:
                        break
                page = pages_by_title.get(cur, {})
                resolved_info[qid] = {
                    'lang': lang,
                    'target': cur,
                    'was_redirect': was_redirect,
                    'has_fragment': has_fragment,
                    'missing': 'missing' in page,
                    'disambig': 'disambiguation' in (page.get('pageprops') or {}),
                }

    to_remove = set()
    removed_reasons = defaultdict(int)
    by_target = defaultdict(list)

    for qid, info in resolved_info.items():
        wf = waterfalls.get(qid)
        if not wf or wf.get('manual'):
            continue

        if info['missing']:
            to_remove.add(qid)
            removed_reasons['missing'] += 1
            continue
        if info['disambig']:
            to_remove.add(qid)
            removed_reasons['disambiguation'] += 1
            continue
        if LIST_OR_OVERVIEW_RE.match(info['target']):
            to_remove.add(qid)
            removed_reasons['list/overview'] += 1
            continue

        target_key = (info['lang'], info['target'].lower())
        by_target[target_key].append((qid, info))

    renamed_count = 0
    shared_samples = []

    for (_lang, _tkey), group in by_target.items():
        if len(group) == 1:
            qid, info = group[0]
            if info['was_redirect']:
                if info['has_fragment']:
                    to_remove.add(qid)
                    removed_reasons['section-redirect'] += 1
                else:
                    waterfalls[qid]['wiki_slug'] = format_lang_slug(info['lang'], info['target'])
                    renamed_count += 1
            continue

        non_redirs = [(q, inf) for q, inf in group if not inf['was_redirect']]
        sample_title = group[0][1]['target']
        shared_samples.append((len(group), sample_title))

        if non_redirs:
            non_redirs.sort(
                key=lambda item: (
                    -int(waterfalls[item[0]].get('sitelinks') or 0),
                    -(float(waterfalls[item[0]].get('height_m') or 0)),
                    item[0],
                )
            )
            keeper = non_redirs[0][0]
            for qid, _inf in group:
                if qid != keeper:
                    to_remove.add(qid)
                    removed_reasons['shared-target'] += 1
        else:
            for qid, _inf in group:
                to_remove.add(qid)
                removed_reasons['shared-redirect'] += 1

    for qid in to_remove:
        waterfalls.pop(qid, None)

    summary_parts = ', '.join(f'{k}: {v:,}' for k, v in sorted(removed_reasons.items())) or 'none'
    log_fn(
        f'Redirect/duplicate cleanup finished in {time.time() - t0:.1f}s: '
        f'removed {len(to_remove):,} ({summary_parts}); updated {renamed_count:,} canonical titles.'
    )
    if shared_samples:
        top_shared = sorted(shared_samples, reverse=True)[:6]
        sample_str = ', '.join(f'"{title}" ({cnt})' for cnt, title in top_shared)
        log_fn(f'  Top shared targets cleaned: {sample_str}')

    return len(to_remove)


# ---------------------------------------------------------------------------
# Pure-Python GeoPackage / SpatiaLite Line Reader (Stream Network Only)
# ---------------------------------------------------------------------------

def _read_wkb_lines(blob, offset, is_spatialite_top=False, forced_endian=None):
    """Parse ISO/EWKB or SpatiaLite LineString/MultiLineString into (lines, next_offset)."""
    if is_spatialite_top:
        endian = forced_endian
        raw_type = struct.unpack_from(endian + 'I', blob, offset)[0]
        offset += 4
    else:
        bo = blob[offset]
        endian = '<' if bo == 1 else '>'
        raw_type = struct.unpack_from(endian + 'I', blob, offset + 1)[0]
        offset += 5

    has_srid = bool(raw_type & 0x20000000)
    has_z = bool(raw_type & 0x80000000)
    has_m = bool(raw_type & 0x40000000)
    base_type = raw_type & 0x0FFFFFFF

    if base_type >= 3000:
        has_z = True
        has_m = True
        base_type -= 3000
    elif base_type >= 2000:
        has_m = True
        base_type -= 2000
    elif base_type >= 1000:
        has_z = True
        base_type -= 1000

    if has_srid and not is_spatialite_top:
        offset += 4

    dims = 2 + (1 if has_z else 0) + (1 if has_m else 0)
    stride = dims * 8
    xy_fmt = endian + '2d'

    if base_type == 2:  # LineString
        n_pts = struct.unpack_from(endian + 'I', blob, offset)[0]
        offset += 4
        pts = []
        for _ in range(n_pts):
            pts.append(struct.unpack_from(xy_fmt, blob, offset))
            offset += stride
        return [pts], offset

    if base_type == 5:  # MultiLineString
        n_geoms = struct.unpack_from(endian + 'I', blob, offset)[0]
        offset += 4
        all_lines = []
        for _ in range(n_geoms):
            if is_spatialite_top and blob[offset] == 0x69:
                lines, offset = _read_wkb_lines(
                    blob, offset + 1, is_spatialite_top=True, forced_endian=endian
                )
            else:
                lines, offset = _read_wkb_lines(blob, offset)
            all_lines.extend(lines)
        return all_lines, offset

    return [], offset


def parse_line_blob(blob):
    if not blob or len(blob) < 10:
        return []

    if blob[0] == 0x47 and blob[1] == 0x50:  # GeoPackage
        flags = blob[3]
        if (flags >> 4) & 1:
            return []
        env_code = (flags >> 1) & 0x07
        env_size = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get(env_code, 0)
        wkb_offset = 8 + env_size
        if wkb_offset >= len(blob):
            return []
        lines, _ = _read_wkb_lines(blob, wkb_offset)
        return lines

    if blob[0] == 0x00 and len(blob) >= 44 and blob[38] == 0x7C:  # SpatiaLite
        endian = '<' if blob[1] == 1 else '>'
        lines, _ = _read_wkb_lines(blob, 39, is_spatialite_top=True, forced_endian=endian)
        return lines

    lines, _ = _read_wkb_lines(blob, 0)
    return lines


def min_dist_km_to_lines(lon, lat, lines):
    ky = 111.32
    kx = 111.32 * max(0.1, math.cos(math.radians(lat)))
    best_sq = float('inf')

    for pts in lines:
        if len(pts) < 2:
            continue
        x1 = (pts[0][0] - lon) * kx
        y1 = (pts[0][1] - lat) * ky
        for i in range(1, len(pts)):
            x2 = (pts[i][0] - lon) * kx
            y2 = (pts[i][1] - lat) * ky
            dx = x2 - x1
            dy = y2 - y1
            seg_sq = dx * dx + dy * dy
            if seg_sq == 0.0:
                d_sq = x1 * x1 + y1 * y1
            else:
                t = -(x1 * dx + y1 * dy) / seg_sq
                if t < 0.0:
                    t = 0.0
                elif t > 1.0:
                    t = 1.0
                cx = x1 + t * dx
                cy = y1 + t * dy
                d_sq = cx * cx + cy * cy
            if d_sq < best_sq:
                best_sq = d_sq
            x1, y1 = x2, y2

    return math.sqrt(best_sq) if best_sq < float('inf') else float('inf')


def collect_db_files(path_str):
    if not path_str:
        return []
    p = os.path.expanduser(path_str.strip())
    if os.path.isfile(p):
        return [p]
    if os.path.isdir(p):
        return [
            os.path.join(p, name)
            for name in sorted(os.listdir(p))
            if name.lower().endswith(('.gpkg', '.sqlite', '.db'))
            and not name.startswith('.')
            and os.path.isfile(os.path.join(p, name))
        ]
    return []


def _find_col(col_map, candidates):
    for c in candidates:
        if c in col_map:
            return col_map[c]
    return None


def inspect_stream_db(db_path):
    """Find a spatial line table with min_w and max_w (plus optional UPLAND_SKM & DIS_AV_CMS; ignores CATCH_SKM)."""
    conn = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
    cur = conn.cursor()

    tables = {row[0] for row in cur.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view')")}
    geom_candidates = []

    if 'gpkg_geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT table_name, column_name FROM gpkg_geometry_columns').fetchall()
    elif 'geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT f_table_name, f_geometry_column FROM geometry_columns').fetchall()

    for tbl_name, geom_col in geom_candidates:
        col_info = cur.execute(f'PRAGMA table_info("{tbl_name}")').fetchall()
        col_map = {row[1].lower(): row[1] for row in col_info}

        minw_col = _find_col(col_map, ('min_w', 'min_watershed', 'minw'))
        maxw_col = _find_col(col_map, ('max_w', 'max_watershed', 'maxw'))
        if not minw_col or not maxw_col:
            continue
        up_col = _find_col(col_map, ('up', 'upland_skm', 'up_area', 'upland'))
        dis_col = _find_col(col_map, ('dis', 'dis_av_cms', 'discharge', 'dis_cms', 'q_av_cms'))

        bbox = None
        if 'gpkg_contents' in tables:
            brow = cur.execute(
                'SELECT min_x, min_y, max_x, max_y FROM gpkg_contents WHERE table_name = ?',
                (tbl_name,),
            ).fetchone()
            if brow and all(v is not None for v in brow):
                bbox = tuple(float(v) for v in brow)

        rtree = None
        gpkg_rt = f'rtree_{tbl_name}_{geom_col}'
        sl_rt = f'idx_{tbl_name}_{geom_col}'
        if gpkg_rt in tables:
            rtree = {'name': gpkg_rt, 'pk': 'id', 'minx': 'minx', 'maxx': 'maxx', 'miny': 'miny', 'maxy': 'maxy'}
        elif sl_rt in tables:
            rtree = {'name': sl_rt, 'pk': 'pkid', 'minx': 'xmin', 'maxx': 'xmax', 'miny': 'ymin', 'maxy': 'ymax'}

        if rtree:
            try:
                rrow = cur.execute(
                    f'SELECT MIN("{rtree["minx"]}"), MIN("{rtree["miny"]}"), '
                    f'MAX("{rtree["maxx"]}"), MAX("{rtree["maxy"]}") FROM "{rtree["name"]}"'
                ).fetchone()
                if bbox is None and rrow and all(v is not None for v in rrow):
                    bbox = tuple(float(v) for v in rrow)
            except sqlite3.OperationalError:
                rtree = None

        return {
            'conn': conn,
            'path': db_path,
            'table': tbl_name,
            'geom_col': geom_col,
            'rtree': rtree,
            'bbox': bbox,
            'cols': {'min_w': minw_col, 'max_w': maxw_col, 'up': up_col, 'dis': dis_col},
        }

    conn.close()
    return None


def snap_waterfalls_to_streams(waterfalls, paths_cfg, log_fn=print):
    """Snap each waterfall to the nearest stream segment and store ws = [min_w, max_w, up, dis]."""
    if not waterfalls:
        return 0

    files = collect_db_files(paths_cfg.get('streams_path', ''))
    if not files:
        log_fn('Streams: no valid .gpkg/.sqlite file or folder configured (skipped).')
        return 0

    snap_km = max(0.1, float(paths_cfg.get('snap_km', 2.5) or 2.5))
    tie_km = 0.25
    t0 = time.time()
    log_fn(f'Snapping {len(waterfalls):,} waterfalls to stream network (radius: {snap_km:g} km)...')

    best_by_qid = {}  # qid -> (dist_km, min_w, max_w, up, dis)
    wf_list = list(waterfalls.values())

    for db_path in files:
        meta = inspect_stream_db(db_path)
        if not meta:
            log_fn(f'  Skipped {os.path.basename(db_path)} (no spatial line table with min_w/max_w found).')
            continue

        rtree = meta['rtree']
        if not rtree:
            log_fn(
                f'  WARNING: {os.path.basename(db_path)} ({meta["table"]}) has no R-Tree spatial index; '
                f'add a spatial index in QGIS for fast snapping.'
            )
            meta['conn'].close()
            continue

        minw_col = meta['cols']['min_w']
        maxw_col = meta['cols']['max_w']
        up_col = meta['cols']['up']
        dis_col = meta['cols']['dis']
        if not dis_col:
            log_fn(f'  Note: {os.path.basename(db_path)} has no DIS_AV_CMS column (dis will default to 0).')

        sel_sql = (
            f't."{meta["geom_col"]}", t."{minw_col}", t."{maxw_col}", '
            + (f't."{up_col}"' if up_col else '0')
            + ', '
            + (f't."{dis_col}"' if dis_col else '0')
        )
        bbox = meta['bbox']
        pad_deg = (snap_km / 111.32) * 2.5
        candidates_wf = [
            wf for wf in wf_list
            if bbox is None or (
                bbox[0] - pad_deg <= wf['lon'] <= bbox[2] + pad_deg
                and bbox[1] - pad_deg <= wf['lat'] <= bbox[3] + pad_deg
            )
        ]
        if not candidates_wf:
            meta['conn'].close()
            continue

        sql = (
            f'SELECT {sel_sql} FROM "{rtree["name"]}" r '
            f'JOIN "{meta["table"]}" t ON t.rowid = r."{rtree["pk"]}" '
            f'WHERE r."{rtree["maxx"]}" >= ? AND r."{rtree["minx"]}" <= ? '
            f'AND r."{rtree["maxy"]}" >= ? AND r."{rtree["miny"]}" <= ?'
        )
        cur = meta['conn'].cursor()
        for wf in candidates_wf:
            lon, lat = wf['lon'], wf['lat']
            dlat = snap_km / 111.32
            dlon = snap_km / (111.32 * max(0.1, math.cos(math.radians(lat))))
            prev = best_by_qid.get(wf['qid'])
            for blob, mw, xw, upv, disv in cur.execute(sql, (lon - dlon, lon + dlon, lat - dlat, lat + dlat)):
                if mw is None or xw is None:
                    continue
                lines = parse_line_blob(blob)
                if not lines:
                    continue
                dist = min_dist_km_to_lines(lon, lat, lines)
                if dist > snap_km:
                    continue
                mw_int = int(mw)
                xw_int = int(xw)
                if mw_int <= 0 or xw_int <= 0:
                    continue
                up_int = int(round(float(upv))) if upv is not None else 0
                dis_val = clean_dis_value(disv)
                if prev is None:
                    prev = (dist, mw_int, xw_int, up_int, dis_val)
                elif abs(dist - prev[0]) <= tie_km:
                    # Break near-ties (<= 250 m) by higher discharge, then larger upland area
                    if (dis_val, up_int) > (prev[4], prev[3]):
                        prev = (dist, mw_int, xw_int, up_int, dis_val)
                elif dist < prev[0]:
                    prev = (dist, mw_int, xw_int, up_int, dis_val)
            if prev is not None:
                best_by_qid[wf['qid']] = prev

        meta['conn'].close()

    snapped = 0
    dis_ok = 0
    for qid, wf in waterfalls.items():
        st = best_by_qid.get(qid)
        if st:
            wf['ws'] = [st[1], st[2], st[3], st[4]]
            snapped += 1
            if st[4] > 0:
                dis_ok += 1
        else:
            wf['ws'] = None

    log_fn(
        f'Stream snap complete: {snapped:,} / {len(waterfalls):,} waterfalls matched '
        f'(DIS_AV_CMS populated: {dis_ok:,}, <= {snap_km:g} km) in {time.time() - t0:.1f}s'
    )
    return snapped


# ---------------------------------------------------------------------------
# Payload Assembly, I/O & Core Build Pipeline
# ---------------------------------------------------------------------------

def apply_cache_overrides(waterfalls, cache):
    for qid, wf in waterfalls.items():
        ov = cache.get(qid)
        if not isinstance(ov, dict):
            continue
        if ov.get('manual'):
            if 'name' in ov and ov['name']:
                wf['name'] = ov['name']
            if 'country' in ov:
                wf['country'] = ov['country']
            if 'height_m' in ov:
                wf['height_m'] = ov['height_m']
            if 'lat' in ov and ov['lat'] is not None:
                wf['lat'] = round(float(ov['lat']), 4)
            if 'lon' in ov and ov['lon'] is not None:
                wf['lon'] = round(float(ov['lon']), 4)
            if 'wiki_slug' in ov:
                wf['wiki_slug'] = normalize_wiki_slug(ov['wiki_slug'])
                wf['lang'] = split_lang_slug(wf['wiki_slug'])[0] if wf['wiki_slug'] else wf.get('lang', 'en')
            wf['manual'] = True
        if ov.get('excluded'):
            wf['excluded'] = True


def build_export_payload(waterfalls, include_type=True):
    fields = ['lon', 'lat', 'name', 'country', 'height_m', 'sitelinks', 'wiki_slug']
    if include_type:
        fields.append('type')
    fields.extend(['ws', 'tier'])

    candidates = []
    for wf in waterfalls.values():
        if wf.get('excluded') or not wf.get('wiki_slug'):
            continue
        ws = normalize_stream_ws(wf.get('ws'), has_dis=True)
        wf['ws'] = ws
        tier = compute_waterfall_tier(wf)
        wf['tier'] = tier
        candidates.append((tier, wf, ws))

    candidates.sort(
        key=lambda item: (
            item[0],
            -int(item[1].get('sitelinks') or 0),
            -(item[2][3] if item[2] else 0),
            -(item[2][2] if item[2] else 0),
            -(float(item[1].get('height_m') or 0)),
            item[1]['name'],
        )
    )

    out_map = {}
    for tier, wf, ws in candidates:
        row = [
            wf['lon'],
            wf['lat'],
            wf['name'],
            wf.get('country', ''),
            wf.get('height_m', None),
            int(wf.get('sitelinks') or 0),
            wf.get('wiki_slug', ''),
        ]
        if include_type:
            row.append(wf.get('type', ''))
        row.append(ws)
        row.append(tier)
        out_map[wf['qid']] = row

    return {
        'generatedAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'),
        'fields': fields,
        'wsFields': ['min_w', 'max_w', 'up', 'dis'],
        'tierRules': {
            '1': 'z1-z3: dis>=500 m3/s OR up>=50000 km2 OR sitelinks>=15 OR height>=250 m',
            '2': 'z4-z5: dis>=100 m3/s OR up>=10000 km2 OR sitelinks>=8 OR height>=100 m',
            '3': 'z6+: all remaining waterfalls',
        },
        'waterfalls': out_map,
    }


def write_waterfalls_js(payload, log_fn=None):
    if log_fn:
        log_fn(f'Writing {OUT_FILE} ...')
    tmp_path = OUT_FILE + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        f.write('window.WATERFALLS_DATA = ')
        json.dump(payload, f, separators=(',', ':'), ensure_ascii=False)
        f.write(';\n')
    os.replace(tmp_path, OUT_FILE)
    return os.path.getsize(OUT_FILE) / 1024.0


def load_existing_waterfalls():
    if not os.path.isfile(OUT_FILE):
        return None, None
    try:
        with open(OUT_FILE, 'r', encoding='utf-8') as f:
            raw = f.read().strip()
        prefix = 'window.WATERFALLS_DATA ='
        if raw.startswith(prefix):
            raw = raw[len(prefix):].strip()
        if raw.endswith(';'):
            raw = raw[:-1].strip()
        payload = json.loads(raw)
        if not isinstance(payload, dict) or 'waterfalls' not in payload:
            return None, None

        fields = payload.get('fields', [])
        ws_fields = payload.get('wsFields') or []
        idx_map = {name: i for i, name in enumerate(fields)}
        wf_dict = {}
        for qid, row in payload.get('waterfalls', {}).items():
            slug = row[idx_map['wiki_slug']] if 'wiki_slug' in idx_map and len(row) > idx_map['wiki_slug'] else ''
            lang, _ = split_lang_slug(slug)
            raw_ws = row[idx_map['ws']] if 'ws' in idx_map and len(row) > idx_map['ws'] else None
            has_dis = ('dis' in ws_fields) or (not ws_fields and isinstance(raw_ws, list) and len(raw_ws) == 4)
            ws = normalize_stream_ws(raw_ws, has_dis=has_dis)
            rec = {
                'qid': qid,
                'lon': row[idx_map.get('lon', 0)],
                'lat': row[idx_map.get('lat', 1)],
                'name': row[idx_map.get('name', 2)],
                'country': row[idx_map.get('country', 3)],
                'height_m': row[idx_map.get('height_m', 4)],
                'sitelinks': row[idx_map.get('sitelinks', 5)],
                'wiki_slug': slug,
                'lang': lang,
                'type': row[idx_map['type']] if 'type' in idx_map and len(row) > idx_map['type'] else '',
                'ws': ws,
                'source': 'loaded',
            }
            rec['tier'] = compute_waterfall_tier(rec)
            wf_dict[qid] = rec
        return payload, wf_dict
    except Exception:
        return None, None


def compute_stats(waterfalls, cache):
    total = 0
    excluded = 0
    manual = 0
    with_height = 0
    streams_snapped = 0
    dis_matched = 0
    lang_counts = {'en': 0, 'es': 0, 'pt': 0, 'fr': 0}
    tier_counts = {1: 0, 2: 0, 3: 0}

    for qid, wf in waterfalls.items():
        ov = cache.get(qid, {})
        if wf.get('excluded') or ov.get('excluded'):
            excluded += 1
            continue
        total += 1
        if wf.get('manual') or ov.get('manual'):
            manual += 1
        if wf.get('height_m') is not None:
            with_height += 1
        ws = normalize_stream_ws(wf.get('ws'), has_dis=True)
        if ws:
            streams_snapped += 1
            if ws[3] > 0:
                dis_matched += 1
        t = compute_waterfall_tier(wf)
        tier_counts[t] = tier_counts.get(t, 0) + 1
        lang = split_lang_slug(wf.get('wiki_slug', ''))[0]
        if lang in lang_counts:
            lang_counts[lang] += 1

    return {
        'total': total,
        'excluded': excluded,
        'manual': manual,
        'with_height': with_height,
        'streams_snapped': streams_snapped,
        'dis_matched': dis_matched,
        'lang_counts': lang_counts,
        'tier_counts': tier_counts,
    }


def build_waterfalls_data(cfg, log_fn=print):
    include_type = bool(cfg.get('include_type', True))
    use_fallback = bool(cfg.get('use_fallback_langs', True))
    use_hybrid = bool(cfg.get('use_hybrid', False))
    filter_redirects = bool(cfg.get('filter_redirects', True))
    use_stream_snap = bool(cfg.get('use_stream_snap', True))

    langs = ('en',) + FALLBACK_LANGS if use_fallback else ('en',)
    waterfalls = {}

    for lang in langs:
        recs = fetch_wikidata_waterfalls_for_lang(lang, include_type=include_type, log_fn=log_fn)
        added_here = 0
        for qid, rec in recs.items():
            if qid not in waterfalls:
                waterfalls[qid] = rec
                added_here += 1
        log_fn(f'  Merged +{added_here:,} new waterfalls from [{lang}] (running total: {len(waterfalls):,})')

    if use_hybrid:
        existing_qids = set(waterfalls.keys())
        existing_en_slugs = {
            wf['wiki_slug'].lower()
            for wf in waterfalls.values()
            if wf.get('lang') == 'en' and wf.get('wiki_slug')
        }
        hybrid_recs = sweep_enwiki_waterfalls(existing_qids, existing_en_slugs, log_fn=log_fn)
        waterfalls.update(hybrid_recs)

    cache = load_wiki_cache()
    apply_cache_overrides(waterfalls, cache)

    if filter_redirects:
        resolve_and_dedupe_wiki_targets(waterfalls, log_fn=log_fn)

    if use_stream_snap:
        snap_waterfalls_to_streams(waterfalls, cfg, log_fn=log_fn)

    payload = build_export_payload(waterfalls, include_type=include_type)
    size_kb = write_waterfalls_js(payload, log_fn=log_fn)
    stats = compute_stats(waterfalls, cache)

    lc = stats['lang_counts']
    tc = stats['tier_counts']
    log_fn(f'Saved {OUT_FILE} ({size_kb:,.1f} KB)')
    log_fn(
        f'Exported {stats["total"]:,} waterfalls '
        f'(en: {lc["en"]:,}, es: {lc["es"]:,}, pt: {lc["pt"]:,}, fr: {lc["fr"]:,}) | '
        f'Tiers: T1={tc[1]:,}, T2={tc[2]:,}, T3={tc[3]:,} | '
        f'Height: {stats["with_height"]:,} | Streams: {stats["streams_snapped"]:,} (DIS: {stats["dis_matched"]:,}) | '
        f'Excluded: {stats["excluded"]:,}'
    )

    return {
        'payload': payload,
        'waterfalls': waterfalls,
        'cache': cache,
        'size_kb': size_kb,
        'stats': stats,
    }


# ---------------------------------------------------------------------------
# Modal Dialog: Manual Waterfall Override Editor
# ---------------------------------------------------------------------------

class WaterfallOverrideDialog(tk.Toplevel):
    def __init__(self, parent, wf, cache_entry):
        super().__init__(parent)
        self.title(f'Edit Waterfall — {wf["qid"]}')
        self.resizable(False, False)
        self.transient(parent)
        self.grab_set()

        self.wf = wf
        self.result = None
        ov = cache_entry if isinstance(cache_entry, dict) else {}

        body = ttk.Frame(self, padding=14)
        body.pack(fill='both', expand=True)

        tier = compute_waterfall_tier(wf)
        ttk.Label(body, text=f'{wf["qid"]} — {wf["name"]}  (Tier {tier})', font=('TkDefaultFont', 11, 'bold')).pack(anchor='w')
        ws = normalize_stream_ws(wf.get('ws'), has_dis=True)
        ws_txt = (
            f'Stream: min_w={ws[0]}, max_w={ws[1]}, up={ws[2]:,} km², dis={ws[3]:,} m³/s'
            if ws else 'Stream: (none snapped)'
        )
        ttk.Label(body, text=ws_txt, foreground='#475569').pack(anchor='w', pady=(2, 10))

        grid = ttk.Frame(body)
        grid.pack(fill='x', pady=(0, 8))

        ttk.Label(grid, text='Name:').grid(row=0, column=0, sticky='w', pady=3)
        self.name_var = tk.StringVar(value=ov.get('name', wf['name']))
        ttk.Entry(grid, textvariable=self.name_var, width=48).grid(row=0, column=1, columnspan=3, sticky='ew', padx=(6, 0), pady=3)

        ttk.Label(grid, text='Country:').grid(row=1, column=0, sticky='w', pady=3)
        self.country_var = tk.StringVar(value=ov.get('country', wf.get('country', '')))
        ttk.Entry(grid, textvariable=self.country_var, width=26).grid(row=1, column=1, sticky='ew', padx=(6, 10), pady=3)

        ttk.Label(grid, text='Height (m):').grid(row=1, column=2, sticky='w', pady=3)
        cur_h = ov.get('height_m', wf.get('height_m'))
        self.height_var = tk.StringVar(value='' if cur_h is None else str(cur_h))
        ttk.Entry(grid, textvariable=self.height_var, width=12).grid(row=1, column=3, sticky='ew', padx=(6, 0), pady=3)

        ttk.Label(grid, text='Latitude:').grid(row=2, column=0, sticky='w', pady=3)
        self.lat_var = tk.StringVar(value=str(ov.get('lat', wf['lat'])))
        ttk.Entry(grid, textvariable=self.lat_var, width=16).grid(row=2, column=1, sticky='ew', padx=(6, 10), pady=3)

        ttk.Label(grid, text='Longitude:').grid(row=2, column=2, sticky='w', pady=3)
        self.lon_var = tk.StringVar(value=str(ov.get('lon', wf['lon'])))
        ttk.Entry(grid, textvariable=self.lon_var, width=16).grid(row=2, column=3, sticky='ew', padx=(6, 0), pady=3)

        grid.columnconfigure(1, weight=1)
        grid.columnconfigure(3, weight=1)

        ttk.Label(
            body,
            text='Wikipedia Slug (en bare, or es:/pt:/fr: prefix) or Full URL:',
            font=('TkDefaultFont', 9, 'bold'),
        ).pack(anchor='w', pady=(4, 0))

        self.slug_var = tk.StringVar(value=ov.get('wiki_slug', wf.get('wiki_slug', '')))
        self.slug_entry = ttk.Entry(body, textvariable=self.slug_var, width=62)
        self.slug_entry.pack(fill='x', pady=(4, 2))
        self.slug_entry.focus_set()

        self.preview_lbl = ttk.Label(body, text='', foreground='#0284c7')
        self.preview_lbl.pack(anchor='w', pady=(0, 8))
        self.slug_var.trace_add('write', lambda *_: self._update_preview())
        self._update_preview()

        self.manual_var = tk.BooleanVar(value=True)
        ttk.Checkbutton(
            body,
            text='Lock as manual override (protect from automated Wikidata rebuilds)',
            variable=self.manual_var,
        ).pack(anchor='w')

        self.excluded_var = tk.BooleanVar(value=bool(ov.get('excluded', wf.get('excluded', False))))
        ttk.Checkbutton(
            body,
            text='Exclude from exported waterfalls_data.js (false positive / non-waterfall)',
            variable=self.excluded_var,
        ).pack(anchor='w', pady=(2, 10))

        helper_row = ttk.Frame(body)
        helper_row.pack(fill='x', pady=(0, 10))
        ttk.Button(helper_row, text='Open in Browser', command=self._open_in_browser).pack(side='left')
        ttk.Button(helper_row, text='Search Wikipedia', command=self._search_wiki).pack(side='left', padx=(6, 0))
        ttk.Button(helper_row, text='Unlock / Reset to Auto', command=self._reset_auto).pack(side='right')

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
            self.preview_lbl.configure(text='Normalized slug: (empty)', foreground='#64748b')
            return
        slug = normalize_wiki_slug(raw)
        if slug:
            self.preview_lbl.configure(text=f'Normalized: {slug}  ->  {wiki_url_from_slug(slug)}', foreground='#0284c7')
        else:
            self.preview_lbl.configure(text='Invalid URL (only en/es/pt/fr Wikipedia URLs or slugs)', foreground='#b91c1c')

    def _open_in_browser(self):
        url = wiki_url_from_slug(self.slug_var.get())
        if url:
            webbrowser.open(url)
        else:
            self._search_wiki()

    def _search_wiki(self):
        q = urllib.parse.quote(f'{self.name_var.get().strip()} waterfall')
        webbrowser.open(f'https://en.wikipedia.org/w/index.php?search={q}')

    def _reset_auto(self):
        self.result = {'action': 'reset'}
        self.destroy()

    def _save(self):
        raw_slug = self.slug_var.get().strip()
        slug = normalize_wiki_slug(raw_slug) if raw_slug else ''
        if raw_slug and not slug:
            messagebox.showwarning('Invalid Wikipedia Link', 'Enter an en/es/pt/fr Wikipedia URL or slug.', parent=self)
            return

        try:
            lat = round(float(self.lat_var.get().strip()), 4)
            lon = round(float(self.lon_var.get().strip()), 4)
            if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
                raise ValueError
        except ValueError:
            messagebox.showwarning('Invalid Coordinates', 'Latitude must be -90..90 and Longitude -180..180.', parent=self)
            return

        h_txt = self.height_var.get().strip()
        height_m = None
        if h_txt:
            try:
                hv = float(h_txt)
                height_m = round(hv, 1) if hv < 10 else int(round(hv))
            except ValueError:
                messagebox.showwarning('Invalid Height', 'Height must be a number in meters (or blank).', parent=self)
                return

        self.result = {
            'action': 'save',
            'name': self.name_var.get().strip() or self.wf['name'],
            'country': self.country_var.get().strip(),
            'height_m': height_m,
            'lat': lat,
            'lon': lon,
            'wiki_slug': slug,
            'manual': bool(self.manual_var.get()),
            'excluded': bool(self.excluded_var.get()),
        }
        self.destroy()


# ---------------------------------------------------------------------------
# Main GUI Application
# ---------------------------------------------------------------------------

class WaterfallsBuilderApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('Global Waterfalls & Downstream Stream Builder')
        self.geometry('1100x790')
        self.minsize(920, 670)

        self.is_running = False
        self.cfg = load_build_config()
        self.wiki_cache = load_wiki_cache()
        self.waterfalls = {}
        self.ranked_rows = []
        self.last_size_kb = 0.0

        self._build_ui()
        self.show_setup_view()
        self._load_existing_summary()

    def _build_ui(self):
        self.main = ttk.Frame(self, padding=12)
        self.main.pack(fill='both', expand=True)

        # ===================================================================
        # VIEW 1: SETUP, STREAM PATH & WATERFALL TABLE
        # ===================================================================
        self.setup_container = ttk.Frame(self.main)

        # --- 1. Data Sources ---
        src_frame = ttk.LabelFrame(
            self.setup_container,
            text='1. Wikipedia & Wikidata Sources (Standard Library Only)',
            padding=8,
        )
        src_frame.pack(fill='x', pady=(0, 8))

        opt_row1 = ttk.Frame(src_frame)
        opt_row1.pack(fill='x')

        self.use_fallback_var = tk.BooleanVar(value=bool(self.cfg.get('use_fallback_langs', True)))
        ttk.Checkbutton(
            opt_row1,
            text='English-first + es / pt / fr fallback (Africa & South America)',
            variable=self.use_fallback_var,
        ).pack(side='left')

        self.use_hybrid_var = tk.BooleanVar(value=bool(self.cfg.get('use_hybrid', False)))
        ttk.Checkbutton(
            opt_row1,
            text='Hybrid: sweep enwiki Category:Waterfalls (slower)',
            variable=self.use_hybrid_var,
        ).pack(side='left', padx=(14, 0))

        opt_row2 = ttk.Frame(src_frame)
        opt_row2.pack(fill='x', pady=(4, 0))

        self.filter_redirects_var = tk.BooleanVar(value=bool(self.cfg.get('filter_redirects', True)))
        ttk.Checkbutton(
            opt_row2,
            text='Filter redirects & shared/list Wikipedia pages (removes Hamilton-style duplicates)',
            variable=self.filter_redirects_var,
        ).pack(side='left')

        self.include_type_var = tk.BooleanVar(value=bool(self.cfg.get('include_type', True)))
        ttk.Checkbutton(
            opt_row2,
            text='Include waterfall type (Wikidata P31)',
            variable=self.include_type_var,
        ).pack(side='left', padx=(14, 0))

        # --- 2. Downstream Stream Network Snap ---
        ws_frame = ttk.LabelFrame(
            self.setup_container,
            text='2. Downstream Stream Network Pre-Join (Local .gpkg / .sqlite — Keeps UPLAND_SKM & DIS_AV_CMS)',
            padding=8,
        )
        ws_frame.pack(fill='x', pady=(0, 8))

        ws_top = ttk.Frame(ws_frame)
        ws_top.pack(fill='x', pady=(0, 6))

        self.use_stream_snap_var = tk.BooleanVar(value=bool(self.cfg.get('use_stream_snap', True)))
        ttk.Checkbutton(
            ws_top,
            text='Snap each waterfall to nearest stream [min_w, max_w, up, dis]',
            variable=self.use_stream_snap_var,
            command=self._sync_stream_states,
        ).pack(side='left')

        ttk.Label(ws_top, text='Stream snap radius (km):').pack(side='right', padx=(0, 4))
        self.snap_km_var = tk.StringVar(value=str(self.cfg.get('snap_km', 2.5)))
        self.snap_entry = ttk.Entry(ws_top, textvariable=self.snap_km_var, width=6)
        self.snap_entry.pack(side='right')

        self.streams_path_var = tk.StringVar(value=self.cfg.get('streams_path', ''))
        path_row = ttk.Frame(ws_frame)
        path_row.pack(fill='x')
        ttk.Label(path_row, text='Streams (file or folder):', width=22, anchor='w').pack(side='left')
        self.streams_entry = ttk.Entry(path_row, textvariable=self.streams_path_var)
        self.streams_entry.pack(side='left', fill='x', expand=True, padx=(4, 4))
        self.streams_file_btn = ttk.Button(path_row, text='File...', width=7, command=self._pick_streams_file)
        self.streams_file_btn.pack(side='left', padx=(0, 3))
        self.streams_dir_btn = ttk.Button(path_row, text='Folder...', width=8, command=self._pick_streams_folder)
        self.streams_dir_btn.pack(side='left')

        self.stream_widgets = [self.snap_entry, self.streams_entry, self.streams_file_btn, self.streams_dir_btn]

        # --- 3. Table & Manual Override Editor ---
        table_frame = ttk.LabelFrame(
            self.setup_container,
            text='3. Waterfalls Dataset & Manual Override Editor (double-click any row to edit/exclude)',
            padding=8,
        )
        table_frame.pack(fill='both', expand=True, pady=(0, 8))

        self.file_status_lbl = ttk.Label(table_frame, text='Checking for waterfalls_data.js...', font=('TkDefaultFont', 9, 'bold'))
        self.file_status_lbl.pack(anchor='w')

        self.metrics_lbl = ttk.Label(table_frame, text='', foreground='#334155')
        self.metrics_lbl.pack(anchor='w', pady=(2, 6))

        filter_row = ttk.Frame(table_frame)
        filter_row.pack(fill='x', pady=(0, 6))

        ttk.Label(filter_row, text='Search:').pack(side='left')
        self.search_var = tk.StringVar()
        self.search_var.trace_add('write', lambda *_: self._refresh_table())
        ttk.Entry(filter_row, textvariable=self.search_var, width=24).pack(side='left', padx=(4, 10))

        ttk.Label(filter_row, text='Filter:').pack(side='left')
        self.filter_mode_var = tk.StringVar(value='All Active')
        filter_combo = ttk.Combobox(
            filter_row,
            textvariable=self.filter_mode_var,
            state='readonly',
            width=22,
            values=(
                'All Active',
                'Tier 1 (z1-z3 Global)',
                'Tier 2 (z4-z5 Regional)',
                'Tier 3 (z6+ Local)',
                'English Only',
                'Fallback (es/pt/fr)',
                'Has Height',
                'Missing Height',
                'Stream Snapped',
                'Has DIS_AV_CMS',
                'Missing Stream',
                'Manual Overrides',
                'Excluded',
            ),
        )
        filter_combo.pack(side='left', padx=(4, 10))
        filter_combo.bind('<<ComboboxSelected>>', lambda _e: self._refresh_table())

        self.shown_count_lbl = ttk.Label(filter_row, text='', foreground='#64748b')
        self.shown_count_lbl.pack(side='left')

        self.open_wiki_btn = ttk.Button(filter_row, text='Open Wiki', command=self._open_selected_wiki, state='disabled')
        self.open_wiki_btn.pack(side='right')
        self.edit_btn = ttk.Button(filter_row, text='Edit...', command=self._edit_selected, state='disabled')
        self.edit_btn.pack(side='right', padx=(0, 6))

        tree_wrap = ttk.Frame(table_frame)
        tree_wrap.pack(fill='both', expand=True)

        cols = ('rank', 'tier', 'qid', 'name', 'country', 'height', 'links', 'lang', 'slug', 'ws')
        self.tree = ttk.Treeview(tree_wrap, columns=cols, show='headings', height=12)
        headings = [
            ('rank', '#', 42, 'center', False),
            ('tier', 'Tier', 40, 'center', False),
            ('qid', 'ID', 74, 'center', False),
            ('name', 'Waterfall Name', 200, 'w', True),
            ('country', 'Country', 120, 'w', True),
            ('height', 'Ht (m)', 54, 'e', False),
            ('links', 'Links', 46, 'e', False),
            ('lang', 'Lang', 40, 'center', False),
            ('slug', 'Wikipedia Slug', 200, 'w', True),
            ('ws', 'Flow (dis / up)', 170, 'w', False),
        ]
        for cid, text, width, anchor, stretch in headings:
            self.tree.heading(cid, text=text)
            self.tree.column(cid, width=width, anchor=anchor, stretch=stretch)

        self.tree.tag_configure('tier1', background='#ecfeff')
        self.tree.tag_configure('manual', foreground='#1d4ed8')
        self.tree.tag_configure('fallback', foreground='#0f766e')
        self.tree.tag_configure('excluded', foreground='#94a3b8')

        sy = ttk.Scrollbar(tree_wrap, orient='vertical', command=self.tree.yview)
        sx = ttk.Scrollbar(tree_wrap, orient='horizontal', command=self.tree.xview)
        self.tree.configure(yscrollcommand=sy.set, xscrollcommand=sx.set)

        self.tree.grid(row=0, column=0, sticky='nsew')
        sy.grid(row=0, column=1, sticky='ns')
        sx.grid(row=1, column=0, sticky='ew')
        tree_wrap.rowconfigure(0, weight=1)
        tree_wrap.columnconfigure(0, weight=1)

        self.tree.bind('<Double-1>', lambda _e: self._edit_selected())
        self.tree.bind('<Return>', lambda _e: self._edit_selected())
        self.tree.bind('<<TreeviewSelect>>', lambda _e: self._on_tree_select())

        # --- 4. Action Buttons ---
        act_row = ttk.Frame(self.setup_container)
        act_row.pack(fill='x')

        self.run_btn = ttk.Button(act_row, text='Download & Build JS', command=self.start_full_build)
        self.run_btn.pack(side='left')

        self.clean_redir_btn = ttk.Button(
            act_row,
            text='Clean Redirects & Export',
            command=self.start_clean_redirects_only,
            state='disabled',
        )
        self.clean_redir_btn.pack(side='left', padx=(8, 0))

        self.snap_only_btn = ttk.Button(
            act_row,
            text='Snap Streams Only & Export',
            command=self.start_snap_only,
            state='disabled',
        )
        self.snap_only_btn.pack(side='left', padx=(8, 0))

        self.reexport_btn = ttk.Button(
            act_row,
            text='Re-export JS',
            command=self._reexport_from_cache,
            state='disabled',
        )
        self.reexport_btn.pack(side='left', padx=(8, 0))

        ttk.Label(
            act_row,
            text=f'Targets: {os.path.basename(OUT_FILE)}  •  {os.path.basename(WIKI_CACHE_FILE)}',
            foreground='#64748b',
        ).pack(side='right')

        # ===================================================================
        # VIEW 2: PROCESSING LOG
        # ===================================================================
        self.log_container = ttk.Frame(self.main)

        log_top = ttk.Frame(self.log_container)
        log_top.pack(fill='x', pady=(0, 8))

        self.log_status_lbl = ttk.Label(log_top, text='Running build...', font=('TkDefaultFont', 10, 'bold'))
        self.log_status_lbl.pack(side='left')

        self.back_btn = ttk.Button(log_top, text='Back to Overview', command=self.show_setup_view, state='disabled')
        self.back_btn.pack(side='right')

        self.progress = ttk.Progressbar(self.log_container, mode='indeterminate')
        self.progress.pack(fill='x', pady=(0, 8))

        log_frame = ttk.LabelFrame(self.log_container, text='Processing Log', padding=6)
        log_frame.pack(fill='both', expand=True)

        self.log_box = scrolledtext.ScrolledText(log_frame, height=22, state='disabled', wrap='word')
        self.log_box.pack(fill='both', expand=True)

        self._sync_stream_states()

    def _sync_stream_states(self):
        st = 'normal' if self.use_stream_snap_var.get() else 'disabled'
        for w in self.stream_widgets:
            w.configure(state=st)

    def _pick_streams_file(self):
        path = filedialog.askopenfilename(
            parent=self,
            title='Select stream GeoPackage or SQLite database',
            filetypes=[('Spatial DB', '*.gpkg *.sqlite *.db'), ('All files', '*.*')],
        )
        if path:
            self.streams_path_var.set(path)

    def _pick_streams_folder(self):
        path = filedialog.askdirectory(parent=self, title='Select folder containing stream .gpkg / .sqlite files')
        if path:
            self.streams_path_var.set(path)

    def _collect_cfg_from_ui(self):
        try:
            snap_km = float(self.snap_km_var.get().strip())
        except ValueError:
            snap_km = 2.5
        cfg = {
            'use_hybrid': bool(self.use_hybrid_var.get()),
            'use_fallback_langs': bool(self.use_fallback_var.get()),
            'include_type': bool(self.include_type_var.get()),
            'filter_redirects': bool(self.filter_redirects_var.get()),
            'use_stream_snap': bool(self.use_stream_snap_var.get()),
            'streams_path': self.streams_path_var.get().strip(),
            'snap_km': max(0.1, snap_km),
        }
        self.cfg = cfg
        save_build_config(cfg)
        return cfg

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

    # --- Existing File Load & Table Rendering ---

    def _load_existing_summary(self):
        payload, wf_dict = load_existing_waterfalls()
        self.wiki_cache = load_wiki_cache()
        if payload and wf_dict:
            self.waterfalls = wf_dict
            apply_cache_overrides(self.waterfalls, self.wiki_cache)

            # Re-attach cache-excluded entries so the Excluded filter remains populated across restarts
            for qid, ov in self.wiki_cache.items():
                if qid not in self.waterfalls and isinstance(ov, dict) and ov.get('excluded'):
                    slug = normalize_wiki_slug(ov.get('wiki_slug', ''))
                    self.waterfalls[qid] = {
                        'qid': qid,
                        'lon': ov.get('lon', 0.0),
                        'lat': ov.get('lat', 0.0),
                        'name': ov.get('name', qid),
                        'country': ov.get('country', ''),
                        'height_m': ov.get('height_m', None),
                        'sitelinks': 0,
                        'wiki_slug': slug,
                        'lang': split_lang_slug(slug)[0] if slug else 'en',
                        'type': '',
                        'ws': None,
                        'tier': 3,
                        'source': 'cache-excluded',
                        'manual': bool(ov.get('manual', False)),
                        'excluded': True,
                    }

            self.last_size_kb = os.path.getsize(OUT_FILE) / 1024.0
            self._rebuild_ranked_index()
            self._update_metrics_labels(from_existing=True)
            self._refresh_table()
            self.clean_redir_btn.configure(state='normal')
            self.snap_only_btn.configure(state='normal')
            self.reexport_btn.configure(state='normal')
        else:
            self.file_status_lbl.configure(
                text='Status: waterfalls_data.js has not been built yet.',
                foreground='#b45309',
            )
            self.metrics_lbl.configure(text='Click "Download & Build JS" to query Wikidata and build the file.')

    def _rebuild_ranked_index(self):
        for wf in self.waterfalls.values():
            wf['tier'] = compute_waterfall_tier(wf)
        ordered = sorted(
            self.waterfalls.values(),
            key=lambda w: (
                1 if w.get('excluded') else 0,
                w['tier'],
                -int(w.get('sitelinks') or 0),
                -(w['ws'][3] if w.get('ws') and len(w['ws']) >= 4 else 0),
                -(w['ws'][2] if w.get('ws') and len(w['ws']) >= 3 else 0),
                -(float(w.get('height_m') or 0)),
                w['name'],
            ),
        )
        self.ranked_rows = [(idx, wf) for idx, wf in enumerate(ordered, start=1)]

    def _update_metrics_labels(self, from_existing=False):
        stats = compute_stats(self.waterfalls, self.wiki_cache)
        lc = stats['lang_counts']
        tc = stats['tier_counts']
        tag = 'Loaded existing' if from_existing else 'Build complete'
        self.file_status_lbl.configure(
            text=f'{tag}: {os.path.basename(OUT_FILE)} ({self.last_size_kb:,.1f} KB)   •   Cache overrides: {len(self.wiki_cache):,}',
            foreground='#15803d',
        )
        self.metrics_lbl.configure(
            text=(
                f'Active: {stats["total"]:,} (en: {lc["en"]:,}, es: {lc["es"]:,}, pt: {lc["pt"]:,}, fr: {lc["fr"]:,})   •   '
                f'T1: {tc[1]:,} | T2: {tc[2]:,} | T3: {tc[3]:,}   •   '
                f'Height: {stats["with_height"]:,}   •   '
                f'Streams: {stats["streams_snapped"]:,} (DIS: {stats["dis_matched"]:,})   •   '
                f'Excluded: {stats["excluded"]:,}'
            )
        )

    def _refresh_table(self, keep_qid=None):
        query = self.search_var.get().strip().lower()
        mode = self.filter_mode_var.get()

        for item in self.tree.get_children():
            self.tree.delete(item)

        shown = 0
        for rank, wf in self.ranked_rows:
            qid = wf['qid']
            is_excl = bool(wf.get('excluded'))
            is_manual = bool(wf.get('manual') or self.wiki_cache.get(qid, {}).get('manual'))
            slug = wf.get('wiki_slug', '')
            lang = split_lang_slug(slug)[0] if slug else ''
            has_h = wf.get('height_m') is not None
            ws = normalize_stream_ws(wf.get('ws'), has_dis=True)
            has_stream = ws is not None
            has_dis = bool(ws and ws[3] > 0)
            tier = wf.get('tier') or compute_waterfall_tier(wf)

            if mode == 'Excluded':
                if not is_excl:
                    continue
            else:
                if is_excl:
                    continue
                if mode == 'Tier 1 (z1-z3 Global)' and tier != 1:
                    continue
                if mode == 'Tier 2 (z4-z5 Regional)' and tier != 2:
                    continue
                if mode == 'Tier 3 (z6+ Local)' and tier != 3:
                    continue
                if mode == 'English Only' and lang != 'en':
                    continue
                if mode == 'Fallback (es/pt/fr)' and lang == 'en':
                    continue
                if mode == 'Has Height' and not has_h:
                    continue
                if mode == 'Missing Height' and has_h:
                    continue
                if mode == 'Stream Snapped' and not has_stream:
                    continue
                if mode == 'Has DIS_AV_CMS' and not has_dis:
                    continue
                if mode == 'Missing Stream' and has_stream:
                    continue
                if mode == 'Manual Overrides' and not is_manual:
                    continue

            if query:
                hay = f'{qid} {wf["name"]} {wf.get("country", "")} {slug} {wf.get("type", "")}'.lower()
                if query not in hay:
                    continue

            ht_txt = '' if not has_h else str(wf['height_m'])
            if has_stream and ws[3] > 0:
                ws_txt = f'{ws[3]:,} m³/s · {ws[2]:,} km²'
            elif has_stream:
                ws_txt = f'{ws[2]:,} km² / {ws[0]}'
            else:
                ws_txt = ''

            tags = []
            if is_excl:
                tags.append('excluded')
            else:
                if tier == 1:
                    tags.append('tier1')
                if is_manual:
                    tags.append('manual')
                elif lang != 'en':
                    tags.append('fallback')

            self.tree.insert(
                '',
                'end',
                iid=qid,
                values=(
                    rank,
                    f'T{tier}',
                    qid,
                    wf['name'],
                    wf.get('country', ''),
                    ht_txt,
                    int(wf.get('sitelinks') or 0),
                    lang,
                    slug,
                    ws_txt,
                ),
                tags=tuple(tags),
            )
            shown += 1

        self.shown_count_lbl.configure(text=f'Showing {shown:,} of {len(self.ranked_rows):,}')
        if keep_qid and self.tree.exists(keep_qid):
            self.tree.selection_set(keep_qid)
            self.tree.see(keep_qid)
        self._on_tree_select()

    def _on_tree_select(self):
        sel = self.tree.selection()
        if not sel or sel[0] not in self.waterfalls:
            self.edit_btn.configure(state='disabled')
            self.open_wiki_btn.configure(state='disabled')
            return
        wf = self.waterfalls[sel[0]]
        self.edit_btn.configure(state='normal')
        self.open_wiki_btn.configure(state='normal' if wf.get('wiki_slug') else 'disabled')

    def _open_selected_wiki(self):
        sel = self.tree.selection()
        if not sel:
            return
        wf = self.waterfalls.get(sel[0])
        if wf and wf.get('wiki_slug'):
            webbrowser.open(wiki_url_from_slug(wf['wiki_slug']))

    def _edit_selected(self):
        sel = self.tree.selection()
        if not sel:
            return
        qid = sel[0]
        wf = self.waterfalls.get(qid)
        if not wf:
            return

        dlg = WaterfallOverrideDialog(self, wf, self.wiki_cache.get(qid))
        self.wait_window(dlg)
        if not dlg.result:
            return

        if dlg.result['action'] == 'reset':
            self.wiki_cache.pop(qid, None)
            wf['manual'] = False
            wf['excluded'] = False
        else:
            r = dlg.result
            self.wiki_cache[qid] = {
                'name': r['name'],
                'country': r['country'],
                'height_m': r['height_m'],
                'lat': r['lat'],
                'lon': r['lon'],
                'wiki_slug': r['wiki_slug'],
                'manual': r['manual'],
                'excluded': r['excluded'],
            }
            apply_cache_overrides({qid: wf}, self.wiki_cache)
            wf['excluded'] = r['excluded']
            wf['manual'] = r['manual']

        save_wiki_cache(self.wiki_cache)
        payload = build_export_payload(self.waterfalls, include_type=bool(self.include_type_var.get()))
        self.last_size_kb = write_waterfalls_js(payload)
        self._rebuild_ranked_index()
        self._update_metrics_labels(from_existing=False)
        self._refresh_table(keep_qid=qid)

    def _reexport_from_cache(self):
        if not self.waterfalls:
            return
        self.wiki_cache = load_wiki_cache()
        apply_cache_overrides(self.waterfalls, self.wiki_cache)
        payload = build_export_payload(self.waterfalls, include_type=bool(self.include_type_var.get()))
        self.last_size_kb = write_waterfalls_js(payload)
        self._rebuild_ranked_index()
        self._update_metrics_labels(from_existing=False)
        self._refresh_table()
        messagebox.showinfo(
            'Export Complete',
            f'Re-exported {os.path.basename(OUT_FILE)} ({self.last_size_kb:,.1f} KB).',
            parent=self,
        )

    # --- Threaded Workers ---

    def _begin_job(self, status_text):
        self.is_running = True
        self.run_btn.configure(state='disabled')
        self.clean_redir_btn.configure(state='disabled')
        self.snap_only_btn.configure(state='disabled')
        self.reexport_btn.configure(state='disabled')
        self.back_btn.configure(state='disabled')
        self.log_status_lbl.configure(text=status_text)
        self.clear_log()
        self.show_log_view()
        self.progress.start(12)

    def start_full_build(self):
        if self.is_running:
            return
        cfg = self._collect_cfg_from_ui()
        self._begin_job('Downloading waterfalls from Wikidata / Wikipedia...')
        threading.Thread(target=self._run_full_worker, args=(cfg,), daemon=True).start()

    def _run_full_worker(self, cfg):
        try:
            summary = build_waterfalls_data(cfg, log_fn=self.log)
            self.after(0, lambda: self._on_job_success(summary))
        except Exception as exc:
            err = str(exc)
            self.log(f'ERROR: {err}')
            self.after(0, lambda: self._on_job_error(err))

    def start_clean_redirects_only(self):
        if self.is_running or not self.waterfalls:
            return
        cfg = self._collect_cfg_from_ui()
        self._begin_job('Checking Wikipedia redirects & shared/list pages...')
        threading.Thread(target=self._run_clean_redir_worker, args=(cfg,), daemon=True).start()

    def _run_clean_redir_worker(self, cfg):
        try:
            resolve_and_dedupe_wiki_targets(self.waterfalls, log_fn=self.log)
            payload = build_export_payload(self.waterfalls, include_type=bool(cfg.get('include_type', True)))
            size_kb = write_waterfalls_js(payload, log_fn=self.log)
            stats = compute_stats(self.waterfalls, self.wiki_cache)
            summary = {
                'waterfalls': self.waterfalls,
                'cache': self.wiki_cache,
                'size_kb': size_kb,
                'stats': stats,
            }
            self.after(0, lambda: self._on_job_success(summary))
        except Exception as exc:
            err = str(exc)
            self.log(f'ERROR: {err}')
            self.after(0, lambda: self._on_job_error(err))

    def start_snap_only(self):
        if self.is_running or not self.waterfalls:
            return
        cfg = self._collect_cfg_from_ui()
        self._begin_job('Snapping loaded waterfalls to stream network (UPLAND_SKM & DIS_AV_CMS)...')
        threading.Thread(target=self._run_snap_worker, args=(cfg,), daemon=True).start()

    def _run_snap_worker(self, cfg):
        try:
            snap_waterfalls_to_streams(self.waterfalls, cfg, log_fn=self.log)
            payload = build_export_payload(self.waterfalls, include_type=bool(cfg.get('include_type', True)))
            size_kb = write_waterfalls_js(payload, log_fn=self.log)
            stats = compute_stats(self.waterfalls, self.wiki_cache)
            summary = {
                'waterfalls': self.waterfalls,
                'cache': self.wiki_cache,
                'size_kb': size_kb,
                'stats': stats,
            }
            self.after(0, lambda: self._on_job_success(summary))
        except Exception as exc:
            err = str(exc)
            self.log(f'ERROR: {err}')
            self.after(0, lambda: self._on_job_error(err))

    def _on_job_success(self, summary):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        self.clean_redir_btn.configure(state='normal')
        self.snap_only_btn.configure(state='normal')
        self.reexport_btn.configure(state='normal')
        self.back_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Done.')

        self.waterfalls = summary['waterfalls']
        self.wiki_cache = summary['cache']
        self.last_size_kb = summary['size_kb']
        self._rebuild_ranked_index()
        self._update_metrics_labels(from_existing=False)
        self._refresh_table()

        st = summary['stats']
        lc = st['lang_counts']
        tc = st['tier_counts']
        messagebox.showinfo(
            'Build Complete',
            (
                f'Saved {os.path.basename(OUT_FILE)} ({self.last_size_kb:,.1f} KB)\n\n'
                f'Active waterfalls: {st["total"]:,}\n'
                f'Tiers: T1 (z1-z3)={tc[1]:,}, T2 (z4-z5)={tc[2]:,}, T3 (z6+)={tc[3]:,}\n'
                f'Languages: en={lc["en"]:,}, es={lc["es"]:,}, pt={lc["pt"]:,}, fr={lc["fr"]:,}\n'
                f'Height populated: {st["with_height"]:,}\n'
                f'Streams snapped: {st["streams_snapped"]:,}  |  DIS_AV_CMS: {st["dis_matched"]:,}'
            ),
            parent=self,
        )
        self.show_setup_view()

    def _on_job_error(self, err_msg):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        if self.waterfalls:
            self.clean_redir_btn.configure(state='normal')
            self.snap_only_btn.configure(state='normal')
            self.reexport_btn.configure(state='normal')
        self.back_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build failed — review log below.')
        messagebox.showerror('Build Failed', err_msg, parent=self)


def main():
    app = WaterfallsBuilderApp()
    app.mainloop()


if __name__ == '__main__':
    main()
