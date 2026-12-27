import datetime
import json
import math
import os
import re
import sqlite3
import struct
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from collections import defaultdict
import tkinter as tk
from tkinter import filedialog, messagebox, scrolledtext, ttk

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

OUT_FILE = os.path.join(SCRIPT_DIR, 'dams_data.js')
WIKI_CACHE_FILE = os.path.join(SCRIPT_DIR, 'dam_wiki_cache.json')
CONFIG_FILE = os.path.join(SCRIPT_DIR, 'dam_build_config.json')

WIKIDATA_SPARQL_URL = 'https://query.wikidata.org/sparql'
USER_AGENT = 'GlobalGISFlowMap-DamBuilder/1.0 (https://blendpy.github.io/vibe-web-dev/)'

FALLBACK_LANGS = ('es', 'pt', 'fr')
ALLOWED_LANGS = ('en', 'es', 'pt', 'fr')

# Restrict to actual list/overview prefixes so real es/pt/fr dam names are preserved
LIST_OR_OVERVIEW_RE = re.compile(
    r'^(?:lists?\s+of\b|dams?\s+(?:of|in)\b|reservoirs?\s+(?:of|in)\b|'
    r'hydroelectric\s+(?:power\s+)?stations?\s+(?:of|in)\b|'
    r'hydroelectricity\s+in\b|geography\s+of\b|'
    r'liste\s+d(?:e\b|es\b|[\'\u2019])|'
    r'lista\s+d(?:e\b|a\b|o\b|as\b|os\b|el\b)|'
    r'anexo:)',
    re.IGNORECASE,
)

COORD_WKT_RE = re.compile(r'Point\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)', re.IGNORECASE)

# Generic dam/power-plant words stripped only when detecting duplicate dam + powerhouse pairs
DAM_STOP_WORDS = {
    'dam', 'dams', 'weir', 'barrage', 'presa', 'represa', 'barragem', 'dique',
    'hydroelectric', 'hydroelectricity', 'hydro', 'power', 'station', 'plant',
    'powerhouse', 'generating', 'generator', 'usina', 'hidreletrica',
    'hidroelectrica', 'centrale', 'hydraulique', 'elektrizitatswerk',
    'de', 'del', 'do', 'da', 'dos', 'das', 'du', 'des', 'la', 'le', 'les',
    'el', 'los', 'las', 'the', 'of', 'and', 'at', 'on', 'in', 'project',
    'scheme', 'facility', 'complex',
}

# Preserve directional/phase tokens so distinct nearby cascade dams do not merge
DAM_PHASE_WORDS = {
    'upper', 'lower', 'north', 'south', 'east', 'west', 'old', 'new',
    'little', 'big', 'i', 'ii', 'iii', 'iv', 'v', '1', '2', '3', '4', '5',
}


# ---------------------------------------------------------------------------
# Helpers: Language-Prefixed Wikipedia Slugs, Cutoffs, Tiers, Cache & Config
# ---------------------------------------------------------------------------

def split_lang_slug(value):
    """Split a stored slug like 'pt:Barragem_de_Belo_Monte' or 'Hoover_Dam' into (lang, bare_slug)."""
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


def clean_height_m(raw_val):
    """Sanity-bound dam structural height to 5-400 m to exclude crest elevations above sea level."""
    if raw_val is None or raw_val == '':
        return None
    try:
        hv = float(raw_val)
    except (ValueError, TypeError):
        return None
    if 5.0 <= hv <= 400.0:
        return round(hv, 1) if hv < 10 else int(round(hv))
    return None


def clean_capacity_mw(raw_val, from_watts=False):
    """Normalize nominal power output to MW (sanity bound: 1-30,000 MW)."""
    if raw_val is None or raw_val == '':
        return None
    try:
        val = float(raw_val)
    except (ValueError, TypeError):
        return None
    mw = (val / 1_000_000.0) if from_watts else val
    if 1.0 <= mw <= 30000.0:
        return round(mw, 1) if mw < 10 else int(round(mw))
    return None


def normalize_stream_ws(raw_ws):
    """Normalize ws arrays to [min_w, max_w, up, dis] or None."""
    if not isinstance(raw_ws, (list, tuple)) or len(raw_ws) < 2:
        return None
    try:
        min_w = int(raw_ws[0] or 0)
        max_w = int(raw_ws[1] or 0)
        up = int(round(float(raw_ws[2]))) if len(raw_ws) >= 3 and raw_ws[2] is not None else 0
        dis = clean_dis_value(raw_ws[3]) if len(raw_ws) >= 4 else 0
    except (ValueError, TypeError):
        return None
    if min_w > 0 and max_w > 0:
        return [min_w, max_w, up, dis]
    return None


def passes_major_cutoff(dam, cfg):
    """Curated major-dam filter; manual overrides are always kept."""
    if dam.get('manual'):
        return True
    if not cfg.get('use_major_cutoff', True):
        return True

    min_links = int(cfg.get('min_sitelinks', 8) or 8)
    min_h = float(cfg.get('min_height_m', 80) or 80)
    min_mw = float(cfg.get('min_capacity_mw', 250) or 250)

    sitelinks = int(dam.get('sitelinks') or 0)
    height_m = float(dam['height_m']) if dam.get('height_m') is not None else 0.0
    cap_mw = float(dam['capacity_mw']) if dam.get('capacity_mw') is not None else 0.0

    return (sitelinks >= min_links) or (height_m >= min_h) or (cap_mw >= min_mw)


def compute_dam_tier(dam):
    """
    3-level zoom visibility tier combining capacity_mw, DIS_AV_CMS, height_m, and sitelinks:
      1 = Global Icons (z1-z3)
      2 = Major Regional (z4-z5)
      3 = Remaining Curated Dams (z6+)
    """
    ws = normalize_stream_ws(dam.get('ws'))
    dis = ws[3] if ws else 0
    height_m = float(dam['height_m']) if dam.get('height_m') is not None else 0.0
    cap_mw = float(dam['capacity_mw']) if dam.get('capacity_mw') is not None else 0.0
    sitelinks = int(dam.get('sitelinks') or 0)

    if cap_mw >= 2000 or dis >= 2000 or height_m >= 180 or sitelinks >= 20:
        return 1
    if cap_mw >= 500 or dis >= 500 or height_m >= 100 or sitelinks >= 12:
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
        'use_fallback_langs': True,
        'include_hydro_stations': True,
        'dedupe_nearby': True,
        'filter_redirects': True,
        'use_major_cutoff': True,
        'min_sitelinks': 8,
        'min_height_m': 80,
        'min_capacity_mw': 250,
        'use_stream_snap': True,
        'streams_path': '',
        'snap_km': 4.0,
    }
    if not os.path.isfile(CONFIG_FILE):
        return defaults
    try:
        with open(CONFIG_FILE, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        if isinstance(raw, dict):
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
# HTTP Helpers: Wikidata SPARQL, Nearby Facility Dedupe & Redirect Cleanup
# ---------------------------------------------------------------------------

def http_get_json(url, headers=None, timeout=90, retries=3, log_fn=print):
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
                wait_s = 3.0 * attempt
                log_fn(f'  HTTP {exc.code}, retrying in {wait_s:.1f}s (attempt {attempt}/{retries})...')
                time.sleep(wait_s)
                continue
            raise
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                wait_s = 2.5 * attempt
                log_fn(f'  Request error ({exc}), retrying in {wait_s:.1f}s...')
                time.sleep(wait_s)
                continue
            raise
    raise last_err


def fetch_wikidata_dams_for_lang(lang, class_qid, class_label, min_sparql_sitelinks, log_fn=print):
    """
    Fetch geotagged Wikidata items under `class_qid` (Q12323 dam or Q15911738 hydro station)
    with a server-side sitelink floor to keep Blazegraph fast and avoid timeouts.
    Omits P31 subtype label GROUP_CONCAT for speed; keeps P2048 height (m) and P2109 capacity (MW).
    """
    query = f"""
SELECT ?item ?enLabel ?localLabel ?coord ?article ?sitelinks
       (MAX(?heightM) AS ?height)
       (MAX(?powerW) AS ?power)
       (GROUP_CONCAT(DISTINCT ?countryLabel; separator=" / ") AS ?countries)
WHERE {{
  ?item wdt:P31/wdt:P279* wd:{class_qid} .
  ?item wdt:P625 ?coord .
  ?item wikibase:sitelinks ?sitelinks .
  FILTER(?sitelinks >= {int(min_sparql_sitelinks)})
  ?article schema:about ?item ;
           schema:isPartOf <https://{lang}.wikipedia.org/> .
  FILTER NOT EXISTS {{ ?article wikibase:badge wd:Q70893996 . }}
  FILTER NOT EXISTS {{ ?article wikibase:badge wd:Q70894304 . }}
  OPTIONAL {{ ?item p:P2048/psn:P2048/wikibase:quantityAmount ?heightM . }}
  OPTIONAL {{ ?item p:P2109/psn:P2109/wikibase:quantityAmount ?powerW . }}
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
}}
GROUP BY ?item ?enLabel ?localLabel ?coord ?article ?sitelinks
"""
    url = WIKIDATA_SPARQL_URL + '?' + urllib.parse.urlencode({'query': query, 'format': 'json'})
    t0 = time.time()
    log_fn(f'Wikidata SPARQL [{lang}] {class_label} (wd:{class_qid}, sitelinks >= {min_sparql_sitelinks})...')
    data = http_get_json(
        url,
        headers={'Accept': 'application/sparql-results+json'},
        timeout=90,
        retries=3,
        log_fn=log_fn,
    )
    bindings = data.get('results', {}).get('bindings', [])
    log_fn(f'  Received {len(bindings):,} rows for [{lang}] {class_label} in {time.time() - t0:.1f}s')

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
        if LIST_OR_OVERVIEW_RE.match(name):
            continue

        country = row.get('countries', {}).get('value', '').strip()
        height_m = clean_height_m(row.get('height', {}).get('value', ''))
        cap_mw = clean_capacity_mw(row.get('power', {}).get('value', ''), from_watts=True)

        sitelinks = 0
        sl_raw = row.get('sitelinks', {}).get('value', '')
        if sl_raw:
            try:
                sitelinks = int(float(sl_raw))
            except ValueError:
                pass

        prev = records.get(qid)
        if prev is None:
            records[qid] = {
                'qid': qid,
                'lon': lon,
                'lat': lat,
                'name': name,
                'country': country,
                'height_m': height_m,
                'capacity_mw': cap_mw,
                'sitelinks': sitelinks,
                'wiki_slug': slug,
                'lang': lang,
                'source': f'wikidata-{class_label}-{lang}',
                'kind': class_label,  # 'dam' or 'hydro'
                'ws': None,
            }
        else:
            if prev['height_m'] is None and height_m is not None:
                prev['height_m'] = height_m
            if prev['capacity_mw'] is None and cap_mw is not None:
                prev['capacity_mw'] = cap_mw
            if not prev['country'] and country:
                prev['country'] = country
    return records


def _strip_accents(text):
    return ''.join(
        c for c in unicodedata.normalize('NFKD', text or '')
        if not unicodedata.combining(c)
    )


def _dam_name_tokens(name):
    norm = _strip_accents(name).lower().replace('-', ' ')
    return {t for t in re.findall(r'[a-z0-9]+', norm) if t not in DAM_STOP_WORDS}


def _is_same_facility(name_a, name_b):
    ta = _dam_name_tokens(name_a)
    tb = _dam_name_tokens(name_b)
    if not ta or not tb:
        return False
    if ta == tb:
        return True
    diff = ta.symmetric_difference(tb)
    if diff & DAM_PHASE_WORDS:
        return False
    shorter, longer = (ta, tb) if len(ta) <= len(tb) else (tb, ta)
    return shorter.issubset(longer) and any(len(t) >= 4 for t in shorter)


def _haversine_km(lon1, lat1, lon2, lat2):
    p = math.pi / 180.0
    dlat = (lat2 - lat1) * p
    dlon = (lon2 - lon1) * p
    a = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin(dlon / 2.0) ** 2
    )
    return 12742.0 * math.asin(min(1.0, math.sqrt(a)))


def dedupe_nearby_dams(dams, radius_km=1.5, log_fn=print):
    """
    Merge duplicate Wikidata items representing the same dam + powerhouse pair
    (within radius_km with matching/subset facility names). Protects manual overrides
    and avoids merging distinct cascade dams with phase/direction words (Upper/Lower, I/II).
    """
    cell_deg = 0.05
    buckets = defaultdict(list)
    active_items = [d for d in dams.values() if not d.get('excluded')]

    active_items.sort(
        key=lambda d: (
            0 if d.get('manual') else 1,
            -int(d.get('sitelinks') or 0),
            0 if d.get('lang') == 'en' else 1,
            0 if d.get('kind') == 'dam' else 1,
            -(float(d.get('capacity_mw') or 0)),
            -(float(d.get('height_m') or 0)),
            d['qid'],
        )
    )

    removed_qids = set()
    sample_merges = []

    for rec in active_items:
        qid = rec['qid']
        cx = int(math.floor(rec['lon'] / cell_deg))
        cy = int(math.floor(rec['lat'] / cell_deg))
        merged_into = None

        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for other in buckets.get((cx + dx, cy + dy), ()):
                    if _haversine_km(rec['lon'], rec['lat'], other['lon'], other['lat']) > radius_km:
                        continue
                    if _is_same_facility(rec['name'], other['name']):
                        merged_into = other
                        break
                if merged_into:
                    break
            if merged_into:
                break

        if merged_into is not None and not rec.get('manual'):
            if rec.get('height_m') is not None:
                prev_h = merged_into.get('height_m')
                if prev_h is None or rec['height_m'] > prev_h:
                    merged_into['height_m'] = rec['height_m']
            if rec.get('capacity_mw') is not None:
                prev_c = merged_into.get('capacity_mw')
                if prev_c is None or rec['capacity_mw'] > prev_c:
                    merged_into['capacity_mw'] = rec['capacity_mw']
            if not merged_into.get('country') and rec.get('country'):
                merged_into['country'] = rec['country']
            if int(rec.get('sitelinks') or 0) > int(merged_into.get('sitelinks') or 0):
                merged_into['sitelinks'] = rec['sitelinks']
            removed_qids.add(qid)
            if len(sample_merges) < 6:
                sample_merges.append(f'"{rec["name"]}" -> "{merged_into["name"]}"')
        else:
            buckets[(cx, cy)].append(rec)

    for qid in removed_qids:
        dams.pop(qid, None)

    if removed_qids:
        log_fn(f'Nearby dam/powerhouse dedupe (<= {radius_km:g} km): merged {len(removed_qids):,} duplicate(s).')
        if sample_merges:
            log_fn('  Samples: ' + ', '.join(sample_merges))
    else:
        log_fn(f'Nearby dam/powerhouse dedupe (<= {radius_km:g} km): 0 duplicates found.')
    return len(removed_qids)


def resolve_and_dedupe_wiki_targets(dams, log_fn=print):
    """
    Resolve Wikipedia redirects via MediaWiki API in batches of 50 per language.
    Drops missing links, disambiguation pages, redirects to list/overview pages,
    and duplicates pointing to the same resolved article. Protects manual overrides.
    """
    t0 = time.time()
    by_lang = defaultdict(list)
    for qid, d in dams.items():
        if d.get('excluded') or not d.get('wiki_slug'):
            continue
        lang, bare = split_lang_slug(d['wiki_slug'])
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
        d = dams.get(qid)
        if not d or d.get('manual'):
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
                    dams[qid]['wiki_slug'] = format_lang_slug(info['lang'], info['target'])
                    renamed_count += 1
            continue

        non_redirs = [(q, inf) for q, inf in group if not inf['was_redirect']]
        sample_title = group[0][1]['target']
        shared_samples.append((len(group), sample_title))

        if non_redirs:
            non_redirs.sort(
                key=lambda item: (
                    -int(dams[item[0]].get('sitelinks') or 0),
                    -(float(dams[item[0]].get('capacity_mw') or 0)),
                    -(float(dams[item[0]].get('height_m') or 0)),
                    item[0],
                )
            )
            keeper = non_redirs[0][0]
            for qid, _inf in group:
                if qid != keeper:
                    other = dams[qid]
                    if dams[keeper].get('height_m') is None and other.get('height_m') is not None:
                        dams[keeper]['height_m'] = other['height_m']
                    if dams[keeper].get('capacity_mw') is None and other.get('capacity_mw') is not None:
                        dams[keeper]['capacity_mw'] = other['capacity_mw']
                    to_remove.add(qid)
                    removed_reasons['shared-target'] += 1
        else:
            for qid, _inf in group:
                to_remove.add(qid)
                removed_reasons['shared-redirect'] += 1

    for qid in to_remove:
        dams.pop(qid, None)

    summary_parts = ', '.join(f'{k}: {v:,}' for k, v in sorted(removed_reasons.items())) or 'none'
    log_fn(
        f'Redirect/duplicate cleanup finished in {time.time() - t0:.1f}s: '
        f'removed {len(to_remove):,} ({summary_parts}); updated {renamed_count:,} canonical titles.'
    )
    if shared_samples:
        top_shared = sorted(shared_samples, reverse=True)[:6]
        log_fn('  Top shared targets cleaned: ' + ', '.join(f'"{title}" ({cnt})' for cnt, title in top_shared))

    return len(to_remove)


# ---------------------------------------------------------------------------
# Pure-Python GeoPackage / SpatiaLite Line Reader (Mainstem-Aware Dam Snap)
# ---------------------------------------------------------------------------

def _read_wkb_lines(blob, offset, is_spatialite_top=False, forced_endian=None):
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

    if base_type == 2:
        n_pts = struct.unpack_from(endian + 'I', blob, offset)[0]
        offset += 4
        pts = []
        for _ in range(n_pts):
            pts.append(struct.unpack_from(xy_fmt, blob, offset))
            offset += stride
        return [pts], offset

    if base_type == 5:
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

    if blob[0] == 0x47 and blob[1] == 0x50:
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

    if blob[0] == 0x00 and len(blob) >= 44 and blob[38] == 0x7C:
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
    """Find a spatial line table with min_w and max_w (plus optional UPLAND_SKM & DIS_AV_CMS)."""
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


def snap_dams_to_streams(dams, paths_cfg, log_fn=print):
    """
    Snap each dam to the stream network and store ws = [min_w, max_w, up, dis].
    Uses a wider mainstem tie-break radius than waterfalls so dam abutments and
    powerhouses beside reservoirs prefer the main river over tiny entering tributaries.
    """
    if not dams:
        return 0

    files = collect_db_files(paths_cfg.get('streams_path', ''))
    if not files:
        log_fn('Streams: no valid .gpkg/.sqlite file or folder configured (skipped).')
        return 0

    snap_km = max(0.1, float(paths_cfg.get('snap_km', 4.0) or 4.0))
    t0 = time.time()
    log_fn(f'Snapping {len(dams):,} dams to stream network (radius: {snap_km:g} km, mainstem tie-break)...')

    candidates_by_qid = defaultdict(list)
    dam_list = list(dams.values())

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
        in_box = [
            d for d in dam_list
            if bbox is None or (
                bbox[0] - pad_deg <= d['lon'] <= bbox[2] + pad_deg
                and bbox[1] - pad_deg <= d['lat'] <= bbox[3] + pad_deg
            )
        ]
        if not in_box:
            meta['conn'].close()
            continue

        sql = (
            f'SELECT {sel_sql} FROM "{rtree["name"]}" r '
            f'JOIN "{meta["table"]}" t ON t.rowid = r."{rtree["pk"]}" '
            f'WHERE r."{rtree["maxx"]}" >= ? AND r."{rtree["minx"]}" <= ? '
            f'AND r."{rtree["maxy"]}" >= ? AND r."{rtree["miny"]}" <= ?'
        )
        cur = meta['conn'].cursor()
        for d in in_box:
            lon, lat = d['lon'], d['lat']
            dlat = snap_km / 111.32
            dlon = snap_km / (111.32 * max(0.1, math.cos(math.radians(lat))))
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
                candidates_by_qid[d['qid']].append((dist, mw_int, xw_int, up_int, dis_val))

        meta['conn'].close()

    snapped = 0
    dis_ok = 0
    for qid, d in dams.items():
        cands = candidates_by_qid.get(qid)
        if not cands:
            d['ws'] = None
            continue

        nearest_dist = min(c[0] for c in cands)
        is_major_res = (
            (d.get('capacity_mw') or 0) >= 500
            or (d.get('height_m') or 0) >= 100
        )
        tie_km = 1.0 if is_major_res else 0.5
        window = [c for c in cands if c[0] <= nearest_dist + tie_km]
        best = max(window, key=lambda c: (c[4], c[3], -c[0]))
        d['ws'] = [best[1], best[2], best[3], best[4]]
        snapped += 1
        if best[4] > 0:
            dis_ok += 1

    log_fn(
        f'Stream snap complete: {snapped:,} / {len(dams):,} dams matched '
        f'(DIS_AV_CMS populated: {dis_ok:,}, <= {snap_km:g} km) in {time.time() - t0:.1f}s'
    )
    return snapped


# ---------------------------------------------------------------------------
# Payload Assembly, I/O & Core Build Pipeline
# ---------------------------------------------------------------------------

def apply_cache_overrides(dams, cache):
    for qid, d in dams.items():
        ov = cache.get(qid)
        if not isinstance(ov, dict):
            continue
        if ov.get('manual'):
            if 'name' in ov and ov['name']:
                d['name'] = ov['name']
            if 'country' in ov:
                d['country'] = ov['country']
            if 'height_m' in ov:
                d['height_m'] = ov['height_m']
            if 'capacity_mw' in ov:
                d['capacity_mw'] = ov['capacity_mw']
            if 'lat' in ov and ov['lat'] is not None:
                d['lat'] = round(float(ov['lat']), 4)
            if 'lon' in ov and ov['lon'] is not None:
                d['lon'] = round(float(ov['lon']), 4)
            if 'wiki_slug' in ov:
                d['wiki_slug'] = normalize_wiki_slug(ov['wiki_slug'])
                d['lang'] = split_lang_slug(d['wiki_slug'])[0] if d['wiki_slug'] else d.get('lang', 'en')
            d['manual'] = True
        if ov.get('excluded'):
            d['excluded'] = True


def build_export_payload(dams, cfg):
    fields = ['lon', 'lat', 'name', 'country', 'height_m', 'capacity_mw', 'sitelinks', 'wiki_slug', 'ws', 'tier']

    candidates = []
    for d in dams.values():
        if d.get('excluded') or not d.get('wiki_slug'):
            continue
        ws = normalize_stream_ws(d.get('ws'))
        d['ws'] = ws
        tier = compute_dam_tier(d)
        d['tier'] = tier
        candidates.append((tier, d, ws))

    candidates.sort(
        key=lambda item: (
            item[0],
            -int(item[1].get('sitelinks') or 0),
            -(float(item[1].get('capacity_mw') or 0)),
            -(item[2][3] if item[2] else 0),
            -(float(item[1].get('height_m') or 0)),
            item[1]['name'],
        )
    )

    out_map = {}
    for tier, d, ws in candidates:
        out_map[d['qid']] = [
            d['lon'],
            d['lat'],
            d['name'],
            d.get('country', ''),
            d.get('height_m', None),
            d.get('capacity_mw', None),
            int(d.get('sitelinks') or 0),
            d.get('wiki_slug', ''),
            ws,
            tier,
        ]

    cutoff_desc = (
        f'sitelinks>={cfg.get("min_sitelinks", 8)} OR '
        f'height>={cfg.get("min_height_m", 80)} m OR '
        f'capacity>={cfg.get("min_capacity_mw", 250)} MW'
        if cfg.get('use_major_cutoff', True)
        else 'disabled (all SPARQL rows)'
    )

    return {
        'generatedAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'),
        'fields': fields,
        'wsFields': ['min_w', 'max_w', 'up', 'dis'],
        'inclusionCutoff': cutoff_desc,
        'tierRules': {
            '1': 'z1-z3: capacity>=2000 MW OR dis>=2000 m3/s OR height>=180 m OR sitelinks>=20',
            '2': 'z4-z5: capacity>=500 MW OR dis>=500 m3/s OR height>=100 m OR sitelinks>=12',
            '3': 'z6+: all remaining curated dams',
        },
        'dams': out_map,
    }


def write_dams_js(payload, log_fn=None):
    if log_fn:
        log_fn(f'Writing {OUT_FILE} ...')
    tmp_path = OUT_FILE + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        f.write('window.DAMS_DATA = ')
        json.dump(payload, f, separators=(',', ':'), ensure_ascii=False)
        f.write(';\n')
    os.replace(tmp_path, OUT_FILE)
    return os.path.getsize(OUT_FILE) / 1024.0


def load_existing_dams():
    if not os.path.isfile(OUT_FILE):
        return None, None
    try:
        with open(OUT_FILE, 'r', encoding='utf-8') as f:
            raw = f.read().strip()
        prefix = 'window.DAMS_DATA ='
        if raw.startswith(prefix):
            raw = raw[len(prefix):].strip()
        if raw.endswith(';'):
            raw = raw[:-1].strip()
        payload = json.loads(raw)
        if not isinstance(payload, dict) or 'dams' not in payload:
            return None, None

        fields = payload.get('fields', [])
        idx_map = {name: i for i, name in enumerate(fields)}
        dams_dict = {}
        for qid, row in payload.get('dams', {}).items():
            slug = row[idx_map['wiki_slug']] if 'wiki_slug' in idx_map and len(row) > idx_map['wiki_slug'] else ''
            lang, _ = split_lang_slug(slug)
            raw_ws = row[idx_map['ws']] if 'ws' in idx_map and len(row) > idx_map['ws'] else None
            rec = {
                'qid': qid,
                'lon': row[idx_map.get('lon', 0)],
                'lat': row[idx_map.get('lat', 1)],
                'name': row[idx_map.get('name', 2)],
                'country': row[idx_map.get('country', 3)],
                'height_m': row[idx_map.get('height_m', 4)],
                'capacity_mw': row[idx_map['capacity_mw']] if 'capacity_mw' in idx_map and len(row) > idx_map['capacity_mw'] else None,
                'sitelinks': row[idx_map.get('sitelinks', 6)],
                'wiki_slug': slug,
                'lang': lang,
                'kind': 'dam',
                'ws': normalize_stream_ws(raw_ws),
                'source': 'loaded',
            }
            rec['tier'] = compute_dam_tier(rec)
            dams_dict[qid] = rec
        return payload, dams_dict
    except Exception:
        return None, None


def compute_stats(dams, cache):
    total = 0
    excluded = 0
    manual = 0
    with_height = 0
    with_cap = 0
    streams_snapped = 0
    dis_matched = 0
    lang_counts = {'en': 0, 'es': 0, 'pt': 0, 'fr': 0}
    tier_counts = {1: 0, 2: 0, 3: 0}

    for qid, d in dams.items():
        ov = cache.get(qid, {})
        if d.get('excluded') or ov.get('excluded'):
            excluded += 1
            continue
        total += 1
        if d.get('manual') or ov.get('manual'):
            manual += 1
        if d.get('height_m') is not None:
            with_height += 1
        if d.get('capacity_mw') is not None:
            with_cap += 1
        ws = normalize_stream_ws(d.get('ws'))
        if ws:
            streams_snapped += 1
            if ws[3] > 0:
                dis_matched += 1
        t = compute_dam_tier(d)
        tier_counts[t] = tier_counts.get(t, 0) + 1
        lang = split_lang_slug(d.get('wiki_slug', ''))[0]
        if lang in lang_counts:
            lang_counts[lang] += 1

    return {
        'total': total,
        'excluded': excluded,
        'manual': manual,
        'with_height': with_height,
        'with_cap': with_cap,
        'streams_snapped': streams_snapped,
        'dis_matched': dis_matched,
        'lang_counts': lang_counts,
        'tier_counts': tier_counts,
    }


def build_dams_data(cfg, log_fn=print):
    use_fallback = bool(cfg.get('use_fallback_langs', True))
    include_hydro = bool(cfg.get('include_hydro_stations', True))
    use_dedupe = bool(cfg.get('dedupe_nearby', True))
    filter_redirects = bool(cfg.get('filter_redirects', True))
    use_stream_snap = bool(cfg.get('use_stream_snap', True))

    langs = ('en',) + FALLBACK_LANGS if use_fallback else ('en',)
    classes = [('Q12323', 'dam')]
    if include_hydro:
        classes.append(('Q15911738', 'hydro'))

    dams = {}
    for lang in langs:
        sparql_floor = 3 if lang == 'en' else 2
        for class_qid, class_label in classes:
            recs = fetch_wikidata_dams_for_lang(
                lang, class_qid, class_label, sparql_floor, log_fn=log_fn
            )
            added = 0
            merged = 0
            for qid, rec in recs.items():
                if qid not in dams:
                    dams[qid] = rec
                    added += 1
                else:
                    existing = dams[qid]
                    if existing.get('height_m') is None and rec.get('height_m') is not None:
                        existing['height_m'] = rec['height_m']
                    if existing.get('capacity_mw') is None and rec.get('capacity_mw') is not None:
                        existing['capacity_mw'] = rec['capacity_mw']
                    if not existing.get('country') and rec.get('country'):
                        existing['country'] = rec['country']
                    if class_label == 'dam':
                        existing['kind'] = 'dam'
                    merged += 1
            log_fn(
                f'  Merged [{lang}] {class_label}: +{added:,} new, {merged:,} enriched '
                f'(running total: {len(dams):,})'
            )

    cache = load_wiki_cache()
    apply_cache_overrides(dams, cache)

    if use_dedupe:
        dedupe_nearby_dams(dams, radius_km=1.5, log_fn=log_fn)

    if cfg.get('use_major_cutoff', True):
        before_cnt = len(dams)
        dropped_minor = [
            qid for qid, d in dams.items()
            if not d.get('excluded') and not passes_major_cutoff(d, cfg)
        ]
        for qid in dropped_minor:
            dams.pop(qid, None)
        log_fn(
            f'Curated major-dam filter: kept {len(dams):,} / {before_cnt:,} '
            f'(dropped {len(dropped_minor):,} below sitelinks>={cfg.get("min_sitelinks", 8)}, '
            f'height>={cfg.get("min_height_m", 80)} m, capacity>={cfg.get("min_capacity_mw", 250)} MW).'
        )

    if filter_redirects:
        resolve_and_dedupe_wiki_targets(dams, log_fn=log_fn)

    if use_stream_snap:
        snap_dams_to_streams(dams, cfg, log_fn=log_fn)

    payload = build_export_payload(dams, cfg)
    size_kb = write_dams_js(payload, log_fn=log_fn)
    stats = compute_stats(dams, cache)

    lc = stats['lang_counts']
    tc = stats['tier_counts']
    log_fn(f'Saved {OUT_FILE} ({size_kb:,.1f} KB)')
    log_fn(
        f'Exported {stats["total"]:,} major dams '
        f'(en: {lc["en"]:,}, es: {lc["es"]:,}, pt: {lc["pt"]:,}, fr: {lc["fr"]:,}) | '
        f'Tiers: T1={tc[1]:,}, T2={tc[2]:,}, T3={tc[3]:,} | '
        f'MW: {stats["with_cap"]:,} | Ht: {stats["with_height"]:,} | '
        f'Streams: {stats["streams_snapped"]:,} (DIS: {stats["dis_matched"]:,}) | '
        f'Excluded: {stats["excluded"]:,}'
    )

    return {
        'payload': payload,
        'dams': dams,
        'cache': cache,
        'size_kb': size_kb,
        'stats': stats,
    }


# ---------------------------------------------------------------------------
# Modal Dialog: Manual Dam Override Editor
# ---------------------------------------------------------------------------

class DamOverrideDialog(tk.Toplevel):
    def __init__(self, parent, dam, cache_entry):
        super().__init__(parent)
        self.title(f'Edit Dam — {dam["qid"]}')
        self.resizable(False, False)
        self.transient(parent)
        self.grab_set()

        self.dam = dam
        self.result = None
        ov = cache_entry if isinstance(cache_entry, dict) else {}

        body = ttk.Frame(self, padding=14)
        body.pack(fill='both', expand=True)

        tier = compute_dam_tier(dam)
        ttk.Label(body, text=f'{dam["qid"]} — {dam["name"]}  (Tier {tier})', font=('TkDefaultFont', 11, 'bold')).pack(anchor='w')
        ws = normalize_stream_ws(dam.get('ws'))
        ws_txt = (
            f'Stream: min_w={ws[0]}, max_w={ws[1]}, up={ws[2]:,} km², dis={ws[3]:,} m³/s'
            if ws else 'Stream: (none snapped)'
        )
        ttk.Label(body, text=ws_txt, foreground='#475569').pack(anchor='w', pady=(2, 10))

        grid = ttk.Frame(body)
        grid.pack(fill='x', pady=(0, 8))

        ttk.Label(grid, text='Name:').grid(row=0, column=0, sticky='w', pady=3)
        self.name_var = tk.StringVar(value=ov.get('name', dam['name']))
        ttk.Entry(grid, textvariable=self.name_var, width=50).grid(row=0, column=1, columnspan=3, sticky='ew', padx=(6, 0), pady=3)

        ttk.Label(grid, text='Country:').grid(row=1, column=0, sticky='w', pady=3)
        self.country_var = tk.StringVar(value=ov.get('country', dam.get('country', '')))
        ttk.Entry(grid, textvariable=self.country_var, width=28).grid(row=1, column=1, sticky='ew', padx=(6, 10), pady=3)

        ttk.Label(grid, text='Height (m):').grid(row=1, column=2, sticky='w', pady=3)
        cur_h = ov.get('height_m', dam.get('height_m'))
        self.height_var = tk.StringVar(value='' if cur_h is None else str(cur_h))
        ttk.Entry(grid, textvariable=self.height_var, width=12).grid(row=1, column=3, sticky='ew', padx=(6, 0), pady=3)

        ttk.Label(grid, text='Capacity (MW):').grid(row=2, column=0, sticky='w', pady=3)
        cur_c = ov.get('capacity_mw', dam.get('capacity_mw'))
        self.cap_var = tk.StringVar(value='' if cur_c is None else str(cur_c))
        ttk.Entry(grid, textvariable=self.cap_var, width=16).grid(row=2, column=1, sticky='ew', padx=(6, 10), pady=3)

        ttk.Label(grid, text='Lat / Lon:').grid(row=2, column=2, sticky='w', pady=3)
        ll_frame = ttk.Frame(grid)
        ll_frame.grid(row=2, column=3, sticky='ew', padx=(6, 0), pady=3)
        self.lat_var = tk.StringVar(value=str(ov.get('lat', dam['lat'])))
        self.lon_var = tk.StringVar(value=str(ov.get('lon', dam['lon'])))
        ttk.Entry(ll_frame, textvariable=self.lat_var, width=9).pack(side='left', expand=True, fill='x')
        ttk.Entry(ll_frame, textvariable=self.lon_var, width=9).pack(side='left', expand=True, fill='x', padx=(4, 0))

        grid.columnconfigure(1, weight=1)
        grid.columnconfigure(3, weight=1)

        ttk.Label(
            body,
            text='Wikipedia Slug (en bare, or es:/pt:/fr: prefix) or Full URL:',
            font=('TkDefaultFont', 9, 'bold'),
        ).pack(anchor='w', pady=(4, 0))

        self.slug_var = tk.StringVar(value=ov.get('wiki_slug', dam.get('wiki_slug', '')))
        self.slug_entry = ttk.Entry(body, textvariable=self.slug_var, width=64)
        self.slug_entry.pack(fill='x', pady=(4, 2))
        self.slug_entry.focus_set()

        self.preview_lbl = ttk.Label(body, text='', foreground='#0284c7')
        self.preview_lbl.pack(anchor='w', pady=(0, 8))
        self.slug_var.trace_add('write', lambda *_: self._update_preview())
        self._update_preview()

        self.manual_var = tk.BooleanVar(value=True)
        ttk.Checkbutton(
            body,
            text='Lock as manual override (protect from automated rebuilds & cutoffs)',
            variable=self.manual_var,
        ).pack(anchor='w')

        self.excluded_var = tk.BooleanVar(value=bool(ov.get('excluded', dam.get('excluded', False))))
        ttk.Checkbutton(
            body,
            text='Exclude from exported dams_data.js (false positive / non-dam)',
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
        q = urllib.parse.quote(f'{self.name_var.get().strip()} dam')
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

        c_txt = self.cap_var.get().strip()
        cap_mw = None
        if c_txt:
            try:
                cv = float(c_txt)
                cap_mw = round(cv, 1) if cv < 10 else int(round(cv))
            except ValueError:
                messagebox.showwarning('Invalid Capacity', 'Capacity must be a number in MW (or blank).', parent=self)
                return

        self.result = {
            'action': 'save',
            'name': self.name_var.get().strip() or self.dam['name'],
            'country': self.country_var.get().strip(),
            'height_m': height_m,
            'capacity_mw': cap_mw,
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

class DamsBuilderApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('Global Major Dams & Stream Network Builder')
        self.geometry('1140x800')
        self.minsize(940, 680)

        self.is_running = False
        self.cfg = load_build_config()
        self.wiki_cache = load_wiki_cache()
        self.dams = {}
        self.ranked_rows = []
        self.last_size_kb = 0.0

        self._build_ui()
        self.show_setup_view()
        self._load_existing_summary()

    def _build_ui(self):
        self.main = ttk.Frame(self, padding=12)
        self.main.pack(fill='both', expand=True)

        # ===================================================================
        # VIEW 1: SETUP, STREAM PATH & DAMS TABLE
        # ===================================================================
        self.setup_container = ttk.Frame(self.main)

        # --- 1. Wikidata Sources & Curated Major-Dam Cutoffs ---
        src_frame = ttk.LabelFrame(
            self.setup_container,
            text='1. Wikidata Major Dams Sources & Curated Cutoff (Standard Library Only)',
            padding=8,
        )
        src_frame.pack(fill='x', pady=(0, 8))

        opt_row1 = ttk.Frame(src_frame)
        opt_row1.pack(fill='x')

        self.use_fallback_var = tk.BooleanVar(value=bool(self.cfg.get('use_fallback_langs', True)))
        ttk.Checkbutton(
            opt_row1,
            text='English-first + es / pt / fr fallback',
            variable=self.use_fallback_var,
        ).pack(side='left')

        self.include_hydro_var = tk.BooleanVar(value=bool(self.cfg.get('include_hydro_stations', True)))
        ttk.Checkbutton(
            opt_row1,
            text='Include hydroelectric stations (Q15911738)',
            variable=self.include_hydro_var,
        ).pack(side='left', padx=(14, 0))

        self.dedupe_nearby_var = tk.BooleanVar(value=bool(self.cfg.get('dedupe_nearby', True)))
        ttk.Checkbutton(
            opt_row1,
            text='Merge nearby dam/powerhouse pairs (<= 1.5 km)',
            variable=self.dedupe_nearby_var,
        ).pack(side='left', padx=(14, 0))

        self.filter_redirects_var = tk.BooleanVar(value=bool(self.cfg.get('filter_redirects', True)))
        ttk.Checkbutton(
            opt_row1,
            text='Filter redirects & list pages',
            variable=self.filter_redirects_var,
        ).pack(side='left', padx=(14, 0))

        opt_row2 = ttk.Frame(src_frame)
        opt_row2.pack(fill='x', pady=(6, 0))

        self.use_major_var = tk.BooleanVar(value=bool(self.cfg.get('use_major_cutoff', True)))
        ttk.Checkbutton(
            opt_row2,
            text='Major dams only (keep if ANY matches):',
            variable=self.use_major_var,
            command=self._sync_cutoff_states,
        ).pack(side='left')

        ttk.Label(opt_row2, text='Min sitelinks:').pack(side='left', padx=(14, 4))
        self.min_links_var = tk.StringVar(value=str(self.cfg.get('min_sitelinks', 8)))
        self.min_links_entry = ttk.Entry(opt_row2, textvariable=self.min_links_var, width=5)
        self.min_links_entry.pack(side='left')

        ttk.Label(opt_row2, text='Min height (m):').pack(side='left', padx=(12, 4))
        self.min_ht_var = tk.StringVar(value=str(self.cfg.get('min_height_m', 80)))
        self.min_ht_entry = ttk.Entry(opt_row2, textvariable=self.min_ht_var, width=6)
        self.min_ht_entry.pack(side='left')

        ttk.Label(opt_row2, text='Min capacity (MW):').pack(side='left', padx=(12, 4))
        self.min_mw_var = tk.StringVar(value=str(self.cfg.get('min_capacity_mw', 250)))
        self.min_mw_entry = ttk.Entry(opt_row2, textvariable=self.min_mw_var, width=6)
        self.min_mw_entry.pack(side='left')

        self.cutoff_widgets = [self.min_links_entry, self.min_ht_entry, self.min_mw_entry]

        # --- 2. Stream Network Snap ---
        ws_frame = ttk.LabelFrame(
            self.setup_container,
            text='2. Stream Network Pre-Join (Local .gpkg / .sqlite — Mainstem-Aware Tie-Break)',
            padding=8,
        )
        ws_frame.pack(fill='x', pady=(0, 8))

        ws_top = ttk.Frame(ws_frame)
        ws_top.pack(fill='x', pady=(0, 6))

        self.use_stream_snap_var = tk.BooleanVar(value=bool(self.cfg.get('use_stream_snap', True)))
        ttk.Checkbutton(
            ws_top,
            text='Snap each dam to stream [min_w, max_w, up, dis] (prefers mainstem river inside reservoir)',
            variable=self.use_stream_snap_var,
            command=self._sync_stream_states,
        ).pack(side='left')

        ttk.Label(ws_top, text='Snap radius (km):').pack(side='right', padx=(0, 4))
        self.snap_km_var = tk.StringVar(value=str(self.cfg.get('snap_km', 4.0)))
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
            text='3. Dams Dataset & Manual Override Editor (double-click any row to edit/exclude)',
            padding=8,
        )
        table_frame.pack(fill='both', expand=True, pady=(0, 8))

        self.file_status_lbl = ttk.Label(table_frame, text='Checking for dams_data.js...', font=('TkDefaultFont', 9, 'bold'))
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
                'Tier 3 (z6+ Curated)',
                'English Only',
                'Fallback (es/pt/fr)',
                'Has Capacity (MW)',
                'Has Height (m)',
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

        cols = ('rank', 'tier', 'qid', 'name', 'country', 'height', 'mw', 'links', 'lang', 'slug', 'ws')
        self.tree = ttk.Treeview(tree_wrap, columns=cols, show='headings', height=12)
        headings = [
            ('rank', '#', 40, 'center', False),
            ('tier', 'Tier', 40, 'center', False),
            ('qid', 'ID', 74, 'center', False),
            ('name', 'Dam Name', 195, 'w', True),
            ('country', 'Country', 110, 'w', True),
            ('height', 'Ht (m)', 52, 'e', False),
            ('mw', 'MW', 60, 'e', False),
            ('links', 'Links', 44, 'e', False),
            ('lang', 'Lang', 40, 'center', False),
            ('slug', 'Wikipedia Slug', 185, 'w', True),
            ('ws', 'Flow (dis / up)', 165, 'w', False),
        ]
        for cid, text, width, anchor, stretch in headings:
            self.tree.heading(cid, text=text)
            self.tree.column(cid, width=width, anchor=anchor, stretch=stretch)

        self.tree.tag_configure('tier1', background='#fffbeb')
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

        self._sync_cutoff_states()
        self._sync_stream_states()

    def _sync_cutoff_states(self):
        st = 'normal' if self.use_major_var.get() else 'disabled'
        for w in self.cutoff_widgets:
            w.configure(state=st)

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

    def _safe_int(self, var, default):
        try:
            return max(0, int(float(var.get().strip())))
        except ValueError:
            return default

    def _collect_cfg_from_ui(self):
        try:
            snap_km = float(self.snap_km_var.get().strip())
        except ValueError:
            snap_km = 4.0
        cfg = {
            'use_fallback_langs': bool(self.use_fallback_var.get()),
            'include_hydro_stations': bool(self.include_hydro_var.get()),
            'dedupe_nearby': bool(self.dedupe_nearby_var.get()),
            'filter_redirects': bool(self.filter_redirects_var.get()),
            'use_major_cutoff': bool(self.use_major_var.get()),
            'min_sitelinks': max(2, self._safe_int(self.min_links_var, 8)),
            'min_height_m': self._safe_int(self.min_ht_var, 80),
            'min_capacity_mw': self._safe_int(self.min_mw_var, 250),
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
        payload, dams_dict = load_existing_dams()
        self.wiki_cache = load_wiki_cache()
        if payload and dams_dict:
            self.dams = dams_dict
            apply_cache_overrides(self.dams, self.wiki_cache)

            for qid, ov in self.wiki_cache.items():
                if qid not in self.dams and isinstance(ov, dict) and ov.get('excluded'):
                    slug = normalize_wiki_slug(ov.get('wiki_slug', ''))
                    self.dams[qid] = {
                        'qid': qid,
                        'lon': ov.get('lon', 0.0),
                        'lat': ov.get('lat', 0.0),
                        'name': ov.get('name', qid),
                        'country': ov.get('country', ''),
                        'height_m': ov.get('height_m', None),
                        'capacity_mw': ov.get('capacity_mw', None),
                        'sitelinks': 0,
                        'wiki_slug': slug,
                        'lang': split_lang_slug(slug)[0] if slug else 'en',
                        'kind': 'dam',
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
                text='Status: dams_data.js has not been built yet.',
                foreground='#b45309',
            )
            self.metrics_lbl.configure(text='Click "Download & Build JS" to query Wikidata for major dams.')

    def _rebuild_ranked_index(self):
        for d in self.dams.values():
            d['tier'] = compute_dam_tier(d)
        ordered = sorted(
            self.dams.values(),
            key=lambda d: (
                1 if d.get('excluded') else 0,
                d['tier'],
                -int(d.get('sitelinks') or 0),
                -(float(d.get('capacity_mw') or 0)),
                -(d['ws'][3] if d.get('ws') and len(d['ws']) >= 4 else 0),
                -(float(d.get('height_m') or 0)),
                d['name'],
            ),
        )
        self.ranked_rows = [(idx, d) for idx, d in enumerate(ordered, start=1)]

    def _update_metrics_labels(self, from_existing=False):
        stats = compute_stats(self.dams, self.wiki_cache)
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
                f'MW: {stats["with_cap"]:,} | Ht: {stats["with_height"]:,}   •   '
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
        for rank, d in self.ranked_rows:
            qid = d['qid']
            is_excl = bool(d.get('excluded'))
            is_manual = bool(d.get('manual') or self.wiki_cache.get(qid, {}).get('manual'))
            slug = d.get('wiki_slug', '')
            lang = split_lang_slug(slug)[0] if slug else ''
            has_h = d.get('height_m') is not None
            has_c = d.get('capacity_mw') is not None
            ws = normalize_stream_ws(d.get('ws'))
            has_stream = ws is not None
            has_dis = bool(ws and ws[3] > 0)
            tier = d.get('tier') or compute_dam_tier(d)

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
                if mode == 'Tier 3 (z6+ Curated)' and tier != 3:
                    continue
                if mode == 'English Only' and lang != 'en':
                    continue
                if mode == 'Fallback (es/pt/fr)' and lang == 'en':
                    continue
                if mode == 'Has Capacity (MW)' and not has_c:
                    continue
                if mode == 'Has Height (m)' and not has_h:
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
                hay = f'{qid} {d["name"]} {d.get("country", "")} {slug}'.lower()
                if query not in hay:
                    continue

            ht_txt = '' if not has_h else str(d['height_m'])
            mw_txt = '' if not has_c else f'{d["capacity_mw"]:,}'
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
                    d['name'],
                    d.get('country', ''),
                    ht_txt,
                    mw_txt,
                    int(d.get('sitelinks') or 0),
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
        if not sel or sel[0] not in self.dams:
            self.edit_btn.configure(state='disabled')
            self.open_wiki_btn.configure(state='disabled')
            return
        d = self.dams[sel[0]]
        self.edit_btn.configure(state='normal')
        self.open_wiki_btn.configure(state='normal' if d.get('wiki_slug') else 'disabled')

    def _open_selected_wiki(self):
        sel = self.tree.selection()
        if not sel:
            return
        d = self.dams.get(sel[0])
        if d and d.get('wiki_slug'):
            webbrowser.open(wiki_url_from_slug(d['wiki_slug']))

    def _edit_selected(self):
        sel = self.tree.selection()
        if not sel:
            return
        qid = sel[0]
        d = self.dams.get(qid)
        if not d:
            return

        dlg = DamOverrideDialog(self, d, self.wiki_cache.get(qid))
        self.wait_window(dlg)
        if not dlg.result:
            return

        if dlg.result['action'] == 'reset':
            self.wiki_cache.pop(qid, None)
            d['manual'] = False
            d['excluded'] = False
        else:
            r = dlg.result
            self.wiki_cache[qid] = {
                'name': r['name'],
                'country': r['country'],
                'height_m': r['height_m'],
                'capacity_mw': r['capacity_mw'],
                'lat': r['lat'],
                'lon': r['lon'],
                'wiki_slug': r['wiki_slug'],
                'manual': r['manual'],
                'excluded': r['excluded'],
            }
            apply_cache_overrides({qid: d}, self.wiki_cache)
            d['excluded'] = r['excluded']
            d['manual'] = r['manual']

        save_wiki_cache(self.wiki_cache)
        payload = build_export_payload(self.dams, self.cfg)
        self.last_size_kb = write_dams_js(payload)
        self._rebuild_ranked_index()
        self._update_metrics_labels(from_existing=False)
        self._refresh_table(keep_qid=qid)

    def _reexport_from_cache(self):
        if not self.dams:
            return
        self.wiki_cache = load_wiki_cache()
        apply_cache_overrides(self.dams, self.wiki_cache)
        payload = build_export_payload(self.dams, self.cfg)
        self.last_size_kb = write_dams_js(payload)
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
        self._begin_job('Downloading major dams from Wikidata...')
        threading.Thread(target=self._run_full_worker, args=(cfg,), daemon=True).start()

    def _run_full_worker(self, cfg):
        try:
            summary = build_dams_data(cfg, log_fn=self.log)
            self.after(0, lambda: self._on_job_success(summary))
        except Exception as exc:
            err = str(exc)
            self.log(f'ERROR: {err}')
            self.after(0, lambda: self._on_job_error(err))

    def start_clean_redirects_only(self):
        if self.is_running or not self.dams:
            return
        cfg = self._collect_cfg_from_ui()
        self._begin_job('Checking Wikipedia redirects & list pages...')
        threading.Thread(target=self._run_clean_redir_worker, args=(cfg,), daemon=True).start()

    def _run_clean_redir_worker(self, cfg):
        try:
            resolve_and_dedupe_wiki_targets(self.dams, log_fn=self.log)
            payload = build_export_payload(self.dams, cfg)
            size_kb = write_dams_js(payload, log_fn=self.log)
            stats = compute_stats(self.dams, self.wiki_cache)
            summary = {
                'dams': self.dams,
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
        if self.is_running or not self.dams:
            return
        cfg = self._collect_cfg_from_ui()
        self._begin_job('Snapping loaded dams to stream network (mainstem-aware)...')
        threading.Thread(target=self._run_snap_worker, args=(cfg,), daemon=True).start()

    def _run_snap_worker(self, cfg):
        try:
            snap_dams_to_streams(self.dams, cfg, log_fn=self.log)
            payload = build_export_payload(self.dams, cfg)
            size_kb = write_dams_js(payload, log_fn=self.log)
            stats = compute_stats(self.dams, self.wiki_cache)
            summary = {
                'dams': self.dams,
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

        self.dams = summary['dams']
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
                f'Active major dams: {st["total"]:,}\n'
                f'Tiers: T1 (z1-z3)={tc[1]:,}, T2 (z4-z5)={tc[2]:,}, T3 (z6+)={tc[3]:,}\n'
                f'Languages: en={lc["en"]:,}, es={lc["es"]:,}, pt={lc["pt"]:,}, fr={lc["fr"]:,}\n'
                f'Capacity (MW): {st["with_cap"]:,}  |  Height (m): {st["with_height"]:,}\n'
                f'Streams snapped: {st["streams_snapped"]:,}  |  DIS_AV_CMS: {st["dis_matched"]:,}'
            ),
            parent=self,
        )
        self.show_setup_view()

    def _on_job_error(self, err_msg):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        if self.dams:
            self.clean_redir_btn.configure(state='normal')
            self.snap_only_btn.configure(state='normal')
            self.reexport_btn.configure(state='normal')
        self.back_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build failed — review log below.')
        messagebox.showerror('Build Failed', err_msg, parent=self)


def main():
    app = DamsBuilderApp()
    app.mainloop()


if __name__ == '__main__':
    main()