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
from array import array
from collections import defaultdict
import tkinter as tk
from tkinter import filedialog, messagebox, scrolledtext, ttk

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

DEFAULT_OUTPUT_DIR = os.path.expanduser('~/streams_export')
PMTILES_SUBDIR = 'pmtiles'
GEOJSONL_NAME = 'water_bodies.geojsonl'
PMTILES_NAME = 'water_bodies.pmtiles'
SOURCE_LAYER_NAME = 'water_bodies'
LABEL_LAYER_NAME = 'water_labels'
CONFIG_FILE = os.path.join(SCRIPT_DIR, 'water_bodies_export_config.json')

COORD_PRECISION = 4          # ~11 m precision (matches Step 7 Basins)
DEFAULT_MIN_LAKE_KM2 = 1.0       # Strictly greater than (> 1.0 km2) south of 49°N; all GDW reservoirs kept
NORTH_LAT_CUTOFF = 49.0          # 49th parallel north
DEFAULT_MIN_LAKE_NORTH_KM2 = 7.0 # Strictly greater than (> 7.0 km2) north of 49°N
DEFAULT_MAX_ZOOM = 9         # ~19 m/tile-unit at equator; MapLibre overzooms cleanly beyond z9
DEFAULT_SIMPLIFY = 0.0       # 0 = off; try 1.5 - 2.0 if archive exceeds 100 MB
GITHUB_LIMIT_MB = 100.0
PROGRESS_STEP = 5000

GRID_CELL_DEG = 0.25         # Spatial index cell size for GDW deduplication (~28 km at equator)
LARGE_BBOX_SPAN_DEG = 2.0    # Polygons spanning > 2 deg go in a small separate list instead of flooding grid cells
DEDUP_MIN_AREA_RATIO = 0.25  # Allow HydroLAKES vs GDW polygon differences while preventing tiny-pond false matches

MISSING_STRINGS = {'', 'none', 'null', 'nan', 'n/a', 'na', 'unknown', 'unnamed', '-99', '-999', '-9999'}

# Explicit per-feature minzoom ladder (Step 5 style): (minzoom, min_area_skm, min_cap_mcm)
MINZOOM_LADDER = [
    (2, 250.0, 5000.0),
    (4,  50.0,  500.0),
    (6,  10.0,  100.0),
    (7,   2.0,   None),
]
MATCHED_DAM_MAX_MINZOOM = 6  # Matched T1-T3 dam reservoirs appear by z6
DEFAULT_MINZOOM = 8          # Remaining smaller GDW reservoirs (< 2 km2) and any lakes below z7 kept at z8


# ---------------------------------------------------------------------------
# Helpers: Cleaning, minzoom, Config & dams_data.js Lookup
# ---------------------------------------------------------------------------

def clean_str(val):
    if val is None:
        return ''
    s = re.sub(r'\s+', ' ', str(val)).strip()
    if s.lower() in MISSING_STRINGS:
        return ''
    return s


def fix_all_caps_name(name):
    """If the entire name is uppercase, convert to Title Case with 'Mc' handling."""
    if not name or not name.isupper():
        return name

    # Convert to title case across word boundaries (handles hyphens, spaces, apostrophes)
    titled = name.title()

    # Restore 'Mc' capitalization (e.g., Mcculloch -> McCulloch, Mcbride -> McBride)
    titled = re.sub(
        r'\bMc([a-z])',
        lambda m: 'Mc' + m.group(1).upper(),
        titled,
    )
    return titled

def strip_trailing_dam(name):
    """Remove a trailing standalone word 'Dam' (case-insensitive) from lake/reservoir labels."""
    if not name:
        return ''
    return re.sub(r'\s+dam$', '', name, flags=re.IGNORECASE).strip()

def clean_num(val, min_val=0.0, max_val=None):
    if val is None or val == '':
        return None
    try:
        v = float(val)
    except (ValueError, TypeError):
        return None
    if not math.isfinite(v) or v <= -90.0:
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


def compute_minzoom(area_skm, cap_mcm, is_matched_t1_t3_dam, max_zoom):
    mz = DEFAULT_MINZOOM
    a = float(area_skm) if area_skm is not None else -1.0
    c = float(cap_mcm) if cap_mcm is not None else -1.0

    for zoom_lvl, min_area, min_cap in MINZOOM_LADDER:
        if (min_area is not None and a >= min_area) or (min_cap is not None and c >= min_cap):
            mz = zoom_lvl
            break

    if is_matched_t1_t3_dam and mz > MATCHED_DAM_MAX_MINZOOM:
        mz = MATCHED_DAM_MAX_MINZOOM

    return min(mz, int(max_zoom))


def _write_label_point(out_f, minzoom, type_code, label, area_val, in_pt, precision):
    """Write a single interior Point feature to the water_labels layer."""
    lx = round(in_pt[0], precision) + 0.0
    ly = round(in_pt[1], precision) + 0.0
    lbl_props = {'t': type_code, 'n': label}
    if area_val is not None:
        lbl_props['a'] = area_val
    lbl_props_json = json.dumps(lbl_props, separators=(',', ':'), ensure_ascii=False)
    out_f.write(
        f'{{"type":"Feature","tippecanoe":{{"layer":"{LABEL_LAYER_NAME}","minzoom":{minzoom}}},'
        f'"properties":{lbl_props_json},"geometry":{{"type":"Point","coordinates":[{lx},{ly}]}}}}\n'
    )


def load_matched_gdw_ids(dams_js_path):
    """Read gdw_id integers from dams_data.js (T1-T3)."""
    if not dams_js_path or not os.path.isfile(dams_js_path):
        return set()
    with open(dams_js_path, 'r', encoding='utf-8') as f:
        raw = f.read().strip()
    prefix = 'window.DAMS_DATA ='
    if raw.startswith(prefix):
        raw = raw[len(prefix):].strip()
    if raw.endswith(';'):
        raw = raw[:-1].strip()
    payload = json.loads(raw)
    if not isinstance(payload, dict) or 'dams' not in payload:
        return set()
    fields = payload.get('fields', [])
    if 'gdw_id' not in fields:
        return set()
    gdw_idx = fields.index('gdw_id')

    matched = set()
    for row in payload.get('dams', {}).values():
        if not isinstance(row, list) or gdw_idx >= len(row):
            continue
        raw_id = row[gdw_idx]
        if raw_id is None or raw_id == '':
            continue
        try:
            gid = int(round(float(raw_id)))
            if gid > 0:
                matched.add(gid)
        except (ValueError, TypeError):
            continue
    return matched


def load_config():
    default_dams = os.path.join(SCRIPT_DIR, 'dams_data.js')
    if not os.path.isfile(default_dams):
        alt = os.path.join(SCRIPT_DIR, 'openmaps', 'dams_data.js')
        alt2 = os.path.join(SCRIPT_DIR, 'js', 'dams_data.js')
        if os.path.isfile(alt):
            default_dams = alt
        elif os.path.isfile(alt2):
            default_dams = alt2
        else:
            default_dams = ''

    defaults = {
        'gdw_res_path': '',
        'hydrolakes_path': '',
        'dams_js_path': default_dams,
        'output_dir': DEFAULT_OUTPUT_DIR,
        'min_lake_km2': DEFAULT_MIN_LAKE_KM2,
        'min_lake_north_km2': DEFAULT_MIN_LAKE_NORTH_KM2,
        'coord_precision': COORD_PRECISION,
        'max_zoom': DEFAULT_MAX_ZOOM,
        'simplify': DEFAULT_SIMPLIFY,
        'build_pmtiles': True,
        'dedup_lakes': True,
        'keep_unmatched_res_type2': True,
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


def save_config(cfg):
    tmp_path = CONFIG_FILE + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, indent=2, sort_keys=True, ensure_ascii=False)
        f.write('\n')
    os.replace(tmp_path, CONFIG_FILE)


# ---------------------------------------------------------------------------
# Pure-Python GeoPackage / SpatiaLite Polygon Reader & Geometry Helpers
# ---------------------------------------------------------------------------

def _peek_gpkg_env_y(blob):
    """Fast GeoPackage envelope read returning (miny, maxy) or None if unavailable/out-of-range."""
    if not blob or len(blob) < 40:
        return None
    if blob[0] != 0x47 or blob[1] != 0x50:
        return None
    flags = blob[3]
    if (flags >> 4) & 1:
        return None
    env_code = (flags >> 1) & 0x07
    if env_code not in (1, 2, 3, 4):
        return None
    endian = '<' if (flags & 1) else '>'
    miny, maxy = struct.unpack_from(endian + '2d', blob, 24)
    if not (math.isfinite(miny) and math.isfinite(maxy)):
        return None
    if abs(miny) > 90.5 or abs(maxy) > 90.5:
        return None
    return miny, maxy


def _unwrap_geom_header(blob):
    if not blob or len(blob) < 10:
        return None, False, None

    if blob[0] == 0x47 and blob[1] == 0x50:  # GeoPackage
        flags = blob[3]
        if (flags >> 4) & 1:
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


def _read_ring(blob, offset, endian, stride):
    n_pts = struct.unpack_from(endian + 'I', blob, offset)[0]
    offset += 4
    xy_fmt = endian + '2d'
    unpack_from = struct.unpack_from
    pts = []
    for _ in range(n_pts):
        pts.append(unpack_from(xy_fmt, blob, offset))
        offset += stride
    return pts, offset


def _read_wkb_polygons(blob, offset, is_spatialite_top=False, forced_endian=None):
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

    if base_type == 3:
        n_rings = struct.unpack_from(endian + 'I', blob, offset)[0]
        offset += 4
        rings = []
        for _ in range(n_rings):
            ring, offset = _read_ring(blob, offset, endian, stride)
            rings.append(ring)
        return ([rings] if rings else []), offset

    if base_type == 6:
        n_polys = struct.unpack_from(endian + 'I', blob, offset)[0]
        offset += 4
        polys = []
        for _ in range(n_polys):
            if is_spatialite_top and blob[offset] == 0x69:
                sub, offset = _read_wkb_polygons(
                    blob, offset + 1, is_spatialite_top=True, forced_endian=endian
                )
            else:
                sub, offset = _read_wkb_polygons(blob, offset)
            polys.extend(sub)
        return polys, offset

    return [], offset


def parse_polygon_blob(blob):
    wkb_offset, is_sl, forced_endian = _unwrap_geom_header(blob)
    if wkb_offset is None:
        return []
    polys, _ = _read_wkb_polygons(blob, wkb_offset, is_spatialite_top=is_sl, forced_endian=forced_endian)
    return polys


def _clean_rounded_ring(raw_ring, precision, is_outer):
    orig_n = len(raw_ring)
    if orig_n < 3:
        return None, orig_n, 0

    rounded = [(round(x, precision) + 0.0, round(y, precision) + 0.0) for x, y in raw_ring]
    if rounded[-1] != rounded[0]:
        rounded.append(rounded[0])

    dedup = [rounded[0]]
    for pt in rounded[1:]:
        if pt != dedup[-1]:
            dedup.append(pt)
    if len(dedup) >= 2 and dedup[-1] != dedup[0]:
        dedup.append(dedup[0])

    if len(dedup) >= 4:
        return dedup, orig_n, len(dedup)

    if is_outer and len(rounded) >= 4:
        return rounded, orig_n, len(rounded)

    return None, orig_n, 0


def _ring_to_json(pts):
    return '[' + ','.join(f'[{x},{y}]' for x, y in pts) + ']'


def _ring_bbox_and_abs_area_deg2(pts):
    minx = maxx = pts[0][0]
    miny = maxy = pts[0][1]
    area2 = 0.0
    n = len(pts)
    for i in range(n - 1):
        x1, y1 = pts[i]
        x2, y2 = pts[i + 1]
        if x2 < minx:
            minx = x2
        elif x2 > maxx:
            maxx = x2
        if y2 < miny:
            miny = y2
        elif y2 > maxy:
            maxy = y2
        area2 += x1 * y2 - x2 * y1
    return (minx, miny, maxx, maxy), abs(area2) * 0.5


def _interior_point_flat(flat_xy, miny, maxy):
    """Find a point guaranteed inside the polygon via horizontal scanline mid-span."""
    n_pairs = len(flat_xy) // 2
    if n_pairs < 4:
        return (flat_xy[0], flat_xy[1])
    y_test = 0.5 * (miny + maxy)
    for frac in (0.5, 0.43, 0.57, 0.35, 0.65):
        y_mid = miny + (maxy - miny) * frac
        xs = []
        x1, y1 = flat_xy[0], flat_xy[1]
        for i in range(1, n_pairs):
            x2 = flat_xy[2 * i]
            y2 = flat_xy[2 * i + 1]
            if (y1 > y_mid) != (y2 > y_mid):
                xs.append(x1 + (y_mid - y1) * (x2 - x1) / (y2 - y1))
            x1, y1 = x2, y2
        if len(xs) >= 2:
            xs.sort()
            best_w = -1.0
            best_x = None
            for i in range(0, len(xs) - 1, 2):
                w = xs[i + 1] - xs[i]
                if w > best_w:
                    best_w = w
                    best_x = 0.5 * (xs[i] + xs[i + 1])
            if best_x is not None:
                return (best_x, y_mid)
    return (flat_xy[0], y_test)


def _point_in_flat_ring(px, py, flat_xy):
    inside = False
    n_pairs = len(flat_xy) // 2
    if n_pairs < 4:
        return False
    x1, y1 = flat_xy[0], flat_xy[1]
    for i in range(1, n_pairs):
        x2 = flat_xy[2 * i]
        y2 = flat_xy[2 * i + 1]
        if (y1 > py) != (y2 > py):
            x_int = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
            if px < x_int:
                inside = not inside
        x1, y1 = x2, y2
    return inside


def _pack_ring_flat(pts):
    arr = array('d')
    for x, y in pts:
        arr.append(x)
        arr.append(y)
    return arr


def _point_in_poly_with_holes(px, py, outer_flat, hole_flats):
    if not _point_in_flat_ring(px, py, outer_flat):
        return False
    for hf in hole_flats:
        if _point_in_flat_ring(px, py, hf):
            return False
    return True


def _build_geom_and_meta(blob, precision, keep_ring_data=False):
    raw_polys = parse_polygon_blob(blob)
    if not raw_polys:
        return None, 0, 0, False, None, None, (), None, 0.0

    vb = 0
    va = 0
    bad_crs = False
    poly_strs = []

    g_minx = g_miny = float('inf')
    g_maxx = g_maxy = float('-inf')
    best_deg2 = -1.0
    main_outer = None
    main_holes = ()
    main_bbox = None

    for raw_rings in raw_polys:
        if not raw_rings:
            continue
        x0, y0 = raw_rings[0][0]
        if abs(x0) > 180.5 or abs(y0) > 90.5:
            bad_crs = True

        outer, ob, oa = _clean_rounded_ring(raw_rings[0], precision, is_outer=True)
        vb += ob
        if outer is None:
            continue
        va += oa
        ring_strs = [_ring_to_json(outer)]

        cleaned_holes = []
        for hole_raw in raw_rings[1:]:
            hole, hb, ha = _clean_rounded_ring(hole_raw, precision, is_outer=False)
            vb += hb
            if hole is not None:
                va += ha
                ring_strs.append(_ring_to_json(hole))
                if keep_ring_data:
                    cleaned_holes.append(hole)

        poly_strs.append('[' + ','.join(ring_strs) + ']')

        if keep_ring_data:
            bb, deg2 = _ring_bbox_and_abs_area_deg2(outer)
            if bb[0] < g_minx:
                g_minx = bb[0]
            if bb[1] < g_miny:
                g_miny = bb[1]
            if bb[2] > g_maxx:
                g_maxx = bb[2]
            if bb[3] > g_maxy:
                g_maxy = bb[3]
            if deg2 > best_deg2:
                best_deg2 = deg2
                main_outer = _pack_ring_flat(outer)
                main_holes = tuple(_pack_ring_flat(h) for h in cleaned_holes)
                main_bbox = bb

    if not poly_strs:
        return None, vb, va, bad_crs, None, None, (), None, 0.0

    geom_json = (
        f'{{"type":"Polygon","coordinates":{poly_strs[0]}}}'
        if len(poly_strs) == 1
        else f'{{"type":"MultiPolygon","coordinates":[{",".join(poly_strs)}]}}'
    )

    if not keep_ring_data or main_outer is None:
        return geom_json, vb, va, bad_crs, None, None, (), None, 0.0

    mid_lat = 0.5 * (main_bbox[1] + main_bbox[3])
    approx_km2 = max(0.0, best_deg2 * 111.32 * 111.32 * max(0.05, math.cos(math.radians(mid_lat))))
    in_pt = _interior_point_flat(main_outer, main_bbox[1], main_bbox[3])
    return geom_json, vb, va, bad_crs, (g_minx, g_miny, g_maxx, g_maxy), main_outer, main_holes, in_pt, approx_km2


# ---------------------------------------------------------------------------
# GDW Spatial Deduplication Index (Pure Python)
# ---------------------------------------------------------------------------

class GDWOverlapIndex:
    """Fast spatial grid + exact point-in-polygon (outer + holes) overlap test."""

    def __init__(self):
        self.grid = defaultdict(list)
        self.large_entries = []
        self.grand_ids = set()
        self.hylak_ids = set()

    def add(self, bbox, outer_flat, hole_flats, in_pt, area_km2, grand_id=None, hylak_id=None):
        if grand_id and grand_id > 0:
            self.grand_ids.add(grand_id)
        if hylak_id and hylak_id > 0:
            self.hylak_ids.add(hylak_id)
        entry = (bbox[0], bbox[1], bbox[2], bbox[3], outer_flat, hole_flats, in_pt[0], in_pt[1], area_km2)
        if (bbox[2] - bbox[0]) > LARGE_BBOX_SPAN_DEG or (bbox[3] - bbox[1]) > LARGE_BBOX_SPAN_DEG:
            self.large_entries.append(entry)
            return
        cx0 = int(math.floor(bbox[0] / GRID_CELL_DEG))
        cx1 = int(math.floor(bbox[2] / GRID_CELL_DEG))
        cy0 = int(math.floor(bbox[1] / GRID_CELL_DEG))
        cy1 = int(math.floor(bbox[3] / GRID_CELL_DEG))
        for cx in range(cx0, cx1 + 1):
            for cy in range(cy0, cy1 + 1):
                self.grid[(cx, cy)].append(entry)

    def _candidates(self, bbox):
        seen = set()
        for entry in self.large_entries:
            if bbox[2] >= entry[0] and bbox[0] <= entry[2] and bbox[3] >= entry[1] and bbox[1] <= entry[3]:
                eid = id(entry)
                if eid not in seen:
                    seen.add(eid)
                    yield entry
        cx0 = int(math.floor(bbox[0] / GRID_CELL_DEG))
        cx1 = int(math.floor(bbox[2] / GRID_CELL_DEG))
        cy0 = int(math.floor(bbox[1] / GRID_CELL_DEG))
        cy1 = int(math.floor(bbox[3] / GRID_CELL_DEG))
        for cx in range(cx0, cx1 + 1):
            for cy in range(cy0, cy1 + 1):
                bucket = self.grid.get((cx, cy))
                if not bucket:
                    continue
                for entry in bucket:
                    if bbox[2] >= entry[0] and bbox[0] <= entry[2] and bbox[3] >= entry[1] and bbox[1] <= entry[3]:
                        eid = id(entry)
                        if eid not in seen:
                            seen.add(eid)
                            yield entry

    def is_duplicate(self, bbox, outer_flat, hole_flats, in_pt, area_km2, grand_id=None, hylak_id=None):
        """Return reason string ('hylak', 'grand', 'spatial') or None if distinct natural lake."""
        if hylak_id and hylak_id > 0 and hylak_id in self.hylak_ids:
            return 'hylak'
        if grand_id and grand_id > 0 and grand_id in self.grand_ids:
            return 'grand'

        lx, ly = in_pt
        for _x0, _y0, _x1, _y1, g_outer, g_holes, gx, gy, g_area in self._candidates(bbox):
            max_a = max(area_km2, g_area)
            if max_a > 0:
                ratio = min(area_km2, g_area) / max_a
                if ratio < DEDUP_MIN_AREA_RATIO:
                    continue
            if _point_in_poly_with_holes(lx, ly, g_outer, g_holes) or _point_in_poly_with_holes(gx, gy, outer_flat, hole_flats):
                return 'spatial'
        return None


# ---------------------------------------------------------------------------
# Database Inspection & Merged Export Pipeline
# ---------------------------------------------------------------------------

def _safe_pos_int(val):
    if val is None or val == '':
        return None
    try:
        iv = int(round(float(val)))
        return iv if iv > 0 else None
    except (ValueError, TypeError):
        return None


def _find_col(col_map, candidates):
    for c in candidates:
        if c in col_map:
            return col_map[c]
    return None


def inspect_gdw_reservoirs_db(db_path):
    conn = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
    cur = conn.cursor()
    tables = {row[0] for row in cur.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view')")}

    geom_candidates = []
    if 'gpkg_geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT table_name, column_name, srs_id FROM gpkg_geometry_columns').fetchall()
    elif 'geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT f_table_name, f_geometry_column, srid FROM geometry_columns').fetchall()

    for tbl_name, geom_col, srs_id in geom_candidates:
        col_info = cur.execute(f'PRAGMA table_info("{tbl_name}")').fetchall()
        col_map = {row[1].lower(): row[1] for row in col_info}
        gdw_id_col = _find_col(col_map, ('gdw_id', 'gdwid', 'id'))
        if not gdw_id_col:
            continue
        row_count = cur.execute(f'SELECT COUNT(*) FROM "{tbl_name}"').fetchone()[0]
        return {
            'conn': conn,
            'table': tbl_name,
            'geom_col': geom_col,
            'srs_id': srs_id,
            'row_count': int(row_count),
            'cols': {
                'gdw_id': gdw_id_col,
                'grand_id': _find_col(col_map, ('grand_id', 'grandid')),
                'hylak_id': _find_col(col_map, ('hylak_id', 'hylakid')),
                'res_name': _find_col(col_map, ('res_name',)),
                'dam_name': _find_col(col_map, ('dam_name', 'name')),
                'cap_mcm': _find_col(col_map, ('cap_mcm', 'cap_max', 'cap_rep')),
                'area_skm': _find_col(col_map, ('area_skm', 'area_poly', 'area_rep')),
                'dam_hgt_m': _find_col(col_map, ('dam_hgt_m', 'hgt_m', 'height_m')),
            },
        }
    conn.close()
    return None


def inspect_hydrolakes_db(db_path):
    conn = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
    cur = conn.cursor()
    tables = {row[0] for row in cur.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view')")}

    geom_candidates = []
    if 'gpkg_geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT table_name, column_name, srs_id FROM gpkg_geometry_columns').fetchall()
    elif 'geometry_columns' in tables:
        geom_candidates = cur.execute('SELECT f_table_name, f_geometry_column, srid FROM geometry_columns').fetchall()

    for tbl_name, geom_col, srs_id in geom_candidates:
        col_info = cur.execute(f'PRAGMA table_info("{tbl_name}")').fetchall()
        col_map = {row[1].lower(): row[1] for row in col_info}
        area_col = _find_col(col_map, ('lake_area', 'area_skm', 'area_km2'))
        hylak_col = _find_col(col_map, ('hylak_id', 'hylakid', 'id'))
        if not area_col or not hylak_col:
            continue
        return {
            'conn': conn,
            'table': tbl_name,
            'geom_col': geom_col,
            'srs_id': srs_id,
            'cols': {
                'hylak_id': hylak_col,
                'lake_name': _find_col(col_map, ('lake_name', 'name')),
                'lake_type': _find_col(col_map, ('lake_type',)),
                'grand_id': _find_col(col_map, ('grand_id', 'grandid')),
                'lake_area': area_col,
            },
        }
    conn.close()
    return None


def export_merged_water_bodies(
    gdw_res_path,
    hydrolakes_path,
    dams_js_path,
    out_geojsonl_path,
    min_lake_km2=DEFAULT_MIN_LAKE_KM2,
    min_lake_north_km2=DEFAULT_MIN_LAKE_NORTH_KM2,
    north_lat_deg=NORTH_LAT_CUTOFF,
    precision=COORD_PRECISION,
    max_zoom=DEFAULT_MAX_ZOOM,
    dedup_lakes=True,
    keep_unmatched_res_type2=True,
    log_fn=print,
    progress_cb=None,
    cancel_check=None,
):
    t0 = time.time()
    gdw_meta = inspect_gdw_reservoirs_db(gdw_res_path)
    if not gdw_meta:
        raise ValueError(f'No GDW polygon table with GDW_ID found in {os.path.basename(gdw_res_path)}.')

    lake_meta = None
    if hydrolakes_path and os.path.isfile(hydrolakes_path):
        lake_meta = inspect_hydrolakes_db(hydrolakes_path)
        if not lake_meta:
            gdw_meta['conn'].close()
            raise ValueError(
                f'No HydroLAKES polygon table (with Hylak_id & Lake_area) found in {os.path.basename(hydrolakes_path)}.'
            )

    matched_t1_t3_ids = set()
    if dams_js_path and os.path.isfile(dams_js_path):
        matched_t1_t3_ids = load_matched_gdw_ids(dams_js_path)
        log_fn(f'Loaded {len(matched_t1_t3_ids):,} T1-T3 GDW_ID values from {os.path.basename(dams_js_path)}.')

    os.makedirs(os.path.dirname(os.path.abspath(out_geojsonl_path)), exist_ok=True)
    tmp_path = out_geojsonl_path + '.tmp'

    overlap_idx = GDWOverlapIndex() if (dedup_lakes and lake_meta) else None

    min_south = float(min_lake_km2)
    min_north = float(min_lake_north_km2)
    lat_cut = float(north_lat_deg)
    sql_min_area = min(min_south, min_north)
    has_lat_split = abs(min_north - min_south) > 1e-9

    gdw_written = 0
    gdw_matched = 0
    gdw_unmatched = 0
    gdw_skipped = 0
    gdw_labels = 0
    lake_written = 0
    lake_named = 0
    lake_labels = 0
    lake_ctrl_kept = 0
    lake_type2_kept = 0
    lake_skipped = 0
    lake_area_dropped = 0
    dedup_counts = {'hylak': 0, 'grand': 0, 'spatial': 0}
    verts_before = 0
    verts_after = 0
    mz_counts = {}

    try:
        with open(tmp_path, 'w', encoding='utf-8', buffering=4 * 1024 * 1024) as out_f:
            # ------------------------------------------------------------------
            # Pass 1: ALL GDW reservoirs (even < 2 km2 so T4 dams keep polygons)
            # ------------------------------------------------------------------
            gc = gdw_meta['cols']
            g_cols = ['gdw_id', 'grand_id', 'hylak_id', 'res_name', 'dam_name', 'cap_mcm', 'area_skm', 'dam_hgt_m']
            g_sel = [f't."{gc[k]}"' if gc[k] else 'NULL' for k in g_cols]
            g_sel.append(f't."{gdw_meta["geom_col"]}"')
            g_sql = f'SELECT {", ".join(g_sel)} FROM "{gdw_meta["table"]}" t'
            g_total = max(1, gdw_meta['row_count'])

            if gdw_meta['srs_id'] not in (None, 4326):
                log_fn(f'WARNING: GDW SRS is {gdw_meta["srs_id"]}, expected EPSG:4326.')

            id_notes = []
            if gc['grand_id']:
                id_notes.append(gc['grand_id'])
            if gc['hylak_id']:
                id_notes.append(gc['hylak_id'])
            log_fn(
                f'Pass 1/2: Exporting all {g_total:,} GDW reservoirs from '
                f'{os.path.basename(gdw_res_path)} ({gdw_meta["table"]})'
                f'{" [ID dedup: " + ", ".join(id_notes) + "]" if id_notes else ""}...'
            )

            g_cur = gdw_meta['conn'].cursor()
            for idx, row in enumerate(g_cur.execute(g_sql), start=1):
                if cancel_check and cancel_check():
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                    return None

                raw_id, raw_grand, raw_hylak, raw_rname, raw_dname, raw_cap, raw_area, raw_hgt, geom_blob = row
                gdw_id = _safe_pos_int(raw_id)
                if gdw_id is None or not geom_blob:
                    gdw_skipped += 1
                    continue

                rname = strip_trailing_dam(fix_all_caps_name(clean_str(raw_rname)))
                dname = fix_all_caps_name(clean_str(raw_dname))
                res_label = rname or strip_trailing_dam(dname)
                
                geom_json, vb, va, bad_crs, bbox, outer_flat, hole_flats, in_pt, approx_km2 = _build_geom_and_meta(
                    geom_blob,
                    precision,
                    keep_ring_data=(overlap_idx is not None or bool(res_label)),
                )
                verts_before += vb
                verts_after += va
                if bad_crs:
                    raise ValueError(
                        f'GDW coordinates outside lon/lat (SRS={gdw_meta["srs_id"]}). Reproject to EPSG:4326 first.'
                    )
                if not geom_json:
                    gdw_skipped += 1
                    continue

                cap_mcm = round_compact(clean_num(raw_cap, min_val=0.0))
                area_skm = round_compact(clean_num(raw_area, min_val=0.0))
                is_matched = gdw_id in matched_t1_t3_ids

                if overlap_idx is not None and bbox is not None and outer_flat is not None:
                    grand_i = _safe_pos_int(raw_grand)
                    hylak_i = _safe_pos_int(raw_hylak)
                    eff_area = float(area_skm) if (area_skm is not None and area_skm > 0) else approx_km2
                    overlap_idx.add(bbox, outer_flat, hole_flats, in_pt, eff_area, grand_id=grand_i, hylak_id=hylak_i)

                minzoom = compute_minzoom(area_skm, cap_mcm, is_matched, max_zoom)
                mz_counts[minzoom] = mz_counts.get(minzoom, 0) + 1

                if is_matched:
                    props = {'t': 1, 'GDW_ID': gdw_id}
                    if res_label:
                        props['n'] = res_label
                    if area_skm is not None:
                        props['a'] = area_skm
                    gdw_matched += 1
                else:
                    props = {'t': 1, 'GDW_ID': gdw_id}
                    hgt_m = round_compact(clean_num(raw_hgt, min_val=1.0, max_val=450.0))
                    if rname:
                        props['RES_NAME'] = rname
                    if dname:
                        props['DAM_NAME'] = dname
                    if cap_mcm is not None:
                        props['CAP_MCM'] = cap_mcm
                    if area_skm is not None:
                        props['AREA_SKM'] = area_skm
                    if hgt_m is not None:
                        props['DAM_HGT_M'] = hgt_m
                    gdw_unmatched += 1

                props_json = json.dumps(props, separators=(',', ':'), ensure_ascii=False)
                out_f.write(
                    f'{{"type":"Feature","tippecanoe":{{"layer":"{SOURCE_LAYER_NAME}","minzoom":{minzoom}}},'
                    f'"properties":{props_json},"geometry":{geom_json}}}\n'
                )
                gdw_written += 1

                if res_label and in_pt is not None:
                    _write_label_point(out_f, minzoom, 1, res_label, area_skm, in_pt, precision)
                    gdw_labels += 1

                if progress_cb and (idx % PROGRESS_STEP == 0 or idx == g_total):
                    progress_cb(f'Pass 1/2 GDW: {gdw_written:,} / {g_total:,}', idx, g_total)

            log_fn(
                f'  GDW done: {gdw_written:,} written (T1-T3 slim: {gdw_matched:,}, '
                f'other GDW: {gdw_unmatched:,}, label pts: {gdw_labels:,}, skipped: {gdw_skipped:,})'
            )

            # ------------------------------------------------------------------
            # Pass 2: HydroLAKES lakes (> min_south; > min_north north of 49°N), deduplicated
            # ------------------------------------------------------------------
            if lake_meta is not None:
                lc = lake_meta['cols']
                if lake_meta['srs_id'] not in (None, 4326):
                    log_fn(f'WARNING: HydroLAKES SRS is {lake_meta["srs_id"]}, expected EPSG:4326.')

                l_cur = lake_meta['conn'].cursor()
                where_sql = f'WHERE t."{lc["lake_area"]}" > ?'
                l_total = max(
                    1,
                    l_cur.execute(
                        f'SELECT COUNT(*) FROM "{lake_meta["table"]}" t {where_sql}',
                        (sql_min_area,),
                    ).fetchone()[0],
                )
                l_sel = [
                    f't."{lc["hylak_id"]}"',
                    f't."{lc["lake_name"]}"' if lc['lake_name'] else 'NULL',
                    f't."{lc["lake_type"]}"' if lc['lake_type'] else '1',
                    f't."{lc["grand_id"]}"' if lc['grand_id'] else '0',
                    f't."{lc["lake_area"]}"',
                    f't."{lake_meta["geom_col"]}"',
                ]
                l_sql = f'SELECT {", ".join(l_sel)} FROM "{lake_meta["table"]}" t {where_sql}'

                rule_desc = (
                    f'{lc["lake_area"]} > {min_south:g} km²; > {min_north:g} km² north of {lat_cut:g}°N'
                    if has_lat_split
                    else f'{lc["lake_area"]} > {min_south:g} km²'
                )
                log_fn(
                    f'\nPass 2/2: Scanning {l_total:,} HydroLAKES polygons '
                    f'({rule_desc}) '
                    f'[dedup: {"ON" if overlap_idx is not None else "OFF"}, '
                    f'keep unmatched Lake_type=2: {"ON" if keep_unmatched_res_type2 else "OFF"}]...'
                )

                for idx, row in enumerate(l_cur.execute(l_sql, (sql_min_area,)), start=1):
                    if cancel_check and cancel_check():
                        if os.path.exists(tmp_path):
                            os.remove(tmp_path)
                        return None

                    if progress_cb and (idx % PROGRESS_STEP == 0 or idx == l_total):
                        progress_cb(
                            f'Pass 2/2 Lakes: {idx:,} / {l_total:,} '
                            f'(kept: {lake_written:,}, lat-drop: {lake_area_dropped:,}, dedup: {sum(dedup_counts.values()):,})',
                            idx,
                            l_total,
                        )

                    raw_hylak, raw_lname, raw_ltype, raw_grand, raw_area, geom_blob = row
                    area_val = clean_num(raw_area, min_val=0.0)
                    if area_val is None or area_val <= sql_min_area or not geom_blob:
                        lake_skipped += 1
                        continue

                    # Fast GPKG envelope check before WKB parsing when area falls between the two thresholds
                    need_lat_check = has_lat_split and (area_val <= max(min_south, min_north))
                    if need_lat_check:
                        env_y = _peek_gpkg_env_y(geom_blob)
                        if env_y is not None:
                            miny, maxy = env_y
                            if miny > lat_cut:
                                if area_val <= min_north:
                                    lake_area_dropped += 1
                                    continue
                                need_lat_check = False
                            elif maxy <= lat_cut:
                                if area_val <= min_south:
                                    lake_area_dropped += 1
                                    continue
                                need_lat_check = False

                    hylak_i = _safe_pos_int(raw_hylak) or 0
                    grand_i = _safe_pos_int(raw_grand) or 0
                    # Fast ID check before parsing WKB when dedup is on (and latitude threshold is settled)
                    if overlap_idx is not None and not need_lat_check:
                        if hylak_i > 0 and hylak_i in overlap_idx.hylak_ids:
                            dedup_counts['hylak'] += 1
                            continue
                        if grand_i > 0 and grand_i in overlap_idx.grand_ids:
                            dedup_counts['grand'] += 1
                            continue

                    try:
                        ltype = int(round(float(raw_ltype))) if raw_ltype is not None else 1
                    except (ValueError, TypeError):
                        ltype = 1

                    lname = strip_trailing_dam(fix_all_caps_name(clean_str(raw_lname)))

                    geom_json, vb, va, bad_crs, bbox, outer_flat, hole_flats, in_pt, approx_km2 = _build_geom_and_meta(
                        geom_blob,
                        precision,
                        keep_ring_data=(overlap_idx is not None or need_lat_check or bool(lname)),
                    )
                    if bad_crs:
                        raise ValueError(
                            f'HydroLAKES coordinates outside lon/lat (SRS={lake_meta["srs_id"]}). Reproject to EPSG:4326 first.'
                        )
                    if not geom_json:
                        lake_skipped += 1
                        continue

                    if need_lat_check and in_pt is not None:
                        thresh = min_north if in_pt[1] > lat_cut else min_south
                        if area_val <= thresh:
                            lake_area_dropped += 1
                            continue

                    verts_before += vb
                    verts_after += va

                    if overlap_idx is not None and bbox is not None and outer_flat is not None:
                        eff_area = area_val if area_val > 0 else approx_km2
                        reason = overlap_idx.is_duplicate(
                            bbox, outer_flat, hole_flats, in_pt, eff_area,
                            grand_id=grand_i if grand_i > 0 else None,
                            hylak_id=hylak_i if hylak_i > 0 else None,
                        )
                        if reason is not None:
                            dedup_counts[reason] += 1
                            continue

                    if ltype == 2 and not keep_unmatched_res_type2:
                        lake_skipped += 1
                        continue

                    is_res = (ltype == 2)
                    area_r = round_compact(area_val)
                    props = {'t': 1 if is_res else 0}
                    if lname:
                        props['n'] = lname
                        lake_named += 1
                    if area_r is not None:
                        props['a'] = area_r

                    if ltype == 3:
                        lake_ctrl_kept += 1
                    elif is_res:
                        lake_type2_kept += 1

                    minzoom = compute_minzoom(area_r, None, False, max_zoom)
                    mz_counts[minzoom] = mz_counts.get(minzoom, 0) + 1

                    props_json = json.dumps(props, separators=(',', ':'), ensure_ascii=False)
                    out_f.write(
                        f'{{"type":"Feature","tippecanoe":{{"layer":"{SOURCE_LAYER_NAME}","minzoom":{minzoom}}},'
                        f'"properties":{props_json},"geometry":{geom_json}}}\n'
                    )
                    lake_written += 1

                    if lname and in_pt is not None:
                        _write_label_point(out_f, minzoom, 1 if is_res else 0, lname, area_r, in_pt, precision)
                        lake_labels += 1

                total_dedup = sum(dedup_counts.values())
                lat_note = f' | Lat-area dropped (>{lat_cut:g}°N rule): {lake_area_dropped:,}' if has_lat_split else ''
                log_fn(
                    f'  HydroLAKES done: {lake_written:,} kept '
                    f'(named: {lake_named:,}, label pts: {lake_labels:,}, Lake_type=3 ctrl: {lake_ctrl_kept:,}, unmatched Lake_type=2: {lake_type2_kept:,})'
                    f'{lat_note} | Dedup dropped: {total_dedup:,} '
                    f'(hylak={dedup_counts["hylak"]:,}, grand={dedup_counts["grand"]:,}, spatial={dedup_counts["spatial"]:,}) | '
                    f'Skipped: {lake_skipped:,}'
                )
    finally:
        gdw_meta['conn'].close()
        if lake_meta is not None:
            lake_meta['conn'].close()

    os.replace(tmp_path, out_geojsonl_path)
    elapsed = time.time() - t0
    gj_mb = os.path.getsize(out_geojsonl_path) / (1024 * 1024)
    total_written = gdw_written + lake_written
    total_labels = gdw_labels + lake_labels
    ratio = (verts_after / verts_before) if verts_before > 0 else 1.0

    log_fn(
        f'\nMerged GeoJSONL complete in {elapsed:.1f}s ({gj_mb:.1f} MB): '
        f'{total_written:,} polygons (GDW: {gdw_written:,}, HydroLAKES: {lake_written:,}) | '
        f'{total_labels:,} label points (GDW: {gdw_labels:,}, HydroLAKES: {lake_labels:,})'
    )
    log_fn(f'  Vertices: {verts_before:,} -> {verts_after:,} ({ratio:.2f}x)')
    log_fn('  Feature counts by tippecanoe minzoom:')
    for z in sorted(mz_counts):
        log_fn(f'    z{z}: {mz_counts[z]:>8,} polygons')

    return {
        'total_written': total_written,
        'gdw_written': gdw_written,
        'gdw_labels': gdw_labels,
        'lake_written': lake_written,
        'lake_named': lake_named,
        'lake_labels': lake_labels,
        'total_labels': total_labels,
        'lake_area_dropped': lake_area_dropped,
        'dedup_total': sum(dedup_counts.values()),
        'dedup_counts': dedup_counts,
        'geojsonl_mb': gj_mb,
        'mz_counts': mz_counts,
        'elapsed': elapsed,
    }


# ---------------------------------------------------------------------------
# Tkinter GUI Application (Action Buttons Packed side='bottom' First!)
# ---------------------------------------------------------------------------

class WaterBodiesExporterApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('Merged GDW Reservoirs + HydroLAKES -> PMTiles Exporter')
        self.geometry('900x730')
        self.minsize(760, 600)

        self.cfg = load_config()
        self.is_running = False
        self.cancel_requested = False
        self.current_proc = None

        self._build_ui()

    def _build_ui(self):
        main = ttk.Frame(self, padding=12)
        main.pack(fill='both', expand=True)

        # --- 1. Inputs & Output Folder ---
        io_frame = ttk.LabelFrame(main, text='1. Input Files & Output Folder', padding=8)
        io_frame.pack(fill='x', pady=(0, 8))

        r0 = ttk.Frame(io_frame)
        r0.pack(fill='x', pady=2)
        ttk.Label(r0, text='GDW reservoirs (.gpkg):', width=24, anchor='w').pack(side='left')
        self.gdw_var = tk.StringVar(value=self.cfg.get('gdw_res_path', ''))
        ttk.Entry(r0, textvariable=self.gdw_var).pack(side='left', fill='x', expand=True, padx=(4, 4))
        ttk.Button(r0, text='File...', width=8, command=self._pick_gdw).pack(side='left')

        r1 = ttk.Frame(io_frame)
        r1.pack(fill='x', pady=2)
        ttk.Label(r1, text='HydroLAKES (.gpkg):', width=24, anchor='w').pack(side='left')
        self.lakes_var = tk.StringVar(value=self.cfg.get('hydrolakes_path', ''))
        ttk.Entry(r1, textvariable=self.lakes_var).pack(side='left', fill='x', expand=True, padx=(4, 4))
        ttk.Button(r1, text='File...', width=8, command=self._pick_lakes).pack(side='left')

        r2 = ttk.Frame(io_frame)
        r2.pack(fill='x', pady=2)
        ttk.Label(r2, text='dams_data.js (T1-T3 slim):', width=24, anchor='w').pack(side='left')
        self.dams_var = tk.StringVar(value=self.cfg.get('dams_js_path', ''))
        ttk.Entry(r2, textvariable=self.dams_var).pack(side='left', fill='x', expand=True, padx=(4, 4))
        ttk.Button(r2, text='File...', width=8, command=self._pick_dams).pack(side='left')

        r3 = ttk.Frame(io_frame)
        r3.pack(fill='x', pady=2)
        ttk.Label(r3, text='Output Folder:', width=24, anchor='w').pack(side='left')
        self.out_var = tk.StringVar(value=self.cfg.get('output_dir', DEFAULT_OUTPUT_DIR))
        ttk.Entry(r3, textvariable=self.out_var).pack(side='left', fill='x', expand=True, padx=(4, 4))
        ttk.Button(r3, text='Folder...', width=8, command=self._pick_out_dir).pack(side='left')

        ttk.Label(
            io_frame,
            text=(
                f'Writes: <output>/{GEOJSONL_NAME}  and  <output>/{PMTILES_SUBDIR}/{PMTILES_NAME}  '
                f'(layers: "{SOURCE_LAYER_NAME}", "{LABEL_LAYER_NAME}")'
            ),
            foreground='#475569',
        ).pack(anchor='w', pady=(4, 0))

        # --- 2. Filtering, Deduplication & Tippecanoe Settings ---
        opt_frame = ttk.LabelFrame(main, text='2. Filtering, Deduplication & Tippecanoe Settings (Zero-Drop Mode)', padding=8)
        opt_frame.pack(fill='x', pady=(0, 8))

        area_row = ttk.Frame(opt_frame)
        area_row.pack(fill='x')

        ttk.Label(area_row, text='Min lake area (km²) >').pack(side='left')
        self.min_area_var = tk.StringVar(value=str(self.cfg.get('min_lake_km2', DEFAULT_MIN_LAKE_KM2)))
        ttk.Entry(area_row, textvariable=self.min_area_var, width=6).pack(side='left', padx=(4, 16))

        ttk.Label(area_row, text=f'North of {NORTH_LAT_CUTOFF:g}°N (km²) >').pack(side='left')
        self.min_area_north_var = tk.StringVar(value=str(self.cfg.get('min_lake_north_km2', DEFAULT_MIN_LAKE_NORTH_KM2)))
        ttk.Entry(area_row, textvariable=self.min_area_north_var, width=6).pack(side='left', padx=(4, 12))

        ttk.Label(
            area_row,
            text='(all GDW reservoirs kept regardless of area)',
            foreground='#64748b',
        ).pack(side='left')

        p_row = ttk.Frame(opt_frame)
        p_row.pack(fill='x', pady=(6, 0))

        ttk.Label(p_row, text='Precision:').pack(side='left')
        self.prec_var = tk.StringVar(value=str(self.cfg.get('coord_precision', COORD_PRECISION)))
        ttk.Spinbox(p_row, from_=3, to=6, textvariable=self.prec_var, width=4).pack(side='left', padx=(4, 12))

        ttk.Label(p_row, text='Max zoom (-z):').pack(side='left')
        self.maxz_var = tk.StringVar(value=str(self.cfg.get('max_zoom', DEFAULT_MAX_ZOOM)))
        ttk.Spinbox(p_row, from_=7, to=11, textvariable=self.maxz_var, width=4).pack(side='left', padx=(4, 12))

        ttk.Label(p_row, text='Simplify (-S, 0=off):').pack(side='left')
        self.simp_var = tk.StringVar(value=str(self.cfg.get('simplify', DEFAULT_SIMPLIFY)))
        ttk.Entry(p_row, textvariable=self.simp_var, width=5).pack(side='left', padx=(4, 0))

        chk_row = ttk.Frame(opt_frame)
        chk_row.pack(fill='x', pady=(6, 0))
        self.dedup_var = tk.BooleanVar(value=bool(self.cfg.get('dedup_lakes', True)))
        ttk.Checkbutton(
            chk_row,
            text='Deduplicate HydroLAKES overlapping GDW reservoirs (keeps GDW polygon)',
            variable=self.dedup_var,
        ).pack(side='left')

        self.keep_t2_var = tk.BooleanVar(value=bool(self.cfg.get('keep_unmatched_res_type2', True)))
        ttk.Checkbutton(
            chk_row,
            text='Keep unmatched Lake_type=2',
            variable=self.keep_t2_var,
        ).pack(side='left', padx=(14, 0))

        self.build_pm_var = tk.BooleanVar(value=bool(self.cfg.get('build_pmtiles', True)))
        ttk.Checkbutton(
            chk_row,
            text='Build PMTiles',
            variable=self.build_pm_var,
        ).pack(side='right')

        ttk.Label(
            opt_frame,
            text=(
                'minzoom: z2 (>=250 km² or >=5,000 MCM) • z4 (>=50 km² or >=500 MCM) • '
                'z6 (>=10 km², >=100 MCM, or T1-T3 dam) • z7 (>=2 km²) • z8 (all remaining)'
            ),
            foreground='#475569',
        ).pack(anchor='w', pady=(6, 2))

        tp_path = shutil.which('tippecanoe')
        ttk.Label(
            opt_frame,
            text=(
                f'tippecanoe: {tp_path}   |   Flags: -Z2 -z<max> -P -b 2 -pt -r1 --no-tile-size-limit'
                if tp_path else 'tippecanoe: NOT FOUND on PATH'
            ),
            foreground='#15803d' if tp_path else '#b91c1c',
        ).pack(anchor='w')

        # --- 4. Action Buttons (packed side='bottom' BEFORE expanding log frame so always visible) ---
        btn_row = ttk.Frame(main)
        btn_row.pack(side='bottom', fill='x', pady=(8, 0))

        self.run_btn = ttk.Button(btn_row, text='Run Pipeline', width=16, command=self.start_pipeline)
        self.run_btn.pack(side='left')

        self.cancel_btn = ttk.Button(btn_row, text='Cancel', command=self.request_cancel, state='disabled')
        self.cancel_btn.pack(side='left', padx=(8, 0))

        self.close_btn = ttk.Button(btn_row, text='Close', command=self.destroy)
        self.close_btn.pack(side='right')

        # --- 3. Progress & Log ---
        log_frame = ttk.LabelFrame(main, text='3. Progress & Log', padding=6)
        log_frame.pack(fill='both', expand=True)

        self.status_lbl = ttk.Label(log_frame, text='Ready.', font=('TkDefaultFont', 9, 'bold'))
        self.status_lbl.pack(anchor='w', pady=(0, 4))

        self.progress = ttk.Progressbar(log_frame, mode='determinate', maximum=100)
        self.progress.pack(fill='x', pady=(0, 6))

        self.log_box = scrolledtext.ScrolledText(log_frame, height=10, state='disabled', wrap='word')
        self.log_box.pack(fill='both', expand=True)

    def _pick_gdw(self):
        p = filedialog.askopenfilename(
            parent=self,
            title='Select GDW_reservoirs GeoPackage or SQLite file',
            filetypes=[('Spatial DB', '*.gpkg *.sqlite *.db'), ('All files', '*.*')],
        )
        if p:
            self.gdw_var.set(p)

    def _pick_lakes(self):
        p = filedialog.askopenfilename(
            parent=self,
            title='Select HydroLAKES GeoPackage or SQLite file',
            filetypes=[('Spatial DB', '*.gpkg *.sqlite *.db'), ('All files', '*.*')],
        )
        if p:
            self.lakes_var.set(p)

    def _pick_dams(self):
        p = filedialog.askopenfilename(
            parent=self,
            title='Select dams_data.js (for T1-T3 GDW_ID slimming & z6 match)',
            filetypes=[('JavaScript Data', '*.js'), ('All files', '*.*')],
        )
        if p:
            self.dams_var.set(p)

    def _pick_out_dir(self):
        p = filedialog.askdirectory(parent=self, title='Select Output Folder')
        if p:
            self.out_var.set(p)

    def _collect_cfg(self):
        try:
            min_area = max(0.0, float(self.min_area_var.get().strip()))
        except ValueError:
            min_area = DEFAULT_MIN_LAKE_KM2
        try:
            min_area_north = max(0.0, float(self.min_area_north_var.get().strip()))
        except ValueError:
            min_area_north = DEFAULT_MIN_LAKE_NORTH_KM2
        try:
            prec = max(3, min(6, int(self.prec_var.get().strip())))
        except ValueError:
            prec = COORD_PRECISION
        try:
            max_z = max(7, min(11, int(self.maxz_var.get().strip())))
        except ValueError:
            max_z = DEFAULT_MAX_ZOOM
        try:
            simp = max(0.0, float(self.simp_var.get().strip()))
        except ValueError:
            simp = 0.0

        cfg = {
            'gdw_res_path': self.gdw_var.get().strip(),
            'hydrolakes_path': self.lakes_var.get().strip(),
            'dams_js_path': self.dams_var.get().strip(),
            'output_dir': self.out_var.get().strip() or DEFAULT_OUTPUT_DIR,
            'min_lake_km2': min_area,
            'min_lake_north_km2': min_area_north,
            'coord_precision': prec,
            'max_zoom': max_z,
            'simplify': simp,
            'build_pmtiles': bool(self.build_pm_var.get()),
            'dedup_lakes': bool(self.dedup_var.get()),
            'keep_unmatched_res_type2': bool(self.keep_t2_var.get()),
        }
        self.cfg = cfg
        save_config(cfg)
        return cfg

    def log(self, msg):
        def _append():
            self.log_box.configure(state='normal')
            self.log_box.insert('end', msg + '\n')
            self.log_box.see('end')
            self.log_box.configure(state='disabled')
        self.after(0, _append)

    def clear_log(self):
        self.log_box.configure(state='normal')
        self.log_box.delete('1.0', 'end')
        self.log_box.configure(state='disabled')

    def set_status(self, txt):
        self.after(0, lambda: self.status_lbl.configure(text=txt))

    def set_progress(self, val, maximum=100):
        def _upd():
            self.progress.configure(maximum=max(1, maximum), value=min(val, maximum))
        self.after(0, _upd)

    def _set_running(self, running):
        self.is_running = running
        self.run_btn.configure(state='disabled' if running else 'normal')
        self.close_btn.configure(state='disabled' if running else 'normal')
        self.cancel_btn.configure(state='normal' if running else 'disabled')

    def request_cancel(self):
        if self.is_running:
            self.cancel_requested = True
            self.set_status('Canceling...')
            proc = self.current_proc
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                except OSError:
                    pass

    def _confirm_overwrite(self, title, label, path):
        return messagebox.askyesnocancel(
            title,
            f'The following {label} already exists:\n\n  • {path}\n\n'
            'Yes = Overwrite and regenerate\n'
            'No = Skip this step and keep existing file\n'
            'Cancel = Abort',
            parent=self,
        )

    def start_pipeline(self):
        if self.is_running:
            return
        cfg = self._collect_cfg()
        if not cfg['gdw_res_path'] or not os.path.isfile(cfg['gdw_res_path']):
            messagebox.showwarning('Missing GDW File', 'Select a valid GDW_reservoirs .gpkg file.', parent=self)
            return
        if cfg['hydrolakes_path'] and not os.path.isfile(cfg['hydrolakes_path']):
            messagebox.showwarning('Invalid HydroLAKES File', 'The selected HydroLAKES .gpkg file does not exist.', parent=self)
            return

        out_dir = cfg['output_dir']
        gj_path = os.path.join(out_dir, GEOJSONL_NAME)
        pm_dir = os.path.join(out_dir, PMTILES_SUBDIR)
        pm_path = os.path.join(pm_dir, PMTILES_NAME)

        if cfg['build_pmtiles'] and not shutil.which('tippecanoe'):
            messagebox.showerror('tippecanoe Not Found', "Install 'tippecanoe' on PATH or uncheck Build PMTiles.", parent=self)
            return

        do_export = True
        if os.path.exists(gj_path):
            ans = self._confirm_overwrite('GeoJSONL Exists', 'GeoJSONL file', gj_path)
            if ans is None:
                return
            do_export = ans

        do_pmtiles = cfg['build_pmtiles']
        if cfg['build_pmtiles'] and os.path.exists(pm_path):
            ans = self._confirm_overwrite('PMTiles Exists', 'PMTiles file', pm_path)
            if ans is None:
                return
            do_pmtiles = ans

        if not do_export and not do_pmtiles:
            messagebox.showinfo('Nothing to Do', 'Both export and PMTiles steps were skipped.', parent=self)
            return

        self.clear_log()
        self.cancel_requested = False
        self._set_running(True)
        threading.Thread(
            target=self._run_worker,
            args=(cfg, gj_path, pm_dir, pm_path, do_export, do_pmtiles),
            daemon=True,
        ).start()

    def _run_worker(self, cfg, gj_path, pm_dir, pm_path, do_export, do_pmtiles):
        t_all = time.time()
        try:
            export_info = None
            if do_export:
                export_info = export_merged_water_bodies(
                    gdw_res_path=cfg['gdw_res_path'],
                    hydrolakes_path=cfg['hydrolakes_path'],
                    dams_js_path=cfg['dams_js_path'],
                    out_geojsonl_path=gj_path,
                    min_lake_km2=cfg['min_lake_km2'],
                    min_lake_north_km2=cfg['min_lake_north_km2'],
                    north_lat_deg=NORTH_LAT_CUTOFF,
                    precision=cfg['coord_precision'],
                    max_zoom=cfg['max_zoom'],
                    dedup_lakes=cfg['dedup_lakes'],
                    keep_unmatched_res_type2=cfg['keep_unmatched_res_type2'],
                    log_fn=self.log,
                    progress_cb=lambda msg, cur, tot: (self.set_status(msg), self.set_progress(cur, tot)),
                    cancel_check=lambda: self.cancel_requested,
                )
                if export_info is None or self.cancel_requested:
                    self.log('Export canceled.')
                    self.after(0, self._on_canceled)
                    return
            else:
                if not os.path.isfile(gj_path):
                    raise FileNotFoundError(f'Cannot skip export: {gj_path} does not exist.')
                self.log(f'Skipping GeoJSONL export (keeping {gj_path}).')

            pm_mb = None
            if do_pmtiles and not self.cancel_requested:
                os.makedirs(pm_dir, exist_ok=True)
                cmd = [
                    'tippecanoe', '-f', '-o', pm_path,
                    '-Z2', f'-z{cfg["max_zoom"]}',
                    '-P',
                    '-b', '2',
                    '-pt',
                    '-r1',
                    '--no-tile-size-limit',
                ]
                if cfg['simplify'] > 0:
                    cmd.extend(['-S', f'{cfg["simplify"]:g}'])
                cmd.append(gj_path)

                self.set_status(f'Running tippecanoe -> {PMTILES_NAME}...')
                self.after(0, lambda: self.progress.configure(mode='indeterminate'))
                self.after(0, lambda: self.progress.start(12))
                self.log('\nRunning: ' + ' '.join(cmd))

                proc = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    bufsize=1,
                )
                self.current_proc = proc
                for line in proc.stdout:
                    ln = line.rstrip()
                    if ln:
                        self.log('  ' + ln)
                    if self.cancel_requested:
                        proc.terminate()
                        break

                ret = proc.wait()
                self.current_proc = None
                self.after(0, lambda: self.progress.stop())
                self.after(0, lambda: self.progress.configure(mode='determinate', value=100))

                if self.cancel_requested:
                    self.log('PMTiles build canceled.')
                    self.after(0, self._on_canceled)
                    return
                if ret != 0:
                    raise RuntimeError(f'tippecanoe exited with code {ret}')

                pm_mb = os.path.getsize(pm_path) / (1024 * 1024)
                self.log(f'\nBuilt {pm_path}: {pm_mb:.2f} MB')
                if pm_mb > GITHUB_LIMIT_MB:
                    self.log(
                        f"WARNING: {pm_mb:.2f} MB exceeds GitHub's {GITHUB_LIMIT_MB:.0f} MB per-file limit!\n"
                        f'  Try raising Min lake area (or >{NORTH_LAT_CUTOFF:g}°N threshold), Max zoom = 8, or Simplify (-S) = 1.5 - 2.0.'
                    )
                else:
                    self.log(f'OK: Under GitHub {GITHUB_LIMIT_MB:.0f} MB limit ({GITHUB_LIMIT_MB - pm_mb:.1f} MB headroom).')

            elapsed = time.time() - t_all
            self.after(0, lambda: self._on_done(export_info, pm_path, pm_mb, elapsed))
        except Exception as exc:
            err = str(exc)
            self.log(f'\nERROR: {err}')
            self.after(0, lambda: self._on_error(err))
        finally:
            self.current_proc = None

    def _on_canceled(self):
        self.progress.stop()
        self.progress.configure(mode='determinate', value=0)
        self.status_lbl.configure(text='Canceled.')
        self._set_running(False)

    def _on_error(self, err):
        self.progress.stop()
        self.progress.configure(mode='determinate', value=0)
        self.status_lbl.configure(text='Failed — see log below.')
        self._set_running(False)
        messagebox.showerror('Export Error', err, parent=self)

    def _on_done(self, export_info, pm_path, pm_mb, elapsed):
        self.progress.stop()
        self.progress.configure(mode='determinate', value=100)
        self.status_lbl.configure(text=f'Done in {elapsed:.1f}s.')
        self._set_running(False)

        lines = [f'Completed in {elapsed:.1f}s.']
        if export_info:
            lines.append(
                f'\nGeoJSONL: {export_info["total_written"]:,} polygons ({export_info["geojsonl_mb"]:.1f} MB)\n'
                f'  GDW reservoirs: {export_info["gdw_written"]:,} (labels: {export_info["gdw_labels"]:,})\n'
                f'  HydroLAKES kept: {export_info["lake_written"]:,} (named: {export_info["lake_named"]:,}, labels: {export_info["lake_labels"]:,})\n'
                f'  Label points (water_labels): {export_info["total_labels"]:,}\n'
                f'  Dropped (>{NORTH_LAT_CUTOFF:g}°N area rule): {export_info["lake_area_dropped"]:,}\n'
                f'  Deduplicated: {export_info["dedup_total"]:,}'
            )
        if pm_mb is not None:
            flag = '  [OVER 100 MB LIMIT!]' if pm_mb > GITHUB_LIMIT_MB else '  [OK for GitHub]'
            lines.append(f'\nPMTiles: {pm_mb:.2f} MB{flag}\n{pm_path}')
        messagebox.showinfo('Export Complete', '\n'.join(lines), parent=self)


def main():
    app = WaterBodiesExporterApp()
    app.mainloop()


if __name__ == '__main__':
    main()
