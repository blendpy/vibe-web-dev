/* WEEKEND Stocks & Funds Explorer — App Logic (reads STOCKS & FUNDS from market_data.js) */

const DATA_STOCKS = typeof STOCKS !== "undefined" && Array.isArray(STOCKS) ? STOCKS : [];
const DATA_FUNDS = typeof FUNDS !== "undefined" && Array.isArray(FUNDS) ? FUNDS : [];
const VALUE_TRAP_DROP_PCT = -25; // Show ⚠️ value-trap warning at or below -25% off 52W high

// --- Tab & Sort Configs per Asset Mode ---
const MODE_CONFIG = {
  stocks: {
    title: "📈 WEEKEND Stocks Explorer",
    searchPlaceholder: "Filter ticker, company, sector, theme...",
    legendHtml: "<span>Name in</span> <strong>Red</strong> <span>= P/E &gt; 30</span>",
    footerText: "Click any stock row for the right-hand chart, Buy button, and research links, or switch to Cards view for inline Buy & links. Click ★ to save to Watchlist.",
    tabs: [
      { id: "sector", label: "🏢 Sector / Industry" },
      { id: "cap", label: "💰 Market Cap" },
      { id: "style", label: "⚖️ Style / Factor" },
      { id: "geo", label: "🌍 Geography" },
      { id: "theme", label: "🚀 Themes" },
      { id: "watchlist", label: "★ Watchlist", isWatchlist: true }
    ],
    sorts: [
      { value: "cap_desc", label: "Sort: Market Cap (High → Low)" },
      { value: "ytd_desc", label: "Sort: YTD Return (High → Low)" },
      { value: "chg_desc", label: "Sort: 1D Change (High → Low)" },
      { value: "range_desc", label: "Sort: 52W Position (Near High)" },
      { value: "pe_desc", label: "Sort: P/E Ratio (High → Low)" },
      { value: "pe_asc", label: "Sort: P/E Ratio (Low → High)" },
      { value: "div_desc", label: "Sort: Div Yield (High → Low)" },
      { value: "beta_desc", label: "Sort: Beta (High → Low)" },
      { value: "price_desc", label: "Sort: Price (High → Low)" },
      { value: "name_asc", label: "Sort: Name (A → Z)" },
      { value: "offhi_asc", label: "Sort: Off 52W Hi (Biggest Drop)" },
    ]
  },
  funds: {
    title: "🏦 WEEKEND Mutual Funds & ETFs Explorer",
    searchPlaceholder: "Filter ticker, fund name, family, category...",
    legendHtml: "<span>Name in</span> <strong>Red</strong> <span>= Expense &gt; 0.10%</span>",
    footerText: "Mutual Funds (MF · NAV) settle once daily after market close; ETFs trade intraday. Click any row to log a Buy, view charts, or open Morningstar/Yahoo links.",
    tabs: [
      { id: "category", label: "📂 Category" },
      { id: "family", label: "🏛️ Fund Family" },
      { id: "structure", label: "🏷️ Mutual Fund vs ETF" },
      { id: "expense", label: "💸 Expense Tier" },
      { id: "geo", label: "🌍 Geography" },
      { id: "watchlist", label: "★ Watchlist", isWatchlist: true }
    ],
    sorts: [
      { value: "aum_desc", label: "Sort: AUM (High → Low)" },
      { value: "er_asc", label: "Sort: Expense Fee (Low → High)" },
      { value: "er_desc", label: "Sort: Expense Fee (High → Low)" },
      { value: "ytd_desc", label: "Sort: YTD Return (High → Low)" },
      { value: "yld_desc", label: "Sort: Yield (High → Low)" },
      { value: "range_desc", label: "Sort: 52W Position (Near High)" },
      { value: "price_desc", label: "Sort: NAV / Price (High → Low)" },
      { value: "name_asc", label: "Sort: Name (A → Z)" }
    ]
  }
};

// --- Column Header Help Bubbles ---
const FIELD_HELP = {
  price: {
    title: "Price",
    text: "Latest share price (or last market close). Click the row for an interactive chart and Buy option."
  },
  chg: {
    title: "1D % (1-Day Change)",
    text: "Percentage price change during the most recent trading session compared to the prior close."
  },
  ytd: {
    title: "YTD % (Year-to-Date Return)",
    text: "Percentage price change from the start of the current calendar year through the latest close."
  },
  cap: {
    title: "Mkt Cap (Market Capitalization)",
    text: "Total market value of all outstanding shares (Share Price × Shares Outstanding). Mega Cap ≥ $200B."
  },
  pe: {
    title: "P/E (Price-to-Earnings Ratio)",
    text: "Share price divided by trailing 12-month earnings per share. Names turn Red when P/E > 30; N/A means negative earnings."
  },
  div: {
    title: "Div % (Dividend Yield)",
    text: "Annual cash dividends paid per share divided by the current share price. '—' means no regular dividend."
  },
  beta: {
    title: "Beta (Market Volatility)",
    text: "How sharply a stock moves compared to the S&P 500 (1.00). Below 1.00 is calmer/defensive; above 1.00 swings more than the market."
  },
  range52: {
    title: "52W Range (52-Week Low – High)",
    text: "Lowest and highest prices over the past year. The dot shows where today's price sits inside that range."
  },
  trend: {
    title: "Trend (1-Year Sparkline)",
    text: "Mini 1-year price curve colored green for positive YTD returns and red for negative YTD returns."
  },
  nav: {
    title: "NAV / Price",
    text: "ETFs trade intraday at live market price; Mutual Funds (MF) settle once daily after the 4:00 PM ET close at Net Asset Value (NAV)."
  },
  expense: {
    title: "Expense Fee (Annual Expense Ratio)",
    text: "Annual percentage deducted automatically from fund assets (also shown per $10,000 invested). Names turn Red when Expense > 0.10%."
  },
  yield: {
    title: "Yield & Payout Frequency",
    text: "Trailing 12-month dividend or interest yield, plus distribution schedule (Mo = Monthly, Qtr = Quarterly, Semi = Semi-Annual, Ann = Annual)."
  },
  aum: {
    title: "AUM (Assets Under Management)",
    text: "Total dollar value of all investor assets held inside the fund. Larger AUM generally means tighter spreads and lower closure risk."
  },
  holdings: {
    title: "Holdings",
    text: "Approximate number of individual stocks, bonds, or underlying funds inside the portfolio (higher = broader diversification)."
  },
offHigh: {
    title: "Off 52W Hi (% Below 52-Week High)",
    text: "How far today's price has fallen from its 52-week peak: (Price − 52W High) ÷ 52W High. Amber = -10% to -20% (correction); Red = -20%+ (bear drawdown)."
  },
  dist_mf: {
    title: "⚠️ Mutual Fund Distribution Quirk",
    text: "Mutual funds must distribute realized capital gains and dividends (often in December). On the ex-date, NAV drops dollar-for-dollar by the payout—even when total return is flat or positive—so price-only drop off the 52W high can look steeper than your actual return."
  },
  dist_covered_call: {
    title: "⚠️ Covered-Call / Option Income Quirk",
    text: "Option-income ETFs pay high monthly cash distributions and cap upside during rallies. Because payouts come out of share price, price-only drawdown off the 52W high understates total return when distributions are included."
  },
  dist_high_yield: {
    title: "⚠️ High-Yield Distribution Quirk",
    text: "High-yield equity, bond, and T-bill ETFs return a large share of gains as cash distributions. Share price drops on each ex-dividend date, making price-only drop off the 52W high look worse than total return."
  },
  value_trap_stock: {
    title: "⚠️ Large Drop — Value Trap Warning",
    text: "Down 25%+ from its 52-week high. A steep drop can make trailing P/E look cheap and inflate dividend yield purely because price fell. Check whether earnings guidance, revenue, or margins are deteriorating before treating this as a bargain."
  },
  value_trap_fund: {
    title: "⚠️ Large Drawdown Warning",
    text: "Down 25%+ from its 52-week high. Check whether this reflects a cyclical sector pullback, structural underperformance, or a large capital-gains distribution before buying the dip."
  },

};

// --- Persistent State ---
const STORAGE_KEYS = {
  stockWatchlist: "global_stocks_watchlist_v1",
  fundWatchlist: "global_funds_watchlist_v1",
  theme: "global_stocks_theme_v1",
  finnhub: "global_stocks_finnhub_key_v1"
};

const state = {
  assetMode: "stocks",            // stocks | funds
  stockGroupMode: "sector",
  fundGroupMode: "category",
  stockSortBy: "cap_desc",
  fundSortBy: "aum_desc",
  viewMode: "table",              // table | cards
  expandMode: "expand",           // expand | collapse
  collapsedGroups: new Set(),
  search: "",
  stockWatchlist: new Set(loadJSON(STORAGE_KEYS.stockWatchlist, [])),
  fundWatchlist: new Set(loadJSON(STORAGE_KEYS.fundWatchlist, [])),
  theme: localStorage.getItem(STORAGE_KEYS.theme) || "dark",
  activeDrawer: null              // { mode, ticker }
};

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function getActiveWatchlist() {
  return state.assetMode === "funds" ? state.fundWatchlist : state.stockWatchlist;
}

function getActiveGroupMode() {
  return state.assetMode === "funds" ? state.fundGroupMode : state.stockGroupMode;
}

function setActiveGroupMode(val) {
  if (state.assetMode === "funds") state.fundGroupMode = val;
  else state.stockGroupMode = val;
}

function getActiveSortBy() {
  return state.assetMode === "funds" ? state.fundSortBy : state.stockSortBy;
}

function setActiveSortBy(val) {
  if (state.assetMode === "funds") state.fundSortBy = val;
  else state.stockSortBy = val;
}

function saveWatchlist(mode = state.assetMode) {
  if (mode === "funds") {
    localStorage.setItem(STORAGE_KEYS.fundWatchlist, JSON.stringify([...state.fundWatchlist]));
  } else {
    localStorage.setItem(STORAGE_KEYS.stockWatchlist, JSON.stringify([...state.stockWatchlist]));
  }
  updateWatchlistCount();
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// --- Formatting & Visual Helpers ---
function formatCap(valB) {
  if (typeof valB !== "number" || !Number.isFinite(valB)) return "—";
  if (valB >= 1000) return "$" + (valB / 1000).toFixed(2) + "T";
  if (valB < 1) return "$" + Math.round(valB * 1000) + "M";
  return "$" + valB.toLocaleString("en-US", { maximumFractionDigits: 1 }) + "B";
}

function formatPrice(price) {
  if (typeof price !== "number" || !Number.isFinite(price)) return "—";
  return "$" + price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatCompactPrice(val) {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  if (val >= 1000) return "$" + Math.round(val).toLocaleString("en-US");
  if (val >= 100) return "$" + val.toFixed(0);
  return "$" + val.toFixed(2);
}

function formatPE(pe) {
  if (typeof pe !== "number" || !Number.isFinite(pe)) return "N/A";
  return pe.toFixed(1) + "x";
}

function formatER(er) {
  if (typeof er !== "number" || !Number.isFinite(er)) return "—";
  if (er === 0) return "0.00%";
  if (er < 0.1 && Math.round(er * 1000) % 10 !== 0) return er.toFixed(3) + "%";
  return er.toFixed(2) + "%";
}

function formatFeePer10k(er) {
  if (typeof er !== "number" || !Number.isFinite(er)) return "";
  const dollars = er * 100;
  if (dollars === 0) return "$0 / $10k";
  if (dollars < 10 && Math.abs(dollars - Math.round(dollars)) > 0.05) {
    return "$" + dollars.toFixed(2) + " / $10k";
  }
  return "$" + Math.round(dollars) + " / $10k";
}

function formatSignedPct(val, decimals = 1) {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  return (val >= 0 ? "+" : "") + val.toFixed(decimals) + "%";
}

function isHighPE(stock) {
  return typeof stock.pe === "number" && stock.pe > 30;
}

function isHighER(fund) {
  return typeof fund.er === "number" && fund.er > 0.10;
}

function getRangePct(item) {
  if (typeof item.lo !== "number" || typeof item.hi !== "number" || item.hi <= item.lo) return 50;
  return Math.max(0, Math.min(100, ((item.price - item.lo) / (item.hi - item.lo)) * 100));
}

function renderRangeBar(item) {
  const pct = getRangePct(item);
  const offHigh = item.hi > 0 ? ((item.price - item.hi) / item.hi) * 100 : 0;
  const tip = item.hi <= item.lo
    ? `Stable NAV at ${formatPrice(item.price)}`
    : `52W: ${formatPrice(item.lo)} – ${formatPrice(item.hi)} (${pct.toFixed(0)}% of range · ${offHigh.toFixed(1)}% from 52W high)`;

  return `
    <div class="range-cell" title="${escapeHtml(tip)}">
      <div class="range-track">
        <div class="range-fill" style="width:${pct.toFixed(1)}%;"></div>
        <div class="range-dot" style="left:${pct.toFixed(1)}%;"></div>
      </div>
      <div class="range-labels">
        <span>${formatCompactPrice(item.lo)}</span>
        <span>${formatCompactPrice(item.hi)}</span>
      </div>
    </div>
  `;
}



function getOffHighPct(item) {
  if (typeof item.price !== "number" || typeof item.hi !== "number" || item.hi <= 0) return null;
  if (typeof item.lo === "number" && item.hi <= item.lo) return 0;
  const pct = ((item.price - item.hi) / item.hi) * 100;
  return pct > 0 ? 0 : pct;
}

function getFundDistQuirk(f) {
  if (f.category === "Option Income / Covered Call") return "dist_covered_call";
  if (f.type === "Mutual Fund" && f.mgmt !== "Money Market") return "dist_mf";
  if (f.type === "ETF" && typeof f.yld === "number" && f.yld >= 4.0) return "dist_high_yield";
  return null;
}

function renderOffHighCell(item, isFund = false) {
  const off = getOffHighPct(item);
  if (off === null) return "—";

  let cls = "off-hi-mild";
  if (off <= -20) cls = "off-hi-deep";
  else if (off <= -10) cls = "off-hi-warn";

  const label = Math.abs(off) < 0.05 ? "0.0%" : `${off.toFixed(1)}%`;
  const isDeepDrop = off <= VALUE_TRAP_DROP_PCT;
  const quirkKey = isFund ? getFundDistQuirk(item) : null;

  let iconHtml = "";
  if (isDeepDrop && quirkKey) {
    iconHtml = `<span class="trap-warn" data-help="${quirkKey}" data-help-extra="value_trap_fund" aria-label="Drawdown and distribution warning">⚠️</span>`;
  } else if (isDeepDrop) {
    const trapKey = isFund ? "value_trap_fund" : "value_trap_stock";
    iconHtml = `<span class="trap-warn" data-help="${trapKey}" aria-label="Value trap warning">⚠️</span>`;
  } else if (quirkKey) {
    iconHtml = `<span class="trap-warn" data-help="${quirkKey}" aria-label="Distribution quirk note">⚠️</span>`;
  }

  return `<span class="off-hi-wrap">${iconHtml}<span class="${cls}">${label}</span></span>`;
}


// Uses real 1Y sparkline points from market_data.js when available; falls back to modeled curve
function renderSparkline(item, width = 82, height = 24) {
  const padY = 3;
  const padX = 2;
  const usableW = width - padX * 2;
  const usableH = height - padY * 2;
  const color = item.ytd > 0.5 ? "var(--positive)" : (item.ytd < -0.5 ? "var(--negative)" : "var(--text-muted)");

  if (Array.isArray(item.spark) && item.spark.length >= 2) {
    const pts = item.spark;
    const minP = Math.min(...pts);
    const maxP = Math.max(...pts);

    if (maxP - minP < 0.005) {
      const midY = (height / 2).toFixed(1);
      return `
        <svg class="sparkline-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="Stable 1Y trend">
          <line x1="${padX}" y1="${midY}" x2="${width - padX}" y2="${midY}" stroke="var(--text-muted)" stroke-width="1.6" stroke-dasharray="3,2" />
          <circle cx="${width - padX}" cy="${midY}" r="2.2" fill="var(--text-muted)" />
        </svg>
      `;
    }

    const pSpan = maxP - minP;
    const coords = pts.map((v, idx) => [
      padX + (idx / (pts.length - 1)) * usableW,
      padY + (1 - (v - minP) / pSpan) * usableH
    ]);
    const lineStr = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const [lastX, lastY] = coords[coords.length - 1];

    return `
      <svg class="sparkline-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="1Y Trend ${formatSignedPct(item.ytd)}">
        <polyline fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${lineStr}" />
        <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="2.3" fill="${color}" />
      </svg>
    `;
  }

  if (Math.abs(item.hi - item.lo) < 0.02) {
    const midY = (height / 2).toFixed(1);
    return `
      <svg class="sparkline-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="Stable trend">
        <line x1="${padX}" y1="${midY}" x2="${width - padX}" y2="${midY}" stroke="var(--text-muted)" stroke-width="1.6" stroke-dasharray="3,2" />
        <circle cx="${width - padX}" cy="${midY}" r="2.2" fill="var(--text-muted)" />
      </svg>
    `;
  }

  let seed = 0;
  for (let i = 0; i < item.ticker.length; i++) {
    seed = (seed * 31 + item.ticker.charCodeAt(i)) % 997;
  }

  const rawStart = item.price / (1 + (item.ytd || 0) / 100);
  const start = Math.max(item.lo, Math.min(item.hi, rawStart));
  const end = item.price;
  const span = item.hi - item.lo;
  const steps = 9;
  const pts = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    let val = start + (end - start) * t;
    if (i > 0 && i < steps) {
      const wave1 = Math.sin(t * Math.PI * 2.2 + (seed % 7)) * span * 0.14;
      const wave2 = Math.cos(t * Math.PI * 4.1 + (seed % 5)) * span * 0.06;
      const envelope = Math.sin(t * Math.PI);
      val += (wave1 + wave2) * envelope;
    }
    pts.push(Math.max(item.lo, Math.min(item.hi, val)));
  }

  if ((item.hi - end) / span > 0.55) {
    pts[5] = item.hi * 0.985;
    pts[6] = (pts[5] + end) * 0.54;
  }

  const minP = Math.min(...pts);
  const maxP = Math.max(...pts);
  const pSpan = maxP - minP || 1;
  const coords = pts.map((v, idx) => [
    padX + (idx / steps) * usableW,
    padY + (1 - (v - minP) / pSpan) * usableH
  ]);

  const lineStr = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const [lastX, lastY] = coords[coords.length - 1];

  return `
    <svg class="sparkline-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="1Y Trend ${formatSignedPct(item.ytd)}">
      <polyline fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${lineStr}" />
      <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="2.3" fill="${color}" />
    </svg>
  `;
}

function getCapTier(capB) {
  if (capB >= 200) return "Mega Cap ($200B+)";
  if (capB >= 10) return "Large Cap ($10B – $200B)";
  return "Mid Cap ($2B – $10B)";
}

function getExpenseTier(er) {
  if (er === 0) return "Zero Fee (0.00%)";
  if (er <= 0.05) return "Ultra-Low (0.01% – 0.05%)";
  if (er <= 0.20) return "Low Cost (0.06% – 0.20%)";
  if (er <= 0.40) return "Moderate (0.21% – 0.40%)";
  return "Higher Fee (> 0.40%)";
}

function getStockLinks(s) {
  const yahooSym = s.yahoo || s.ticker;
  const finvizSym = s.finviz || s.ticker;
  const gfExch = s.exchange === "OTC" ? "OTCMKTS" : s.exchange;
  const newsQuery = encodeURIComponent(`${s.name} ${s.ticker} stock`);

  return {
    yahoo: `https://finance.yahoo.com/quote/${encodeURIComponent(yahooSym)}`,
    google: `https://www.google.com/finance/quote/${encodeURIComponent(s.ticker)}:${encodeURIComponent(gfExch)}`,
    tradingview: `https://www.tradingview.com/symbols/${encodeURIComponent(s.tv)}/`,
    morningstar: `https://www.morningstar.com/search?query=${encodeURIComponent(s.ticker)}`,
    seekingalpha: `https://seekingalpha.com/symbol/${encodeURIComponent(s.ticker)}`,
    finviz: s.exchange === "NYSE" || s.exchange === "NASDAQ"
      ? `https://finviz.com/quote.ashx?t=${encodeURIComponent(finvizSym)}`
      : null,
    news: `https://news.google.com/search?q=${newsQuery}`,
    ir: s.ir || null
  };
}

function getFundLinks(f) {
  const isMF = f.type === "Mutual Fund";
  const gfExch = isMF ? "MUTF" : (f.exchange === "CBOE" ? "BATS" : f.exchange);
  const tickerLower = f.ticker.toLowerCase();
  const newsQuery = encodeURIComponent(`${f.name} ${f.ticker} fund`);

  return {
    yahoo: `https://finance.yahoo.com/quote/${encodeURIComponent(f.ticker)}`,
    yahooChart: `https://finance.yahoo.com/chart/${encodeURIComponent(f.ticker)}`,
    google: `https://www.google.com/finance/quote/${encodeURIComponent(f.ticker)}:${encodeURIComponent(gfExch)}`,
    morningstar: `https://www.morningstar.com/search?query=${encodeURIComponent(f.ticker)}`,
    stockanalysis: isMF
      ? `https://stockanalysis.com/quote/mutf/${encodeURIComponent(tickerLower)}/`
      : `https://stockanalysis.com/etf/${encodeURIComponent(tickerLower)}/`,
    tradingview: f.tv ? `https://www.tradingview.com/symbols/${encodeURIComponent(f.tv)}/` : null,
    finviz: !isMF ? `https://finviz.com/quote.ashx?t=${encodeURIComponent(f.ticker)}` : null,
    news: `https://news.google.com/search?q=${newsQuery}`,
    issuer: f.url || null
  };
}

// --- Grouping & Sorting ---
function getGroupKey(item) {
  const gMode = getActiveGroupMode();
  if (gMode === "watchlist") {
    return state.assetMode === "funds" ? "My Fund Watchlist" : "My Stock Watchlist";
  }

  if (state.assetMode === "stocks") {
    switch (gMode) {
      case "sector": return item.sector;
      case "cap": return getCapTier(item.capB);
      case "style": return item.style;
      case "geo": return item.geo;
      case "theme": return item.theme;
      default: return item.sector;
    }
  } else {
    switch (gMode) {
      case "category": return item.category;
      case "family": return item.family;
      case "structure": return item.type === "Mutual Fund" ? `Mutual Funds — ${item.mgmt} (EOD NAV)` : `ETFs — ${item.mgmt} (Intraday)`;
      case "expense": return getExpenseTier(item.er);
      case "geo": return item.geo;
      default: return item.category;
    }
  }
}

function getSubgroupLabel(item) {
  const gMode = getActiveGroupMode();
  if (state.assetMode === "stocks") {
    switch (gMode) {
      case "sector": return item.sub;
      case "cap": return `${item.sector} · ${item.sub}`;
      case "style": return `${item.sector} · ${item.country}`;
      case "geo": return `${item.country} · ${item.sector}`;
      default: return `${item.sector} · ${item.sub}`;
    }
  } else {
    switch (gMode) {
      case "category": return `${item.family} · ${item.sub}`;
      case "family": return `${item.category} · ${item.sub}`;
      case "structure": return `${item.family} · ${item.category}`;
      case "expense": return `${item.family} · ${item.category}`;
      default: return `${item.family} · ${item.category}`;
    }
  }
}

function sortItems(list) {
  const arr = [...list];
  const by = getActiveSortBy();

  if (state.assetMode === "stocks") {
    arr.sort((a, b) => {
      if (by === "cap_desc") return (b.capB ?? 0) - (a.capB ?? 0);
      if (by === "ytd_desc") return (b.ytd ?? -9999) - (a.ytd ?? -9999);
      if (by === "chg_desc") return (b.chg ?? -9999) - (a.chg ?? -9999);
      if (by === "range_desc") return getRangePct(b) - getRangePct(a);
      if (by === "offhi_asc") return (getOffHighPct(a) ?? 999) - (getOffHighPct(b) ?? 999);
      if (by === "pe_desc") return (b.pe ?? -1) - (a.pe ?? -1);
      if (by === "pe_asc") return (a.pe ?? 999999) - (b.pe ?? 999999);
      if (by === "div_desc") return (b.div ?? 0) - (a.div ?? 0);
      if (by === "beta_desc") return (b.beta ?? 0) - (a.beta ?? 0);
      if (by === "price_desc") return (b.price ?? 0) - (a.price ?? 0);
      if (by === "name_asc") return a.name.localeCompare(b.name);
      return 0;
    });
  } else {
    arr.sort((a, b) => {
      if (by === "aum_desc") return (b.aumB ?? 0) - (a.aumB ?? 0);
      if (by === "er_asc") return (a.er ?? 99) - (b.er ?? 99) || (b.aumB ?? 0) - (a.aumB ?? 0);
      if (by === "er_desc") return (b.er ?? -1) - (a.er ?? -1) || (b.aumB ?? 0) - (a.aumB ?? 0);
      if (by === "ytd_desc") return (b.ytd ?? -9999) - (a.ytd ?? -9999);
      if (by === "yld_desc") return (b.yld ?? 0) - (a.yld ?? 0);
      if (by === "range_desc") return getRangePct(b) - getRangePct(a);
      if (by === "offhi_asc") return (getOffHighPct(a) ?? 999) - (getOffHighPct(b) ?? 999);
      if (by === "price_desc") return (b.price ?? 0) - (a.price ?? 0);
      if (by === "name_asc") return a.name.localeCompare(b.name);
      return 0;
    });
  }
  return arr;
}

function getFilteredItems() {
  const source = state.assetMode === "funds" ? DATA_FUNDS : DATA_STOCKS;
  const watchlist = getActiveWatchlist();
  const gMode = getActiveGroupMode();
  const q = state.search.trim().toLowerCase();

  return source.filter((item) => {
    if (gMode === "watchlist" && !watchlist.has(item.ticker)) return false;
    if (!q) return true;
    const hay = state.assetMode === "stocks"
      ? `${item.ticker} ${item.name} ${item.sector} ${item.sub} ${item.style} ${item.geo} ${item.country} ${item.theme}`.toLowerCase()
      : `${item.ticker} ${item.name} ${item.family} ${item.category} ${item.sub} ${item.type} ${item.mgmt} ${item.geo} ${item.desc}`.toLowerCase();
    return hay.includes(q);
  });
}

function groupItems(list) {
  const map = new Map();
  for (const item of list) {
    const key = getGroupKey(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }

  const orderedKeys = [...map.keys()];
  const gMode = getActiveGroupMode();

  if (state.assetMode === "stocks" && gMode === "cap") {
    const capOrder = ["Mega Cap ($200B+)", "Large Cap ($10B – $200B)", "Mid Cap ($2B – $10B)"];
    orderedKeys.sort((a, b) => capOrder.indexOf(a) - capOrder.indexOf(b));
  } else if (state.assetMode === "funds" && gMode === "expense") {
    const erOrder = [
      "Zero Fee (0.00%)",
      "Ultra-Low (0.01% – 0.05%)",
      "Low Cost (0.06% – 0.20%)",
      "Moderate (0.21% – 0.40%)",
      "Higher Fee (> 0.40%)"
    ];
    orderedKeys.sort((a, b) => erOrder.indexOf(a) - erOrder.indexOf(b));
  } else if (state.assetMode === "funds" && gMode === "structure") {
    const stOrder = [
      "Mutual Funds — Index (EOD NAV)",
      "Mutual Funds — Active (EOD NAV)",
      "Mutual Funds — Money Market (EOD NAV)",
      "ETFs — Index (Intraday)",
      "ETFs — Active (Intraday)"
    ];
    orderedKeys.sort((a, b) => {
      const ia = stOrder.indexOf(a);
      const ib = stOrder.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  } else {
    orderedKeys.sort((a, b) => a.localeCompare(b));
  }

  return orderedKeys.map((key) => ({
    name: key,
    id: "grp-" + key.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    items: sortItems(map.get(key))
  }));
}

// --- Rendering Chrome (Tabs, Sort, Toggles) ---
function renderModeChrome() {
  const cfg = MODE_CONFIG[state.assetMode];
  const gMode = getActiveGroupMode();
  const watchlistSize = getActiveWatchlist().size;

  document.getElementById("page-title").textContent = cfg.title;
  document.title = cfg.title.replace(/^[^\w]+/, "");
  document.getElementById("cyan-legend").innerHTML = cfg.legendHtml;
  document.getElementById("search-input").placeholder = cfg.searchPlaceholder;
  document.getElementById("footer-note").textContent = cfg.footerText;

  const tabsEl = document.getElementById("group-tabs");
  tabsEl.innerHTML = cfg.tabs.map((t) => `
    <button class="tab-btn ${gMode === t.id ? "active" : ""}" data-group="${t.id}" type="button">
      ${t.label}${t.isWatchlist ? ` <span class="tab-count" id="watchlist-count">${watchlistSize}</span>` : ""}
    </button>
  `).join("");

  const sortEl = document.getElementById("sort-select");
  const curSort = getActiveSortBy();
  sortEl.innerHTML = cfg.sorts.map((opt) => `
    <option value="${opt.value}" ${curSort === opt.value ? "selected" : ""}>${opt.label}</option>
  `).join("");

  const fetchBtn = document.getElementById("btn-fetch-live");
  fetchBtn.textContent = state.assetMode === "funds" ? "🔄 Refresh Live ETF Quotes" : "🔄 Refresh US Quotes";
}

function updateWatchlistCount() {
  const badge = document.getElementById("watchlist-count");
  if (badge) badge.textContent = String(getActiveWatchlist().size);
}

function syncToggleButtons() {
  document.getElementById("btn-expand-all").classList.toggle("active", state.expandMode === "expand");
  document.getElementById("btn-collapse-all").classList.toggle("active", state.expandMode === "collapse");
  document.getElementById("btn-view-table").classList.toggle("active", state.viewMode === "table");
  document.getElementById("btn-view-cards").classList.toggle("active", state.viewMode === "cards");
  document.getElementById("btn-mode-stocks").classList.toggle("active", state.assetMode === "stocks");
  document.getElementById("btn-mode-funds").classList.toggle("active", state.assetMode === "funds");
}

// --- Stock Renderers ---
function renderStocksTable(items) {
  const rows = items.map((s) => {
    const watched = state.stockWatchlist.has(s.ticker);
    const highPE = isHighPE(s);
    const chgCls = s.chg >= 0 ? "pos" : "neg";
    const ytdCls = s.ytd >= 0 ? "pos" : "neg";

    return `
      <tr data-open-ticker="${escapeHtml(s.ticker)}">
        <td class="col-star">
          <button type="button" class="star-btn ${watched ? "watched" : ""}" data-star-ticker="${escapeHtml(s.ticker)}" title="${watched ? "Remove from Watchlist" : "Add to Watchlist"}">${watched ? "★" : "☆"}</button>
        </td>
        <td>
          <div class="ticker-stack">
            <span class="ticker-badge">${escapeHtml(s.ticker)}</span>
            <span class="exchange-sub">${escapeHtml(s.exchange)}</span>
          </div>
        </td>
        <td>
          <span class="stock-name ${highPE ? "pe-high" : ""}">${escapeHtml(s.name)}</span>
          <div class="subgroup-tag">${escapeHtml(getSubgroupLabel(s))}</div>
        </td>
        <td class="num"><strong>${formatPrice(s.price)}</strong></td>
        <td class="num ${chgCls}">${formatSignedPct(s.chg, 2)}</td>
        <td class="num ${ytdCls}">${formatSignedPct(s.ytd, 1)}</td>
        <td class="num">${formatCap(s.capB)}</td>
        <td class="num" style="${highPE ? "color: var(--pe-high); font-weight: 700;" : ""}">${formatPE(s.pe)}</td>
        <td class="num">${s.div > 0 ? s.div.toFixed(2) + "%" : "—"}</td>
        <td class="num">${typeof s.beta === "number" ? s.beta.toFixed(2) : "—"}</td>
        <td>${renderRangeBar(s)}</td>
      <td class="num">${renderOffHighCell(s, false)}</td>
        <td class="trend-cell">${renderSparkline(s)}</td>
      </tr>
    `;
  }).join("");

  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th class="col-star" title="Watchlist">★</th>
            <th>Ticker</th>
            <th>Company &amp; Subgroup</th>
            <th class="num help-th" data-help="price"><span>Price</span></th>
            <th class="num help-th" data-help="chg"><span>1D %</span></th>
            <th class="num help-th" data-help="ytd"><span>YTD %</span></th>
            <th class="num help-th" data-help="cap"><span>Mkt Cap</span></th>
            <th class="num help-th" data-help="pe"><span>P/E</span></th>
            <th class="num help-th" data-help="div"><span>Div %</span></th>
            <th class="num help-th" data-help="beta"><span>Beta</span></th>
            <th class="help-th" data-help="range52"><span>52W Range</span></th>
          <th class="num help-th" data-help="offHigh"><span>Off 52W Hi</span></th>
            <th class="center help-th" data-help="trend"><span>Trend</span></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderStocksCards(items) {
  const cards = items.map((s) => {
    const watched = state.stockWatchlist.has(s.ticker);
    const highPE = isHighPE(s);
    const links = getStockLinks(s);
    const chgCls = s.chg >= 0 ? "pos" : "neg";
    const ytdCls = s.ytd >= 0 ? "pos" : "neg";
    const betaText = typeof s.beta === "number" ? `· β${s.beta.toFixed(1)}` : "";

    return `
      <article class="stock-card" data-open-ticker="${escapeHtml(s.ticker)}">
        <div class="card-top">
          <div class="card-title-wrap">
            <button type="button" class="star-btn ${watched ? "watched" : ""}" data-star-ticker="${escapeHtml(s.ticker)}" title="${watched ? "Remove from Watchlist" : "Add to Watchlist"}">${watched ? "★" : "☆"}</button>
            <div class="card-name-block">
              <div>
                <span class="ticker-badge">${escapeHtml(s.ticker)}</span>
                <span class="exchange-tag">${escapeHtml(s.exchange)}</span>
              </div>
              <span class="stock-name ${highPE ? "pe-high" : ""}" title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</span>
              <div class="subgroup-tag">${escapeHtml(getSubgroupLabel(s))}</div>
            </div>
          </div>
          <div class="card-price-block">
            <div class="card-price">${formatPrice(s.price)}</div>
            <div class="${chgCls}" style="font-size: 0.8rem;">${formatSignedPct(s.chg, 2)}</div>
          </div>
        </div>

        <div class="card-metrics">
          <div class="metric-box">Mkt Cap<strong>${formatCap(s.capB)}</strong></div>
          <div class="metric-box">P/E Ratio<strong style="${highPE ? "color: var(--pe-high);" : ""}">${formatPE(s.pe)}</strong></div>
          <div class="metric-box">YTD / Beta<strong class="${ytdCls}">${formatSignedPct(s.ytd, 1)} <span style="color:var(--text-muted);font-weight:500;">${betaText}</span></strong></div>
        </div>

        <div class="card-range-row">
          <div style="flex:1;">${renderRangeBar(s)}</div>
          <div>${renderSparkline(s, 72, 22)}</div>
        </div>


        <div class="card-links">
          <button type="button" class="mini-link buy-mini-btn" data-buy-ticker="${escapeHtml(s.ticker)}" data-buy-mode="stocks">Buy</button>
          <a class="mini-link" href="${links.yahoo}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Yahoo</a>
          <a class="mini-link" href="${links.google}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Google</a>
          <a class="mini-link" href="${links.tradingview}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Trading</a>
          <a class="mini-link" href="${links.morningstar}" target="_blank" rel="noopener noreferrer" data-ext-link="1">M★</a>
          <a class="mini-link" href="${links.finviz || "https://finviz.com"}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Finviz</a>
          <a class="mini-link" href="${links.news}" target="_blank" rel="noopener noreferrer" data-ext-link="1">News</a>
          ${links.ir ? `<a class="mini-link buy-mini-btn" href="${links.ir}" target="_blank" rel="noopener noreferrer" data-ext-link="1">HOME</a>` : ""}
        </div>
      </article>
    `;
  }).join("");

  return `<div class="cards-grid">${cards}</div>`;
}

// --- Fund Renderers ---
function renderFundsTable(items) {
  const rows = items.map((f) => {
    const watched = state.fundWatchlist.has(f.ticker);
    const highER = isHighER(f);
    const isMF = f.type === "Mutual Fund";
    const ytdCls = f.ytd >= 0 ? "pos" : "neg";
    const erClass = f.er === 0 ? "er-zero" : "";
    const erStyle = highER ? "color: var(--pe-high); font-weight: 700;" : "";

    return `
      <tr data-open-ticker="${escapeHtml(f.ticker)}">
        <td class="col-star">
          <button type="button" class="star-btn ${watched ? "watched" : ""}" data-star-ticker="${escapeHtml(f.ticker)}" title="${watched ? "Remove from Watchlist" : "Add to Watchlist"}">${watched ? "★" : "☆"}</button>
        </td>
        <td>
          <div class="ticker-stack">
            <span class="ticker-badge">${escapeHtml(f.ticker)}</span>
            <span class="fund-type-badge ${isMF ? "mf" : "etf"}" title="${isMF ? "Mutual Fund — End-of-Day NAV" : "ETF — Trades intraday"}">${isMF ? "MF · NAV" : "ETF · Live"}</span>
          </div>
        </td>
        <td>
          <span class="stock-name ${highER ? "pe-high" : ""}">${escapeHtml(f.name)}</span>
          <div class="subgroup-tag">${escapeHtml(getSubgroupLabel(f))}</div>
        </td>
        <td class="num">
          <strong>${formatPrice(f.price)}</strong>
          <div class="cell-sub">${isMF ? "EOD NAV" : escapeHtml(f.exchange)}</div>
        </td>
        <td class="num">
          <strong class="${erClass}" style="${erStyle}">${formatER(f.er)}</strong>
          <div class="cell-sub">${formatFeePer10k(f.er)}</div>
        </td>
        <td class="num ${ytdCls}">${formatSignedPct(f.ytd, 1)}</td>
        <td class="num">
          <strong>${f.yld > 0 ? f.yld.toFixed(2) + "%" : "—"}</strong>
          <div class="cell-sub">${escapeHtml(f.freq || "—")}</div>
        </td>
        <td class="num">${formatCap(f.aumB)}</td>
        <td class="num">${escapeHtml(f.hold || "—")}</td>
        <td>${renderRangeBar(f)}</td>
      <td class="num">${renderOffHighCell(f, true)}</td>
        <td class="trend-cell">${renderSparkline(f)}</td>
      </tr>
    `;
  }).join("");

  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th class="col-star" title="Watchlist">★</th>
            <th>Ticker</th>
            <th>Fund Name &amp; Strategy</th>
            <th class="num help-th" data-help="nav"><span>NAV / Price</span></th>
            <th class="num help-th" data-help="expense"><span>Expense Fee</span></th>
            <th class="num help-th" data-help="ytd"><span>YTD %</span></th>
            <th class="num help-th" data-help="yield"><span>Yield</span></th>
            <th class="num help-th" data-help="aum"><span>AUM</span></th>
            <th class="num help-th" data-help="holdings"><span>Holdings</span></th>
            <th class="help-th" data-help="range52"><span>52W Range</span></th>
          <th class="num help-th" data-help="offHigh"><span>Off 52W Hi</span></th>
            <th class="center help-th" data-help="trend"><span>Trend</span></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderFundsCards(items) {
  const cards = items.map((f) => {
    const watched = state.fundWatchlist.has(f.ticker);
    const highER = isHighER(f);
    const isMF = f.type === "Mutual Fund";
    const links = getFundLinks(f);
    const ytdCls = f.ytd >= 0 ? "pos" : "neg";

    return `
      <article class="stock-card" data-open-ticker="${escapeHtml(f.ticker)}">
        <div class="card-top">
          <div class="card-title-wrap">
            <button type="button" class="star-btn ${watched ? "watched" : ""}" data-star-ticker="${escapeHtml(f.ticker)}" title="${watched ? "Remove from Watchlist" : "Add to Watchlist"}">${watched ? "★" : "☆"}</button>
            <div class="card-name-block">
              <div>
                <span class="ticker-badge">${escapeHtml(f.ticker)}</span>
                <span class="fund-type-badge ${isMF ? "mf" : "etf"}">${isMF ? "MF · NAV" : "ETF · Live"}</span>
              </div>
              <span class="stock-name ${highER ? "pe-high" : ""}" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
              <div class="subgroup-tag">${escapeHtml(getSubgroupLabel(f))}</div>
            </div>
          </div>
          <div class="card-price-block">
            <div class="card-price">${formatPrice(f.price)}</div>
            <div class="${ytdCls}" style="font-size: 0.78rem;">YTD ${formatSignedPct(f.ytd, 1)}</div>
          </div>
        </div>

        <div class="card-metrics">
          <div class="metric-box">Expense Fee<strong class="${f.er === 0 ? "er-zero" : ""}" style="${highER ? "color: var(--pe-high);" : ""}">${formatER(f.er)}</strong></div>
          <div class="metric-box">AUM / Hold<strong>${formatCap(f.aumB)} <span style="color:var(--text-muted);font-weight:500;">· ${escapeHtml(f.hold)}</span></strong></div>
          <div class="metric-box">Yield (${escapeHtml(f.freq)})<strong>${f.yld > 0 ? f.yld.toFixed(2) + "%" : "—"}</strong></div>
        </div>

        <div class="card-range-row">
          <div style="flex:1;">${renderRangeBar(f)}</div>
          <div>${renderSparkline(f, 72, 22)}</div>
        </div>

        <div class="card-links">
          <button type="button" class="mini-link buy-mini-btn" data-buy-ticker="${escapeHtml(f.ticker)}" data-buy-mode="funds">Buy</button>
          <a class="mini-link" href="${links.yahoo}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Yahoo</a>
          <a class="mini-link" href="${links.google}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Google</a>
          ${links.tradingview
            ? `<a class="mini-link" href="${links.tradingview}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Trading</a>`
            : `<a class="mini-link" href="${links.yahooChart}" target="_blank" rel="noopener noreferrer" data-ext-link="1">NAV</a>`}
          <a class="mini-link" href="${links.morningstar}" target="_blank" rel="noopener noreferrer" data-ext-link="1">M★</a>
          <a class="mini-link" href="${links.finviz || "https://finviz.com"}" target="_blank" rel="noopener noreferrer" data-ext-link="1">Finviz</a>
          <a class="mini-link" href="${links.news}" target="_blank" rel="noopener noreferrer" data-ext-link="1">News</a>
          ${links.issuer ? `<a class="mini-link buy-mini-btn" href="${links.issuer}" target="_blank" rel="noopener noreferrer" data-ext-link="1">HOME</a>` : ""}
        </div>
      </article>
    `;
  }).join("");

  return `<div class="cards-grid">${cards}</div>`;
}

// --- Master Render ---
function renderAll() {
  syncToggleButtons();
  updateWatchlistCount();

  const source = state.assetMode === "funds" ? DATA_FUNDS : DATA_STOCKS;
  const pillsRoot = document.getElementById("jump-pills");
  const groupsRoot = document.getElementById("groups-root");
  const subtitle = document.getElementById("summary-subtitle");
  const updatedText = typeof MARKET_DATA_UPDATED === "string" && MARKET_DATA_UPDATED.trim()
    ? MARKET_DATA_UPDATED
    : "Dec 2026 (static)";
  const updatedTag = `Updated ${updatedText}`;
  const updatedBadge = document.getElementById("last-updated-badge");
  if (updatedBadge) updatedBadge.textContent = `🕒 ${updatedTag}`;

  if (DATA_STOCKS.length === 0 && DATA_FUNDS.length === 0) {
    pillsRoot.innerHTML = "";
    subtitle.textContent = "Data file not loaded";
    groupsRoot.innerHTML = `
      <div class="empty-state">
        <h3>market_data.js not found</h3>
        <p style="margin-top:8px;">Make sure <code>&lt;script src="market_data.js"&gt;&lt;/script&gt;</code> is placed above <code>global_stocks_explorer.js</code> in your HTML file, and run <code>update_market_data.py</code> (or copy <code>stockprice.js</code> to <code>market_data.js</code> as a starter).</p>
      </div>
    `;
    return;
  }

  const filtered = getFilteredItems();
  const groups = groupItems(filtered);
  const gMode = getActiveGroupMode();

  if (state.assetMode === "stocks") {
    subtitle.textContent = `${filtered.length} of ${source.length} stocks shown · ${state.stockWatchlist.size} in Watchlist · ${updatedTag}`;
  } else {
    const mfCount = filtered.filter((f) => f.type === "Mutual Fund").length;
    const etfCount = filtered.length - mfCount;
    subtitle.textContent = `${filtered.length} of ${source.length} funds shown (${mfCount} Mutual Funds · ${etfCount} ETFs) · ${state.fundWatchlist.size} in Watchlist · ${updatedTag}`;
  }

  if (groups.length === 0) {
    pillsRoot.innerHTML = "";
    groupsRoot.innerHTML = gMode === "watchlist"
      ? `<div class="empty-state"><h3>Your ${state.assetMode === "funds" ? "Fund" : "Stock"} Watchlist is empty</h3><p style="margin-top:6px;">Click the ☆ star on the far left of any item in another tab to pin it here.</p></div>`
      : `<div class="empty-state"><h3>No matching ${state.assetMode === "funds" ? "funds" : "stocks"} found</h3><p style="margin-top:6px;">Try clearing your search filter.</p></div>`;
    return;
  }

  pillsRoot.innerHTML = groups.map((g) => `
    <button type="button" class="jump-pill" data-jump="${escapeHtml(g.id)}">
      ${escapeHtml(g.name)} (${g.items.length})
    </button>
  `).join("");

  groupsRoot.innerHTML = groups.map((g) => {
    const collapseKey = `${state.assetMode}::${gMode}::${g.name}`;
    const isCollapsed = state.collapsedGroups.has(collapseKey);

    let metaText;
    if (state.assetMode === "stocks") {
      const totalCapB = g.items.reduce((acc, item) => acc + (item.capB || 0), 0);
      metaText = `${g.items.length} stocks · Combined Cap ${formatCap(totalCapB)}`;
    } else {
      const totalAumB = g.items.reduce((acc, item) => acc + (item.aumB || 0), 0);
      const avgEr = g.items.reduce((acc, item) => acc + (item.er || 0), 0) / g.items.length;
      metaText = `${g.items.length} funds · Combined AUM ${formatCap(totalAumB)} · Avg Fee ${avgEr.toFixed(2)}%`;
    }

    let bodyHtml;
    if (state.assetMode === "stocks") {
      bodyHtml = state.viewMode === "table" ? renderStocksTable(g.items) : renderStocksCards(g.items);
    } else {
      bodyHtml = state.viewMode === "table" ? renderFundsTable(g.items) : renderFundsCards(g.items);
    }

    return `
      <section class="group-section ${isCollapsed ? "collapsed" : ""}" id="${escapeHtml(g.id)}">
        <button type="button" class="group-header" data-toggle-group="${escapeHtml(collapseKey)}">
          <span class="group-header-left">
            <span class="chevron">▼</span>
            <span>${escapeHtml(g.name)}</span>
          </span>
          <span class="group-meta">${metaText}</span>
        </button>
        <div class="group-body">${bodyHtml}</div>
      </section>
    `;
  }).join("");
}

// --- Expand / Collapse Helpers ---
function applyExpandCollapse(mode) {
  state.expandMode = mode;
  const gMode = getActiveGroupMode();
  const groups = groupItems(getFilteredItems());
  const prefix = `${state.assetMode}::${gMode}::`;

  for (const key of [...state.collapsedGroups]) {
    if (key.startsWith(prefix)) state.collapsedGroups.delete(key);
  }
  if (mode === "collapse") {
    for (const g of groups) {
      state.collapsedGroups.add(prefix + g.name);
    }
  }
  renderAll();
}

function toggleSingleGroup(collapseKey) {
  if (state.collapsedGroups.has(collapseKey)) {
    state.collapsedGroups.delete(collapseKey);
  } else {
    state.collapsedGroups.add(collapseKey);
  }

  const gMode = getActiveGroupMode();
  const groups = groupItems(getFilteredItems());
  const prefix = `${state.assetMode}::${gMode}::`;
  const allCollapsed = groups.length > 0 && groups.every((g) => state.collapsedGroups.has(prefix + g.name));
  const allExpanded = groups.every((g) => !state.collapsedGroups.has(prefix + g.name));
  if (allCollapsed) state.expandMode = "collapse";
  else if (allExpanded) state.expandMode = "expand";

  renderAll();
}

// --- Portfolio Bar inside Slide-Over Drawer ---
function renderDrawerPortfolioBar(ticker, mode) {
  const owned = window.PortfolioTracker ? window.PortfolioTracker.getOwnedSummary(ticker, mode) : null;
  if (!owned) {
    return `
      <div class="pf-owned-bar">
        <span style="color:var(--text-muted);">Not yet in your recorded purchases.</span>
        <button type="button" class="btn btn-primary" id="drawer-buy-btn" style="padding:5px 12px;">＋ Buy ${escapeHtml(ticker)}</button>
      </div>
    `;
  }
  const gCls = owned.gainDollar >= 0 ? "pos" : "neg";
  const sign = owned.gainDollar >= 0 ? "+" : "-";
  const pctSign = owned.gainPct >= 0 ? "+" : "";
  return `
    <div class="pf-owned-bar">
      <div>
        <strong>Owned:</strong> ${owned.shares.toLocaleString("en-US", { maximumFractionDigits: 4 })} sh (${owned.count} ${owned.count === 1 ? "lot" : "lots"}) ·
        Value <strong>${formatPrice(owned.value)}</strong>
        (<span class="${gCls}">${sign}$${Math.abs(owned.gainDollar).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${pctSign}${owned.gainPct.toFixed(1)}%</span>)
      </div>
      <div style="display:flex;gap:6px;">
        <button type="button" class="btn" id="drawer-status-btn" style="padding:5px 10px;">💼 Status</button>
        <button type="button" class="btn btn-primary" id="drawer-buy-btn" style="padding:5px 12px;">＋ Buy More</button>
      </div>
    </div>
  `;
}

function bindDrawerPortfolioButtons(ticker, mode) {
  const buyBtn = document.getElementById("drawer-buy-btn");
  if (buyBtn) {
    buyBtn.addEventListener("click", () => {
      if (window.PortfolioTracker) {
        window.PortfolioTracker.openBuyModal({ ticker, mode });
      } else {
        alert("portfolio_tracker.js is not loaded. Verify the file is in the same folder as global_stocks_explorer.html.");
      }
    });
  }
  const statusBtn = document.getElementById("drawer-status-btn");
  if (statusBtn) {
    statusBtn.addEventListener("click", () => {
      if (window.PortfolioTracker) window.PortfolioTracker.openStatusModal();
    });
  }
}

// --- Slide-Over Research & Chart Drawer ---
function openDrawer(ticker, mode = state.assetMode) {
  state.activeDrawer = { mode, ticker };
  if (mode === "funds") openFundDrawer(ticker);
  else openStockDrawer(ticker);
}

function openStockDrawer(ticker) {
  const s = DATA_STOCKS.find((item) => item.ticker === ticker);
  if (!s) return;

  const watched = state.stockWatchlist.has(s.ticker);
  const highPE = isHighPE(s);
  const links = getStockLinks(s);
  const tvTheme = state.theme === "light" ? "light" : "dark";
  const chgCls = s.chg >= 0 ? "pos" : "neg";
  const ytdCls = s.ytd >= 0 ? "pos" : "neg";
  const betaVal = typeof s.beta === "number" ? s.beta.toFixed(2) : "—";

  const chartUrl =
    "https://s.tradingview.com/widgetembed/?frameElementId=tv_chart" +
    `&symbol=${encodeURIComponent(s.tv)}` +
    "&interval=D&hidesidetoolbar=0&symboledit=1&saveimage=1" +
    `&theme=${tvTheme}&style=1&timezone=Etc%2FUTC&withdateranges=1&locale=en`;

  document.getElementById("drawer-title").innerHTML = `
    <button type="button" class="star-btn ${watched ? "watched" : ""}" id="drawer-star-btn" title="Toggle Watchlist">${watched ? "★" : "☆"}</button>
    <span class="ticker-badge">${escapeHtml(s.ticker)}</span>
    <span class="stock-name ${highPE ? "pe-high" : ""}" style="font-size: 1.05rem;">${escapeHtml(s.name)}</span>
    <span class="exchange-tag">${escapeHtml(s.exchange)}</span>
  `;

  document.getElementById("drawer-body").innerHTML = `
    ${renderDrawerPortfolioBar(s.ticker, "stocks")}

    <div class="drawer-stats">
      <div class="stat-tile"><span>Price</span><strong>${formatPrice(s.price)}</strong></div>
      <div class="stat-tile"><span>1D / YTD</span><strong><span class="${chgCls}">${formatSignedPct(s.chg, 2)}</span> · <span class="${ytdCls}">${formatSignedPct(s.ytd, 1)}</span></strong></div>
      <div class="stat-tile"><span>Market Cap</span><strong>${formatCap(s.capB)}</strong></div>
      <div class="stat-tile"><span>P/E Ratio</span><strong style="${highPE ? "color: var(--pe-high);" : ""}">${formatPE(s.pe)}</strong></div>
      <div class="stat-tile"><span>Div Yield</span><strong>${s.div > 0 ? s.div.toFixed(2) + "%" : "—"}</strong></div>
      <div class="stat-tile"><span>Beta / Geo</span><strong>${betaVal} · ${escapeHtml(s.country)}</strong></div>
    </div>

    <div class="drawer-range-box">
      <div style="flex:1;">
        <div style="font-size:0.74rem; color:var(--text-muted); margin-bottom:2px;">52-Week Trading Range</div>
        ${renderRangeBar(s)}
      </div>
      <div>${renderSparkline(s, 110, 32)}</div>
    </div>

    <div class="chart-frame-wrap">
      <iframe src="${chartUrl}" title="${escapeHtml(s.name)} TradingView Chart" loading="lazy" allowtransparency="true"></iframe>
    </div>

    <div>
      <div style="font-size: 0.82rem; font-weight: 700; color: var(--text-muted); margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.04em;">
        External Research, Filings &amp; News
      </div>
      <div class="drawer-links">
        <a class="drawer-link-btn" href="${links.tradingview}" target="_blank" rel="noopener noreferrer">📈 TradingView Full Chart ↗</a>
        <a class="drawer-link-btn" href="${links.yahoo}" target="_blank" rel="noopener noreferrer">🟣 Yahoo Finance ↗</a>
        <a class="drawer-link-btn" href="${links.google}" target="_blank" rel="noopener noreferrer">🔵 Google Finance ↗</a>
        <a class="drawer-link-btn" href="${links.seekingalpha}" target="_blank" rel="noopener noreferrer">📊 Seeking Alpha ↗</a>
        ${links.finviz ? `<a class="drawer-link-btn" href="${links.finviz}" target="_blank" rel="noopener noreferrer">🟢 Finviz ↗</a>` : ""}
        <a class="drawer-link-btn" href="${links.news}" target="_blank" rel="noopener noreferrer">📰 Latest News ↗</a>
        ${links.ir ? `<a class="drawer-link-btn" href="${links.ir}" target="_blank" rel="noopener noreferrer">🏢 HOME Investor Relations ↗</a>` : ""}
      </div>
    </div>

    <div style="font-size: 0.82rem; color: var(--text-muted);">
      <strong>Classifications:</strong> ${escapeHtml(s.sector)} → ${escapeHtml(s.sub)} · ${escapeHtml(getCapTier(s.capB))} · Style: ${escapeHtml(s.style)} · Theme: ${escapeHtml(s.theme)}
    </div>
  `;

  bindDrawerPortfolioButtons(s.ticker, "stocks");
  document.getElementById("drawer-star-btn").addEventListener("click", () => {
    toggleWatchlist(s.ticker, "stocks");
    openStockDrawer(s.ticker);
  });

  showDrawer();
}

function openFundDrawer(ticker) {
  const f = DATA_FUNDS.find((item) => item.ticker === ticker);
  if (!f) return;

  const watched = state.fundWatchlist.has(f.ticker);
  const highER = isHighER(f);
  const isMF = f.type === "Mutual Fund";
  const links = getFundLinks(f);
  const tvTheme = state.theme === "light" ? "light" : "dark";
  const ytdCls = f.ytd >= 0 ? "pos" : "neg";

  const chartSection = !isMF && f.tv
    ? `<div class="chart-frame-wrap">
         <iframe src="https://s.tradingview.com/widgetembed/?frameElementId=tv_chart&symbol=${encodeURIComponent(f.tv)}&interval=D&hidesidetoolbar=0&symboledit=1&saveimage=1&theme=${tvTheme}&style=1&timezone=Etc%2FUTC&withdateranges=1&locale=en" title="${escapeHtml(f.name)} TradingView Chart" loading="lazy" allowtransparency="true"></iframe>
       </div>`
    : `<div class="nav-notice">
         <h3>🏛️ End-of-Day NAV Pricing (Mutual Fund)</h3>
         <p><strong>${escapeHtml(f.ticker)}</strong> is an open-end mutual fund rather than an exchange-traded security. Orders execute once per trading day after the 4:00 PM ET market close at Net Asset Value (NAV), so intraday exchange candlestick charts do not apply.</p>
         <div class="drawer-links">
           <a class="drawer-link-btn" href="${links.yahooChart}" target="_blank" rel="noopener noreferrer">📈 Yahoo Interactive NAV Chart ↗</a>
           <a class="drawer-link-btn" href="${links.morningstar}" target="_blank" rel="noopener noreferrer">⭐ Morningstar Performance &amp; Portfolio ↗</a>
           <a class="drawer-link-btn" href="${links.stockanalysis}" target="_blank" rel="noopener noreferrer">📋 StockAnalysis Holdings &amp; Dividend History ↗</a>
         </div>
       </div>`;

  document.getElementById("drawer-title").innerHTML = `
    <button type="button" class="star-btn ${watched ? "watched" : ""}" id="drawer-star-btn" title="Toggle Watchlist">${watched ? "★" : "☆"}</button>
    <span class="ticker-badge">${escapeHtml(f.ticker)}</span>
    <span class="fund-type-badge ${isMF ? "mf" : "etf"}">${isMF ? "Mutual Fund · NAV" : "ETF · Intraday"}</span>
    <span class="stock-name ${highER ? "pe-high" : ""}" style="font-size: 1.02rem;">${escapeHtml(f.name)}</span>
  `;

  document.getElementById("drawer-body").innerHTML = `
    ${renderDrawerPortfolioBar(f.ticker, "funds")}

    <div style="font-size: 0.88rem; color: var(--text-main); background: var(--bg-panel); border: 1px solid var(--border); border-radius: 8px; padding: 11px 13px;">
      ${escapeHtml(f.desc)}
    </div>

    <div class="drawer-stats">
      <div class="stat-tile"><span>${isMF ? "Ref. NAV" : "Ref. Price"}</span><strong>${formatPrice(f.price)}</strong></div>
      <div class="stat-tile"><span>Expense Fee</span><strong class="${f.er === 0 ? "er-zero" : ""}" style="${highER ? "color: var(--pe-high);" : ""}">${formatER(f.er)} <span style="font-size:0.75rem;color:var(--text-muted);font-weight:500;">(${formatFeePer10k(f.er)})</span></strong></div>
      <div class="stat-tile"><span>YTD Return</span><strong class="${ytdCls}">${formatSignedPct(f.ytd, 1)}</strong></div>
      <div class="stat-tile"><span>TTM Yield</span><strong>${f.yld > 0 ? f.yld.toFixed(2) + "%" : "—"} <span style="font-size:0.75rem;color:var(--text-muted);font-weight:500;">(${escapeHtml(f.freq)})</span></strong></div>
      <div class="stat-tile"><span>AUM</span><strong>${formatCap(f.aumB)}</strong></div>
      <div class="stat-tile"><span>Holdings / Mgmt</span><strong>${escapeHtml(f.hold)} · ${escapeHtml(f.mgmt)}</strong></div>
    </div>

    <div class="drawer-range-box">
      <div style="flex:1;">
        <div style="font-size:0.74rem; color:var(--text-muted); margin-bottom:2px;">52-Week ${isMF ? "NAV" : "Price"} Range</div>
        ${renderRangeBar(f)}
      </div>
      <div>${renderSparkline(f, 110, 32)}</div>
    </div>

    ${chartSection}

    <div>
      <div style="font-size: 0.82rem; font-weight: 700; color: var(--text-muted); margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.04em;">
        Fund Research, Holdings &amp; Official Fact Sheet
      </div>
      <div class="drawer-links">
        ${links.issuer ? `<a class="drawer-link-btn" href="${links.issuer}" target="_blank" rel="noopener noreferrer">🏛️ ${escapeHtml(f.family)} Official Page ↗</a>` : ""}
        <a class="drawer-link-btn" href="${links.morningstar}" target="_blank" rel="noopener noreferrer">⭐ Morningstar ↗</a>
        <a class="drawer-link-btn" href="${links.stockanalysis}" target="_blank" rel="noopener noreferrer">📋 StockAnalysis ↗</a>
        <a class="drawer-link-btn" href="${links.yahoo}" target="_blank" rel="noopener noreferrer">🟣 Yahoo Finance ↗</a>
        <a class="drawer-link-btn" href="${links.google}" target="_blank" rel="noopener noreferrer">🔵 Google Finance ↗</a>
        ${links.tradingview ? `<a class="drawer-link-btn" href="${links.tradingview}" target="_blank" rel="noopener noreferrer">📈 TradingView ↗</a>` : ""}
        ${links.finviz ? `<a class="drawer-link-btn" href="${links.finviz}" target="_blank" rel="noopener noreferrer">🟢 Finviz ↗</a>` : ""}
        <a class="drawer-link-btn" href="${links.news}" target="_blank" rel="noopener noreferrer">📰 Fund News ↗</a>
      </div>
    </div>

    <div style="font-size: 0.82rem; color: var(--text-muted);">
      <strong>Classifications:</strong> ${escapeHtml(f.category)} → ${escapeHtml(f.sub)} · ${escapeHtml(f.geo)} · Fee Tier: ${escapeHtml(getExpenseTier(f.er))}
    </div>
  `;

  bindDrawerPortfolioButtons(f.ticker, "funds");
  document.getElementById("drawer-star-btn").addEventListener("click", () => {
    toggleWatchlist(f.ticker, "funds");
    openFundDrawer(f.ticker);
  });

  showDrawer();
}

function showDrawer() {
  document.getElementById("drawer-backdrop").classList.add("open");
  const drawer = document.getElementById("stock-drawer");
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
}

function closeDrawer() {
  state.activeDrawer = null;
  document.getElementById("drawer-backdrop").classList.remove("open");
  const drawer = document.getElementById("stock-drawer");
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
}

function toggleWatchlist(ticker, mode = state.assetMode) {
  const list = mode === "funds" ? state.fundWatchlist : state.stockWatchlist;
  if (list.has(ticker)) list.delete(ticker);
  else list.add(ticker);
  saveWatchlist(mode);
  renderAll();
}

// --- Theme Toggle ---
function applyTheme(theme) {
  state.theme = theme;
  document.body.classList.toggle("light-theme", theme === "light");
  localStorage.setItem(STORAGE_KEYS.theme, theme);
  document.getElementById("btn-theme").textContent = theme === "light" ? "🌙 Dark" : "☀️ Light";
  if (state.activeDrawer) openDrawer(state.activeDrawer.ticker, state.activeDrawer.mode);
}

// --- Switch Asset Mode (Stocks / Funds) ---
function switchAssetMode(mode) {
  if (state.assetMode === mode) return;
  state.assetMode = mode;
  renderModeChrome();
  applyExpandCollapse(state.expandMode);
}

// --- Optional Finnhub Live Quote Refresh ---
async function refreshLiveQuotes() {
  const keyInput = document.getElementById("finnhub-key");
  const statusEl = document.getElementById("api-status");
  const key = keyInput.value.trim();

  if (!key) {
    statusEl.textContent = "Enter a Finnhub API key first (free at finnhub.io).";
    return;
  }

  localStorage.setItem(STORAGE_KEYS.finnhub, key);

  const targets = state.assetMode === "funds"
    ? DATA_FUNDS.filter((f) => f.type === "ETF")
    : DATA_STOCKS.filter((s) => s.exchange === "NYSE" || s.exchange === "NASDAQ");

  const label = state.assetMode === "funds" ? "exchange-traded ETFs (Mutual Funds settle at EOD NAV)" : "US-listed stocks";
  let updated = 0;
  statusEl.textContent = `Fetching live quotes for ${targets.length} ${label}...`;

  for (let i = 0; i < targets.length; i++) {
    const item = targets[i];
    try {
      const res = await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(item.ticker)}&token=${encodeURIComponent(key)}`);
      if (!res.ok) {
        if (res.status === 429) {
          statusEl.textContent = `Rate-limited after updating ${updated} tickers. Try again in a minute.`;
          break;
        }
        continue;
      }
      const data = await res.json();
      if (typeof data.c === "number" && data.c > 0) {
        item.price = data.c;
        if (item.price < item.lo) item.lo = item.price;
        if (item.price > item.hi) item.hi = item.price;
        if (typeof data.dp === "number" && state.assetMode === "stocks") item.chg = data.dp;
        updated++;
      }
    } catch {
      // Ignore individual fetch errors
    }

    if ((i + 1) % 10 === 0) {
      statusEl.textContent = `Updated ${updated} / ${targets.length}...`;
      renderAll();
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  renderAll();
  statusEl.textContent = `Live refresh complete: updated ${updated} ${state.assetMode === "funds" ? "ETFs" : "US stocks"} (${new Date().toLocaleTimeString()}).`;
}

// --- Floating Column Header Help Bubble ---
function initHelpBubble() {
  const bubble = document.createElement("div");
  bubble.id = "col-help-bubble";
  bubble.className = "help-bubble";
  bubble.setAttribute("role", "tooltip");
  document.body.appendChild(bubble);

  let activeTh = null;

  function showBubble(th) {
    const info = FIELD_HELP[th.dataset.help];
    if (!info) return;
    const extra = th.dataset.helpExtra ? FIELD_HELP[th.dataset.helpExtra] : null;
    bubble.innerHTML = extra
      ? `<strong>${escapeHtml(info.title)}</strong>${escapeHtml(info.text)}<hr style="border:none;border-top:1px solid var(--border);margin:6px 0;"><strong>${escapeHtml(extra.title)}</strong>${escapeHtml(extra.text)}`
      : `<strong>${escapeHtml(info.title)}</strong>${escapeHtml(info.text)}`;
    bubble.classList.add("visible");


    const rect = th.getBoundingClientRect();
    const bRect = bubble.getBoundingClientRect();
    let left = rect.left + rect.width / 2 - bRect.width / 2;
    left = Math.max(10, Math.min(left, window.innerWidth - bRect.width - 10));

    let top = rect.top - bRect.height - 10;
    if (top < 10) top = rect.bottom + 10;

    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
  }

  function hideBubble() {
    activeTh = null;
    bubble.classList.remove("visible");
  }


  const root = document.getElementById("groups-root");
  root.addEventListener("mouseover", (e) => {
    const target = e.target.closest("[data-help]");
    if (!target) return;
    if (target !== activeTh) {
      activeTh = target;
      showBubble(target);
    }
  });


  root.addEventListener("mouseout", (e) => {
    if (!activeTh) return;
    const toEl = e.relatedTarget;
    if (toEl && activeTh.contains(toEl)) return;
    hideBubble();
  });

  window.addEventListener("scroll", hideBubble, { passive: true });
}

// --- Event Wiring ---
function init() {
  applyTheme(state.theme);

  const savedKey = localStorage.getItem(STORAGE_KEYS.finnhub);
  if (savedKey) document.getElementById("finnhub-key").value = savedKey;

  // Grouping tabs
  document.getElementById("group-tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-btn");
    if (!btn) return;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    setActiveGroupMode(btn.dataset.group);
    applyExpandCollapse(state.expandMode);
  });

  // Search & Sort
  document.getElementById("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderAll();
  });

  document.getElementById("sort-select").addEventListener("change", (e) => {
    setActiveSortBy(e.target.value);
    renderAll();
  });

  // Segmented toggle: Expand / Collapse
  document.getElementById("btn-expand-all").addEventListener("click", () => applyExpandCollapse("expand"));
  document.getElementById("btn-collapse-all").addEventListener("click", () => applyExpandCollapse("collapse"));

  // Segmented toggle: Table / Cards
  document.getElementById("btn-view-table").addEventListener("click", () => {
    state.viewMode = "table";
    renderAll();
  });
  document.getElementById("btn-view-cards").addEventListener("click", () => {
    state.viewMode = "cards";
    renderAll();
  });

  // Segmented toggle: Stocks / Funds
  document.getElementById("btn-mode-stocks").addEventListener("click", () => switchAssetMode("stocks"));
  document.getElementById("btn-mode-funds").addEventListener("click", () => switchAssetMode("funds"));

  // Quick-jump pills
  document.getElementById("jump-pills").addEventListener("click", (e) => {
    const pill = e.target.closest(".jump-pill");
    if (!pill) return;
    const target = document.getElementById(pill.dataset.jump);
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // Delegated clicks inside groups (links, buy button, star toggle, group toggle, row/card open)
  document.getElementById("groups-root").addEventListener("click", (e) => {
    if (e.target.closest("[data-ext-link]")) return;

    const buyBtn = e.target.closest("[data-buy-ticker]");
    if (buyBtn) {
      e.stopPropagation();
      if (window.PortfolioTracker) {
        window.PortfolioTracker.openBuyModal({
          ticker: buyBtn.dataset.buyTicker,
          mode: buyBtn.dataset.buyMode
        });
      } else {
        alert("portfolio_tracker.js is not loaded. Verify the file is in the same folder as global_stocks_explorer.html.");
      }
      return;
    }

    const starBtn = e.target.closest("[data-star-ticker]");
    if (starBtn) {
      e.stopPropagation();
      toggleWatchlist(starBtn.dataset.starTicker);
      return;
    }

    const groupHeader = e.target.closest("[data-toggle-group]");
    if (groupHeader) {
      toggleSingleGroup(groupHeader.dataset.toggleGroup);
      return;
    }

    const itemEl = e.target.closest("[data-open-ticker]");
    if (itemEl) {
      openDrawer(itemEl.dataset.openTicker);
    }
  });

  // Theme & Finnhub panel
  document.getElementById("btn-theme").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  document.getElementById("btn-toggle-api").addEventListener("click", () => {
    document.getElementById("api-bar").classList.toggle("open");
  });

  document.getElementById("btn-fetch-live").addEventListener("click", refreshLiveQuotes);

  // Drawer close
  document.getElementById("btn-close-drawer").addEventListener("click", closeDrawer);
  document.getElementById("drawer-backdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });

  // Keep drawer portfolio bar synced after logging/editing/deleting a purchase
  window.addEventListener("portfolio-updated", () => {
    if (state.activeDrawer) {
      openDrawer(state.activeDrawer.ticker, state.activeDrawer.mode);
    }
  });

  initHelpBubble();
  renderModeChrome();
  renderAll();
}

document.addEventListener("DOMContentLoaded", init);
// === END OF global_stocks_explorer.js ===
