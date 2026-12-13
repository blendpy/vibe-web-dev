import calendar
from datetime import date, timedelta
import json
import netrc
import os
import re
import threading
import webbrowser
import tkinter as tk
from tkinter import messagebox, scrolledtext, ttk

import numpy as np
import xarray as xr

try:
    import earthaccess
except ImportError:
    earthaccess = None

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
NC_CACHE_DIR = os.path.join(BASE_DIR, "oscar_nc_cache")
OUT_JS_FILE = os.path.join(BASE_DIR, "openoceancurrents_data.js")
NETRC_PATH = os.path.expanduser("~/.netrc")
NASA_HOST = "urs.earthdata.nasa.gov"
NASA_EARTHDATA_URL = "https://urs.earthdata.nasa.gov"

SHORT_NAMES = [
    "OSCAR_L4_OC_FINAL_V2.0",
    "OSCAR_L4_OC_INTERIM_V2.0",
    "OSCAR_L4_OC_NRT_V2.0",
]

MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

# Presets: (label, month, start_day, num_days)
SEASON_PRESETS = {
    "spring": ("Spring Equinox", 3, 18, 7),
    "summer": ("Summer Solstice", 6, 18, 7),
    "autumn": ("Autumn Equinox", 9, 19, 7),
    "winter": ("Winter Solstice", 12, 18, 7),
}

# Streamline & output tuning (fast grid sampling + longest-first trunk deduplication)
MIN_SPEED_MS = 0.04       # Lower threshold so weaker coastal/gyre currents appear
SEED_STEP_DEG = 1.5       # Seed grid spacing across global oceans
MAX_STREAK_POINTS = 64    # Cap points per streamline
STEP_DEG = 0.25           # Euler integration step size (degrees)
MAX_STEPS = 140           # Max integration steps per streamline
MAX_CURRENTS = 1000       # Distinct polylines kept after deduplication
OVERLAP_DEG = 1.6         # Max degree distance for a point to count as overlapping a kept line
OVERLAP_RATIO = 0.65      # Drop candidate if >= 65% of its points lie near an already-kept longer line


# ---------------------------------------------------------------------------
# Cache & ~/.netrc helpers
# ---------------------------------------------------------------------------

def list_cached_oscar_files():
    """Return sorted list of cached OSCAR files inside oscar_nc_cache."""
    if not os.path.isdir(NC_CACHE_DIR):
        return []

    found = []
    for entry in os.listdir(NC_CACHE_DIR):
        if entry.startswith("."):
            continue
        full_path = os.path.join(NC_CACHE_DIR, entry)
        if not os.path.isfile(full_path):
            continue
        lower = entry.lower()
        if lower.endswith((".nc", ".nc4")) or lower.startswith("oscar_"):
            found.append(full_path)

    found.sort(key=lambda p: os.path.basename(p), reverse=True)
    return found


def parse_date_from_filename(filepath):
    """Extract YYYY-MM-DD from filenames like oscar_currents_final_20250618.nc."""
    name = os.path.basename(filepath)
    m = re.search(r"(19\d{2}|20\d{2})(\d{2})(\d{2})", name)
    if not m:
        return None
    return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"


def has_nasa_netrc():
    """Return True if ~/.netrc exists and contains NASA Earthdata credentials."""
    if not os.path.isfile(NETRC_PATH):
        return False
    try:
        nrc = netrc.netrc(NETRC_PATH)
        auth = nrc.authenticators(NASA_HOST)
        if auth and auth[0] and auth[2]:
            return True
    except Exception:
        pass

    # Fallback text check in case ~/.netrc has non-standard formatting
    try:
        with open(NETRC_PATH, "r", encoding="utf-8", errors="ignore") as f:
            content = f.read()
        return NASA_HOST in content and "login" in content and "password" in content
    except OSError:
        return False


def save_nasa_netrc(username, password):
    """Write or append NASA Earthdata credentials to ~/.netrc with 0600 permissions."""
    existing = ""
    if os.path.isfile(NETRC_PATH):
        try:
            with open(NETRC_PATH, "r", encoding="utf-8") as f:
                existing = f.read()
        except OSError:
            existing = ""

    # Remove any prior block for urs.earthdata.nasa.gov to avoid duplicates
    cleaned = re.sub(
        r"(?ms)^\s*machine\s+" + re.escape(NASA_HOST) + r".*?(?=^\s*machine\s+|\Z)",
        "",
        existing,
    ).rstrip()

    entry = f"machine {NASA_HOST}\n    login {username}\n    password {password}\n"
    new_content = (cleaned + "\n\n" + entry) if cleaned else entry

    with open(NETRC_PATH, "w", encoding="utf-8") as f:
        f.write(new_content)

    try:
        os.chmod(NETRC_PATH, 0o600)
    except OSError:
        pass


# ---------------------------------------------------------------------------
# NASA OSCAR Download & Streamline Processing (preserved core logic)
# ---------------------------------------------------------------------------

def download_oscar_netcdf(temporal_range, log_fn=print):
    if earthaccess is None:
        raise RuntimeError(
            "The 'earthaccess' package is not installed. "
            "Install it with: pip install earthaccess"
        )

    os.makedirs(NC_CACHE_DIR, exist_ok=True)
    log_fn(f"Authenticating with NASA Earthdata using {NETRC_PATH}...")
    auth = earthaccess.login(strategy="netrc")
    if not auth or not getattr(auth, "authenticated", False):
        raise RuntimeError(
            "NASA Earthdata login failed. Verify your username/password in ~/.netrc."
        )

    for short_name in SHORT_NAMES:
        log_fn(
            f"Searching NASA CMR for {short_name} "
            f"({temporal_range[0]} to {temporal_range[1]})..."
        )
        results = earthaccess.search_data(
            short_name=short_name,
            temporal=temporal_range,
            count=1,
        )
        if results:
            log_fn(f"Granule found in {short_name}. Downloading to {NC_CACHE_DIR}...")
            files = earthaccess.download(results, NC_CACHE_DIR)
            for f in files:
                if f and (str(f).endswith((".nc", ".nc4")) or os.path.isfile(str(f))):
                    return str(f)

    raise RuntimeError(
        f"No OSCAR NetCDF granule found for {temporal_range[0]} to {temporal_range[1]}."
    )


def classify_basin(lon, lat):
    lon = ((lon + 540.0) % 360.0) - 180.0
    if lat <= -48.0:
        return "southern"
    if -70.0 <= lon <= 20.0:
        return "atlantic"
    if 20.0 < lon <= 120.0 and lat <= 25.0:
        return "indian"
    return "pacific"


def extract_velocity_grids(ds):
    u_da = ds["u"]
    v_da = ds["v"]

    lat_dim = "latitude" if "latitude" in u_da.dims else "lat"
    lon_dim = "longitude" if "longitude" in u_da.dims else "lon"

    for dim in list(u_da.dims):
        if dim not in (lat_dim, lon_dim):
            u_da = u_da.isel({dim: 0})
    for dim in list(v_da.dims):
        if dim not in (lat_dim, lon_dim):
            v_da = v_da.isel({dim: 0})

    u_da = u_da.transpose(lat_dim, lon_dim)
    v_da = v_da.transpose(lat_dim, lon_dim)

    lat_coord = ds[lat_dim] if lat_dim in ds else ds["lat"]
    lon_coord = ds[lon_dim] if lon_dim in ds else ds["lon"]

    lat = np.asarray(lat_coord.values, dtype=float)
    lon = np.asarray(lon_coord.values, dtype=float)
    u_arr = np.asarray(u_da.values, dtype=float)
    v_arr = np.asarray(v_da.values, dtype=float)

    if len(lat) > 1 and lat[0] > lat[-1]:
        lat = lat[::-1]
        u_arr = u_arr[::-1, :]
        v_arr = v_arr[::-1, :]

    invalid = ~np.isfinite(u_arr) | ~np.isfinite(v_arr) | (np.abs(u_arr) > 50) | (np.abs(v_arr) > 50)
    u_valid = np.where(invalid, 0.0, u_arr)
    v_valid = np.where(invalid, 0.0, v_arr)
    ocean_mask = (~invalid).astype(float)

    lon_norm = ((lon + 180.0) % 360.0) - 180.0
    order = np.argsort(lon_norm)
    lon_sorted = lon_norm[order]
    u_sorted = u_valid[:, order]
    v_sorted = v_valid[:, order]
    mask_sorted = ocean_mask[:, order]

    keep_lon = np.concatenate(([True], np.diff(lon_sorted) > 1e-9))
    lon_sorted = lon_sorted[keep_lon]
    u_sorted = u_sorted[:, keep_lon]
    v_sorted = v_sorted[:, keep_lon]
    mask_sorted = mask_sorted[:, keep_lon]

    return lat, lon_sorted, u_sorted, v_sorted, mask_sorted


def _lon_diff(lon_a, lon_b):
    return ((lon_a - lon_b + 540.0) % 360.0) - 180.0


def _sample_uv_mask(lat_val, lon_val, lat_arr, lon_arr, u_grid, v_grid, mask_grid):
    n_lat = len(lat_arr)
    n_lon = len(lon_arr)
    if lat_val <= lat_arr[0] or lat_val >= lat_arr[-1]:
        return 0.0, 0.0, 0.0

    i0 = int(np.searchsorted(lat_arr, lat_val, side="right")) - 1
    if i0 < 0:
        i0 = 0
    elif i0 >= n_lat - 1:
        i0 = n_lat - 2
    i1 = i0 + 1
    ty = (lat_val - lat_arr[i0]) / max(1e-12, (lat_arr[i1] - lat_arr[i0]))
    if ty < 0.0:
        ty = 0.0
    elif ty > 1.0:
        ty = 1.0

    j0 = int(np.searchsorted(lon_arr, lon_val, side="right")) - 1
    if j0 < 0:
        j0 = n_lon - 1
        j1 = 0
        lon_span = (lon_arr[0] + 360.0) - lon_arr[-1]
        tx = ((lon_val + 360.0 if lon_val < lon_arr[-1] else lon_val) - lon_arr[-1]) / max(1e-12, lon_span)
    elif j0 >= n_lon - 1:
        j0 = n_lon - 1
        j1 = 0
        lon_span = (lon_arr[0] + 360.0) - lon_arr[-1]
        tx = (lon_val - lon_arr[j0]) / max(1e-12, lon_span)
    else:
        j1 = j0 + 1
        tx = (lon_val - lon_arr[j0]) / max(1e-12, (lon_arr[j1] - lon_arr[j0]))

    if tx < 0.0:
        tx = 0.0
    elif tx > 1.0:
        tx = 1.0

    w00 = (1.0 - ty) * (1.0 - tx)
    w01 = (1.0 - ty) * tx
    w10 = ty * (1.0 - tx)
    w11 = ty * tx

    u_val = w00 * u_grid[i0, j0] + w01 * u_grid[i0, j1] + w10 * u_grid[i1, j0] + w11 * u_grid[i1, j1]
    v_val = w00 * v_grid[i0, j0] + w01 * v_grid[i0, j1] + w10 * v_grid[i1, j0] + w11 * v_grid[i1, j1]
    m_val = w00 * mask_grid[i0, j0] + w01 * mask_grid[i0, j1] + w10 * mask_grid[i1, j0] + w11 * mask_grid[i1, j1]
    return float(u_val), float(v_val), float(m_val)


def _is_redundant_trunk(cand_arr, cand_bbox, kept_entries, max_deg=OVERLAP_DEG, min_ratio=OVERLAP_RATIO):
    c_min_lon, c_max_lon, c_min_lat, c_max_lat, c_spans_antimeridian = cand_bbox
    c_lons = cand_arr[:, 0]
    c_lats = cand_arr[:, 1]
    n_cand = len(cand_arr)
    stride = 2 if n_cand >= 10 else 1
    sub_lons = c_lons[::stride]
    sub_lats = c_lats[::stride]
    n_rem = n_cand - len(sub_lons)

    for kept_arr, kept_bbox in kept_entries:
        if n_cand > len(kept_arr):
            continue

        k_min_lon, k_max_lon, k_min_lat, k_max_lat, k_spans_antimeridian = kept_bbox
        if not c_spans_antimeridian and not k_spans_antimeridian:
            if (
                c_max_lon < k_min_lon - max_deg
                or c_min_lon > k_max_lon + max_deg
                or c_max_lat < k_min_lat - max_deg
                or c_min_lat > k_max_lat + max_deg
            ):
                continue

        k_lons = kept_arr[:, 0]
        k_lats = kept_arr[:, 1]

        # Coarse check first to reject non-overlapping lines quickly
        dlon_sub = _lon_diff(sub_lons[:, None], k_lons[None, :])
        dlat_sub = sub_lats[:, None] - k_lats[None, :]
        min_d_sub = np.min(np.hypot(dlon_sub, dlat_sub), axis=1)
        if (int(np.sum(min_d_sub <= max_deg)) + n_rem) / n_cand < min_ratio:
            continue

        dlon = _lon_diff(c_lons[:, None], k_lons[None, :])
        dlat = c_lats[:, None] - k_lats[None, :]
        min_dists = np.min(np.hypot(dlon, dlat), axis=1)
        if float(np.mean(min_dists <= max_deg)) >= min_ratio:
            return True

    return False


def _make_bbox(pts_arr):
    lons = pts_arr[:, 0]
    lats = pts_arr[:, 1]
    min_lon = float(lons.min())
    max_lon = float(lons.max())
    spans = (max_lon - min_lon) >= 180.0
    return (min_lon, max_lon, float(lats.min()), float(lats.max()), spans)


def trace_streamlines(lat_arr, lon_arr, u_grid, v_grid, mask_grid, max_currents=MAX_CURRENTS, log_fn=print):
    lats = np.arange(-75.0, 76.0, SEED_STEP_DEG)
    lons = np.arange(-178.0, 179.0, SEED_STEP_DEG)
    min_step_spd = MIN_SPEED_MS * 0.45

    log_fn("Tracing global ocean streamline candidates...")
    candidates = []
    for lat0 in lats:
        lat0_f = float(lat0)
        for lon0 in lons:
            lon0_f = float(lon0)
            u0, v0, m0 = _sample_uv_mask(lat0_f, lon0_f, lat_arr, lon_arr, u_grid, v_grid, mask_grid)
            if m0 < 0.99:
                continue
            spd0 = float(np.hypot(u0, v0))
            if spd0 < MIN_SPEED_MS:
                continue

            pts = [[round(lon0_f, 1), round(lat0_f, 1)]]
            speeds = [spd0]
            cur_lon, cur_lat = lon0_f, lat0_f

            prev_dlon = 0.0
            prev_dlat = 0.0
            missed = 0

            for _ in range(MAX_STEPS):
                u, v, m = _sample_uv_mask(cur_lat, cur_lon, lat_arr, lon_arr, u_grid, v_grid, mask_grid)
                spd = float(np.hypot(u, v))

                if m < 0.99 or spd < min_step_spd:
                    missed += 1
                    if missed > 2 or (prev_dlon == 0.0 and prev_dlat == 0.0):
                        break
                    cur_lon = ((cur_lon + prev_dlon + 540.0) % 360.0) - 180.0
                    cur_lat = max(-80.0, min(80.0, cur_lat + prev_dlat))
                    continue

                missed = 0
                cos_lat = max(0.25, float(np.cos(np.radians(cur_lat))))
                prev_dlon = (u / spd) * STEP_DEG / cos_lat
                prev_dlat = (v / spd) * STEP_DEG

                nxt_lon = ((cur_lon + prev_dlon + 540.0) % 360.0) - 180.0
                nxt_lat = max(-80.0, min(80.0, cur_lat + prev_dlat))

                _, _, nxt_m = _sample_uv_mask(nxt_lat, nxt_lon, lat_arr, lon_arr, u_grid, v_grid, mask_grid)
                if nxt_m < 0.99:
                    missed += 1
                    if missed > 2:
                        break
                    continue

                cur_lon, cur_lat = nxt_lon, nxt_lat
                pts.append([round(cur_lon, 1), round(cur_lat, 1)])
                speeds.append(spd)

            if len(pts) >= 5:
                if len(pts) > MAX_STREAK_POINTS:
                    idx = np.linspace(0, len(pts) - 1, MAX_STREAK_POINTS).astype(int)
                    pts = [pts[i] for i in idx]
                    speeds = [speeds[i] for i in idx]

                mean_spd = float(np.mean(speeds))
                candidates.append((mean_spd, pts))

    log_fn(f"Deduplicating {len(candidates):,} candidates into up to {max_currents:,} trunks...")

    # Longest streamlines first (tie-broken by mean speed) so full trunks win over sub-branches
    candidates.sort(
        key=lambda item: (len(item[1]), item[0]),
        reverse=True,
    )

    selected = []
    kept_entries = []
    for mean_spd, pts in candidates:
        cand_arr = np.asarray(pts, dtype=float)
        cand_bbox = _make_bbox(cand_arr)
        if _is_redundant_trunk(cand_arr, cand_bbox, kept_entries):
            continue
        selected.append((mean_spd, pts))
        kept_entries.append((cand_arr, cand_bbox))
        if len(selected) >= max_currents:
            break

    currents = []
    for i, (mean_spd, pts) in enumerate(selected):
        start = pts[0]
        lon_start, lat_start = start[0], start[1]
        abs_lat = abs(lat_start)

        if abs_lat < 24.0 or (abs_lat < 35.0 and mean_spd >= 0.85):
            ctype = "warm"
        elif abs_lat < 48.0:
            ctype = "mod"
        else:
            ctype = "cold"

        strength = 4 if mean_spd >= 0.85 else (3 if mean_spd >= 0.35 else 2)

        currents.append({
            "n": i + 1,
            "type": ctype,
            "basin": classify_basin(lon_start, lat_start),
            "strength": strength,
            "speedMs": round(mean_spd, 2),
            "coords": pts,
        })

    return currents


def build_js_from_netcdf(nc_path, season_label, max_currents=MAX_CURRENTS, log_fn=print):
    log_fn(f"Reading NetCDF: {nc_path}")
    with xr.open_dataset(nc_path) as ds:
        lat_arr, lon_arr, u_grid, v_grid, mask_grid = extract_velocity_grids(ds)
        currents = trace_streamlines(
            lat_arr,
            lon_arr,
            u_grid,
            v_grid,
            mask_grid,
            max_currents=max_currents,
            log_fn=log_fn,
        )

    parsed_date = parse_date_from_filename(nc_path)  # <-- ADD THIS LINE

    payload = {
        "source": f"NASA OSCAR ({os.path.basename(nc_path)})",
        "date": parsed_date or "",                   # <-- ADD THIS LINE
        "seasons": {
            "summer": season_label
        },
        "currents": currents,
    }

    with open(OUT_JS_FILE, "w", encoding="utf-8") as f:
        f.write("window.OCEAN_CURRENTS_DATA = ")
        json.dump(payload, f, separators=(",", ":"), ensure_ascii=False)
        f.write(";\n")

    size_kb = os.path.getsize(OUT_JS_FILE) / 1024.0
    log_fn(f"Wrote {OUT_JS_FILE} ({size_kb:,.1f} KB, {len(currents)} streamlines)")
    return {
        "nc_path": nc_path,
        "out_path": OUT_JS_FILE,
        "size_kb": size_kb,
        "count": len(currents),
        "season_label": season_label,
    }



# ---------------------------------------------------------------------------
# Modal Dialogs (NASA Earthdata Login & Post-Processing Completion)
# ---------------------------------------------------------------------------

class EarthdataLoginDialog(tk.Toplevel):
    def __init__(self, parent):
        super().__init__(parent)
        self.title("NASA Earthdata Login Required")
        self.resizable(False, False)
        self.transient(parent)
        self.grab_set()
        self.result = None

        frame = ttk.Frame(self, padding=16)
        frame.pack(fill="both", expand=True)

        info = (
            "No NASA Earthdata credentials were found in ~/.netrc.\n"
            "Enter your free NASA Earthdata Login username and password.\n"
            "They will be written to ~/.netrc (chmod 600) for earthaccess."
        )
        ttk.Label(frame, text=info, justify="left", wraplength=380).grid(
            row=0, column=0, columnspan=2, sticky="w", pady=(0, 8)
        )

        link = tk.Label(
            frame,
            text=f"Register / Manage Account: {NASA_EARTHDATA_URL}",
            fg="#0284c7",
            cursor="hand2",
            font=("TkDefaultFont", 9, "underline"),
        )
        link.grid(row=1, column=0, columnspan=2, sticky="w", pady=(0, 10))
        link.bind("<Button-1>", lambda _e: webbrowser.open(NASA_EARTHDATA_URL))

        ttk.Label(frame, text="Username:").grid(row=2, column=0, sticky="e", padx=(0, 8), pady=4)
        self.user_var = tk.StringVar()
        user_entry = ttk.Entry(frame, textvariable=self.user_var, width=30)
        user_entry.grid(row=2, column=1, sticky="ew", pady=4)

        ttk.Label(frame, text="Password:").grid(row=3, column=0, sticky="e", padx=(0, 8), pady=4)
        self.pass_var = tk.StringVar()
        pass_entry = ttk.Entry(frame, textvariable=self.pass_var, show="*", width=30)
        pass_entry.grid(row=3, column=1, sticky="ew", pady=4)

        btn_row = ttk.Frame(frame)
        btn_row.grid(row=4, column=0, columnspan=2, sticky="e", pady=(12, 0))
        ttk.Button(btn_row, text="Cancel", command=self._cancel).pack(side="right", padx=(6, 0))
        ok_btn = ttk.Button(btn_row, text="Save & Continue", command=self._ok)
        ok_btn.pack(side="right")

        self.bind("<Return>", lambda _e: self._ok())
        self.bind("<Escape>", lambda _e: self._cancel())
        user_entry.focus_set()

        self.update_idletasks()
        self._center_over(parent)

    def _center_over(self, parent):
        px = parent.winfo_rootx() + (parent.winfo_width() - self.winfo_width()) // 2
        py = parent.winfo_rooty() + (parent.winfo_height() - self.winfo_height()) // 2
        self.geometry(f"+{max(0, px)}+{max(0, py)}")

    def _ok(self):
        u = self.user_var.get().strip()
        p = self.pass_var.get()
        if not u or not p:
            messagebox.showwarning("Missing Credentials", "Please enter both username and password.", parent=self)
            return
        self.result = (u, p)
        self.destroy()

    def _cancel(self):
        self.result = None
        self.destroy()


class CompletionDialog(tk.Toplevel):
    """Summary dialog with an opt-in (default unchecked) checkbox to delete ~/.netrc."""
    def __init__(self, parent, summary, netrc_exists):
        super().__init__(parent)
        self.title("Processing Complete")
        self.resizable(False, False)
        self.transient(parent)
        self.grab_set()
        self.delete_netrc = False

        frame = ttk.Frame(self, padding=16)
        frame.pack(fill="both", expand=True)

        ttk.Label(
            frame,
            text="Ocean currents dataset built successfully.",
            font=("TkDefaultFont", 10, "bold"),
        ).pack(anchor="w", pady=(0, 8))

        details = (
            f"Source NetCDF: {os.path.basename(summary['nc_path'])}\n"
            f"Period Label:   {summary['season_label']}\n"
            f"Streamlines:    {summary['count']:,}\n"
            f"Output File:    {os.path.basename(summary['out_path'])} ({summary['size_kb']:,.1f} KB)"
        )
        ttk.Label(frame, text=details, justify="left").pack(anchor="w", pady=(0, 12))

        self.del_var = tk.BooleanVar(value=False)  # Default: DO NOT delete ~/.netrc
        if netrc_exists:
            ttk.Separator(frame, orient="horizontal").pack(fill="x", pady=(0, 10))
            chk = ttk.Checkbutton(
                frame,
                text=f"Delete {NETRC_PATH} after closing (default: keep file)",
                variable=self.del_var,
            )
            chk.pack(anchor="w")
            ttk.Label(
                frame,
                text="Leave unchecked to keep your saved NASA Earthdata credentials for future downloads.",
                foreground="#555555",
                wraplength=400,
                font=("TkDefaultFont", 8),
            ).pack(anchor="w", padx=(20, 0), pady=(2, 10))

        btn_row = ttk.Frame(frame)
        btn_row.pack(fill="x", pady=(4, 0))
        ok_btn = ttk.Button(btn_row, text="OK", command=self._done)
        ok_btn.pack(side="right")
        ok_btn.focus_set()

        self.bind("<Return>", lambda _e: self._done())
        self.bind("<Escape>", lambda _e: self._done())

        self.update_idletasks()
        px = parent.winfo_rootx() + (parent.winfo_width() - self.winfo_width()) // 2
        py = parent.winfo_rooty() + (parent.winfo_height() - self.winfo_height()) // 2
        self.geometry(f"+{max(0, px)}+{max(0, py)}")

    def _done(self):
        self.delete_netrc = bool(self.del_var.get())
        self.destroy()


# ---------------------------------------------------------------------------
# Main GUI Application
# ---------------------------------------------------------------------------

class OscarBuilderApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("NASA OSCAR Ocean Currents Builder")
        self.geometry("740x520")
        self.minsize(660, 560)

        self.cached_files = []
        self.active_preset_name = "Summer Solstice"
        self.is_running = False

        self._build_ui()
        self.refresh_cache_list()
        self.update_netrc_status()
        self.apply_preset("summer")
        self.show_setup_view()

        # Auto-grow height if desktop font scaling requires more vertical space
        self.update_idletasks()
        req_h = self.winfo_reqheight()
        if req_h > 620:
            self.geometry(f"760x{req_h + 12}")
            self.minsize(680, req_h + 12)

    def _build_ui(self):
        self.main = ttk.Frame(self, padding=12)
        self.main.pack(fill="both", expand=True)

        # ===================================================================
        # VIEW 1: SETUP PANELS (visible when idle, hidden during build)
        # ===================================================================
        self.setup_container = ttk.Frame(self.main)

        # --- About NASA Earthdata & OSCAR ---
        info_frame = ttk.LabelFrame(self.setup_container, text="About NASA Earthdata & OSCAR", padding=10)
        info_frame.pack(fill="x", pady=(0, 10))

        desc = (
            "NASA Earthdata (urs.earthdata.nasa.gov) is NASA's free user-authentication portal "
            "for downloading Earth observation datasets from NASA archives (including PO.DAAC). "
            "This tool downloads OSCAR v2.0 (Ocean Surface Current Analyses Real-time) NetCDF "
            "velocity grids and traces simplified global current streamlines into openoceancurrents_data.js. "
            "Cached NetCDF files in oscar_nc_cache/ can be reprocessed offline without logging in."
        )
        ttk.Label(info_frame, text=desc, justify="left", wraplength=690).pack(anchor="w")

        link_row = ttk.Frame(info_frame)
        link_row.pack(fill="x", pady=(6, 0))
        link_lbl = tk.Label(
            link_row,
            text=f"Open NASA Earthdata Portal: {NASA_EARTHDATA_URL}",
            fg="#0284c7",
            cursor="hand2",
            font=("TkDefaultFont", 9, "underline"),
        )
        link_lbl.pack(side="left")
        link_lbl.bind("<Button-1>", lambda _e: webbrowser.open(NASA_EARTHDATA_URL))

        self.netrc_status_lbl = ttk.Label(link_row, text="", font=("TkDefaultFont", 9, "bold"))
        self.netrc_status_lbl.pack(side="right")

        # --- Data Source Selection ---
        src_frame = ttk.LabelFrame(self.setup_container, text="Data Source", padding=10)
        src_frame.pack(fill="x", pady=(0, 10))

        self.mode_var = tk.StringVar(value="cache")

        # Option 1: Cached file
        cache_header = ttk.Frame(src_frame)
        cache_header.pack(fill="x")
        ttk.Radiobutton(
            cache_header,
            text="Use Cached NetCDF File (oscar_nc_cache/)",
            variable=self.mode_var,
            value="cache",
            command=self._on_mode_change,
        ).pack(side="left")
        ttk.Button(cache_header, text="Refresh Cache", command=self.refresh_cache_list).pack(side="right")

        self.cache_panel = ttk.Frame(src_frame, padding=(22, 6, 0, 8))
        self.cache_panel.pack(fill="x")

        self.cache_combo_var = tk.StringVar()
        self.cache_combo = ttk.Combobox(
            self.cache_panel,
            textvariable=self.cache_combo_var,
            state="readonly",
            width=72,
        )
        self.cache_combo.pack(fill="x")

        ttk.Separator(src_frame, orient="horizontal").pack(fill="x", pady=6)

        # Option 2: Download new file by date
        ttk.Radiobutton(
            src_frame,
            text="Download New OSCAR File from NASA Earthdata by Date",
            variable=self.mode_var,
            value="new",
            command=self._on_mode_change,
        ).pack(anchor="w")

        self.date_panel = ttk.Frame(src_frame, padding=(22, 6, 0, 4))
        self.date_panel.pack(fill="x")

        # Year / Month / Start Day / Window Days row
        row1 = ttk.Frame(self.date_panel)
        row1.pack(fill="x", pady=(0, 6))

        current_year = date.today().year
        self.year_var = tk.IntVar(value=2025)
        self.month_var = tk.StringVar(value="June")
        self.start_day_var = tk.IntVar(value=18)
        self.num_days_var = tk.IntVar(value=7)

        ttk.Label(row1, text="Year:").pack(side="left")
        self.year_spin = ttk.Spinbox(
            row1, from_=1993, to=current_year, textvariable=self.year_var, width=6,
            command=self._on_manual_date_change,
        )
        self.year_spin.pack(side="left", padx=(4, 12))
        self.year_spin.bind("<KeyRelease>", lambda _e: self._on_manual_date_change())

        ttk.Label(row1, text="Month:").pack(side="left")
        self.month_combo = ttk.Combobox(
            row1, values=MONTH_NAMES, textvariable=self.month_var, state="readonly", width=12
        )
        self.month_combo.pack(side="left", padx=(4, 12))
        self.month_combo.bind("<<ComboboxSelected>>", self._on_month_selected)

        ttk.Label(row1, text="Start Day:").pack(side="left")
        self.day_spin = ttk.Spinbox(
            row1, from_=1, to=31, textvariable=self.start_day_var, width=4,
            command=self._on_manual_date_change,
        )
        self.day_spin.pack(side="left", padx=(4, 12))
        self.day_spin.bind("<KeyRelease>", lambda _e: self._on_manual_date_change())

        ttk.Label(row1, text="Window (Days):").pack(side="left")
        self.days_spin = ttk.Spinbox(
            row1, from_=1, to=31, textvariable=self.num_days_var, width=4,
            command=self._on_manual_date_change,
        )
        self.days_spin.pack(side="left", padx=(4, 0))
        self.days_spin.bind("<KeyRelease>", lambda _e: self._on_manual_date_change())

        # Solstice & Equinox Preset Buttons
        row2 = ttk.Frame(self.date_panel)
        row2.pack(fill="x", pady=(2, 6))
        ttk.Label(row2, text="Presets:").pack(side="left", padx=(0, 6))

        self.preset_buttons = []
        for key, (label, _m, _d, _n) in SEASON_PRESETS.items():
            btn = ttk.Button(row2, text=label, command=lambda k=key: self.apply_preset(k))
            btn.pack(side="left", padx=(0, 5))
            self.preset_buttons.append(btn)

        full_btn = ttk.Button(row2, text="Full Month", command=self.apply_full_month)
        full_btn.pack(side="left")
        self.preset_buttons.append(full_btn)

        # Live Date Range & Number of Days summary
        self.date_summary_lbl = ttk.Label(
            self.date_panel,
            text="",
            foreground="#0f172a",
            font=("TkDefaultFont", 9, "bold"),
        )
        self.date_summary_lbl.pack(anchor="w", pady=(2, 0))

        # --- Bottom Output Tuning Prompt (MAX_CURRENTS) ---
        tuning_frame = ttk.LabelFrame(self.setup_container, text="Streamline Output Setting", padding=8)
        tuning_frame.pack(fill="x", pady=(0, 10))

        self.max_currents_var = tk.StringVar(value=str(MAX_CURRENTS))
        ttk.Label(tuning_frame, text="MAX_CURRENTS:").pack(side="left")
        self.max_currents_spin = ttk.Spinbox(
            tuning_frame,
            from_=50,
            to=10000,
            increment=50,
            textvariable=self.max_currents_var,
            width=8,
        )
        self.max_currents_spin.pack(side="left", padx=(6, 10))
        ttk.Label(
            tuning_frame,
            text="Distinct polylines kept after deduplication (default: 1000)",
            foreground="#555555",
        ).pack(side="left")

        # --- Action Row ---
        act_row = ttk.Frame(self.setup_container)
        act_row.pack(fill="x")

        self.run_btn = ttk.Button(act_row, text="Build openoceancurrents_data.js", command=self.start_build)
        self.run_btn.pack(side="left")

        # ===================================================================
        # VIEW 2: PROCESSING LOG (visible ONLY during build / build error)
        # ===================================================================
        self.log_container = ttk.Frame(self.main)

        log_top = ttk.Frame(self.log_container)
        log_top.pack(fill="x", pady=(0, 8))

        self.log_status_lbl = ttk.Label(
            log_top,
            text="Building openoceancurrents_data.js...",
            font=("TkDefaultFont", 10, "bold"),
        )
        self.log_status_lbl.pack(side="left")

        self.back_btn = ttk.Button(
            log_top,
            text="Back to Settings",
            command=self.show_setup_view,
            state="disabled",
        )
        self.back_btn.pack(side="right")

        self.progress = ttk.Progressbar(self.log_container, mode="indeterminate")
        self.progress.pack(fill="x", pady=(0, 8))

        log_frame = ttk.LabelFrame(self.log_container, text="Processing Log", padding=6)
        log_frame.pack(fill="both", expand=True)

        self.log_box = scrolledtext.ScrolledText(log_frame, height=18, state="disabled", wrap="word")
        self.log_box.pack(fill="both", expand=True)

    # --- View Switching Helpers ---

    def show_setup_view(self):
        self.log_container.pack_forget()
        self.setup_container.pack(fill="both", expand=True)

    def show_log_view(self):
        self.setup_container.pack_forget()
        self.log_container.pack(fill="both", expand=True)

    # --- UI State Helpers ---

    def clear_log(self):
        self.log_box.configure(state="normal")
        self.log_box.delete("1.0", "end")
        self.log_box.configure(state="disabled")

    def log(self, message):
        def _append():
            self.log_box.configure(state="normal")
            self.log_box.insert("end", message + "\n")
            self.log_box.see("end")
            self.log_box.configure(state="disabled")
        self.after(0, _append)

    def update_netrc_status(self):
        if has_nasa_netrc():
            self.netrc_status_lbl.configure(
                text="~/.netrc: Found (NASA Earthdata ready)",
                foreground="#15803d",
            )
        elif os.path.isfile(NETRC_PATH):
            self.netrc_status_lbl.configure(
                text="~/.netrc: Exists (missing NASA entry — will prompt)",
                foreground="#b45309",
            )
        else:
            self.netrc_status_lbl.configure(
                text="~/.netrc: Not found (will prompt on download)",
                foreground="#64748b",
            )

    def refresh_cache_list(self):
        self.cached_files = list_cached_oscar_files()
        if self.cached_files:
            labels = []
            for p in self.cached_files:
                size_mb = os.path.getsize(p) / (1024.0 * 1024.0)
                parsed_dt = parse_date_from_filename(p)
                dt_txt = f" | {parsed_dt}" if parsed_dt else ""
                labels.append(f"oscar_nc_cache/{os.path.basename(p)} ({size_mb:.1f} MB{dt_txt})")
            self.cache_combo["values"] = labels
            self.cache_combo.current(0)
            self.mode_var.set("cache")
        else:
            self.cache_combo["values"] = ["(No cached files found in oscar_nc_cache/)"]
            self.cache_combo.current(0)
            self.mode_var.set("new")
        self._on_mode_change()

    def _on_mode_change(self):
        use_cache = self.mode_var.get() == "cache"
        self.cache_combo.configure(state="readonly" if (use_cache and self.cached_files) else "disabled")

        date_state = "disabled" if use_cache else "normal"
        combo_state = "disabled" if use_cache else "readonly"
        self.year_spin.configure(state=date_state)
        self.month_combo.configure(state=combo_state)
        self.day_spin.configure(state=date_state)
        self.days_spin.configure(state=date_state)
        for btn in self.preset_buttons:
            btn.configure(state=date_state)

    def _get_selected_month_num(self):
        name = self.month_var.get()
        return MONTH_NAMES.index(name) + 1 if name in MONTH_NAMES else 6

    def _get_year_safe(self):
        try:
            y = int(self.year_var.get())
        except Exception:
            y = 2025
        return max(1993, min(date.today().year, y))

    def _get_temporal_window(self):
        year = self._get_year_safe()
        month = self._get_selected_month_num()
        days_in_month = calendar.monthrange(year, month)[1]

        try:
            start_day = int(self.start_day_var.get())
        except Exception:
            start_day = 1
        start_day = max(1, min(days_in_month, start_day))

        try:
            num_days = int(self.num_days_var.get())
        except Exception:
            num_days = 7
        num_days = max(1, min(31, num_days))

        start_dt = date(year, month, start_day)
        end_dt = start_dt + timedelta(days=num_days - 1)
        return start_dt, end_dt, num_days, days_in_month

    def _update_date_summary(self):
        start_dt, end_dt, num_days, days_in_month = self._get_temporal_window()
        month_name = MONTH_NAMES[start_dt.month - 1]
        self.day_spin.configure(to=days_in_month)
        day_word = "day" if num_days == 1 else "days"
        self.date_summary_lbl.configure(
            text=(
                f"Search Window: {start_dt.isoformat()} to {end_dt.isoformat()} "
                f"({num_days} {day_word})   •   {month_name} {start_dt.year} has {days_in_month} days"
            )
        )

    def _on_month_selected(self, _event=None):
        year = self._get_year_safe()
        month = self._get_selected_month_num()
        days_in_month = calendar.monthrange(year, month)[1]
        self.active_preset_name = f"{MONTH_NAMES[month - 1]} {year}"
        self.start_day_var.set(1)
        self.num_days_var.set(days_in_month)
        self._update_date_summary()

    def _on_manual_date_change(self):
        year = self._get_year_safe()
        month = self._get_selected_month_num()
        days_in_month = calendar.monthrange(year, month)[1]
        if self.start_day_var.get() > days_in_month:
            self.start_day_var.set(days_in_month)
        if self.active_preset_name not in [p[0] for p in SEASON_PRESETS.values()]:
            self.active_preset_name = f"{MONTH_NAMES[month - 1]} {year}"
        self._update_date_summary()

    def apply_preset(self, preset_key):
        label, month, start_day, num_days = SEASON_PRESETS[preset_key]
        self.active_preset_name = label
        self.month_var.set(MONTH_NAMES[month - 1])
        self.start_day_var.set(start_day)
        self.num_days_var.set(num_days)
        self._update_date_summary()

    def apply_full_month(self):
        year = self._get_year_safe()
        month = self._get_selected_month_num()
        days_in_month = calendar.monthrange(year, month)[1]
        self.active_preset_name = f"{MONTH_NAMES[month - 1]} {year}"
        self.start_day_var.set(1)
        self.num_days_var.set(days_in_month)
        self._update_date_summary()

    # --- Build Workflow ---

    def start_build(self):
        if self.is_running:
            return

        # Validate MAX_CURRENTS input
        try:
            max_currents = int(self.max_currents_var.get().strip())
            if max_currents < 1:
                raise ValueError
        except ValueError:
            messagebox.showwarning(
                "Invalid MAX_CURRENTS",
                "Please enter a positive whole number for MAX_CURRENTS (for example, 1000).",
                parent=self,
            )
            return

        mode = self.mode_var.get()
        selected_nc = None
        temporal_range = None
        season_label = ""

        if mode == "cache":
            if not self.cached_files:
                messagebox.showwarning(
                    "No Cached Files",
                    "No cached files were found in oscar_nc_cache/. Switch to 'Download New OSCAR File'.",
                    parent=self,
                )
                return
            idx = self.cache_combo.current()
            selected_nc = self.cached_files[max(0, idx)]
            parsed_dt = parse_date_from_filename(selected_nc)
            season_label = (
                f"Cached OSCAR ({parsed_dt})"
                if parsed_dt
                else f"Cached OSCAR ({os.path.basename(selected_nc)})"
            )
        else:
            # Ensure NASA Earthdata credentials exist in ~/.netrc or prompt user
            if not has_nasa_netrc():
                dlg = EarthdataLoginDialog(self)
                self.wait_window(dlg)
                if not dlg.result:
                    return
                save_nasa_netrc(dlg.result[0], dlg.result[1])
                self.update_netrc_status()

            start_dt, end_dt, num_days, _ = self._get_temporal_window()
            temporal_range = (start_dt.isoformat(), end_dt.isoformat())
            season_label = f"{self.active_preset_name} ({temporal_range[0]} to {temporal_range[1]})"

        # Switch to Processing Log view and hide all other panels
        self.is_running = True
        self.run_btn.configure(state="disabled")
        self.max_currents_spin.configure(state="disabled")
        self.back_btn.configure(state="disabled")
        self.log_status_lbl.configure(text="Building openoceancurrents_data.js...")
        self.clear_log()
        self.show_log_view()
        self.progress.start(12)

        self.log(f"Period: {season_label}")
        self.log(f"MAX_CURRENTS: {max_currents:,}")

        worker = threading.Thread(
            target=self._run_worker,
            args=(mode, selected_nc, temporal_range, season_label, max_currents),
            daemon=True,
        )
        worker.start()

    def _run_worker(self, mode, selected_nc, temporal_range, season_label, max_currents):
        try:
            if mode == "new":
                nc_path = download_oscar_netcdf(temporal_range, log_fn=self.log)
            else:
                nc_path = selected_nc

            summary = build_js_from_netcdf(
                nc_path,
                season_label,
                max_currents=max_currents,
                log_fn=self.log,
            )
            self.after(0, lambda: self._on_build_success(summary))
        except Exception as exc:
            err_msg = str(exc)
            self.log(f"ERROR: {err_msg}")
            self.after(0, lambda: self._on_build_error(err_msg))

    def _on_build_success(self, summary):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state="normal")
        self.max_currents_spin.configure(state="normal")
        self.log_status_lbl.configure(text="Build complete.")
        self.refresh_cache_list()
        self.update_netrc_status()

        netrc_exists = os.path.isfile(NETRC_PATH)
        dlg = CompletionDialog(self, summary, netrc_exists=netrc_exists)
        self.wait_window(dlg)

        if netrc_exists and dlg.delete_netrc:
            try:
                os.remove(NETRC_PATH)
                self.log(f"Deleted {NETRC_PATH} per user request.")
            except OSError as exc:
                messagebox.showerror("Delete Failed", f"Could not delete {NETRC_PATH}:\n{exc}", parent=self)
            self.update_netrc_status()

        # Return to compact setup view
        self.show_setup_view()

    def _on_build_error(self, err_msg):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state="normal")
        self.max_currents_spin.configure(state="normal")
        self.log_status_lbl.configure(text="Build failed — review log below.")
        self.back_btn.configure(state="normal")
        messagebox.showerror("Build Failed", err_msg, parent=self)


def main():
    app = OscarBuilderApp()
    app.mainloop()


if __name__ == "__main__":
    main()
