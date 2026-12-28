import datetime
import json
import math
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import threading
import time
import unicodedata
import urllib.parse
import webbrowser
from collections import defaultdict
import tkinter as tk
from tkinter import filedialog, messagebox, scrolledtext, ttk

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

OUT_FILE = os.path.join(SCRIPT_DIR, 'dams_data.js')
WIKIDATA_BACKUP_FILE = os.path.join(SCRIPT_DIR, 'dams_data_wikidata.js')
WIKI_CACHE_FILE = os.path.join(SCRIPT_DIR, 'dam_wiki_cache.json')
CONFIG_FILE = os.path.join(SCRIPT_DIR, 'dam_gdw_build_config.json')

DEFAULT_T4_OUT_DIR = os.path.expanduser('~/streams_export')
PMTILES_SUBDIR = 'pmtiles'
T4_GEOJSONL_NAME = 'dams_t4.geojsonl'
T4_PMTILES_NAME = 'dams_t4.pmtiles'
T4_SOURCE_LAYER = 'dams_t4'
T4_MIN_ZOOM = 8              # All remaining GDW barriers appear at z8+
T4_MAX_ZOOM = 9              # Crisp ~19 m tile-unit precision; MapLibre overzooms z10+
GITHUB_LIMIT_MB = 100.0

ALLOWED_LANGS = ('en', 'es', 'pt', 'fr')

MISSING_STRINGS = {'', 'none', 'null', 'nan', 'n/a', 'na', 'unknown', 'unnamed', '-99', '-999', '-9999'}

# Generic dam/power-plant words stripped only when matching GDW names to Wikidata names
DAM_STOP_WORDS = {
    'dam', 'dams', 'weir', 'barrage', 'presa', 'represa', 'barragem', 'dique',
    'reservoir', 'lake', 'lago', 'lac', 'embalse', 'represamiento', 'lagoon',
    'hydroelectric', 'hydroelectricity', 'hydro', 'power', 'station', 'plant',
    'powerhouse', 'generating', 'generator', 'usina', 'hidreletrica',
    'hidroelectrica', 'centrale', 'hydraulique', 'elektrizitatswerk',
    'de', 'del', 'do', 'da', 'dos', 'das', 'du', 'des', 'la', 'le', 'les',
    'el', 'los', 'las', 'the', 'of', 'and', 'at', 'on', 'in', 'project',
    'scheme', 'facility', 'complex', 'barrier',
}

# Preserve directional/phase tokens so distinct cascade dams do not cross-match
DAM_PHASE_WORDS = {
    'upper', 'lower', 'north', 'south', 'east', 'west', 'old', 'new',
    'little', 'big', 'i', 'ii', 'iii', 'iv', 'v', '1', '2', '3', '4', '5',
}


# ---------------------------------------------------------------------------
# Helpers: Cleaning GDW Sentinels, Slugs, Naming, Tiers, Cache & Config
# ---------------------------------------------------------------------------

def clean_gdw_str(val):
    if val is None:
        return ''
    s = re.sub(r'\s+', ' ', str(val)).strip()
    if s.lower() in MISSING_STRINGS:
        return ''
    return s


def clean_gdw_num(val, min_val=0.0, max_val=None, sentinel_caps=()):
    """Clean GDW numeric fields: drop NULLs, -99/-9999 flags, out-of-range, and cap flags."""
    if val is None or val == '':
        return None
    try:
        v = float(val)
    except (ValueError, TypeError):
        return None
    if not math.isfinite(v) or v <= -90.0:
        return None
    for cap in sentinel_caps:
        if abs(v - cap) < 1e-6:
            return None
    if v < min_val:
        return None
    if max_val is not None and v > max_val:
        return None
    return v


def round_compact(val, decimals=1):
    if val is None:
        return None
    v = float(val)
    if v >= 100.0:
        return int(round(v))
    if v >= 10.0:
        return int(round(v)) if abs(v - round(v)) < 0.05 else round(v, 1)
    r = round(v, decimals)
    return int(r) if r == int(r) else r


def clean_gdw_year(year_val, year_txt=None):
    if year_val is not None and year_val != '':
        try:
            yv = int(round(float(year_val)))
            if 1000 <= yv <= 2035:
                return yv
        except (ValueError, TypeError):
            pass
    txt = clean_gdw_str(year_txt)
    if txt:
        m = re.search(r'\b(1[5-9]\d{2}|20[0-3]\d)\b', txt)
        if m:
            return int(m.group(1))
    return None


def clean_dis_value(raw_val):
    if raw_val is None or raw_val == '':
        return 0
    try:
        dv = float(raw_val)
    except (ValueError, TypeError):
        return 0
    if not math.isfinite(dv) or dv <= 0:
        return 0
    return round(dv, 1) if dv < 10 else int(round(dv))


def split_lang_slug(value):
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


def normalize_stream_ws(raw_ws):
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


def make_gdw_display_name(dam_name, res_name, river, gdw_id):
    if dam_name:
        return dam_name
    if res_name:
        return res_name
    if river:
        return f'Unnamed Dam ({river})'
    return f'Unnamed Dam (GDW {gdw_id})'


def compute_dam_tier(dam):
    """
    3-level zoom visibility tier for dams_data.js (T1-T3):
      1 = Global Icons (z1-z3)
      2 = Major Regional (z4-z5)
      3 = Remaining Curated Dams (z6-z7; still visible z8+ alongside T4 PMTiles)
    """
    ws = normalize_stream_ws(dam.get('ws'))
    dis = ws[3] if ws else 0
    cap_mcm = float(dam['cap_mcm']) if dam.get('cap_mcm') is not None else 0.0
    cap_mw = float(dam['capacity_mw']) if dam.get('capacity_mw') is not None else 0.0
    height_m = float(dam['height_m']) if dam.get('height_m') is not None else 0.0
    sitelinks = int(dam.get('sitelinks') or 0)

    if cap_mcm >= 5000 or cap_mw >= 2000 or height_m >= 180 or sitelinks >= 20:
        return 1
    if cap_mcm >= 500 or cap_mw >= 500 or height_m >= 100 or sitelinks >= 12 or dis >= 1000:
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
    default_wd = WIKIDATA_BACKUP_FILE if os.path.isfile(WIKIDATA_BACKUP_FILE) else (
        OUT_FILE if os.path.isfile(OUT_FILE) else ''
    )
    defaults = {
        'gdw_path': '',
        'wikidata_js_path': default_wd,
        'streams_path': '',
        'min_cap_mcm': 100.0,
        'min_height_m': 50.0,
        'merge_wikidata': True,
        'append_unmatched_wd': True,
        'use_stream_join': True,
        'snap_km': 4.0,
        'build_t4_pmtiles': True,
        't4_out_dir': DEFAULT_T4_OUT_DIR,
        't4_spatial_fallback': True,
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
# Pure-Python GeoPackage / SpatiaLite Geometry Readers (Points & Lines)
# ---------------------------------------------------------------------------

def _unwrap_geom_header(blob):
    """Return (wkb_offset, is_spatialite_top, endian) or (None, False, None)."""
    if not blob or len(blob) < 10:
        return None, False, None

    if blob[0] == 0x47 and blob[1] == 0x50:  # GeoPackage
        flags = blob[3]
        if (flags >> 4) & 1:  # empty geometry flag
            return None, False, None
        env_code = (flags >> 1) & 0x07
        env_size = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get(env_code, 0)
        wkb_offset = 8 + env_size
        if wkb_offset >= len(blob):
            return None, False, None
        return wkb_offset, False, None

    if blob[0] == 0x00 and len(blob) >= 44 and blob[38] == 0x7C:  # SpatiaLite
        endian = '<' if blob[1] == 1 else '>'
        return 39, True, endian

    return 0, False, None


def _parse_wkb_type(raw_type):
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

    dims = 2 + (1 if has_z else 0) + (1 if has_m else 0)
    return base_type, has_srid, dims * 8


def parse_point_blob(blob):
    wkb_offset, is_sl, forced_endian = _unwrap_geom_header(blob)
    if wkb_offset is None:
        return None
    if is_sl:
        endian = forced_endian
        raw_type = struct.unpack_from(endian + 'I', blob, wkb_offset)[0]
        offset = wkb_offset + 4
    else:
        bo = blob[wkb_offset]
        endian = '<' if bo == 1 else '>'
        raw_type = struct.unpack_from(endian + 'I', blob, wkb_offset + 1)[0]
        offset = wkb_offset + 5

    base_type, has_srid, _stride = _parse_wkb_type(raw_type)
    if has_srid and not is_sl:
        offset += 4

    if base_type == 1:  # Point
        if offset + 16 > len(blob):
            return None
        return struct.unpack_from(endian + '2d', blob, offset)

    if base_type == 4:  # MultiPoint (take first point)
        if offset + 4 > len(blob):
            return None
        n_pts = struct.unpack_from(endian + 'I', blob, offset)[0]
        if n_pts < 1:
            return None
        sub_off = offset + 4
        if is_sl and blob[sub_off] == 0x69:
            sub_type = struct.unpack_from(endian + 'I', blob, sub_off + 1)[0]
            sub_off += 5
            sb, _hs, _st = _parse_wkb_type(sub_type)
            if sb == 1 and sub_off + 16 <= len(blob):
                return struct.unpack_from(endian + '2d', blob, sub_off)
        else:
            sbo = blob[sub_off]
            sendian = '<' if sbo == 1 else '>'
            sub_type = struct.unpack_from(sendian + 'I', blob, sub_off + 1)[0]
            sb, hs, _st = _parse_wkb_type(sub_type)
            sub_off += 5 + (4 if hs else 0)
            if sb == 1 and sub_off + 16 <= len(blob):
                return struct.unpack_from(sendian + '2d', blob, sub_off)

    return None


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

    base_type, has_srid, stride = _parse_wkb_type(raw_type)
    if has_srid and not is_spatialite_top:
        offset += 4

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
    wkb_offset, is_sl, forced_endian = _unwrap_geom_header(blob)
    if wkb_offset is None:
        return []
    lines, _ = _read_wkb_lines(blob, wkb_offset, is_spatialite_top=is_sl, forced_endian=forced_endian)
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


# ---------------------------------------------------------------------------
# GDW Barriers (.gpkg / .sqlite) Reader — Splits T1-T3 vs T4 Cleanly
# ---------------------------------------------------------------------------

def inspect_gdw_db(db_path):
    """Locate the barrier point table inside a GDW .gpkg or .sqlite database."""
    conn = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
    cur = conn.cursor()
    tables = {row[0] for row in cur.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view')")}

    geom_candidates = []
    if 'gpkg_geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT table_name, column_name FROM gpkg_geometry_columns').fetchall()
    elif 'geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT f_table_name, f_geometry_column FROM geometry_columns').fetchall()
    else:
        for t in sorted(tables):
            if t.startswith(('sqlite_', 'gpkg_', 'rtree_', 'idx_')):
                continue
            geom_candidates.append((t, None))

    for tbl_name, geom_col in geom_candidates:
        col_info = cur.execute(f'PRAGMA table_info("{tbl_name}")').fetchall()
        col_map = {row[1].lower(): row[1] for row in col_info}

        gdw_id_col = _find_col(col_map, ('gdw_id', 'gdwid', 'id'))
        cap_col = _find_col(col_map, ('cap_mcm', 'cap_max', 'cap_rep'))
        hgt_col = _find_col(col_map, ('dam_hgt_m', 'hgt_m', 'height_m'))
        if not gdw_id_col or (not cap_col and not hgt_col):
            continue

        return {
            'conn': conn,
            'table': tbl_name,
            'geom_col': geom_col,
            'cols': {
                'gdw_id': gdw_id_col,
                'dam_name': _find_col(col_map, ('dam_name', 'name')),
                'res_name': _find_col(col_map, ('res_name',)),
                'river': _find_col(col_map, ('river', 'river_name')),
                'country': _find_col(col_map, ('country',)),
                'sec_cntry': _find_col(col_map, ('sec_cntry',)),
                'cap_mcm': cap_col,
                'dam_hgt_m': hgt_col,
                'area_skm': _find_col(col_map, ('area_skm', 'area_poly', 'area_rep')),
                'dis_avg_ls': _find_col(col_map, ('dis_avg_ls',)),
                'catch_skm': _find_col(col_map, ('catch_skm',)),
                'year_dam': _find_col(col_map, ('year_dam', 'year')),
                'year_txt': _find_col(col_map, ('year_txt',)),
                'url': _find_col(col_map, ('url', 'wiki_url', 'link')),
                'long_riv': _find_col(col_map, ('long_riv', 'long_dd', 'lon', 'longitude')),
                'lat_riv': _find_col(col_map, ('lat_riv', 'lat_dd', 'lat', 'latitude')),
                'hyriv_id': _find_col(col_map, ('hyriv_id', 'hyrivid', 'reach_id')),
            },
        }

    conn.close()
    return None


def load_gdw_barriers(gdw_path, min_cap_mcm=100.0, min_height_m=50.0, include_t4=True, log_fn=print):
    """Return (major_dams_dict, t4_dams_dict) split cleanly by min_cap_mcm OR min_height_m."""
    p = os.path.expanduser(str(gdw_path or '').strip())
    if not os.path.isfile(p):
        raise FileNotFoundError(f'GDW GeoPackage/SQLite file not found: {p}')

    t0 = time.time()
    meta = inspect_gdw_db(p)
    if not meta:
        raise ValueError(
            f'No GDW barrier table (with GDW_ID and CAP_MCM / DAM_HGT_M) found in {os.path.basename(p)}.'
        )

    c = meta['cols']
    col_names = [
        'gdw_id', 'dam_name', 'res_name', 'river', 'country', 'sec_cntry',
        'cap_mcm', 'dam_hgt_m', 'area_skm', 'dis_avg_ls', 'catch_skm',
        'year_dam', 'year_txt', 'url', 'long_riv', 'lat_riv', 'hyriv_id',
    ]
    sel_parts = [f't."{c[k]}"' if c[k] else 'NULL' for k in col_names]
    sel_parts.append(f't."{meta["geom_col"]}"' if meta['geom_col'] else 'NULL')

    sql = f'SELECT {", ".join(sel_parts)} FROM "{meta["table"]}" t'
    params = []
    if not include_t4:
        where_clauses = []
        if c['cap_mcm'] and min_cap_mcm > 0:
            where_clauses.append(f'(t."{c["cap_mcm"]}" IS NOT NULL AND t."{c["cap_mcm"]}" >= ?)')
            params.append(float(min_cap_mcm))
        if c['dam_hgt_m'] and min_height_m > 0:
            where_clauses.append(f'(t."{c["dam_hgt_m"]}" IS NOT NULL AND t."{c["dam_hgt_m"]}" >= ?)')
            params.append(float(min_height_m))
        if where_clauses:
            sql += ' WHERE ' + ' OR '.join(where_clauses)

    log_fn(
        f'Reading GDW barriers from {os.path.basename(p)} ({meta["table"]}) '
        f'[T1-T3: CAP_MCM >= {min_cap_mcm:g} OR DAM_HGT_M >= {min_height_m:g}'
        f'{" | T4: all remaining" if include_t4 else ""}]...'
    )
    if c['hyriv_id']:
        log_fn(f'  Found reach ID column: {c["hyriv_id"]} (direct join enabled).')
    else:
        log_fn('  Note: no HYRIV_ID column in GDW file; will use spatial stream snapping.')

    major_dams = {}
    t4_dams = {}
    named_maj = 0
    named_t4 = 0
    t4_hyriv = 0
    skipped_geom = 0

    cur = meta['conn'].cursor()
    for row in cur.execute(sql, params):
        (
            raw_id, raw_dname, raw_rname, raw_river, raw_ctry, raw_sec_ctry,
            raw_cap, raw_hgt, raw_area, raw_dis_ls, raw_catch,
            raw_yr, raw_yr_txt, raw_url, raw_lon, raw_lat, raw_hyriv, geom_blob,
        ) = row

        try:
            gdw_id = int(raw_id)
        except (ValueError, TypeError):
            skipped_geom += 1
            continue
        if gdw_id <= 0:
            skipped_geom += 1
            continue

        cap_mcm = round_compact(clean_gdw_num(raw_cap, min_val=0.0))
        height_m = round_compact(clean_gdw_num(raw_hgt, min_val=1.0, max_val=450.0))

        passes_cap = (min_cap_mcm > 0 and cap_mcm is not None and cap_mcm >= min_cap_mcm)
        passes_hgt = (min_height_m > 0 and height_m is not None and height_m >= min_height_m)
        is_major = (min_cap_mcm <= 0 and min_height_m <= 0) or passes_cap or passes_hgt
        if not is_major and not include_t4:
            continue

        lon = None
        lat = None
        if raw_lon is not None and raw_lat is not None:
            try:
                lo, la = float(raw_lon), float(raw_lat)
                if -180.0 <= lo <= 180.0 and -90.0 <= la <= 90.0:
                    lon, lat = lo, la
            except (ValueError, TypeError):
                pass
        if (lon is None or lat is None) and geom_blob:
            pt = parse_point_blob(geom_blob)
            if pt and -180.0 <= pt[0] <= 180.0 and -90.0 <= pt[1] <= 90.0:
                lon, lat = pt[0], pt[1]
        if lon is None or lat is None:
            skipped_geom += 1
            continue

        dam_name = clean_gdw_str(raw_dname)
        res_name = clean_gdw_str(raw_rname)
        river = clean_gdw_str(raw_river)
        url = clean_gdw_str(raw_url)

        ctry = clean_gdw_str(raw_ctry)
        sec_ctry = clean_gdw_str(raw_sec_ctry)
        country = f'{ctry} / {sec_ctry}' if (ctry and sec_ctry and sec_ctry.lower() != ctry.lower()) else (ctry or sec_ctry)

        area_skm = round_compact(clean_gdw_num(raw_area, min_val=0.0))
        dis_ls = clean_gdw_num(raw_dis_ls, min_val=0.0)
        gdw_dis_cms = clean_dis_value(dis_ls / 1000.0) if dis_ls is not None else 0
        catch_skm = clean_gdw_num(raw_catch, min_val=0.0)
        gdw_catch_int = int(round(catch_skm)) if catch_skm is not None else 0
        year = clean_gdw_year(raw_yr, raw_yr_txt)

        hyriv_id = 0
        if raw_hyriv is not None and raw_hyriv != '':
            try:
                hv = int(round(float(raw_hyriv)))
                if hv > 0:
                    hyriv_id = hv
            except (ValueError, TypeError):
                pass

        key = f'GDW_{gdw_id}'
        rec = {
            'id': key,
            'gdw_id': gdw_id,
            'lon': round(lon, 4) + 0.0,
            'lat': round(lat, 4) + 0.0,
            'name': make_gdw_display_name(dam_name, res_name, river, gdw_id),
            'dam_name': dam_name,
            'res_name': res_name,
            'river': river,
            'country': country,
            'height_m': height_m,
            'capacity_mw': None,
            'cap_mcm': cap_mcm,
            'area_skm': area_skm,
            'year': year,
            'url': url,
            'sitelinks': 0,
            'wiki_slug': '',
            'lang': 'en',
            'hyriv_id': hyriv_id,
            'gdw_dis_cms': gdw_dis_cms,
            'gdw_catch_skm': gdw_catch_int,
            'ws': None,
            'source': 'gdw',
            'is_t4': not is_major,
        }

        if is_major:
            if dam_name or res_name:
                named_maj += 1
            major_dams[key] = rec
        else:
            if dam_name or res_name:
                named_t4 += 1
            if hyriv_id > 0:
                t4_hyriv += 1
            t4_dams[key] = rec

    meta['conn'].close()
    log_fn(
        f'  Loaded in {time.time() - t0:.1f}s -> '
        f'T1-T3 GDW: {len(major_dams):,} (named: {named_maj:,}) | '
        f'T4 GDW: {len(t4_dams):,} (named: {named_t4:,}, HYRIV_ID>0: {t4_hyriv:,}) | '
        f'Skipped bad ID/geom: {skipped_geom:,}'
    )
    return major_dams, t4_dams


# ---------------------------------------------------------------------------
# Wikidata JS Enrichment Loader & Safe Two-Pass Merge (+ Name-Only T4 Promote)
# ---------------------------------------------------------------------------

def _strip_accents(text):
    return ''.join(
        c for c in unicodedata.normalize('NFKD', text or '')
        if not unicodedata.combining(c)
    )


def _dam_name_tokens(name):
    norm = _strip_accents(name).lower().replace('-', ' ')
    return {t for t in re.findall(r'[a-z0-9]+', norm) if t not in DAM_STOP_WORDS}


def _name_match_score(wd_name, gdw_name):
    """Return > 0 if names clearly match (2=exact token set, 1=clean subset), else 0."""
    ta = _dam_name_tokens(wd_name)
    tb = _dam_name_tokens(gdw_name)
    if not ta or not tb:
        return 0
    if ta == tb:
        return 2
    if ta.symmetric_difference(tb) & DAM_PHASE_WORDS:
        return 0
    shorter, longer = (ta, tb) if len(ta) <= len(tb) else (tb, ta)
    if shorter.issubset(longer) and any(len(t) >= 4 for t in shorter):
        return 1
    return 0


def _haversine_km(lon1, lat1, lon2, lat2):
    p = math.pi / 180.0
    dlat = (lat2 - lat1) * p
    dlon = (lon2 - lon1) * p
    a = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin(dlon / 2.0) ** 2
    )
    return 12742.0 * math.asin(min(1.0, math.sqrt(a)))


def load_dams_js_file(js_path):
    """Load either a pure Wikidata dams_data.js or a previously built GDW+Wikidata dams_data.js."""
    if not js_path or not os.path.isfile(js_path):
        return None, {}
    with open(js_path, 'r', encoding='utf-8') as f:
        raw = f.read().strip()
    prefix = 'window.DAMS_DATA ='
    if raw.startswith(prefix):
        raw = raw[len(prefix):].strip()
    if raw.endswith(';'):
        raw = raw[:-1].strip()
    payload = json.loads(raw)
    if not isinstance(payload, dict) or 'dams' not in payload:
        return None, {}

    fields = payload.get('fields', [])
    idx = {name: i for i, name in enumerate(fields)}
    dams_dict = {}

    for rec_id, row in payload.get('dams', {}).items():
        if not isinstance(row, list) or len(row) < 6:
            continue

        def get_f(name, default=None):
            i = idx.get(name)
            return row[i] if (i is not None and i < len(row)) else default

        slug = normalize_wiki_slug(get_f('wiki_slug', ''))
        lang, _ = split_lang_slug(slug) if slug else ('en', '')
        raw_gdw_id = get_f('gdw_id', None)
        gdw_id = int(raw_gdw_id) if (raw_gdw_id is not None and str(raw_gdw_id).isdigit()) else None

        rec = {
            'id': str(rec_id),
            'gdw_id': gdw_id,
            'lon': float(get_f('lon', 0.0)),
            'lat': float(get_f('lat', 0.0)),
            'name': str(get_f('name', rec_id)),
            'dam_name': str(get_f('name', rec_id)),
            'res_name': '',
            'river': '',
            'country': str(get_f('country', '') or ''),
            'height_m': get_f('height_m', None),
            'capacity_mw': get_f('capacity_mw', None),
            'cap_mcm': get_f('cap_mcm', None),
            'area_skm': get_f('area_skm', None),
            'year': get_f('year', None),
            'sitelinks': int(get_f('sitelinks', 0) or 0),
            'wiki_slug': slug,
            'lang': lang,
            'hyriv_id': 0,
            'gdw_dis_cms': 0,
            'gdw_catch_skm': 0,
            'ws': normalize_stream_ws(get_f('ws', None)),
            'source': 'gdw+wiki' if (gdw_id and slug) else ('gdw' if gdw_id else 'wikidata'),
            'is_t4': False,
        }
        rec['tier'] = compute_dam_tier(rec)
        dams_dict[rec['id']] = rec

    return payload, dams_dict


def merge_wikidata_into_gdw(gdw_dams, wd_dams, t4_dams=None, append_unmatched=True, log_fn=print):
    """
    Safe merge copying wiki_slug, sitelinks, capacity_mw, and clean names from Wikidata:
      Pass A: <= 4.0 km + matching facility name onto T1-T3 GDW barriers
      Pass B: <= 1.5 km to unclaimed unnamed / height-compatible T1-T3 GDW barriers
              (never runs proximity-only matching against tiny T4 weirs!)
      Pass C: Strong name match ONLY (<= 2.0 km) against named T4 GDW barriers ->
              promotes matched T4 barrier into dams_data.js so it keeps its GDW_ID
              without duplicating a pin in dams_t4.pmtiles
      Pass D: Optionally append remaining unmatched Wikidata dams
    """
    wd_items = [d for d in wd_dams.values() if d.get('wiki_slug')]
    wd_items.sort(
        key=lambda d: (
            -int(d.get('sitelinks') or 0),
            -(float(d.get('capacity_mw') or 0)),
            -(float(d.get('height_m') or 0)),
            d['id'],
        )
    )

    cell_deg = 0.06  # ~6.7 km at equator

    def build_buckets(rec_map):
        b = defaultdict(list)
        for g in rec_map.values():
            b[(int(math.floor(g['lon'] / cell_deg)), int(math.floor(g['lat'] / cell_deg)))].append(g)
        return b

    def nearby_unclaimed(buckets, claimed, lon, lat, max_km):
        cx = int(math.floor(lon / cell_deg))
        cy = int(math.floor(lat / cell_deg))
        pad_cells = max(1, int(math.ceil(max_km / (111.32 * max(0.15, math.cos(math.radians(lat))) * cell_deg))))
        pad_cells = min(pad_cells, 4)
        out = []
        for dx in range(-pad_cells, pad_cells + 1):
            for dy in range(-pad_cells, pad_cells + 1):
                for g in buckets.get((cx + dx, cy + dy), ()):
                    if g['id'] in claimed:
                        continue
                    dist = _haversine_km(lon, lat, g['lon'], g['lat'])
                    if dist <= max_km:
                        out.append((dist, g))
        return out

    def enrich_gdw(g, wd):
        g['wiki_slug'] = wd['wiki_slug']
        g['lang'] = split_lang_slug(wd['wiki_slug'])[0]
        g['sitelinks'] = max(int(g.get('sitelinks') or 0), int(wd.get('sitelinks') or 0))
        if wd.get('capacity_mw') is not None:
            g['capacity_mw'] = wd['capacity_mw']
        if wd.get('name'):
            g['name'] = wd['name']
        if g.get('height_m') is None and wd.get('height_m') is not None:
            g['height_m'] = wd['height_m']
        if not g.get('country') and wd.get('country'):
            g['country'] = wd['country']
        if g.get('ws') is None and wd.get('ws') is not None:
            g['ws'] = wd['ws']
        g['source'] = 'gdw+wiki'
        g['is_t4'] = False

    buckets = build_buckets(gdw_dams)
    claimed_gdw = set()
    matched_name_cnt = 0
    matched_prox_cnt = 0
    promoted_t4_cnt = 0

    # Pass A: Name + proximity (<= 4.0 km) on T1-T3 GDW barriers
    still_unmatched = []
    for wd in wd_items:
        best = None
        for dist, g in nearby_unclaimed(buckets, claimed_gdw, wd['lon'], wd['lat'], 4.0):
            s1 = _name_match_score(wd['name'], g.get('dam_name', '')) if g.get('dam_name') else 0
            s2 = _name_match_score(wd['name'], g.get('res_name', '')) if g.get('res_name') else 0
            score = max(s1, s2)
            if score > 0:
                cand = (score, -dist, g)
                if best is None or cand > best:
                    best = cand
        if best is not None:
            g = best[2]
            enrich_gdw(g, wd)
            claimed_gdw.add(g['id'])
            matched_name_cnt += 1
        else:
            still_unmatched.append(wd)

    # Pass B: Close proximity (<= 1.5 km) on T1-T3 GDW barriers only
    after_pass_b = []
    for wd in still_unmatched:
        best = None
        wd_h = float(wd['height_m']) if wd.get('height_m') is not None else None
        for dist, g in nearby_unclaimed(buckets, claimed_gdw, wd['lon'], wd['lat'], 1.5):
            is_unnamed = not g.get('dam_name') and not g.get('res_name')
            h_ok = False
            if wd_h is not None and g.get('height_m') is not None:
                gh = float(g['height_m'])
                diff = abs(wd_h - gh)
                h_ok = (diff <= 30.0) or (diff / max(wd_h, gh, 1.0) <= 0.45)
            elif is_unnamed and dist <= 1.2:
                h_ok = True
            if is_unnamed or h_ok:
                cand = (1 if is_unnamed else 0, -dist, g)
                if best is None or cand > best:
                    best = cand
        if best is not None:
            g = best[2]
            enrich_gdw(g, wd)
            claimed_gdw.add(g['id'])
            matched_prox_cnt += 1
        else:
            after_pass_b.append(wd)

    # Pass C: Strong NAME match ONLY (<= 2.0 km) against named T4 GDW barriers -> promote to T1-T3
    unmatched_wd = []
    if t4_dams:
        named_t4 = {k: v for k, v in t4_dams.items() if v.get('dam_name') or v.get('res_name')}
        t4_buckets = build_buckets(named_t4)
        claimed_t4 = set()
        for wd in after_pass_b:
            best = None
            for dist, g in nearby_unclaimed(t4_buckets, claimed_t4, wd['lon'], wd['lat'], 2.0):
                s1 = _name_match_score(wd['name'], g.get('dam_name', '')) if g.get('dam_name') else 0
                s2 = _name_match_score(wd['name'], g.get('res_name', '')) if g.get('res_name') else 0
                score = max(s1, s2)
                if score > 0:
                    cand = (score, -dist, g)
                    if best is None or cand > best:
                        best = cand
            if best is not None:
                g = best[2]
                claimed_t4.add(g['id'])
                t4_dams.pop(g['id'], None)
                enrich_gdw(g, wd)
                gdw_dams[g['id']] = g
                promoted_t4_cnt += 1
            else:
                unmatched_wd.append(wd)
    else:
        unmatched_wd = after_pass_b

    appended_cnt = 0
    if append_unmatched:
        for wd in unmatched_wd:
            key = wd['id']
            if key in gdw_dams:
                key = f'WD_{key}'
            if key in gdw_dams:
                continue
            copy_rec = dict(wd)
            copy_rec['id'] = key
            copy_rec['source'] = 'wikidata'
            copy_rec['is_t4'] = False
            gdw_dams[key] = copy_rec
            appended_cnt += 1

    log_fn(
        f'Wikidata merge: {matched_name_cnt:,} name (<=4 km), '
        f'{matched_prox_cnt:,} proximity/unnamed (<=1.5 km), '
        f'{promoted_t4_cnt:,} T4 promoted by name (<=2 km), '
        f'{appended_cnt:,} unmatched Wikidata appended '
        f'(skipped: {len(unmatched_wd) - appended_cnt:,}).'
    )
    return matched_name_cnt, matched_prox_cnt, promoted_t4_cnt, appended_cnt


# ---------------------------------------------------------------------------
# Stream Network Join: Single-Pass HYRIV_ID Lookup + R-Tree Spatial Fallback
# ---------------------------------------------------------------------------

def inspect_stream_db(db_path):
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
        hyriv_col = _find_col(col_map, ('hyriv_id', 'hyrivid', 'reach_id'))

        hyriv_indexed = False
        if hyriv_col:
            try:
                for idx_row in cur.execute(f'PRAGMA index_list("{tbl_name}")').fetchall():
                    idx_name = idx_row[1]
                    cols = cur.execute(f'PRAGMA index_info("{idx_name}")').fetchall()
                    if cols and cols[0][2] and cols[0][2].lower() == hyriv_col.lower():
                        hyriv_indexed = True
                        break
            except sqlite3.OperationalError:
                pass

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
            'hyriv_indexed': hyriv_indexed,
            'cols': {
                'min_w': minw_col,
                'max_w': maxw_col,
                'up': up_col,
                'dis': dis_col,
                'hyriv_id': hyriv_col,
            },
        }

    conn.close()
    return None


def join_dams_to_streams(major_dams, t4_dams, cfg, log_fn=print):
    """
    Join both T1-T3 and T4 dams to stream network [min_w, max_w, up, dis] in one pass:
      Pass 1: Direct dictionary join on HYRIV_ID across all stream databases
      Pass 2: Mainstem-aware R-Tree spatial snapping fallback for remaining unmatched dams
              (optional for T4 via cfg['t4_spatial_fallback'])
    """
    all_dams = []
    all_dams.extend(major_dams.values())
    if t4_dams:
        all_dams.extend(t4_dams.values())
    if not all_dams:
        return 0, 0

    files = collect_db_files(cfg.get('streams_path', ''))
    if not files:
        log_fn('Streams: no valid .gpkg/.sqlite file or folder configured (skipped).')
        return 0, 0

    t0 = time.time()
    snap_km = max(0.1, float(cfg.get('snap_km', 4.0) or 4.0))
    t4_spatial = bool(cfg.get('t4_spatial_fallback', True))

    needed_hyriv = defaultdict(list)
    for d in all_dams:
        hid = int(d.get('hyriv_id') or 0)
        if hid > 0:
            needed_hyriv[hid].append(d)

    hyriv_matched = set()
    metas = []
    for db_path in files:
        meta = inspect_stream_db(db_path)
        if not meta:
            log_fn(f'  Skipped {os.path.basename(db_path)} (no spatial line table with min_w/max_w).')
            continue
        metas.append(meta)

    # Pass 1: Single-pass HYRIV_ID join for both T1-T3 and T4
    if needed_hyriv:
        log_fn(
            f'Stream Join Pass 1: HYRIV_ID lookup for {len(needed_hyriv):,} reach IDs '
            f'covering {sum(len(v) for v in needed_hyriv.values()):,} barriers...'
        )
        remaining_ids = set(needed_hyriv.keys())

        for meta in metas:
            hy_col = meta['cols']['hyriv_id']
            if not hy_col or not remaining_ids:
                continue

            minw_col = meta['cols']['min_w']
            maxw_col = meta['cols']['max_w']
            up_col = meta['cols']['up']
            dis_col = meta['cols']['dis']
            sel_sql = (
                f't."{hy_col}", t."{minw_col}", t."{maxw_col}", '
                + (f't."{up_col}"' if up_col else '0')
                + ', '
                + (f't."{dis_col}"' if dis_col else '0')
            )
            cur = meta['conn'].cursor()
            found_here = 0

            if meta['hyriv_indexed']:
                id_list = sorted(remaining_ids)
                for start in range(0, len(id_list), 500):
                    chunk = id_list[start:start + 500]
                    ph = ','.join('?' * len(chunk))
                    sql = f'SELECT {sel_sql} FROM "{meta["table"]}" t WHERE t."{hy_col}" IN ({ph})'
                    for hid_raw, mw, xw, upv, disv in cur.execute(sql, chunk):
                        if hid_raw is None or mw is None or xw is None:
                            continue
                        hid = int(hid_raw)
                        if hid not in remaining_ids:
                            continue
                        mw_i, xw_i = int(mw), int(xw)
                        if mw_i <= 0 or xw_i <= 0:
                            continue
                        up_i = int(round(float(upv))) if upv is not None else 0
                        dis_v = clean_dis_value(disv)
                        for d in needed_hyriv[hid]:
                            eff_up = up_i if up_i > 0 else int(d.get('gdw_catch_skm') or 0)
                            eff_dis = dis_v if dis_v > 0 else clean_dis_value(d.get('gdw_dis_cms'))
                            d['ws'] = [mw_i, xw_i, eff_up, eff_dis]
                            hyriv_matched.add(d['id'])
                        remaining_ids.discard(hid)
                        found_here += 1
            else:
                sql = f'SELECT {sel_sql} FROM "{meta["table"]}" t'
                for hid_raw, mw, xw, upv, disv in cur.execute(sql):
                    if hid_raw is None:
                        continue
                    try:
                        hid = int(hid_raw)
                    except (ValueError, TypeError):
                        continue
                    if hid not in remaining_ids or mw is None or xw is None:
                        continue
                    mw_i, xw_i = int(mw), int(xw)
                    if mw_i <= 0 or xw_i <= 0:
                        continue
                    up_i = int(round(float(upv))) if upv is not None else 0
                    dis_v = clean_dis_value(disv)
                    for d in needed_hyriv[hid]:
                        eff_up = up_i if up_i > 0 else int(d.get('gdw_catch_skm') or 0)
                        eff_dis = dis_v if dis_v > 0 else clean_dis_value(d.get('gdw_dis_cms'))
                        d['ws'] = [mw_i, xw_i, eff_up, eff_dis]
                        hyriv_matched.add(d['id'])
                    remaining_ids.discard(hid)
                    found_here += 1
                    if not remaining_ids:
                        break

            if found_here:
                log_fn(f'  {os.path.basename(meta["path"])}: matched {found_here:,} reaches by HYRIV_ID.')

        maj_hy = sum(1 for d in major_dams.values() if d['id'] in hyriv_matched)
        t4_hy = sum(1 for d in (t4_dams or {}).values() if d['id'] in hyriv_matched)
        log_fn(f'  HYRIV_ID join matched {maj_hy:,} T1-T3 dams and {t4_hy:,} T4 dams.')

    # Pass 2: Mainstem-aware R-Tree spatial snapping fallback
    to_snap = [
        d for d in all_dams
        if d['id'] not in hyriv_matched
        and d.get('ws') is None
        and (not d.get('is_t4') or t4_spatial)
    ]
    snap_matched = 0
    if to_snap:
        maj_snap_cnt = sum(1 for d in to_snap if not d.get('is_t4'))
        t4_snap_cnt = len(to_snap) - maj_snap_cnt
        log_fn(
            f'Stream Join Pass 2: spatial snapping {len(to_snap):,} dams '
            f'(T1-T3: {maj_snap_cnt:,}, T4: {t4_snap_cnt:,}, radius: {snap_km:g} km)...'
        )
        candidates_by_id = defaultdict(list)

        for meta in metas:
            rtree = meta['rtree']
            if not rtree:
                log_fn(f'  WARNING: {os.path.basename(meta["path"])} has no R-Tree index (skipped for spatial fallback).')
                continue

            minw_col = meta['cols']['min_w']
            maxw_col = meta['cols']['max_w']
            up_col = meta['cols']['up']
            dis_col = meta['cols']['dis']
            sel_sql = (
                f't."{meta["geom_col"]}", t."{minw_col}", t."{maxw_col}", '
                + (f't."{up_col}"' if up_col else '0')
                + ', '
                + (f't."{dis_col}"' if dis_col else '0')
            )
            bbox = meta['bbox']
            pad_deg = (snap_km / 111.32) * 2.5
            in_box = [
                d for d in to_snap
                if bbox is None or (
                    bbox[0] - pad_deg <= d['lon'] <= bbox[2] + pad_deg
                    and bbox[1] - pad_deg <= d['lat'] <= bbox[3] + pad_deg
                )
            ]
            if not in_box:
                continue

            sql = (
                f'SELECT {sel_sql} FROM "{rtree["name"]}" r '
                f'JOIN "{meta["table"]}" t ON t.rowid = r."{rtree["pk"]}" '
                f'WHERE r."{rtree["maxx"]}" >= ? AND r."{rtree["minx"]}" <= ? '
                f'AND r."{rtree["maxy"]}" >= ? AND r."{rtree["miny"]}" <= ?'
            )
            cur = meta['conn'].cursor()
            for q_idx, d in enumerate(in_box, start=1):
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
                    mw_i, xw_i = int(mw), int(xw)
                    if mw_i <= 0 or xw_i <= 0:
                        continue
                    up_i = int(round(float(upv))) if upv is not None else 0
                    dis_v = clean_dis_value(disv)
                    candidates_by_id[d['id']].append((dist, mw_i, xw_i, up_i, dis_v))
                if q_idx % 2000 == 0:
                    log_fn(f'    {os.path.basename(meta["path"])}: checked {q_idx:,} / {len(in_box):,}...')

        for d in to_snap:
            cands = candidates_by_id.get(d['id'])
            if not cands:
                continue
            nearest_dist = min(c[0] for c in cands)
            is_major_res = (
                (d.get('cap_mcm') or 0) >= 500
                or (d.get('capacity_mw') or 0) >= 500
                or (d.get('height_m') or 0) >= 100
            )
            tie_km = 1.0 if is_major_res else 0.5
            window = [c for c in cands if c[0] <= nearest_dist + tie_km]
            best = max(window, key=lambda c: (c[4], c[3], -c[0]))
            eff_up = best[3] if best[3] > 0 else int(d.get('gdw_catch_skm') or 0)
            eff_dis = best[4] if best[4] > 0 else clean_dis_value(d.get('gdw_dis_cms'))
            d['ws'] = [best[1], best[2], eff_up, eff_dis]
            snap_matched += 1

        log_fn(f'  Spatial fallback matched {snap_matched:,} / {len(to_snap):,} dams.')

    for meta in metas:
        meta['conn'].close()

    maj_ws = sum(1 for d in major_dams.values() if normalize_stream_ws(d.get('ws')))
    t4_ws = sum(1 for d in (t4_dams or {}).values() if normalize_stream_ws(d.get('ws')))
    log_fn(
        f'Stream join finished in {time.time() - t0:.1f}s -> '
        f'T1-T3 linked: {maj_ws:,}/{len(major_dams):,} | '
        f'T4 linked: {t4_ws:,}/{len(t4_dams or {}):,}'
    )
    return maj_ws, t4_ws


# ---------------------------------------------------------------------------
# T4 GeoJSONL & PMTiles Export (Zero-Drop Points, z8-z9)
# ---------------------------------------------------------------------------

def export_t4_pmtiles(t4_dams, out_dir, log_fn=print):
    """Write dams_t4.geojsonl and compile dams_t4.pmtiles (-Z8 -z9, -r1, zero-drop)."""
    if not t4_dams:
        log_fn('T4 PMTiles: 0 remaining GDW barriers to export (skipped).')
        return {'written': 0, 'with_ws': 0, 'named': 0, 'gj_mb': 0.0, 'pm_mb': 0.0, 'pm_path': ''}

    os.makedirs(out_dir, exist_ok=True)
    pm_dir = os.path.join(out_dir, PMTILES_SUBDIR)
    os.makedirs(pm_dir, exist_ok=True)
    gj_path = os.path.join(out_dir, T4_GEOJSONL_NAME)
    pm_path = os.path.join(pm_dir, T4_PMTILES_NAME)
    tmp_gj = gj_path + '.tmp'

    written = 0
    with_ws = 0
    named = 0

    with open(tmp_gj, 'w', encoding='utf-8', buffering=2 * 1024 * 1024) as f:
        for d in sorted(t4_dams.values(), key=lambda x: x['gdw_id']):
            props = {'gdw_id': int(d['gdw_id'])}
            label = d.get('dam_name') or d.get('res_name') or ''
            if label:
                props['n'] = label
                named += 1
            elif d.get('river'):
                props['r'] = d['river']

            if d.get('height_m') is not None:
                props['h'] = d['height_m']
            if d.get('cap_mcm') is not None:
                props['m'] = d['cap_mcm']
            if d.get('area_skm') is not None:
                props['a'] = d['area_skm']
            if d.get('year') is not None:
                props['YEAR_DAM'] = d['year']
            if d.get('url'):
                props['URL'] = d['url']

            ws = normalize_stream_ws(d.get('ws'))
            if ws:
                props['min_w'] = ws[0]
                props['max_w'] = ws[1]
                if ws[2] > 0:
                    props['up'] = ws[2]
                if ws[3] > 0:
                    props['dis'] = ws[3]
                with_ws += 1

            props_json = json.dumps(props, separators=(',', ':'), ensure_ascii=False)
            lon = round(float(d['lon']), 4) + 0.0
            lat = round(float(d['lat']), 4) + 0.0
            f.write(
                f'{{"type":"Feature","properties":{props_json},'
                f'"geometry":{{"type":"Point","coordinates":[{lon},{lat}]}}}}\n'
            )
            written += 1

    os.replace(tmp_gj, gj_path)
    gj_mb = os.path.getsize(gj_path) / (1024 * 1024)
    log_fn(
        f'\nWrote {gj_path} ({gj_mb:.2f} MB): '
        f'{written:,} T4 barriers (named: {named:,}, stream-linked: {with_ws:,}).'
    )

    if not shutil.which('tippecanoe'):
        raise RuntimeError(
            "Could not find 'tippecanoe' on PATH. GeoJSONL was written, "
            "but dams_t4.pmtiles could not be built."
        )

    cmd = [
        'tippecanoe', '-f', '-o', pm_path,
        f'-Z{T4_MIN_ZOOM}', f'-z{T4_MAX_ZOOM}',
        '-P',
        '-l', T4_SOURCE_LAYER,
        '-b', '2',
        '-r1',
        '--no-feature-limit',
        '--no-tile-size-limit',
        gj_path,
    ]
    log_fn('Running: ' + ' '.join(cmd))
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    for line in proc.stdout:
        ln = line.rstrip()
        if ln:
            log_fn('  ' + ln)
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f'tippecanoe failed for {T4_PMTILES_NAME} (exit code {ret}).')

    pm_mb = os.path.getsize(pm_path) / (1024 * 1024)
    log_fn(f'Built {pm_path}: {pm_mb:.2f} MB (z{T4_MIN_ZOOM}-z{T4_MAX_ZOOM}, zero-drop).')
    if pm_mb > GITHUB_LIMIT_MB:
        log_fn(f'WARNING: {pm_mb:.2f} MB exceeds GitHub {GITHUB_LIMIT_MB:.0f} MB file limit!')
    else:
        log_fn(f'OK: Under GitHub {GITHUB_LIMIT_MB:.0f} MB limit ({GITHUB_LIMIT_MB - pm_mb:.1f} MB headroom).')

    return {
        'written': written,
        'with_ws': with_ws,
        'named': named,
        'gj_mb': gj_mb,
        'pm_mb': pm_mb,
        'pm_path': pm_path,
    }


# ---------------------------------------------------------------------------
# Cache Overrides, Export Payload & Core Build Pipeline
# ---------------------------------------------------------------------------

def apply_cache_overrides(dams, cache):
    for rec_id, d in dams.items():
        ov = cache.get(rec_id)
        if not isinstance(ov, dict):
            continue
        if ov.get('manual'):
            for k in ('name', 'country', 'height_m', 'capacity_mw', 'cap_mcm', 'area_skm', 'year'):
                if k in ov and ov[k] is not None and (k not in ('name',) or ov[k]):
                    d[k] = ov[k]
            if ov.get('lat') is not None:
                d['lat'] = round(float(ov['lat']), 4)
            if ov.get('lon') is not None:
                d['lon'] = round(float(ov['lon']), 4)
            if 'wiki_slug' in ov:
                d['wiki_slug'] = normalize_wiki_slug(ov['wiki_slug'])
                d['lang'] = split_lang_slug(d['wiki_slug'])[0] if d['wiki_slug'] else 'en'
            d['manual'] = True
        if ov.get('excluded'):
            d['excluded'] = True


def build_export_payload(dams, cfg):
    fields = [
        'lon', 'lat', 'name', 'country', 'height_m', 'capacity_mw',
        'cap_mcm', 'area_skm', 'year_dam', 'sitelinks', 'url', 'wiki_slug', 'gdw_id', 'ws', 'tier',
    ]

    candidates = []
    for d in dams.values():
        if d.get('excluded'):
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
            -(float(item[1].get('cap_mcm') or 0)),
            -(float(item[1].get('capacity_mw') or 0)),
            -(float(item[1].get('height_m') or 0)),
            item[1]['name'],
        )
    )

    out_map = {}
    for tier, d, ws in candidates:
        out_map[d['id']] = [
            d['lon'],
            d['lat'],
            d['name'],
            d.get('country', ''),
            d.get('height_m', None),
            d.get('capacity_mw', None),
            d.get('cap_mcm', None),
            d.get('area_skm', None),
            d.get('year', None),
            int(d.get('sitelinks') or 0),
            d.get('url', ''),
            d.get('wiki_slug', ''),
            d.get('gdw_id', None),
            ws,
            tier,
        ]

    return {
        'generatedAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'),
        'source': 'Global Dam Watch (GDW) v1.0 + Wikidata enrichment',
        'fields': fields,
        'wsFields': ['min_w', 'max_w', 'up', 'dis'],
        'inclusionCutoff': f'GDW: CAP_MCM>={cfg.get("min_cap_mcm", 100):g} OR DAM_HGT_M>={cfg.get("min_height_m", 50):g} (all named & unnamed; remaining GDW in dams_t4.pmtiles)',
        'tierRules': {
            '1': 'z1-z3: cap_mcm>=5000 OR capacity_mw>=2000 OR height>=180 m OR sitelinks>=20',
            '2': 'z4-z5: cap_mcm>=500 OR capacity_mw>=500 OR height>=100 m OR sitelinks>=12 OR dis>=1000',
            '3': 'z6+: all remaining curated dams',
            '4': f'z{T4_MIN_ZOOM}+: remaining GDW barriers in {T4_PMTILES_NAME}',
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


def compute_stats(dams, cache):
    total = 0
    excluded = 0
    manual = 0
    with_wiki = 0
    with_cap_mcm = 0
    with_mw = 0
    with_ht = 0
    with_gdw = 0
    streams_snapped = 0
    dis_matched = 0
    tier_counts = {1: 0, 2: 0, 3: 0}

    for rec_id, d in dams.items():
        ov = cache.get(rec_id, {})
        if d.get('excluded') or ov.get('excluded'):
            excluded += 1
            continue
        total += 1
        if d.get('manual') or ov.get('manual'):
            manual += 1
        if d.get('wiki_slug'):
            with_wiki += 1
        if d.get('cap_mcm') is not None:
            with_cap_mcm += 1
        if d.get('capacity_mw') is not None:
            with_mw += 1
        if d.get('height_m') is not None:
            with_ht += 1
        if d.get('gdw_id') is not None:
            with_gdw += 1
        ws = normalize_stream_ws(d.get('ws'))
        if ws:
            streams_snapped += 1
            if ws[3] > 0:
                dis_matched += 1
        t = compute_dam_tier(d)
        tier_counts[t] = tier_counts.get(t, 0) + 1

    return {
        'total': total,
        'excluded': excluded,
        'manual': manual,
        'with_wiki': with_wiki,
        'with_cap_mcm': with_cap_mcm,
        'with_mw': with_mw,
        'with_ht': with_ht,
        'with_gdw': with_gdw,
        'streams_snapped': streams_snapped,
        'dis_matched': dis_matched,
        'tier_counts': tier_counts,
    }


def build_gdw_dams_data(cfg, log_fn=print):
    gdw_path = cfg.get('gdw_path', '').strip()
    if not gdw_path:
        raise ValueError('Select your GDW_barriers .gpkg / .sqlite file first.')

    build_t4 = bool(cfg.get('build_t4_pmtiles', True))
    if build_t4 and not shutil.which('tippecanoe'):
        raise RuntimeError(
            "Could not find 'tippecanoe' on PATH. Install tippecanoe or uncheck 'Build dams_t4.pmtiles'."
        )

    # Protect original pure-Wikidata dams_data.js before first overwrite
    wd_path = cfg.get('wikidata_js_path', '').strip()
    if (
        cfg.get('merge_wikidata', True)
        and wd_path
        and os.path.isfile(wd_path)
        and os.path.abspath(wd_path) == os.path.abspath(OUT_FILE)
        and not os.path.isfile(WIKIDATA_BACKUP_FILE)
    ):
        shutil.copy2(OUT_FILE, WIKIDATA_BACKUP_FILE)
        log_fn(f'Backed up original Wikidata dams file -> {os.path.basename(WIKIDATA_BACKUP_FILE)}')
        wd_path = WIKIDATA_BACKUP_FILE
        cfg['wikidata_js_path'] = WIKIDATA_BACKUP_FILE
        save_build_config(cfg)

    major_dams, t4_dams = load_gdw_barriers(
        gdw_path,
        min_cap_mcm=float(cfg.get('min_cap_mcm', 100.0)),
        min_height_m=float(cfg.get('min_height_m', 50.0)),
        include_t4=build_t4,
        log_fn=log_fn,
    )

    if cfg.get('merge_wikidata', True) and wd_path and os.path.isfile(wd_path):
        _p, wd_dams = load_dams_js_file(wd_path)
        log_fn(f'Loaded {len(wd_dams):,} Wikidata dams from {os.path.basename(wd_path)} for enrichment.')
        merge_wikidata_into_gdw(
            major_dams,
            wd_dams,
            t4_dams=t4_dams if build_t4 else None,
            append_unmatched=bool(cfg.get('append_unmatched_wd', True)),
            log_fn=log_fn,
        )
    elif cfg.get('merge_wikidata', True):
        log_fn('Note: No Wikidata dams_data.js found/selected; building purely from GDW.')

    cache = load_wiki_cache()
    apply_cache_overrides(major_dams, cache)

    if cfg.get('use_stream_join', True):
        join_dams_to_streams(major_dams, t4_dams if build_t4 else None, cfg, log_fn=log_fn)

    payload = build_export_payload(major_dams, cfg)
    size_kb = write_dams_js(payload, log_fn=log_fn)
    stats = compute_stats(major_dams, cache)
    tc = stats['tier_counts']

    log_fn(f'Saved {OUT_FILE} ({size_kb:,.1f} KB)')
    log_fn(
        f'Exported T1-T3: {stats["total"]:,} dams (GDW: {stats["with_gdw"]:,}, Wiki: {stats["with_wiki"]:,}) | '
        f'T1={tc[1]:,}, T2={tc[2]:,}, T3={tc[3]:,} | '
        f'MCM: {stats["with_cap_mcm"]:,} | MW: {stats["with_mw"]:,} | Ht: {stats["with_ht"]:,} | '
        f'Streams: {stats["streams_snapped"]:,} (DIS: {stats["dis_matched"]:,})'
    )

    t4_info = None
    if build_t4:
        t4_out_dir = cfg.get('t4_out_dir', DEFAULT_T4_OUT_DIR).strip() or DEFAULT_T4_OUT_DIR
        t4_info = export_t4_pmtiles(t4_dams, t4_out_dir, log_fn=log_fn)

    return {
        'payload': payload,
        'dams': major_dams,
        'cache': cache,
        'size_kb': size_kb,
        'stats': stats,
        't4_info': t4_info,
    }


# ---------------------------------------------------------------------------
# Modal Dialog: Manual Dam Override Editor
# ---------------------------------------------------------------------------

class DamOverrideDialog(tk.Toplevel):
    def __init__(self, parent, dam, cache_entry):
        super().__init__(parent)
        self.title(f'Edit Dam — {dam["id"]}')
        self.resizable(False, False)
        self.transient(parent)
        self.grab_set()

        self.dam = dam
        self.result = None
        ov = cache_entry if isinstance(cache_entry, dict) else {}

        body = ttk.Frame(self, padding=14)
        body.pack(fill='both', expand=True)

        tier = compute_dam_tier(dam)
        ttk.Label(body, text=f'{dam["id"]} — {dam["name"]}  (Tier {tier})', font=('TkDefaultFont', 11, 'bold')).pack(anchor='w')
        ws = normalize_stream_ws(dam.get('ws'))
        ws_txt = (
            f'Stream: min_w={ws[0]}, max_w={ws[1]}, up={ws[2]:,} km², dis={ws[3]:,} m³/s'
            if ws else 'Stream: (none linked)'
        )
        ttk.Label(body, text=ws_txt, foreground='#475569').pack(anchor='w', pady=(2, 10))

        grid = ttk.Frame(body)
        grid.pack(fill='x', pady=(0, 8))

        ttk.Label(grid, text='Name:').grid(row=0, column=0, sticky='w', pady=3)
        self.name_var = tk.StringVar(value=ov.get('name', dam['name']))
        ttk.Entry(grid, textvariable=self.name_var, width=50).grid(row=0, column=1, columnspan=3, sticky='ew', padx=(6, 0), pady=3)

        ttk.Label(grid, text='Country:').grid(row=1, column=0, sticky='w', pady=3)
        self.country_var = tk.StringVar(value=ov.get('country', dam.get('country', '')))
        ttk.Entry(grid, textvariable=self.country_var, width=26).grid(row=1, column=1, sticky='ew', padx=(6, 10), pady=3)

        ttk.Label(grid, text='Height (m):').grid(row=1, column=2, sticky='w', pady=3)
        cur_h = ov.get('height_m', dam.get('height_m'))
        self.height_var = tk.StringVar(value='' if cur_h is None else str(cur_h))
        ttk.Entry(grid, textvariable=self.height_var, width=12).grid(row=1, column=3, sticky='ew', padx=(6, 0), pady=3)

        ttk.Label(grid, text='Storage (MCM):').grid(row=2, column=0, sticky='w', pady=3)
        cur_cm = ov.get('cap_mcm', dam.get('cap_mcm'))
        self.cap_mcm_var = tk.StringVar(value='' if cur_cm is None else str(cur_cm))
        ttk.Entry(grid, textvariable=self.cap_mcm_var, width=16).grid(row=2, column=1, sticky='ew', padx=(6, 10), pady=3)

        ttk.Label(grid, text='Capacity (MW):').grid(row=2, column=2, sticky='w', pady=3)
        cur_mw = ov.get('capacity_mw', dam.get('capacity_mw'))
        self.cap_mw_var = tk.StringVar(value='' if cur_mw is None else str(cur_mw))
        ttk.Entry(grid, textvariable=self.cap_mw_var, width=12).grid(row=2, column=3, sticky='ew', padx=(6, 0), pady=3)

        ttk.Label(grid, text='Year / Area km²:').grid(row=3, column=0, sticky='w', pady=3)
        ya_f = ttk.Frame(grid)
        ya_f.grid(row=3, column=1, sticky='ew', padx=(6, 10), pady=3)
        cur_y = ov.get('year', dam.get('year'))
        cur_a = ov.get('area_skm', dam.get('area_skm'))
        self.year_var = tk.StringVar(value='' if cur_y is None else str(cur_y))
        self.area_var = tk.StringVar(value='' if cur_a is None else str(cur_a))
        ttk.Entry(ya_f, textvariable=self.year_var, width=8).pack(side='left', expand=True, fill='x')
        ttk.Entry(ya_f, textvariable=self.area_var, width=9).pack(side='left', expand=True, fill='x', padx=(4, 0))

        ttk.Label(grid, text='Lat / Lon:').grid(row=3, column=2, sticky='w', pady=3)
        ll_f = ttk.Frame(grid)
        ll_f.grid(row=3, column=3, sticky='ew', padx=(6, 0), pady=3)
        self.lat_var = tk.StringVar(value=str(ov.get('lat', dam['lat'])))
        self.lon_var = tk.StringVar(value=str(ov.get('lon', dam['lon'])))
        ttk.Entry(ll_f, textvariable=self.lat_var, width=9).pack(side='left', expand=True, fill='x')
        ttk.Entry(ll_f, textvariable=self.lon_var, width=9).pack(side='left', expand=True, fill='x', padx=(4, 0))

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
            text='Lock as manual override (protect from automated rebuilds)',
            variable=self.manual_var,
        ).pack(anchor='w')

        self.excluded_var = tk.BooleanVar(value=bool(ov.get('excluded', dam.get('excluded', False))))
        ttk.Checkbutton(
            body,
            text='Exclude from exported dams_data.js',
            variable=self.excluded_var,
        ).pack(anchor='w', pady=(2, 10))

        helper_row = ttk.Frame(body)
        helper_row.pack(fill='x', pady=(0, 10))
        ttk.Button(helper_row, text='Open Wiki', command=self._open_in_browser).pack(side='left')
        ttk.Button(helper_row, text='Search Wikipedia', command=self._search_wiki).pack(side='left', padx=(6, 0))
        ttk.Button(helper_row, text='Unlock / Reset', command=self._reset_auto).pack(side='right')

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

    def _parse_opt_num(self, txt):
        s = txt.strip()
        if not s:
            return None
        return round_compact(float(s))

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

        try:
            height_m = self._parse_opt_num(self.height_var.get())
            cap_mcm = self._parse_opt_num(self.cap_mcm_var.get())
            cap_mw = self._parse_opt_num(self.cap_mw_var.get())
            area_skm = self._parse_opt_num(self.area_var.get())
            y_txt = self.year_var.get().strip()
            year = int(y_txt) if y_txt else None
        except ValueError:
            messagebox.showwarning('Invalid Number', 'Height, storage, MW, area, and year must be numeric (or blank).', parent=self)
            return

        self.result = {
            'action': 'save',
            'name': self.name_var.get().strip() or self.dam['name'],
            'country': self.country_var.get().strip(),
            'height_m': height_m,
            'cap_mcm': cap_mcm,
            'capacity_mw': cap_mw,
            'area_skm': area_skm,
            'year': year,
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

class GDWDamsBuilderApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('GDW v1.0 + Wikidata Dams Builder (T1-T3 JS + T4 PMTiles)')
        self.geometry('1180x850')
        self.minsize(960, 700)

        self.is_running = False
        self.cfg = load_build_config()
        self.wiki_cache = load_wiki_cache()
        self.dams = {}
        self.ranked_rows = []
        self.last_size_kb = 0.0
        self.last_t4_info = None

        self._build_ui()
        self.show_setup_view()
        self._load_existing_summary()

    def _build_ui(self):
        self.main = ttk.Frame(self, padding=12)
        self.main.pack(fill='both', expand=True)

        self.setup_container = ttk.Frame(self.main)

        # --- 1. GDW Input & Cutoffs ---
        src_frame = ttk.LabelFrame(
            self.setup_container,
            text='1. Global Dam Watch (GDW v1.0) Source & T1-T3 JS Cutoff',
            padding=8,
        )
        src_frame.pack(fill='x', pady=(0, 6))

        g_row = ttk.Frame(src_frame)
        g_row.pack(fill='x')
        ttk.Label(g_row, text='GDW barriers (.gpkg/.sqlite):', width=26, anchor='w').pack(side='left')
        self.gdw_path_var = tk.StringVar(value=self.cfg.get('gdw_path', ''))
        ttk.Entry(g_row, textvariable=self.gdw_path_var).pack(side='left', fill='x', expand=True, padx=(4, 4))
        ttk.Button(g_row, text='File...', width=7, command=self._pick_gdw_file).pack(side='left')

        c_row = ttk.Frame(src_frame)
        c_row.pack(fill='x', pady=(5, 0))
        ttk.Label(c_row, text='T1-T3 JS if ANY matches:').pack(side='left')
        ttk.Label(c_row, text='CAP_MCM >=').pack(side='left', padx=(12, 4))
        self.min_cap_var = tk.StringVar(value=str(self.cfg.get('min_cap_mcm', 100)))
        ttk.Entry(c_row, textvariable=self.min_cap_var, width=7).pack(side='left')
        ttk.Label(c_row, text='OR   DAM_HGT_M >=').pack(side='left', padx=(12, 4))
        self.min_hgt_var = tk.StringVar(value=str(self.cfg.get('min_height_m', 50)))
        ttk.Entry(c_row, textvariable=self.min_hgt_var, width=6).pack(side='left')
        ttk.Label(c_row, text='(All other GDW barriers go to T4 PMTiles)', foreground='#475569').pack(side='left', padx=(14, 0))

        # --- 2. Wikidata Enrichment Merge ---
        wd_frame = ttk.LabelFrame(
            self.setup_container,
            text='2. Wikidata Enrichment Merge (Copies wiki_slug, capacity_mw, sitelinks & clean names)',
            padding=8,
        )
        wd_frame.pack(fill='x', pady=(0, 6))

        wd_top = ttk.Frame(wd_frame)
        wd_top.pack(fill='x')
        self.merge_wd_var = tk.BooleanVar(value=bool(self.cfg.get('merge_wikidata', True)))
        ttk.Checkbutton(
            wd_top,
            text='Merge Wikidata dams JS',
            variable=self.merge_wd_var,
            command=self._sync_wd_states,
        ).pack(side='left')

        self.append_wd_var = tk.BooleanVar(value=bool(self.cfg.get('append_unmatched_wd', True)))
        self.append_wd_chk = ttk.Checkbutton(
            wd_top,
            text='Append unmatched Wikidata major dams (name-matched T4 barriers promote into JS)',
            variable=self.append_wd_var,
        )
        self.append_wd_chk.pack(side='left', padx=(16, 0))

        wd_row = ttk.Frame(wd_frame)
        wd_row.pack(fill='x', pady=(5, 0))
        ttk.Label(wd_row, text='Wikidata dams_data.js:', width=26, anchor='w').pack(side='left')
        self.wd_path_var = tk.StringVar(value=self.cfg.get('wikidata_js_path', ''))
        self.wd_entry = ttk.Entry(wd_row, textvariable=self.wd_path_var)
        self.wd_entry.pack(side='left', fill='x', expand=True, padx=(4, 4))
        self.wd_btn = ttk.Button(wd_row, text='File...', width=7, command=self._pick_wd_file)
        self.wd_btn.pack(side='left')
        self.wd_widgets = [self.append_wd_chk, self.wd_entry, self.wd_btn]

        # --- 3. Stream Network Join + T4 PMTiles Output ---
        ws_frame = ttk.LabelFrame(
            self.setup_container,
            text='3. Stream Join (HYRIV_ID + Spatial Fallback) & T4 PMTiles (z8-z9, Zero-Drop)',
            padding=8,
        )
        ws_frame.pack(fill='x', pady=(0, 6))

        ws_top = ttk.Frame(ws_frame)
        ws_top.pack(fill='x', pady=(0, 5))
        self.use_stream_var = tk.BooleanVar(value=bool(self.cfg.get('use_stream_join', True)))
        ttk.Checkbutton(
            ws_top,
            text='Link dams to stream [min_w, max_w, up, dis]',
            variable=self.use_stream_var,
            command=self._sync_stream_states,
        ).pack(side='left')

        self.t4_spatial_var = tk.BooleanVar(value=bool(self.cfg.get('t4_spatial_fallback', True)))
        self.t4_spatial_chk = ttk.Checkbutton(
            ws_top,
            text='Spatial fallback for T4 missing HYRIV_ID',
            variable=self.t4_spatial_var,
        )
        self.t4_spatial_chk.pack(side='left', padx=(14, 0))

        ttk.Label(ws_top, text='Snap radius (km):').pack(side='right', padx=(0, 4))
        self.snap_km_var = tk.StringVar(value=str(self.cfg.get('snap_km', 4.0)))
        self.snap_entry = ttk.Entry(ws_top, textvariable=self.snap_km_var, width=5)
        self.snap_entry.pack(side='right')

        s_row = ttk.Frame(ws_frame)
        s_row.pack(fill='x')
        ttk.Label(s_row, text='Streams (file or folder):', width=26, anchor='w').pack(side='left')
        self.streams_path_var = tk.StringVar(value=self.cfg.get('streams_path', ''))
        self.streams_entry = ttk.Entry(s_row, textvariable=self.streams_path_var)
        self.streams_entry.pack(side='left', fill='x', expand=True, padx=(4, 4))
        self.s_file_btn = ttk.Button(s_row, text='File...', width=7, command=self._pick_streams_file)
        self.s_file_btn.pack(side='left', padx=(0, 3))
        self.s_dir_btn = ttk.Button(s_row, text='Folder...', width=8, command=self._pick_streams_folder)
        self.s_dir_btn.pack(side='left')
        self.stream_widgets = [self.t4_spatial_chk, self.snap_entry, self.streams_entry, self.s_file_btn, self.s_dir_btn]

        t4_row = ttk.Frame(ws_frame)
        t4_row.pack(fill='x', pady=(6, 0))
        self.build_t4_var = tk.BooleanVar(value=bool(self.cfg.get('build_t4_pmtiles', True)))
        ttk.Checkbutton(
            t4_row,
            text=f'Build {T4_PMTILES_NAME} (z{T4_MIN_ZOOM}+)',
            variable=self.build_t4_var,
            command=self._sync_t4_states,
        ).pack(side='left')

        self.t4_out_var = tk.StringVar(value=self.cfg.get('t4_out_dir', DEFAULT_T4_OUT_DIR))
        self.t4_out_entry = ttk.Entry(t4_row, textvariable=self.t4_out_var)
        self.t4_out_entry.pack(side='left', fill='x', expand=True, padx=(8, 4))
        self.t4_dir_btn = ttk.Button(t4_row, text='Folder...', width=8, command=self._pick_t4_folder)
        self.t4_dir_btn.pack(side='left')

        tp_path = shutil.which('tippecanoe')
        self.tp_lbl = ttk.Label(
            ws_frame,
            text=(
                f'tippecanoe: {tp_path}   |   T4 output: <folder>/{PMTILES_SUBDIR}/{T4_PMTILES_NAME}'
                if tp_path else 'tippecanoe: NOT FOUND on PATH (uncheck Build dams_t4.pmtiles or install tippecanoe)'
            ),
            foreground='#15803d' if tp_path else '#b91c1c',
        )
        self.tp_lbl.pack(anchor='w', pady=(4, 0))

        # --- 5. Action Buttons (packed side='bottom' BEFORE expanding table so always visible) ---
        act_row = ttk.Frame(self.setup_container)
        act_row.pack(side='bottom', fill='x', pady=(6, 0))
        self.run_btn = ttk.Button(act_row, text='Build JS + T4 PMTiles', command=self.start_full_build)
        self.run_btn.pack(side='left')
        self.reexport_btn = ttk.Button(act_row, text='Re-export JS Only', command=self._reexport_from_cache, state='disabled')
        self.reexport_btn.pack(side='left', padx=(8, 0))
        ttk.Label(
            act_row,
            text=f'JS: {os.path.basename(OUT_FILE)}  •  Backup: {os.path.basename(WIKIDATA_BACKUP_FILE)}',
            foreground='#64748b',
        ).pack(side='right')

        # --- 4. Table & Manual Override Editor (T1-T3 JS dams only so UI stays fast) ---
        table_frame = ttk.LabelFrame(
            self.setup_container,
            text='4. T1-T3 Dams Dataset & Override Editor (double-click any row to edit; T4 count shown in summary)',
            padding=8,
        )
        table_frame.pack(fill='both', expand=True)

        self.file_status_lbl = ttk.Label(table_frame, text='Checking for dams_data.js...', font=('TkDefaultFont', 9, 'bold'))
        self.file_status_lbl.pack(anchor='w')
        self.metrics_lbl = ttk.Label(table_frame, text='', foreground='#334155')
        self.metrics_lbl.pack(anchor='w', pady=(2, 6))

        f_row = ttk.Frame(table_frame)
        f_row.pack(fill='x', pady=(0, 6))
        ttk.Label(f_row, text='Search:').pack(side='left')
        self.search_var = tk.StringVar()
        self.search_var.trace_add('write', lambda *_: self._refresh_table())
        ttk.Entry(f_row, textvariable=self.search_var, width=24).pack(side='left', padx=(4, 10))

        ttk.Label(f_row, text='Filter:').pack(side='left')
        self.filter_mode_var = tk.StringVar(value='All Active')
        f_combo = ttk.Combobox(
            f_row,
            textvariable=self.filter_mode_var,
            state='readonly',
            width=24,
            values=(
                'All Active',
                'Tier 1 (z1-z3 Global)',
                'Tier 2 (z4-z5 Regional)',
                'Tier 3 (z6+ Curated)',
                'Has Wikipedia Link',
                'GDW Only (No Wiki)',
                'Unnamed Only',
                'Has Capacity (MW)',
                'Has Storage (CAP_MCM)',
                'Stream Linked',
                'Missing Stream',
                'Manual Overrides',
                'Excluded',
            ),
        )
        f_combo.pack(side='left', padx=(4, 10))
        f_combo.bind('<<ComboboxSelected>>', lambda _e: self._refresh_table())
        self.shown_count_lbl = ttk.Label(f_row, text='', foreground='#64748b')
        self.shown_count_lbl.pack(side='left')

        self.open_wiki_btn = ttk.Button(f_row, text='Open Wiki', command=self._open_selected_wiki, state='disabled')
        self.open_wiki_btn.pack(side='right')
        self.edit_btn = ttk.Button(f_row, text='Edit...', command=self._edit_selected, state='disabled')
        self.edit_btn.pack(side='right', padx=(0, 6))

        t_wrap = ttk.Frame(table_frame)
        t_wrap.pack(fill='both', expand=True)
        cols = ('rank', 'tier', 'id', 'name', 'country', 'ht', 'mcm', 'mw', 'yr', 'wiki', 'ws')
        self.tree = ttk.Treeview(t_wrap, columns=cols, show='headings', height=9)
        headings = [
            ('rank', '#', 42, 'center', False),
            ('tier', 'Tier', 38, 'center', False),
            ('id', 'ID', 86, 'center', False),
            ('name', 'Dam Name', 210, 'w', True),
            ('country', 'Country', 110, 'w', True),
            ('ht', 'Ht (m)', 52, 'e', False),
            ('mcm', 'MCM', 66, 'e', False),
            ('mw', 'MW', 58, 'e', False),
            ('yr', 'Year', 44, 'center', False),
            ('wiki', 'Wikipedia Slug', 170, 'w', True),
            ('ws', 'Flow (dis / up)', 155, 'w', False),
        ]
        for cid, text, width, anchor, stretch in headings:
            self.tree.heading(cid, text=text)
            self.tree.column(cid, width=width, anchor=anchor, stretch=stretch)

        self.tree.tag_configure('tier1', background='#fffbeb')
        self.tree.tag_configure('manual', foreground='#1d4ed8')
        self.tree.tag_configure('nowiki', foreground='#64748b')
        self.tree.tag_configure('excluded', foreground='#cbd5e1')

        sy = ttk.Scrollbar(t_wrap, orient='vertical', command=self.tree.yview)
        sx = ttk.Scrollbar(t_wrap, orient='horizontal', command=self.tree.xview)
        self.tree.configure(yscrollcommand=sy.set, xscrollcommand=sx.set)
        self.tree.grid(row=0, column=0, sticky='nsew')
        sy.grid(row=0, column=1, sticky='ns')
        sx.grid(row=1, column=0, sticky='ew')
        t_wrap.rowconfigure(0, weight=1)
        t_wrap.columnconfigure(0, weight=1)

        self.tree.bind('<Double-1>', lambda _e: self._edit_selected())
        self.tree.bind('<Return>', lambda _e: self._edit_selected())
        self.tree.bind('<<TreeviewSelect>>', lambda _e: self._on_tree_select())

        # --- LOG VIEW ---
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
        self.log_box = scrolledtext.ScrolledText(log_frame, height=20, state='disabled', wrap='word')
        self.log_box.pack(fill='both', expand=True)

        self._sync_wd_states()
        self._sync_stream_states()
        self._sync_t4_states()

    def _sync_wd_states(self):
        st = 'normal' if self.merge_wd_var.get() else 'disabled'
        for w in self.wd_widgets:
            w.configure(state=st)

    def _sync_stream_states(self):
        st = 'normal' if self.use_stream_var.get() else 'disabled'
        for w in self.stream_widgets:
            w.configure(state=st)

    def _sync_t4_states(self):
        st = 'normal' if self.build_t4_var.get() else 'disabled'
        self.t4_out_entry.configure(state=st)
        self.t4_dir_btn.configure(state=st)
        self.run_btn.configure(text='Build JS + T4 PMTiles' if self.build_t4_var.get() else 'Build GDW + Wikidata JS')

    def _pick_gdw_file(self):
        p = filedialog.askopenfilename(
            parent=self,
            title='Select GDW_barriers GeoPackage or SQLite file',
            filetypes=[('Spatial DB', '*.gpkg *.sqlite *.db'), ('All files', '*.*')],
        )
        if p:
            self.gdw_path_var.set(p)

    def _pick_wd_file(self):
        p = filedialog.askopenfilename(
            parent=self,
            title='Select Wikidata dams_data.js file',
            filetypes=[('JavaScript Data', '*.js'), ('All files', '*.*')],
        )
        if p:
            self.wd_path_var.set(p)

    def _pick_streams_file(self):
        p = filedialog.askopenfilename(
            parent=self,
            title='Select stream GeoPackage or SQLite database',
            filetypes=[('Spatial DB', '*.gpkg *.sqlite *.db'), ('All files', '*.*')],
        )
        if p:
            self.streams_path_var.set(p)

    def _pick_streams_folder(self):
        p = filedialog.askdirectory(parent=self, title='Select folder containing stream .gpkg / .sqlite files')
        if p:
            self.streams_path_var.set(p)

    def _pick_t4_folder(self):
        p = filedialog.askdirectory(parent=self, title='Select output folder for dams_t4.geojsonl and pmtiles/dams_t4.pmtiles')
        if p:
            self.t4_out_var.set(p)

    def _safe_float(self, var, default):
        try:
            return max(0.0, float(var.get().strip()))
        except ValueError:
            return default

    def _collect_cfg_from_ui(self):
        cfg = {
            'gdw_path': self.gdw_path_var.get().strip(),
            'wikidata_js_path': self.wd_path_var.get().strip(),
            'streams_path': self.streams_path_var.get().strip(),
            'min_cap_mcm': self._safe_float(self.min_cap_var, 100.0),
            'min_height_m': self._safe_float(self.min_hgt_var, 50.0),
            'merge_wikidata': bool(self.merge_wd_var.get()),
            'append_unmatched_wd': bool(self.append_wd_var.get()),
            'use_stream_join': bool(self.use_stream_var.get()),
            'snap_km': max(0.1, self._safe_float(self.snap_km_var, 4.0)),
            'build_t4_pmtiles': bool(self.build_t4_var.get()),
            't4_out_dir': self.t4_out_var.get().strip() or DEFAULT_T4_OUT_DIR,
            't4_spatial_fallback': bool(self.t4_spatial_var.get()),
        }
        self.cfg = cfg
        save_build_config(cfg)
        return cfg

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

    def _load_existing_summary(self):
        payload, dams_dict = load_dams_js_file(OUT_FILE)
        self.wiki_cache = load_wiki_cache()
        if payload and dams_dict:
            self.dams = dams_dict
            apply_cache_overrides(self.dams, self.wiki_cache)
            self.last_size_kb = os.path.getsize(OUT_FILE) / 1024.0
            self._rebuild_ranked_index()
            self._update_metrics_labels(from_existing=True)
            self._refresh_table()
            self.reexport_btn.configure(state='normal')
        else:
            self.file_status_lbl.configure(
                text='Status: dams_data.js has not been built yet.',
                foreground='#b45309',
            )
            self.metrics_lbl.configure(text='Select GDW_barriers (.gpkg) and click "Build JS + T4 PMTiles".')

    def _rebuild_ranked_index(self):
        for d in self.dams.values():
            d['tier'] = compute_dam_tier(d)
        ordered = sorted(
            self.dams.values(),
            key=lambda d: (
                1 if d.get('excluded') else 0,
                d['tier'],
                -int(d.get('sitelinks') or 0),
                -(float(d.get('cap_mcm') or 0)),
                -(float(d.get('capacity_mw') or 0)),
                -(float(d.get('height_m') or 0)),
                d['name'],
            ),
        )
        self.ranked_rows = [(idx, d) for idx, d in enumerate(ordered, start=1)]

    def _update_metrics_labels(self, from_existing=False):
        st = compute_stats(self.dams, self.wiki_cache)
        tc = st['tier_counts']
        tag = 'Loaded existing' if from_existing else 'Build complete'
        t4_suffix = ''
        if self.last_t4_info:
            t4_suffix = (
                f'   •   T4 PMTiles: {self.last_t4_info["written"]:,} '
                f'({self.last_t4_info["pm_mb"]:.2f} MB)'
            )
        self.file_status_lbl.configure(
            text=f'{tag}: {os.path.basename(OUT_FILE)} ({self.last_size_kb:,.1f} KB){t4_suffix}   •   Overrides: {len(self.wiki_cache):,}',
            foreground='#15803d',
        )
        self.metrics_lbl.configure(
            text=(
                f'T1-T3: {st["total"]:,} (GDW: {st["with_gdw"]:,}, Wiki: {st["with_wiki"]:,})   •   '
                f'T1: {tc[1]:,} | T2: {tc[2]:,} | T3: {tc[3]:,}   •   '
                f'MCM: {st["with_cap_mcm"]:,} | MW: {st["with_mw"]:,} | Ht: {st["with_ht"]:,}   •   '
                f'Streams: {st["streams_snapped"]:,} (DIS: {st["dis_matched"]:,})'
            )
        )

    def _refresh_table(self, keep_id=None):
        query = self.search_var.get().strip().lower()
        mode = self.filter_mode_var.get()
        for item in self.tree.get_children():
            self.tree.delete(item)

        shown = 0
        for rank, d in self.ranked_rows:
            rid = d['id']
            is_excl = bool(d.get('excluded'))
            is_manual = bool(d.get('manual') or self.wiki_cache.get(rid, {}).get('manual'))
            has_wiki = bool(d.get('wiki_slug'))
            has_mw = d.get('capacity_mw') is not None
            has_mcm = d.get('cap_mcm') is not None
            is_unnamed = d['name'].startswith('Unnamed Dam')
            ws = normalize_stream_ws(d.get('ws'))
            has_stream = ws is not None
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
                if mode == 'Has Wikipedia Link' and not has_wiki:
                    continue
                if mode == 'GDW Only (No Wiki)' and has_wiki:
                    continue
                if mode == 'Unnamed Only' and not is_unnamed:
                    continue
                if mode == 'Has Capacity (MW)' and not has_mw:
                    continue
                if mode == 'Has Storage (CAP_MCM)' and not has_mcm:
                    continue
                if mode == 'Stream Linked' and not has_stream:
                    continue
                if mode == 'Missing Stream' and has_stream:
                    continue
                if mode == 'Manual Overrides' and not is_manual:
                    continue

            if query:
                hay = f'{rid} {d["name"]} {d.get("country", "")} {d.get("wiki_slug", "")}'.lower()
                if query not in hay:
                    continue

            ht_txt = '' if d.get('height_m') is None else str(d['height_m'])
            mcm_txt = '' if not has_mcm else f'{d["cap_mcm"]:,}'
            mw_txt = '' if not has_mw else f'{d["capacity_mw"]:,}'
            yr_txt = '' if d.get('year') is None else str(d['year'])
            ws_txt = f'{ws[3]:,} m³/s · {ws[2]:,} km²' if (has_stream and ws[3] > 0) else (
                f'{ws[2]:,} km² / {ws[0]}' if has_stream else ''
            )

            tags = []
            if is_excl:
                tags.append('excluded')
            else:
                if tier == 1:
                    tags.append('tier1')
                if is_manual:
                    tags.append('manual')
                elif not has_wiki:
                    tags.append('nowiki')

            self.tree.insert(
                '', 'end', iid=rid,
                values=(rank, f'T{tier}', rid, d['name'], d.get('country', ''), ht_txt, mcm_txt, mw_txt, yr_txt, d.get('wiki_slug', ''), ws_txt),
                tags=tuple(tags),
            )
            shown += 1

        self.shown_count_lbl.configure(text=f'Showing {shown:,} of {len(self.ranked_rows):,}')
        if keep_id and self.tree.exists(keep_id):
            self.tree.selection_set(keep_id)
            self.tree.see(keep_id)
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
        rid = sel[0]
        d = self.dams.get(rid)
        if not d:
            return
        dlg = DamOverrideDialog(self, d, self.wiki_cache.get(rid))
        self.wait_window(dlg)
        if not dlg.result:
            return
        if dlg.result['action'] == 'reset':
            self.wiki_cache.pop(rid, None)
            d['manual'] = False
            d['excluded'] = False
        else:
            r = dlg.result
            self.wiki_cache[rid] = {k: v for k, v in r.items() if k != 'action'}
            apply_cache_overrides({rid: d}, self.wiki_cache)
            d['excluded'] = r['excluded']
            d['manual'] = r['manual']

        save_wiki_cache(self.wiki_cache)
        payload = build_export_payload(self.dams, self.cfg)
        self.last_size_kb = write_dams_js(payload)
        self._rebuild_ranked_index()
        self._update_metrics_labels(from_existing=False)
        self._refresh_table(keep_id=rid)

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
        messagebox.showinfo('Export Complete', f'Re-exported {os.path.basename(OUT_FILE)} ({self.last_size_kb:,.1f} KB).', parent=self)

    def start_full_build(self):
        if self.is_running:
            return
        cfg = self._collect_cfg_from_ui()
        if not cfg['gdw_path']:
            messagebox.showwarning('Missing GDW File', 'Select your GDW_barriers .gpkg / .sqlite file first.', parent=self)
            return
        if cfg['build_t4_pmtiles'] and not shutil.which('tippecanoe'):
            messagebox.showerror(
                'tippecanoe Not Found',
                "Could not find 'tippecanoe' on PATH.\nInstall tippecanoe or uncheck 'Build dams_t4.pmtiles'.",
                parent=self,
            )
            return
        self.is_running = True
        self.run_btn.configure(state='disabled')
        self.reexport_btn.configure(state='disabled')
        self.back_btn.configure(state='disabled')
        self.log_status_lbl.configure(
            text='Building dams_data.js + dams_t4.pmtiles...' if cfg['build_t4_pmtiles'] else 'Building GDW + Wikidata dams_data.js...'
        )
        self.clear_log()
        self.show_log_view()
        self.progress.start(12)
        threading.Thread(target=self._run_worker, args=(cfg,), daemon=True).start()

    def _run_worker(self, cfg):
        try:
            summary = build_gdw_dams_data(cfg, log_fn=self.log)
            self.after(0, lambda: self._on_job_success(summary))
        except Exception as exc:
            err = str(exc)
            self.log(f'ERROR: {err}')
            self.after(0, lambda: self._on_job_error(err))

    def _on_job_success(self, summary):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        self.reexport_btn.configure(state='normal')
        self.back_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Done.')

        self.dams = summary['dams']
        self.wiki_cache = summary['cache']
        self.last_size_kb = summary['size_kb']
        self.last_t4_info = summary.get('t4_info')
        self.wd_path_var.set(self.cfg.get('wikidata_js_path', ''))
        self._rebuild_ranked_index()
        self._update_metrics_labels(from_existing=False)
        self._refresh_table()

        st = summary['stats']
        tc = st['tier_counts']
        t4 = self.last_t4_info
        t4_line = (
            f'\nT4 PMTiles (z{T4_MIN_ZOOM}+): {t4["written"]:,} barriers '
            f'(named: {t4["named"]:,}, streams: {t4["with_ws"]:,})\n'
            f'  {t4["pm_path"]} ({t4["pm_mb"]:.2f} MB)'
            if t4 else ''
        )
        messagebox.showinfo(
            'Build Complete',
            (
                f'Saved {os.path.basename(OUT_FILE)} ({self.last_size_kb:,.1f} KB)\n\n'
                f'T1-T3 active: {st["total"]:,} (GDW: {st["with_gdw"]:,}, Wiki: {st["with_wiki"]:,})\n'
                f'Tiers: T1={tc[1]:,}, T2={tc[2]:,}, T3={tc[3]:,}\n'
                f'MCM: {st["with_cap_mcm"]:,}  |  MW: {st["with_mw"]:,}  |  Height: {st["with_ht"]:,}\n'
                f'Streams linked: {st["streams_snapped"]:,}  |  DIS: {st["dis_matched"]:,}'
                f'{t4_line}'
            ),
            parent=self,
        )
        self.show_setup_view()

    def _on_job_error(self, err_msg):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        if self.dams:
            self.reexport_btn.configure(state='normal')
        self.back_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build failed — review log below.')
        messagebox.showerror('Build Failed', err_msg, parent=self)


def main():
    app = GDWDamsBuilderApp()
    app.mainloop()


if __name__ == '__main__':
    main()
