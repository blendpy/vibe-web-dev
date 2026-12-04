import json
import os
import threading
import time
import urllib.request
import webbrowser
from collections import defaultdict
from datetime import datetime, timezone
import tkinter as tk
from tkinter import messagebox, scrolledtext, ttk

BASE_URL = 'https://celestrak.org/NORAD/elements/gp.php'
CELESTRAK_WEB_URL = 'https://celestrak.org/NORAD/elements/'
OUT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'opensatellites_data.js')

# (group_key, display_label, max_count or None for all)
GROUPS = [
    ('stations', 'Space Stations (ISS, Tiangong)', None),
    ('weather', 'Weather (NOAA, GOES)', 80),
    ('gps-ops', 'GPS (USA)', None),
    ('galileo', 'Galileo (EU)', None),
    ('glo-ops', 'GLONASS (Russia)', None),
    ('beidou', 'BeiDou (China)', None),
    ('resource', 'Earth Observation', 100),
]

REGIONAL_NAV_GROUPS = {
    'qzss': ('QZSS (Japan)', ['QZS-', 'MICHIBIKI']),
    'navic': ('NavIC / IRNSS (India)', ['IRNSS', 'NAVIC']),
}

GROUP_ORBITS = {
    'stations': 'LEO (~400 km)',
    'weather': 'Polar LEO & GEO',
    'gps-ops': 'MEO (~20,200 km)',
    'galileo': 'MEO (~23,222 km)',
    'glo-ops': 'MEO (~19,100 km)',
    'beidou': 'MEO / IGSO / GEO',
    'resource': 'Sun-sync LEO',
    'qzss': 'QZO / GEO (Regional)',
    'navic': 'GSO / GEO (Regional)',
}


# ---------------------------------------------------------------------------
# Core CelesTrak Download & TLE Parsing (preserved logic from BUILD_2)
# ---------------------------------------------------------------------------

def fetch_tle_group(group_key, log_fn=print):
    url = f'{BASE_URL}?GROUP={group_key}&FORMAT=tle'
    log_fn(f'Downloading {url} ...')
    req = urllib.request.Request(url, headers={'User-Agent': 'LocalSatTracker/1.0'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        text = resp.read().decode('utf-8', errors='replace')

    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    entries = []
    i = 0
    while i + 2 < len(lines):
        if lines[i + 1].startswith('1 ') and lines[i + 2].startswith('2 '):
            name = lines[i]
            l1 = lines[i + 1]
            l2 = lines[i + 2]
            norad_id = l1[2:7].strip()
            entries.append((norad_id, name, l1, l2))
            i += 3
        else:
            i += 1
    return entries


def even_sample(items, limit):
    if limit is None or len(items) <= limit:
        return items
    step = len(items) / float(limit)
    return [items[int(idx * step)] for idx in range(limit)]


def _build_group_rows(groups_dict, satellites_list):
    """Build ordered table rows summarizing each satellite group."""
    by_group = defaultdict(list)
    for entry in satellites_list:
        if len(entry) >= 3:
            by_group[entry[2]].append(entry[1])

    ordered_keys = [g[0] for g in GROUPS] + list(REGIONAL_NAV_GROUPS.keys())
    for k in groups_dict.keys():
        if k not in ordered_keys:
            ordered_keys.append(k)
    for k in by_group.keys():
        if k not in ordered_keys:
            ordered_keys.append(k)

    rows = []
    for key in ordered_keys:
        names = by_group.get(key, [])
        if not names and key not in groups_dict:
            continue
        label = groups_dict.get(key, key)
        orbit = GROUP_ORBITS.get(key, '—')
        sample_names = ', '.join(names[:3]) if names else '(none)'
        rows.append((label, key, len(names), orbit, sample_names))
    return rows


def build_satellites_data(log_fn=print):
    seen_ids = set()
    satellites = []
    group_labels = {}
    warnings = []

    # 1. Fetch each main CelesTrak group
    for group_key, label, limit in GROUPS:
        group_labels[group_key] = label
        try:
            raw_entries = fetch_tle_group(group_key, log_fn=log_fn)
        except Exception as exc:
            msg = f'Failed to fetch {group_key}: {exc}'
            warnings.append(msg)
            log_fn(f'  WARNING: {msg}')
            time.sleep(5)
            continue

        # Remove duplicates across earlier higher-priority groups first
        unique_entries = [e for e in raw_entries if e[0] not in seen_ids]
        sampled = even_sample(unique_entries, limit)

        for norad_id, name, l1, l2 in sampled:
            seen_ids.add(norad_id)
            satellites.append([norad_id, name, group_key, l1, l2])

        log_fn(f'  {group_key}: kept {len(sampled):,} of {len(raw_entries):,}')
        time.sleep(5)

    # 2. Scan 'gnss' once to pick up regional nav systems (QZSS & NavIC)
    for reg_key, (reg_label, _needles) in REGIONAL_NAV_GROUPS.items():
        group_labels[reg_key] = reg_label

    try:
        gnss_entries = fetch_tle_group('gnss', log_fn=log_fn)
        for reg_key, (_reg_label, needles) in REGIONAL_NAV_GROUPS.items():
            matched = []
            for norad_id, name, l1, l2 in gnss_entries:
                if norad_id in seen_ids:
                    continue
                upper_name = name.upper()
                if any(tok in upper_name for tok in needles):
                    seen_ids.add(norad_id)
                    satellites.append([norad_id, name, reg_key, l1, l2])
                    matched.append(name)
            preview = ', '.join(matched[:4]) if matched else 'none'
            log_fn(f'  {reg_key}: kept {len(matched):,} ({preview})')
    except Exception as exc:
        msg = f'Failed to scan gnss for regional nav: {exc}'
        warnings.append(msg)
        log_fn(f'  WARNING: {msg}')

    if not satellites:
        raise RuntimeError(
            'No satellites were downloaded. CelesTrak may be temporarily rate-limiting '
            'requests (HTTP 403) or your network connection may be offline.'
        )

    generated_at = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    payload = {
        'generatedAt': generated_at,
        'groups': group_labels,
        'satellites': satellites,
    }

    log_fn(f'Writing {OUT_FILE} ...')
    with open(OUT_FILE, 'w', encoding='utf-8') as f:
        f.write('window.SATELLITES_DATA = ')
        json.dump(payload, f, separators=(',', ':'), ensure_ascii=False)
        f.write(';\n')

    size_kb = os.path.getsize(OUT_FILE) / 1024.0
    log_fn(f'Saved {OUT_FILE} ({size_kb:,.1f} KB, {len(satellites):,} satellites total)')

    return {
        'out_file': OUT_FILE,
        'size_kb': size_kb,
        'generated_at': generated_at,
        'total_satellites': len(satellites),
        'group_rows': _build_group_rows(group_labels, satellites),
        'warnings': warnings,
    }


def inspect_existing_output():
    """Read summary stats from an existing opensatellites_data.js file if present."""
    if not os.path.isfile(OUT_FILE):
        return None
    try:
        with open(OUT_FILE, 'r', encoding='utf-8') as f:
            raw = f.read().strip()
        prefix = 'window.SATELLITES_DATA ='
        if raw.startswith(prefix):
            raw = raw[len(prefix):].strip()
        if raw.endswith(';'):
            raw = raw[:-1].strip()
        payload = json.loads(raw)
        groups = payload.get('groups', {})
        satellites = payload.get('satellites', [])
        return {
            'out_file': OUT_FILE,
            'size_kb': os.path.getsize(OUT_FILE) / 1024.0,
            'generated_at': payload.get('generatedAt', 'Unknown'),
            'total_satellites': len(satellites),
            'group_rows': _build_group_rows(groups, satellites),
            'warnings': [],
        }
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Main GUI Application
# ---------------------------------------------------------------------------

class OpenSatellitesBuilderApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('CelesTrak Satellite TLE Builder')
        self.geometry('780x670')
        self.minsize(700, 610)

        self.is_running = False

        self._build_ui()
        self.show_setup_view()
        self._load_existing_summary()

        # Auto-grow height if desktop font scaling requires more vertical space
        self.update_idletasks()
        req_h = self.winfo_reqheight()
        if req_h > 670:
            self.geometry(f'780x{req_h + 14}')
            self.minsize(700, req_h + 14)

    def _build_ui(self):
        self.main = ttk.Frame(self, padding=12)
        self.main.pack(fill='both', expand=True)

        # ===================================================================
        # VIEW 1: OVERVIEW & OUTPUT SUMMARY (visible when idle)
        # ===================================================================
        self.setup_container = ttk.Frame(self.main)

        # --- 1. Data Source Description ---
        src_frame = ttk.LabelFrame(
            self.setup_container,
            text='Data Source (CelesTrak NORAD GP TLEs)',
            padding=10,
        )
        src_frame.pack(fill='x', pady=(0, 10))

        src_desc = (
            'Downloads live NORAD General Perturbations (GP) Two-Line Element (TLE) orbital '
            'catalogs directly from CelesTrak (celestrak.org) with no API key or login required. '
            'Fetches 7 primary groups (Space Stations, Weather [up to 80], GPS, Galileo, GLONASS, '
            'BeiDou, Earth Observation [up to 100]) with a 1-second pause between requests, then '
            'scans the GNSS catalog once to add regional QZSS (Japan) and NavIC/IRNSS (India).'
        )
        ttk.Label(src_frame, text=src_desc, justify='left', wraplength=720).pack(anchor='w')

        link_row = ttk.Frame(src_frame)
        link_row.pack(fill='x', pady=(6, 0))
        link_lbl = tk.Label(
            link_row,
            text=f'CelesTrak Current GP Element Sets: {CELESTRAK_WEB_URL}',
            fg='#0284c7',
            cursor='hand2',
            font=('TkDefaultFont', 9, 'underline'),
        )
        link_lbl.pack(side='left')
        link_lbl.bind('<Button-1>', lambda _e: webbrowser.open(CELESTRAK_WEB_URL))

        # --- 2. Satellite Data & Output Format Description ---
        out_frame = ttk.LabelFrame(
            self.setup_container,
            text='Satellite Data & Output Format (opensatellites_data.js)',
            padding=10,
        )
        out_frame.pack(fill='x', pady=(0, 10))

        out_desc = (
            'Compiles a deduplicated browser dataset (window.SATELLITES_DATA) used by '
            'opensatellites.js and satellite.js (SGP4) to compute real-time satellite positions, '
            'speeds, altitudes, ground tracks, and horizon footprints completely offline:\n'
            '  • TLE Orbital Elements — Two standardized 69-character lines per satellite '
            'encoding orbital inclination, eccentricity, mean motion, and epoch timestamp.\n'
            '  • Record Format — [norad_id, name, group_key, tle_line1, tle_line2]\n'
            '  • Snapshot Freshness — LEO objects (ISS, Tiangong, Weather) stay accurate for '
            '~1–2 weeks due to atmospheric drag; MEO/GEO navigation orbits stay accurate for months.'
        )
        ttk.Label(out_frame, text=out_desc, justify='left', wraplength=720).pack(anchor='w')

        # --- 3. Current Output Status & Per-Group Table ---
        stats_frame = ttk.LabelFrame(
            self.setup_container,
            text='Satellite Dataset Summary (opensatellites_data.js)',
            padding=10,
        )
        stats_frame.pack(fill='both', expand=True, pady=(0, 10))

        self.file_status_lbl = ttk.Label(
            stats_frame,
            text='Checking for existing opensatellites_data.js...',
            font=('TkDefaultFont', 9, 'bold'),
        )
        self.file_status_lbl.pack(anchor='w')

        self.metrics_lbl = ttk.Label(
            stats_frame,
            text='',
            foreground='#334155',
        )
        self.metrics_lbl.pack(anchor='w', pady=(2, 8))

        tree_wrap = ttk.Frame(stats_frame)
        tree_wrap.pack(fill='both', expand=True)

        cols = ('group', 'key', 'count', 'orbit', 'examples')
        self.sat_tree = ttk.Treeview(tree_wrap, columns=cols, show='headings', height=8)
        self.sat_tree.heading('group', text='Constellation / Group')
        self.sat_tree.heading('key', text='Key')
        self.sat_tree.heading('count', text='Count')
        self.sat_tree.heading('orbit', text='Orbit Regime')
        self.sat_tree.heading('examples', text='Sample Satellites')

        self.sat_tree.column('group', width=185, anchor='w')
        self.sat_tree.column('key', width=76, anchor='center', stretch=False)
        self.sat_tree.column('count', width=58, anchor='e', stretch=False)
        self.sat_tree.column('orbit', width=130, anchor='w', stretch=False)
        self.sat_tree.column('examples', width=240, anchor='w')

        tree_scroll = ttk.Scrollbar(tree_wrap, orient='vertical', command=self.sat_tree.yview)
        self.sat_tree.configure(yscrollcommand=tree_scroll.set)
        self.sat_tree.pack(side='left', fill='both', expand=True)
        tree_scroll.pack(side='right', fill='y')

        # --- 4. Action Row ---
        act_row = ttk.Frame(self.setup_container)
        act_row.pack(fill='x')

        self.run_btn = ttk.Button(
            act_row,
            text='Download & Build opensatellites_data.js',
            command=self.start_build,
        )
        self.run_btn.pack(side='left')

        ttk.Label(
            act_row,
            text=f'Target: {os.path.basename(OUT_FILE)}',
            foreground='#64748b',
        ).pack(side='right')

        # ===================================================================
        # VIEW 2: PROCESSING LOG (visible ONLY during build / build error)
        # ===================================================================
        self.log_container = ttk.Frame(self.main)

        log_top = ttk.Frame(self.log_container)
        log_top.pack(fill='x', pady=(0, 8))

        self.log_status_lbl = ttk.Label(
            log_top,
            text='Downloading TLE catalogs from CelesTrak...',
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

        self.log_box = scrolledtext.ScrolledText(log_frame, height=18, state='disabled', wrap='word')
        self.log_box.pack(fill='both', expand=True)

    # --- View Switching & Summary Helpers ---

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
        info = inspect_existing_output()
        if info:
            self._apply_summary(info, from_existing=True)
        else:
            self.file_status_lbl.configure(
                text='Status: opensatellites_data.js has not been built yet.',
                foreground='#b45309',
            )
            self.metrics_lbl.configure(
                text='Click "Download & Build opensatellites_data.js" below to fetch current TLEs.'
            )

    def _apply_summary(self, summary, from_existing=False):
        tag = 'Existing snapshot loaded' if from_existing else 'Build complete'
        self.file_status_lbl.configure(
            text=f'{tag}: opensatellites_data.js ({summary["size_kb"]:,.1f} KB)',
            foreground='#15803d',
        )

        active_groups = sum(1 for row in summary['group_rows'] if row[2] > 0)
        self.metrics_lbl.configure(
            text=(
                f'Total Satellites: {summary["total_satellites"]:,}   •   '
                f'Active Groups: {active_groups}   •   '
                f'Snapshot Time: {summary["generated_at"]}'
            )
        )

        for item in self.sat_tree.get_children():
            self.sat_tree.delete(item)

        for label, key, count, orbit, examples in summary['group_rows']:
            self.sat_tree.insert('', 'end', values=(label, key, f'{count:,}', orbit, examples))

    # --- Build Workflow ---

    def start_build(self):
        if self.is_running:
            return

        self.is_running = True
        self.run_btn.configure(state='disabled')
        self.back_btn.configure(state='disabled')
        self.log_status_lbl.configure(text='Downloading TLE catalogs from CelesTrak...')
        self.clear_log()
        self.show_log_view()
        self.progress.start(12)

        worker = threading.Thread(target=self._run_worker, daemon=True)
        worker.start()

    def _run_worker(self):
        try:
            summary = build_satellites_data(log_fn=self.log)
            self.after(0, lambda s=summary: self._on_build_success(s))
        except Exception as exc:
            err_msg = str(exc)
            self.log(f'ERROR: {err_msg}')
            self.after(0, lambda m=err_msg: self._on_build_error(m))

    def _on_build_success(self, summary):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build complete.')
        self._apply_summary(summary, from_existing=False)

        msg = (
            f'Saved opensatellites_data.js ({summary["size_kb"]:,.1f} KB)\n\n'
            f'Total satellites: {summary["total_satellites"]:,}\n'
            f'Snapshot UTC: {summary["generated_at"]}'
        )
        if summary['warnings']:
            msg += (
                f'\n\nWarnings ({len(summary["warnings"])}):\n- '
                + '\n- '.join(summary['warnings'][:4])
            )
            messagebox.showwarning('Build Complete with Warnings', msg, parent=self)
        else:
            messagebox.showinfo('Build Complete', msg, parent=self)

        self.show_setup_view()

    def _on_build_error(self, err_msg):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build failed — review log below.')
        self.back_btn.configure(state='normal')
        messagebox.showerror('Build Failed', err_msg, parent=self)


def main():
    app = OpenSatellitesBuilderApp()
    app.mainloop()


if __name__ == '__main__':
    main()
