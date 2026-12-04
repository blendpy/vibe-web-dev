import csv
import io
import json
import os
import urllib.request
from collections import defaultdict

BASE_URL = 'https://raw.githubusercontent.com/jpatokal/openflights/master/data'
OUT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'openflights_data.js')


def download_csv_rows(filename):
    url = f'{BASE_URL}/{filename}'
    print(f'Downloading {url} ...')
    req = urllib.request.Request(url, headers={'User-Agent': 'OpenFlightsBuilder/1.0'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        text = resp.read().decode('utf-8', errors='replace')
    return list(csv.reader(io.StringIO(text)))


def main():
    airport_rows = download_csv_rows('airports.dat')
    route_rows = download_csv_rows('routes.dat')

    # Parse valid airports keyed by 3-letter IATA code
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

    # Deduplicate undirected city-pair corridors and count distinct airlines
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

    with open(OUT_FILE, 'w', encoding='utf-8') as f:
        f.write('window.OPENFLIGHTS_DATA = ')
        json.dump(payload, f, separators=(',', ':'), ensure_ascii=False)
        f.write(';\n')

    size_kb = os.path.getsize(OUT_FILE) / 1024.0
    print(f'Saved {OUT_FILE} ({size_kb:,.1f} KB)')
    print(f'Active airports: {len(active_airports):,}')
    print(f'Unique corridors: {len(routes_list):,} (from {raw_valid_routes:,} route rows)')


if __name__ == '__main__':
    main()