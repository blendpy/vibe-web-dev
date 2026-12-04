import csv
import io
import json
import os
import threading
import urllib.request
import webbrowser
from collections import defaultdict
import tkinter as tk
from tkinter import messagebox, scrolledtext, ttk

BASE_URL = 'https://raw.githubusercontent.com/jpatokal/openflights/master/data'
REPO_WEB_URL = 'https://github.com/jpatokal/openflights/tree/master/data'
OUT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'openflights_data.js')


# ---------------------------------------------------------------------------
# Core OpenFlights Download & Processing (preserved original logic)
# ---------------------------------------------------------------------------

def download_csv_rows(filename, log_fn=print):
    url = f'{BASE_URL}/{filename}'
    log_fn(f'Downloading {url} ...')
    req = urllib.request.Request(url, headers={'User-Agent': 'OpenFlightsBuilder/1.0'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        text = resp.read().decode('utf-8', errors='replace')
    rows = list(csv.reader(io.StringIO(text)))
    log_fn(f'  Loaded {len(rows):,} rows from {filename}')
    return rows


def build_openflights_data(log_fn=print):
    airport_rows = download_csv_rows('airports.dat', log_fn=log_fn)
    route_rows = download_csv_rows('routes.dat', log_fn=log_fn)

    log_fn('Parsing airports with valid 3-letter IATA codes and coordinates...')
    all_airports = {}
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

    # Count unique nonstop destinations per airport
    dest_count = defaultdict(int)
    for a, b in pair_airlines:
        dest_count[a] += 1
        dest_count[b] += 1

    # Keep only airports with at least one scheduled route
    active_airports = {}
    for iata, info in all_airports.items():
        if dest_count[iata] > 0:
            active_airports[iata] = info + [dest_count[iata]]

    # Sort routes busiest-first: [src_iata, dst_iata, airline_count]
    routes_list = [
        [a, b, len(airlines)]
        for (a, b), airlines in sorted(pair_airlines.items(), key=lambda kv: -len(kv[1]))
    ]

    payload = {
        'airports': active_airports,
        'routes': routes_list,
    }

    log_fn(f'Writing {OUT_FILE} ...')
    with open(OUT_FILE, 'w', encoding='utf-8') as f:
        f.write('window.OPENFLIGHTS_DATA = ')
        json.dump(payload, f, separators=(',', ':'), ensure_ascii=False)
        f.write(';\n')

    size_kb = os.path.getsize(OUT_FILE) / 1024.0
    inactive_skipped = len(all_airports) - len(active_airports)

    log_fn(f'Saved {OUT_FILE} ({size_kb:,.1f} KB)')
    log_fn(f'Active airports: {len(active_airports):,} (skipped {inactive_skipped:,} without scheduled routes)')
    log_fn(f'Unique corridors: {len(routes_list):,} (from {raw_valid_routes:,} route rows)')

    top_airports = sorted(
        (
            (iata, info[2], info[3], info[4], info[5])
            for iata, info in active_airports.items()
        ),
        key=lambda item: (-item[4], item[0]),
    )[:15]

    return {
        'out_file': OUT_FILE,
        'size_kb': size_kb,
        'total_parsed_airports': len(all_airports),
        'active_airports': len(active_airports),
        'inactive_skipped': inactive_skipped,
        'raw_valid_routes': raw_valid_routes,
        'unique_corridors': len(routes_list),
        'top_airports': top_airports,
    }


def inspect_existing_output():
    """Read summary stats from an existing openflights_data.js file if present."""
    if not os.path.isfile(OUT_FILE):
        return None
    try:
        with open(OUT_FILE, 'r', encoding='utf-8') as f:
            raw = f.read().strip()
        prefix = 'window.OPENFLIGHTS_DATA ='
        if raw.startswith(prefix):
            raw = raw[len(prefix):].strip()
        if raw.endswith(';'):
            raw = raw[:-1].strip()
        payload = json.loads(raw)
        airports = payload.get('airports', {})
        routes = payload.get('routes', [])
        top_airports = sorted(
            (
                (iata, info[2], info[3], info[4], info[5])
                for iata, info in airports.items()
                if len(info) >= 6
            ),
            key=lambda item: (-item[4], item[0]),
        )[:15]
        return {
            'out_file': OUT_FILE,
            'size_kb': os.path.getsize(OUT_FILE) / 1024.0,
            'total_parsed_airports': None,
            'active_airports': len(airports),
            'inactive_skipped': None,
            'raw_valid_routes': None,
            'unique_corridors': len(routes),
            'top_airports': top_airports,
        }
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Main GUI Application
# ---------------------------------------------------------------------------

class OpenFlightsBuilderApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('OpenFlights Airports & Routes Builder')
        self.geometry('760x660')
        self.minsize(680, 600)

        self.is_running = False

        self._build_ui()
        self.show_setup_view()
        self._load_existing_summary()

        # Auto-grow height if desktop font scaling requires more vertical space
        self.update_idletasks()
        req_h = self.winfo_reqheight()
        if req_h > 660:
            self.geometry(f'760x{req_h + 14}')
            self.minsize(680, req_h + 14)

    def _build_ui(self):
        self.main = ttk.Frame(self, padding=12)
        self.main.pack(fill='both', expand=True)

        # ===================================================================
        # VIEW 1: OVERVIEW & OUTPUT SUMMARY (visible when idle)
        # ===================================================================
        self.setup_container = ttk.Frame(self.main)

        # --- 1. Data Source Description ---
        src_frame = ttk.LabelFrame(self.setup_container, text='Data Source (OpenFlights)', padding=10)
        src_frame.pack(fill='x', pady=(0, 10))

        src_desc = (
            'Downloads two open-source CSV datasets directly from the OpenFlights GitHub '
            'repository (jpatokal/openflights) with no API key or login required:\n'
            '  • airports.dat — Global airport catalog containing IATA codes, names, cities, '
            'countries, and WGS84 coordinates.\n'
            '  • routes.dat — Scheduled airline routes linking origin and destination IATA codes.'
        )
        ttk.Label(src_frame, text=src_desc, justify='left', wraplength=700).pack(anchor='w')

        link_row = ttk.Frame(src_frame)
        link_row.pack(fill='x', pady=(6, 0))
        link_lbl = tk.Label(
            link_row,
            text=f'OpenFlights Data Repository: {REPO_WEB_URL}',
            fg='#0284c7',
            cursor='hand2',
            font=('TkDefaultFont', 9, 'underline'),
        )
        link_lbl.pack(side='left')
        link_lbl.bind('<Button-1>', lambda _e: webbrowser.open(REPO_WEB_URL))

        # --- 2. Output & Active Airports Description ---
        out_frame = ttk.LabelFrame(
            self.setup_container,
            text='Output Format & Active Airports Definition',
            padding=10,
        )
        out_frame.pack(fill='x', pady=(0, 10))

        out_desc = (
            'Compiles a self-contained browser dataset (openflights_data.js exposing '
            'window.OPENFLIGHTS_DATA) for offline and GitHub Pages map rendering:\n'
            '  • Active Airports — Only airports with a valid 3-letter IATA code, valid latitude/'
            'longitude, and at least one scheduled route in routes.dat are kept. Inactive or '
            'unserved airfields are excluded. Each record stores:\n'
            '      IATA: [lon, lat, name, city, country, nonstop_destination_count]\n'
            '  • Route Corridors — Opposite directions (A→B and B→A) are merged into a single '
            'undirected city-pair corridor counting distinct airlines, sorted busiest-first:\n'
            '      [src_iata, dst_iata, airline_count]'
        )
        ttk.Label(out_frame, text=out_desc, justify='left', wraplength=700).pack(anchor='w')

        # --- 3. Current Output Status & Top Active Airports ---
        stats_frame = ttk.LabelFrame(
            self.setup_container,
            text='Active Airports Output Summary (openflights_data.js)',
            padding=10,
        )
        stats_frame.pack(fill='both', expand=True, pady=(0, 10))

        self.file_status_lbl = ttk.Label(
            stats_frame,
            text='Checking for existing openflights_data.js...',
            font=('TkDefaultFont', 9, 'bold'),
        )
        self.file_status_lbl.pack(anchor='w')

        self.metrics_lbl = ttk.Label(
            stats_frame,
            text='',
            foreground='#334155',
        )
        self.metrics_lbl.pack(anchor='w', pady=(2, 8))

        # Scrollable Top 15 Active Airports Table
        tree_wrap = ttk.Frame(stats_frame)
        tree_wrap.pack(fill='both', expand=True)

        cols = ('rank', 'iata', 'name', 'city', 'country', 'dests')
        self.hubs_tree = ttk.Treeview(tree_wrap, columns=cols, show='headings', height=6)
        self.hubs_tree.heading('rank', text='#')
        self.hubs_tree.heading('iata', text='IATA')
        self.hubs_tree.heading('name', text='Airport Name')
        self.hubs_tree.heading('city', text='City')
        self.hubs_tree.heading('country', text='Country')
        self.hubs_tree.heading('dests', text='Nonstop Dests')

        self.hubs_tree.column('rank', width=34, anchor='center', stretch=False)
        self.hubs_tree.column('iata', width=54, anchor='center', stretch=False)
        self.hubs_tree.column('name', width=240, anchor='w')
        self.hubs_tree.column('city', width=130, anchor='w')
        self.hubs_tree.column('country', width=120, anchor='w')
        self.hubs_tree.column('dests', width=96, anchor='e', stretch=False)

        tree_scroll = ttk.Scrollbar(tree_wrap, orient='vertical', command=self.hubs_tree.yview)
        self.hubs_tree.configure(yscrollcommand=tree_scroll.set)
        self.hubs_tree.pack(side='left', fill='both', expand=True)
        tree_scroll.pack(side='right', fill='y')

        # --- 4. Action Row ---
        act_row = ttk.Frame(self.setup_container)
        act_row.pack(fill='x')

        self.run_btn = ttk.Button(
            act_row,
            text='Download & Build openflights_data.js',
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
            text='Downloading OpenFlights data and building openflights_data.js...',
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
                text='Status: openflights_data.js has not been built yet.',
                foreground='#b45309',
            )
            self.metrics_lbl.configure(
                text='Click "Download & Build openflights_data.js" below to generate the dataset.'
            )

    def _apply_summary(self, summary, from_existing=False):
        tag = 'Existing file loaded' if from_existing else 'Build complete'
        self.file_status_lbl.configure(
            text=f'{tag}: openflights_data.js ({summary["size_kb"]:,.1f} KB)',
            foreground='#15803d',
        )

        parts = [
            f'Active Airports: {summary["active_airports"]:,}',
            f'Unique Corridors: {summary["unique_corridors"]:,}',
        ]
        if summary.get('inactive_skipped') is not None:
            parts.append(f'Inactive Skipped: {summary["inactive_skipped"]:,}')
        if summary.get('raw_valid_routes') is not None:
            parts.append(f'Raw Route Rows: {summary["raw_valid_routes"]:,}')

        self.metrics_lbl.configure(text='   •   '.join(parts))

        for item in self.hubs_tree.get_children():
            self.hubs_tree.delete(item)

        for idx, (iata, name, city, country, dests) in enumerate(summary['top_airports'], start=1):
            self.hubs_tree.insert('', 'end', values=(idx, iata, name, city, country, f'{dests:,}'))

    # --- Build Workflow ---

    def start_build(self):
        if self.is_running:
            return

        self.is_running = True
        self.run_btn.configure(state='disabled')
        self.back_btn.configure(state='disabled')
        self.log_status_lbl.configure(text='Downloading OpenFlights data and building openflights_data.js...')
        self.clear_log()
        self.show_log_view()
        self.progress.start(12)

        worker = threading.Thread(target=self._run_worker, daemon=True)
        worker.start()

    def _run_worker(self):
        try:
            summary = build_openflights_data(log_fn=self.log)
            self.after(0, lambda: self._on_build_success(summary))
        except Exception as exc:
            err_msg = str(exc)
            self.log(f'ERROR: {err_msg}')
            self.after(0, lambda: self._on_build_error(err_msg))

    def _on_build_success(self, summary):
        self.is_running = False
        self.progress.stop()
        self.run_btn.configure(state='normal')
        self.log_status_lbl.configure(text='Build complete.')
        self._apply_summary(summary, from_existing=False)

        messagebox.showinfo(
            'Build Complete',
            (
                f'Saved openflights_data.js ({summary["size_kb"]:,.1f} KB)\n\n'
                f'Active airports: {summary["active_airports"]:,} '
                f'(of {summary["total_parsed_airports"]:,} parsed IATA airports)\n'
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
        self.log_status_lbl.configure(text='Build failed — review log below.')
        self.back_btn.configure(state='normal')
        messagebox.showerror('Build Failed', err_msg, parent=self)


def main():
    app = OpenFlightsBuilderApp()
    app.mainloop()


if __name__ == '__main__':
    main()