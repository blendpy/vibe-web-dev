#!/usr/bin/env python3
"""
update_market_data.py — Builds market_data.js for Global Major Stocks & Funds Explorer.

Reads STOCKS and FUNDS directly from stockprice.js (preserving all metadata/links),
fetches live prices, 1D/YTD %, 52W ranges, fundamentals, and 1-year sparklines
from Yahoo Finance via yfinance, and writes a serverless market_data.js bundle.

Install (Python 3.12 on Linux Mint):
    pip install --upgrade yfinance curl_cffi pandas

Usage:
    python3 update_market_data.py                  # Full update (prices + fundamentals)
    python3 update_market_data.py --fast           # Prices, 1D/YTD, 52W, sparklines only (~15s)
    python3 update_market_data.py --only AAPL,VOO  # Test or refresh specific tickers
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import random
import re
import sys
import time
from pathlib import Path
from typing import Any

import pandas as pd
import yfinance as yf

# Tickers whose NAV stays fixed at $1.00 or have no Yahoo OHLC history
STABLE_NAV_TICKERS = {"FDLXX"}
SPARKLINE_POINTS = 20


# ---------------------------------------------------------------------------
# Parse JS arrays directly out of stockprice.js (no Node.js / json5 needed)
# ---------------------------------------------------------------------------
def strip_js_comments(text: str) -> str:
    """Strip // and /* */ comments while leaving string literals (like https://) intact."""
    pattern = re.compile(
        r'("(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\')|//[^\n]*|/\*[\s\S]*?\*/'
    )
    return pattern.sub(lambda m: m.group(1) if m.group(1) else "", text)


def quote_unquoted_keys(js_str: str) -> str:
    """Convert JS object literal keys to strict JSON double-quoted keys."""
    pattern = re.compile(
        r'("(?:\\.|[^"\\])*")|(?<=[\{,\s])([A-Za-z_][A-Za-z0-9_]*)\s*:'
    )
    return pattern.sub(
        lambda m: m.group(1) if m.group(1) else f'"{m.group(2)}":',
        js_str,
    )


def extract_js_array(js_text: str, var_name: str) -> list[dict[str, Any]]:
    clean = strip_js_comments(js_text)
    match = re.search(rf"\b(?:const|let|var)\s+{re.escape(var_name)}\s*=\s*\[", clean)
    if not match:
        raise ValueError(f"Could not find 'const {var_name} = [...]' in input file.")

    start = match.end() - 1
    depth = 0
    in_str = False
    esc = False
    end = None

    for idx in range(start, len(clean)):
        ch = clean[idx]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                end = idx + 1
                break

    if end is None:
        raise ValueError(f"Unclosed array for '{var_name}'.")

    raw_array = clean[start:end]
    json_ready = quote_unquoted_keys(raw_array)
    json_ready = re.sub(r",\s*([}\]])", r"\1", json_ready)
    return json.loads(json_ready)


# ---------------------------------------------------------------------------
# Numeric & Yahoo Finance Helpers
# ---------------------------------------------------------------------------
def yf_symbol(ticker: str) -> str:
    """Map dot tickers (e.g. BRK.B) to Yahoo Finance hyphen format (BRK-B)."""
    return ticker.replace(".", "-")


def is_valid_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def downsample_spark(series: pd.Series, count: int = SPARKLINE_POINTS) -> list[float]:
    vals = [float(v) for v in series.dropna().tolist() if is_valid_num(float(v))]
    n = len(vals)
    if n < 2:
        return []
    if n <= count:
        return [round(v, 2) for v in vals]
    indices = [round(i * (n - 1) / (count - 1)) for i in range(count)]
    return [round(vals[i], 2) for i in indices]


def compute_ytd_pct(closes: pd.Series) -> float | None:
    closes = closes.dropna()
    if len(closes) < 2:
        return None
    latest_dt = closes.index[-1]
    latest_price = float(closes.iloc[-1])
    current_year = latest_dt.year

    # Prefer last trading day of prior year; fall back to first trading day of current year (recent IPOs)
    prev_year = closes[closes.index.year < current_year]
    if len(prev_year) > 0:
        base_price = float(prev_year.iloc[-1])
    else:
        this_year = closes[closes.index.year == current_year]
        if len(this_year) < 2:
            return None
        base_price = float(this_year.iloc[0])

    if not is_valid_num(base_price) or base_price <= 0:
        return None
    return round(((latest_price - base_price) / base_price) * 100.0, 1)


def extract_ticker_frame(df: pd.DataFrame, sym: str, batch_len: int) -> pd.DataFrame:
    if df is None or df.empty:
        return pd.DataFrame()
    if isinstance(df.columns, pd.MultiIndex):
        lvl0 = df.columns.get_level_values(0)
        if sym in lvl0:
            return df[sym].dropna(how="all")
        return pd.DataFrame()
    return df.dropna(how="all") if batch_len == 1 else pd.DataFrame()


def download_history_batches(
    symbols: list[str],
    batch_size: int = 25,
    batch_pause: float = 1.5,
) -> dict[str, pd.DataFrame]:
    """Fetch 1-year daily unadjusted OHLC bars in paced batches."""
    results: dict[str, pd.DataFrame] = {}
    unique_syms = list(dict.fromkeys(symbols))
    total_batches = math.ceil(len(unique_syms) / batch_size)

    for b_idx in range(total_batches):
        batch = unique_syms[b_idx * batch_size : (b_idx + 1) * batch_size]
        print(f"[History] Batch {b_idx + 1}/{total_batches} ({len(batch)} tickers)...")

        df = None
        for attempt in range(3):
            try:
                df = yf.download(
                    tickers=batch if len(batch) > 1 else batch[0],
                    period="1y",
                    interval="1d",
                    group_by="ticker",
                    auto_adjust=False,
                    threads=False,
                    progress=False,
                )
                if df is not None and not df.empty:
                    break
            except Exception as exc:
                wait = (attempt + 1) * 15 + random.uniform(1, 5)
                print(f"  ! Batch error ({exc}); retrying in {wait:.1f}s...")
                time.sleep(wait)

        for sym in batch:
            sub = extract_ticker_frame(df, sym, len(batch))
            if not sub.empty:
                results[sym] = sub

        if b_idx < total_batches - 1:
            time.sleep(batch_pause)

    return results


def apply_history_to_item(item: dict[str, Any], hist: pd.DataFrame, is_fund: bool) -> bool:
    if hist is None or hist.empty or "Close" not in hist.columns:
        return False

    closes = hist["Close"].dropna()
    if len(closes) == 0:
        return False

    latest = float(closes.iloc[-1])
    if not is_valid_num(latest) or latest <= 0:
        return False

    item["price"] = round(latest, 2)

    # 1-day change (stocks)
    if not is_fund and len(closes) >= 2:
        prev = float(closes.iloc[-2])
        if is_valid_num(prev) and prev > 0:
            item["chg"] = round(((latest - prev) / prev) * 100.0, 2)

    # YTD %
    ytd = compute_ytd_pct(closes)
    if ytd is not None:
        item["ytd"] = ytd

    # 52-week range (use Close for mutual funds since Yahoo intraday Low/High can be 0)
    is_mf = is_fund and item.get("type") == "Mutual Fund"
    if not is_mf and "Low" in hist.columns and "High" in hist.columns:
        lows = hist["Low"].dropna()
        highs = hist["High"].dropna()
        lows = lows[lows > 0]
        highs = highs[highs > 0]
        lo_val = float(lows.min()) if len(lows) > 0 else float(closes.min())
        hi_val = float(highs.max()) if len(highs) > 0 else float(closes.max())
    else:
        lo_val = float(closes.min())
        hi_val = float(closes.max())

    if is_valid_num(lo_val) and is_valid_num(hi_val) and hi_val >= lo_val > 0:
        item["lo"] = round(min(lo_val, latest), 2)
        item["hi"] = round(max(hi_val, latest), 2)

    # Real 1-year sparkline points
    spark = downsample_spark(closes, SPARKLINE_POINTS)
    if len(spark) >= 2:
        item["spark"] = spark

    return True


def normalize_yield_pct(info: dict[str, Any], price: float, is_fund: bool) -> float | None:
    """Safely normalize Yahoo's mixed decimal vs. percentage yield fields to percent (e.g. 2.35)."""
    # For stocks, dividendRate / price is unambiguous
    if not is_fund:
        rate = info.get("dividendRate")
        if is_valid_num(rate) and rate >= 0 and is_valid_num(price) and price > 0:
            pct = (float(rate) / float(price)) * 100.0
            if 0 <= pct <= 25:
                return round(pct, 2)

    # Decimal-based fields (e.g., 0.0128 -> 1.28%)
    for field in ("trailingAnnualDividendYield", "yield"):
        val = info.get(field)
        if is_valid_num(val) and 0 <= float(val) <= 0.35:
            return round(float(val) * 100.0, 2)

    # Yahoo's dividendYield is already in % on newer yfinance builds (e.g., 1.28),
    # or decimal on older builds — disambiguate carefully
    dy = info.get("dividendYield")
    if is_valid_num(dy) and float(dy) >= 0:
        dy_f = float(dy)
        if dy_f == 0:
            return 0.0
        if dy_f < 0.20:
            return round(dy_f * 100.0, 2)
        if dy_f <= 25.0:
            return round(dy_f, 2)

    return None


def fetch_info_with_backoff(sym: str, max_retries: int = 3) -> dict[str, Any] | None:
    for attempt in range(max_retries):
        try:
            info = yf.Ticker(sym).info
            if isinstance(info, dict) and len(info) > 3:
                return info
            return None
        except Exception as exc:
            msg = str(exc).lower()
            is_rate_limit = "429" in msg or "too many requests" in msg or "ratelimit" in msg
            if is_rate_limit and attempt < max_retries - 1:
                wait = (attempt + 1) * 20 + random.uniform(2, 6)
                print(f"  ! Rate-limited on {sym}; pausing {wait:.1f}s...")
                time.sleep(wait)
                continue
            print(f"  ! Info failed for {sym}: {exc}")
            return None
    return None


def apply_info_to_stock(item: dict[str, Any], info: dict[str, Any]) -> None:
    currency = info.get("currency", "USD")

    if currency == "USD":
        mcap = info.get("marketCap")
        if is_valid_num(mcap) and mcap > 1e7:
            cap_b = float(mcap) / 1e9
            item["capB"] = round(cap_b, 1) if cap_b < 200 else round(cap_b)

    pe = info.get("trailingPE")
    if is_valid_num(pe) and 0 < float(pe) < 2000:
        item["pe"] = round(float(pe), 1)
    elif pe is None and info.get("trailingEps") is not None and float(info["trailingEps"]) <= 0:
        item["pe"] = None

    div_pct = normalize_yield_pct(info, item.get("price", 0), is_fund=False)
    if div_pct is not None:
        item["div"] = div_pct

    beta = info.get("beta")
    if is_valid_num(beta) and -2.0 <= float(beta) <= 5.0:
        item["beta"] = round(float(beta), 2)


def apply_info_to_fund(item: dict[str, Any], info: dict[str, Any]) -> None:
    currency = info.get("currency", "USD")

    if currency == "USD":
        aum = info.get("totalAssets")
        if is_valid_num(aum) and aum > 1e6:
            aum_b = float(aum) / 1e9
            item["aumB"] = round(aum_b, 1) if aum_b < 50 else round(aum_b)

    yld_pct = normalize_yield_pct(info, item.get("price", 0), is_fund=True)
    if yld_pct is not None:
        item["yld"] = yld_pct

    # Only update expense ratio when Yahoo returns a plausible value (keep 0.00% Fidelity ZERO safe)
    for field in ("netExpenseRatio", "annualReportExpenseRatio"):
        er = info.get(field)
        if is_valid_num(er) and 0 <= float(er) <= 5.0:
            er_f = float(er)
            # netExpenseRatio is usually in % (e.g. 0.03), annualReportExpenseRatio in decimal (0.0003)
            if field == "annualReportExpenseRatio" and er_f < 0.05:
                er_f *= 100.0
            if 0.0 <= er_f <= 3.0:
                item["er"] = round(er_f, 3) if er_f < 0.1 else round(er_f, 2)
            break


# ---------------------------------------------------------------------------
# Output Writer (clean one-object-per-line JS format)
# ---------------------------------------------------------------------------
def format_js_array(items: list[dict[str, Any]], group_field: str) -> str:
    lines: list[str] = ["["]
    last_group = None
    for idx, obj in enumerate(items):
        grp = obj.get(group_field)
        if grp != last_group:
            if last_group is not None:
                lines.append("")
            lines.append(f"  // --- {grp} ---")
            last_group = grp
        comma = "," if idx < len(items) - 1 else ""
        lines.append("  " + json.dumps(obj, ensure_ascii=False) + comma)
    lines.append("];")
    return "\n".join(lines)


def write_market_data_js(
    output_path: Path,
    stocks: list[dict[str, Any]],
    funds: list[dict[str, Any]],
) -> None:
    now_local = dt.datetime.now().astimezone()
    updated_label = now_local.strftime("%Y-%m-%d %H:%M %Z")

    content = "\n".join([
        "/* Auto-generated by update_market_data.py — Do not edit prices manually */",
        f"const MARKET_DATA_UPDATED = {json.dumps(updated_label)};",
        "",
        "const STOCKS = " + format_js_array(stocks, "sector"),
        "",
        "const FUNDS = " + format_js_array(funds, "category"),
        "",
    ])

    tmp_path = output_path.with_suffix(output_path.suffix + ".tmp")
    tmp_path.write_text(content, encoding="utf-8")
    os.replace(tmp_path, output_path)


# ---------------------------------------------------------------------------
# Main CLI
# ---------------------------------------------------------------------------
def main() -> int:
    parser = argparse.ArgumentParser(description="Update market_data.js using yfinance.")
    parser.add_argument("--input", default="stockprice.js", help="Seed JS file with STOCKS & FUNDS (default: stockprice.js)")
    parser.add_argument("--output", default="market_data.js", help="Output JS file (default: market_data.js)")
    parser.add_argument("--fast", action="store_true", help="Skip .info fundamentals; update price/1D/YTD/52W/sparklines only")
    parser.add_argument("--batch-size", type=int, default=25, help="Tickers per history batch (default: 25)")
    parser.add_argument("--delay", type=float, default=0.6, help="Delay in seconds between .info calls (default: 0.6)")
    parser.add_argument("--only", default="", help="Comma-separated subset of tickers to refresh (e.g. AAPL,VOO,FXAIX)")
    args = parser.parse_args()

    in_path = Path(args.input)
    out_path = Path(args.output)
    if not in_path.exists():
        print(f"Error: input file '{in_path}' not found.", file=sys.stderr)
        return 1

    raw_js = in_path.read_text(encoding="utf-8")
    stocks = extract_js_array(raw_js, "STOCKS")
    funds = extract_js_array(raw_js, "FUNDS")
    print(f"Loaded {len(stocks)} stocks and {len(funds)} funds from {in_path}")

    only_set = {t.strip().upper() for t in args.only.split(",") if t.strip()} if args.only else None

    target_stocks = [s for s in stocks if not only_set or s["ticker"].upper() in only_set]
    target_funds = [f for f in funds if not only_set or f["ticker"].upper() in only_set]

    # 1. Batch-download 1-year daily price history
    hist_syms = [
        yf_symbol(item["ticker"])
        for item in (target_stocks + target_funds)
        if item["ticker"].upper() not in STABLE_NAV_TICKERS
    ]
    histories = download_history_batches(hist_syms, batch_size=args.batch_size)

    ok_hist = 0
    missed_hist: list[str] = []

    for item in target_stocks:
        sym = yf_symbol(item["ticker"])
        if apply_history_to_item(item, histories.get(sym), is_fund=False):
            ok_hist += 1
        else:
            missed_hist.append(item["ticker"])

    for item in target_funds:
        tkr = item["ticker"].upper()
        if tkr in STABLE_NAV_TICKERS:
            item["spark"] = [1.0] * SPARKLINE_POINTS
            ok_hist += 1
            continue
        sym = yf_symbol(item["ticker"])
        if apply_history_to_item(item, histories.get(sym), is_fund=True):
            ok_hist += 1
        else:
            missed_hist.append(item["ticker"])

    print(f"[History] Updated {ok_hist}/{len(target_stocks) + len(target_funds)} tickers.")
    if missed_hist:
        print(f"[History] Kept seed values for: {', '.join(missed_hist)}")

    # 2. Optional sequential .info fetch for fundamentals (Mkt Cap, P/E, Yield, Beta, AUM, ER)
    if not args.fast:
        all_targets = [(s, False) for s in target_stocks] + [(f, True) for f in target_funds]
        ok_info = 0
        print(f"[Info] Fetching fundamentals for {len(all_targets)} tickers (delay={args.delay}s)...")
        for idx, (item, is_fund) in enumerate(all_targets, start=1):
            sym = yf_symbol(item["ticker"])
            info = fetch_info_with_backoff(sym)
            if info:
                if is_fund:
                    apply_info_to_fund(item, info)
                else:
                    apply_info_to_stock(item, info)
                ok_info += 1
            if idx % 20 == 0 or idx == len(all_targets):
                print(f"  ... {idx}/{len(all_targets)} processed ({ok_info} updated)")
            time.sleep(args.delay + random.uniform(0.0, 0.25))
    else:
        print("[Info] Skipped (--fast mode).")

    # 3. Write market_data.js atomically
    write_market_data_js(out_path, stocks, funds)
    size_kb = out_path.stat().st_size / 1024
    print(f"Done! Wrote {out_path} ({size_kb:.1f} KB).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())