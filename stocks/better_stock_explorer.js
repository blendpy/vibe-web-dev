/* Better Stock Explorers — Fixed-Height Directory Modal (mirrors bettermaps.js pattern) */

(function () {
  const BETTER_STOCK_CATEGORIES = [
    { id: "all",          label: "🌐 All Sites" },
    { id: "heatmaps",     label: "🗺️ Heatmaps & Visuals" },
    { id: "charts",       label: "📈 Charts & Technicals" },
    { id: "fundamentals", label: "📊 Fundamentals" },
    { id: "screeners",    label: "🔍 Screeners" },
    { id: "funds",        label: "🏦 Funds & ETFs" },
    { id: "backtest",     label: "🧪 Backtesting" },
    { id: "filings",      label: "📑 Filings & Calls" },
    { id: "insiders",     label: "🕵️ Insiders & 13F" },
    { id: "quotes",       label: "⚡ Quotes & News" }
  ];

  const BETTER_STOCK_SITES = [
    {
      name: "Finviz",
      url: "https://finviz.com/map.ashx",
      domain: "finviz.com",
      rating: 4.9,
      free: true,
      cats: ["heatmaps", "screeners"],
      desc: "Iconic S&P 500 and global market treemap heatmaps, Matrix cluster views, and one of the fastest multi-factor US stock screeners on the web."
    },
    {
      name: "TradingView",
      url: "https://www.tradingview.com/heatmap/stock/",
      domain: "tradingview.com",
      rating: 4.9,
      free: true,
      cats: ["charts", "heatmaps", "screeners"],
      desc: "Best-in-class interactive charting across stocks, ETFs, and global indices with 400+ technical indicators, custom Pine Script, and sector heatmaps."
    },
    {
      name: "Stock Analysis",
      url: "https://stockanalysis.com/",
      domain: "stockanalysis.com",
      rating: 4.9,
      free: true,
      cats: ["fundamentals", "screeners", "funds"],
      desc: "Clean, ad-light coverage of 100,000+ global stocks, ETFs, and mutual funds with financial statements, dividend histories, holdings, and fast screeners."
    },
    {
      name: "testfolio",
      url: "https://testfol.io/",
      domain: "testfol.io",
      rating: 4.9,
      free: true,
      cats: ["backtest"],
      desc: "Fast daily-resolution portfolio backtester for ETFs, stocks, and mutual funds with drawdowns, rolling returns, Monte Carlo simulations, and tactical rules."
    },
    {
      name: "Koyfin",
      url: "https://www.koyfin.com/",
      domain: "koyfin.com",
      rating: 4.8,
      free: true,
      cats: ["fundamentals", "charts", "funds", "screeners"],
      desc: "Bloomberg-style research workspace combining custom dashboards, multi-year financial overlays on price charts, valuation multiples, and ETF/fund holdings."
    },
    {
      name: "Morningstar",
      url: "https://www.morningstar.com/",
      domain: "morningstar.com",
      rating: 4.8,
      free: true,
      cats: ["funds", "fundamentals"],
      desc: "Industry benchmark for mutual fund and ETF research featuring style boxes, star/medalist ratings, fee comparisons, and portfolio X-Ray breakdowns."
    },
    {
      name: "SEC EDGAR Search",
      url: "https://www.sec.gov/edgar/search/",
      domain: "sec.gov",
      rating: 4.8,
      free: true,
      cats: ["filings"],
      desc: "Official full-text search across every primary US filing—10-K, 10-Q, 8-K, Form 4 insider trades, 13F institutional holdings, and fund N-PORT reports."
    },
    {
      name: "Fiscal.ai (formerly FinChat)",
      url: "https://fiscal.ai/",
      domain: "fiscal.ai",
      rating: 4.7,
      free: false,
      cats: ["fundamentals", "filings"],
      desc: "Source-linked company financials, segment-level KPIs, and earnings transcripts across 100,000+ global equities with fast post-earnings updates."
    },
    {
      name: "TIKR",
      url: "https://www.tikr.com/",
      domain: "tikr.com",
      rating: 4.7,
      free: true,
      cats: ["fundamentals", "filings"],
      desc: "Deep fundamental modeling platform offering standardized historical financials, Wall Street consensus estimates, valuation builders, and guru holdings."
    },
    {
      name: "Quartr",
      url: "https://quartr.com/",
      domain: "quartr.com",
      rating: 4.7,
      free: true,
      cats: ["filings"],
      desc: "Streamlined hub for live and archived earnings calls, searchable transcripts, official investor slide decks, and primary IR filings."
    },
    {
      name: "Portfolio Visualizer",
      url: "https://www.portfoliovisualizer.com/",
      domain: "portfoliovisualizer.com",
      rating: 4.7,
      free: true,
      cats: ["backtest"],
      desc: "Quantitative suite for asset allocation backtesting, Fama-French factor regression, asset correlation matrices, and efficient frontier optimization."
    },
    {
      name: "OpenInsider",
      url: "http://openinsider.com/",
      domain: "openinsider.com",
      rating: 4.7,
      free: true,
      cats: ["insiders"],
      desc: "No-frills, real-time screener of SEC Form 4 open-market cluster buys and sales by CEOs, CFOs, and directors."
    },
    {
      name: "Macrotrends",
      url: "https://www.macrotrends.net/",
      domain: "macrotrends.net",
      rating: 4.6,
      free: true,
      cats: ["fundamentals", "heatmaps"],
      desc: "Visualizes multi-decade charts of revenue, margins, P/E ratios, share counts, and macro indicators side by side for long-term context."
    },
    {
      name: "HeatMap Finance",
      url: "https://heatmapfinance.com/",
      domain: "heatmapfinance.com",
      rating: 4.6,
      free: true,
      cats: ["heatmaps", "funds"],
      desc: "Dedicated multi-timeframe treemap heatmaps covering US indices, sector ETFs, and Canadian markets with no account required."
    },
    {
      name: "Stock Rover",
      url: "https://www.stockrover.com/",
      domain: "stockrover.com",
      rating: 4.6,
      free: false,
      cats: ["screeners", "funds"],
      desc: "Spreadsheet-style fundamental screener supporting 400–800+ metrics across US stocks, ETFs, and mutual funds with side-by-side comparison tables."
    },
    {
      name: "ETF Research Center",
      url: "https://www.etfrc.com/",
      domain: "etfrc.com",
      rating: 4.6,
      free: true,
      cats: ["funds", "backtest"],
      desc: "Visual fund overlap tool that shows exact holding duplication between any two ETFs plus sector, valuation, and factor tilts."
    },
    {
      name: "StockCharts",
      url: "https://stockcharts.com/",
      domain: "stockcharts.com",
      rating: 4.6,
      free: true,
      cats: ["charts"],
      desc: "Classic technical analysis toolkit famous for SharpCharts, Relative Rotation Graphs (RRG) for sector rotation, and market breadth indicators."
    },
    {
      name: "Dataroma",
      url: "https://www.dataroma.com/m/home.php",
      domain: "dataroma.com",
      rating: 4.6,
      free: true,
      cats: ["insiders"],
      desc: "Tracks quarterly 13F portfolios, top buys, and concentration shifts of prominent long-term value superinvestors and hedge funds."
    },
    {
      name: "Simply Wall St",
      url: "https://simplywall.st/",
      domain: "simplywall.st",
      rating: 4.5,
      free: true,
      cats: ["heatmaps", "fundamentals"],
      desc: "Turns dense financial statements into visual Snowflake diagrams, DCF fair-value gauges, ownership pies, and risk checks."
    },
    {
      name: "justETF",
      url: "https://www.justetf.com/",
      domain: "justetf.com",
      rating: 4.5,
      free: true,
      cats: ["funds"],
      desc: "Clean, free ETF screener and side-by-side comparison engine with detailed index breakdowns—especially strong for global and UCITS funds."
    },
    {
      name: "Barchart",
      url: "https://www.barchart.com/",
      domain: "barchart.com",
      rating: 4.5,
      free: true,
      cats: ["charts", "quotes", "screeners"],
      desc: "Data-dense market portal for stocks, ETFs, futures, unusual options activity, 52-week highs/lows, and technical opinion gauges."
    },
    {
      name: "Quiver Quantitative",
      url: "https://www.quiverquant.com/",
      domain: "quiverquant.com",
      rating: 4.5,
      free: true,
      cats: ["insiders"],
      desc: "Alternative-data dashboards visualizing congressional stock trades, corporate lobbying, government contracts, and insider flows."
    },
    {
      name: "Yahoo Finance",
      url: "https://finance.yahoo.com/",
      domain: "finance.yahoo.com",
      rating: 4.5,
      free: true,
      cats: ["quotes", "funds"],
      desc: "Broadest free all-rounder for real-time quotes, mutual fund NAV histories, options chains, earnings calendars, and breaking market news."
    },
    {
      name: "Seeking Alpha",
      url: "https://seekingalpha.com/",
      domain: "seekingalpha.com",
      rating: 4.4,
      free: false,
      cats: ["quotes", "filings"],
      desc: "Crowdsourced bull/bear equity research paired with Quant factor grades, dividend safety scores, and searchable earnings transcripts."
    },
    {
      name: "Google Finance",
      url: "https://www.google.com/finance/",
      domain: "google.com/finance",
      rating: 4.4,
      free: true,
      cats: ["quotes"],
      desc: "Ultra-fast, distraction-free quote pages, peer comparisons, market trend snapshots, and clean watchlist tracking."
    }
  ];

  const bsState = {
    category: "all",
    sortBy: "rating", // rating | name
    freeOnly: false,
    search: "",
    isOpen: false
  };

  function bsEscape(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderStars(rating) {
    const full = Math.round(rating);
    return "★".repeat(Math.min(5, Math.max(0, full))) + "☆".repeat(Math.max(0, 5 - full));
  }

  function injectStyles() {
    if (document.getElementById("bs-styles")) return;
    const style = document.createElement("style");
    style.id = "bs-styles";
    style.textContent = `
      .bs-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.72);
        z-index: 90;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .bs-backdrop.open {
        display: flex;
      }
      .bs-modal {
        width: min(1160px, 96vw);
        height: min(86vh, 780px);
        background: var(--bg-surface, #111827);
        color: var(--text-main, #f1f5f9);
        border: 1px solid var(--border, #334155);
        border-radius: 14px;
        box-shadow: var(--shadow, 0 20px 50px rgba(0, 0, 0, 0.55));
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .bs-header {
        padding: 14px 18px;
        background: var(--bg-panel, #1e293b);
        border-bottom: 1px solid var(--border, #334155);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-shrink: 0;
      }
      .bs-header-title h2 {
        font-size: 1.12rem;
        font-weight: 700;
        line-height: 1.25;
      }
      .bs-header-sub {
        font-size: 0.78rem;
        color: var(--text-muted, #94a3b8);
        margin-top: 2px;
      }
      .bs-cat-grid {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 6px;
        padding: 12px 18px 10px;
        background: var(--bg-surface, #111827);
        border-bottom: 1px solid var(--border, #334155);
        flex-shrink: 0;
      }
      @media (max-width: 820px) {
        .bs-cat-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      .bs-cat-btn {
        border: 1px solid var(--border, #334155);
        background: var(--bg-panel, #1e293b);
        color: var(--text-muted, #94a3b8);
        border-radius: 8px;
        padding: 7px 9px;
        font-size: 0.8rem;
        font-weight: 600;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        white-space: nowrap;
        overflow: hidden;
        transition: background 0.15s, color 0.15s, border-color 0.15s;
      }
      .bs-cat-btn span:first-child {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .bs-cat-btn:hover {
        background: var(--bg-hover, #263449);
        color: var(--text-main, #f1f5f9);
      }
      .bs-cat-btn.active {
        background: var(--accent, #3b82f6);
        border-color: var(--accent, #3b82f6);
        color: #ffffff;
      }
      .bs-cat-count {
        font-size: 0.7rem;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(148, 163, 184, 0.18);
        flex-shrink: 0;
      }
      .bs-cat-btn.active .bs-cat-count {
        background: rgba(255, 255, 255, 0.22);
      }
      .bs-toolbar {
        padding: 9px 18px;
        background: var(--bg-surface, #111827);
        border-bottom: 1px solid var(--border, #334155);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-shrink: 0;
      }
      .bs-toolbar-left,
      .bs-toolbar-right {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .bs-search {
        min-width: 220px;
        padding: 6px 10px;
        border-radius: 7px;
        border: 1px solid var(--border, #334155);
        background: var(--bg-panel, #1e293b);
        color: var(--text-main, #f1f5f9);
        font-size: 0.83rem;
      }
      .bs-free-toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 0.82rem;
        font-weight: 600;
        color: var(--text-main, #f1f5f9);
        cursor: pointer;
        user-select: none;
        padding: 5px 10px;
        border-radius: 7px;
        border: 1px solid var(--border, #334155);
        background: var(--bg-panel, #1e293b);
      }
      .bs-free-toggle input {
        accent-color: var(--accent, #3b82f6);
        cursor: pointer;
      }
      .bs-count-label {
        font-size: 0.8rem;
        color: var(--text-muted, #94a3b8);
      }
      .bs-body {
        flex: 1;
        overflow-y: auto;
        padding: 14px 18px 18px;
      }
      .bs-card-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
        gap: 12px;
      }
      .bs-card {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 8px;
        background: var(--bg-panel, #1e293b);
        border: 1px solid var(--border, #334155);
        border-radius: 10px;
        padding: 13px 14px;
        color: inherit;
        text-decoration: none;
        cursor: pointer;
        transition: transform 0.12s, border-color 0.15s, background 0.15s;
      }
      .bs-card:hover {
        border-color: var(--accent, #3b82f6);
        background: var(--bg-hover, #263449);
        transform: translateY(-1px);
      }
      .bs-card-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
      }
      .bs-card-name {
        font-size: 0.96rem;
        font-weight: 700;
        color: var(--stock-name, #ffffff);
        line-height: 1.25;
      }
      .bs-card-domain {
        font-size: 0.73rem;
        color: var(--text-muted, #94a3b8);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        margin-top: 2px;
      }
      .bs-rating {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
        white-space: nowrap;
      }
      .bs-stars {
        color: var(--star-active, #fbbf24);
        font-size: 0.88rem;
        letter-spacing: 0.02em;
      }
      .bs-score {
        font-size: 0.78rem;
        font-weight: 700;
        color: var(--text-main, #f1f5f9);
        font-variant-numeric: tabular-nums;
      }
      .bs-card-desc {
        font-size: 0.82rem;
        color: var(--text-muted, #94a3b8);
        line-height: 1.45;
      }
      .bs-card-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-top: 7px;
        border-top: 1px solid var(--border, #334155);
        font-size: 0.73rem;
        color: var(--text-muted, #94a3b8);
      }
      .bs-tier-free {
        color: var(--positive, #22c55e);
        font-weight: 600;
      }
      .bs-tier-paid {
        color: var(--text-muted, #94a3b8);
        font-weight: 600;
      }
      .bs-empty {
        text-align: center;
        padding: 60px 20px;
        color: var(--text-muted, #94a3b8);
      }

.bs-modal .btn {
  border: 1px solid var(--border, #334155);
  background: var(--bg-panel, #1e293b);
  color: var(--text-main, #f1f5f9);
  border-radius: 8px;
  padding: 7px 12px;
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}
.bs-modal .btn:hover { background: var(--bg-hover, #263449); }
.bs-modal .seg-toggle {
  display: inline-flex;
  border: 1px solid var(--border, #334155);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-panel, #1e293b);
}
.bs-modal .seg-toggle button {
  border: none;
  padding: 7px 13px;
  background: transparent;
  color: var(--text-muted, #94a3b8);
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}
.bs-modal .seg-toggle button + button { border-left: 1px solid var(--border, #334155); }
.bs-modal .seg-toggle button.active { background: var(--accent, #3b82f6); color: #ffffff; }


    `;
    document.head.appendChild(style);
  }

  function injectModal() {
    if (document.getElementById("bs-backdrop")) return;
    const backdrop = document.createElement("div");
    backdrop.id = "bs-backdrop";
    backdrop.className = "bs-backdrop";
    backdrop.setAttribute("aria-hidden", "true");

    backdrop.innerHTML = `
      <div class="bs-modal" role="dialog" aria-modal="true" aria-labelledby="bs-modal-title">
        <div class="bs-header">
          <div class="bs-header-title">
            <h2 id="bs-modal-title">🧭 Better Stock Explorers</h2>
            <div class="bs-header-sub">Curated market heatmaps, charting suites, fund screeners, backtesters, and primary filing portals — click any card to open.</div>
          </div>
          <button type="button" class="btn" id="bs-close-btn">✕ Close</button>
        </div>

        <div class="bs-cat-grid" id="bs-cat-grid"></div>

        <div class="bs-toolbar">
          <div class="bs-toolbar-left">
            <input type="search" id="bs-search-input" class="bs-search" placeholder="Filter websites or features..." />
            <label class="bs-free-toggle">
              <input type="checkbox" id="bs-free-only" />
              <span>Free Tier Only</span>
            </label>
          </div>

          <div class="bs-toolbar-right">
            <span class="bs-count-label" id="bs-count-label"></span>
            <div class="seg-toggle" role="group" aria-label="Sort stock explorer sites">
              <button type="button" id="bs-sort-rating" class="active">Top Rated</button>
              <button type="button" id="bs-sort-name">Name A–Z</button>
            </div>
          </div>
        </div>

        <div class="bs-body" id="bs-body">
          <div class="bs-card-grid" id="bs-card-grid"></div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    // Event bindings
    document.getElementById("bs-close-btn").addEventListener("click", closeBetterStocks);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeBetterStocks();
    });

    document.getElementById("bs-cat-grid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bs-cat]");
      if (!btn) return;
      bsState.category = btn.dataset.bsCat;
      renderModal();
      document.getElementById("bs-body").scrollTop = 0;
    });

    document.getElementById("bs-search-input").addEventListener("input", (e) => {
      bsState.search = e.target.value;
      renderModal();
    });

    document.getElementById("bs-free-only").addEventListener("change", (e) => {
      bsState.freeOnly = e.target.checked;
      renderModal();
    });

    document.getElementById("bs-sort-rating").addEventListener("click", () => {
      bsState.sortBy = "rating";
      renderModal();
    });

    document.getElementById("bs-sort-name").addEventListener("click", () => {
      bsState.sortBy = "name";
      renderModal();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && bsState.isOpen) closeBetterStocks();
    });
  }

  function getCategoryCount(catId) {
    return BETTER_STOCK_SITES.filter((site) => {
      if (bsState.freeOnly && !site.free) return false;
      return catId === "all" || site.cats.includes(catId);
    }).length;
  }

  function getFilteredSites() {
    const q = bsState.search.trim().toLowerCase();
    const list = BETTER_STOCK_SITES.filter((site) => {
      if (bsState.freeOnly && !site.free) return false;
      if (bsState.category !== "all" && !site.cats.includes(bsState.category)) return false;
      if (!q) return true;
      return `${site.name} ${site.domain} ${site.desc} ${site.cats.join(" ")}`.toLowerCase().includes(q);
    });

    list.sort((a, b) => {
      if (bsState.sortBy === "rating") return b.rating - a.rating || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
    return list;
  }

  function renderModal() {
    // Sync sort toggle buttons
    document.getElementById("bs-sort-rating").classList.toggle("active", bsState.sortBy === "rating");
    document.getElementById("bs-sort-name").classList.toggle("active", bsState.sortBy === "name");

    // Render 2-row category buttons
    const catGrid = document.getElementById("bs-cat-grid");
    catGrid.innerHTML = BETTER_STOCK_CATEGORIES.map((c) => `
      <button type="button" class="bs-cat-btn ${bsState.category === c.id ? "active" : ""}" data-bs-cat="${c.id}">
        <span>${c.label}</span>
        <span class="bs-cat-count">${getCategoryCount(c.id)}</span>
      </button>
    `).join("");

    // Render clickable site cards
    const sites = getFilteredSites();
    const grid = document.getElementById("bs-card-grid");
    const countLabel = document.getElementById("bs-count-label");
    countLabel.textContent = `${sites.length} ${sites.length === 1 ? "site" : "sites"}`;

    if (sites.length === 0) {
      grid.innerHTML = `<div class="bs-empty" style="grid-column: 1 / -1;">No stock explorer sites match your current filter.</div>`;
      return;
    }

    grid.innerHTML = sites.map((s) => `
      <a class="bs-card" href="${bsEscape(s.url)}" target="_blank" rel="noopener noreferrer">
        <div>
          <div class="bs-card-head">
            <div>
              <div class="bs-card-name">${bsEscape(s.name)}</div>
              <div class="bs-card-domain">${bsEscape(s.domain)} ↗</div>
            </div>
            <div class="bs-rating" title="Rated ${s.rating.toFixed(1)} out of 5">
              <span class="bs-stars">${renderStars(s.rating)}</span>
              <span class="bs-score">${s.rating.toFixed(1)}</span>
            </div>
          </div>
          <p class="bs-card-desc" style="margin-top:8px;">${bsEscape(s.desc)}</p>
        </div>
        <div class="bs-card-foot">
          <span class="${s.free ? "bs-tier-free" : "bs-tier-paid"}">${s.free ? "● Free Tier Available" : "○ Paid / Free Trial"}</span>
          <span>Open Site ↗</span>
        </div>
      </a>
    `).join("");
  }

  function openBetterStocks() {
    injectStyles();
    injectModal();
    bsState.isOpen = true;
    renderModal();
    const backdrop = document.getElementById("bs-backdrop");
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
    document.getElementById("bs-body").scrollTop = 0;
  }

  function closeBetterStocks() {
    bsState.isOpen = false;
    const backdrop = document.getElementById("bs-backdrop");
    if (backdrop) {
      backdrop.classList.remove("open");
      backdrop.setAttribute("aria-hidden", "true");
    }
  }

  window.openBetterStocks = openBetterStocks;
  window.closeBetterStocks = closeBetterStocks;

  document.addEventListener("DOMContentLoaded", () => {
    const trigger = document.getElementById("btn-better-stocks");
    if (trigger) trigger.addEventListener("click", openBetterStocks);
  });
})();
// === END OF betterstocks.js ===
