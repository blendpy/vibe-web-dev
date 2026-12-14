/* Portfolio Tracker — Buy Lots & Status Dashboard (mirrors betterstocks.js modular pattern) */

(function () {
  const STORAGE_KEY = "weekend_portfolio_lots_v1";

  const pfState = {
    lots: loadLots(),
    statusOpen: false,
    buyOpen: false,
    editingLotId: null,
    viewMode: "lots",   // lots | grouped
    sortBy: "val_desc", // val_desc | gain_desc | ytd_desc | date_desc | ticker_asc
    search: ""
  };

  // --- Persistence ---
  function loadLots() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveLots() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pfState.lots));
    updateStatusBadge();
    window.dispatchEvent(new CustomEvent("portfolio-updated"));
  }

  // --- Data Lookup (reads STOCKS & FUNDS loaded by market_data.js) ---
  function getStockList() {
    return typeof STOCKS !== "undefined" && Array.isArray(STOCKS) ? STOCKS : [];
  }

  function getFundList() {
    return typeof FUNDS !== "undefined" && Array.isArray(FUNDS) ? FUNDS : [];
  }

  function findAsset(ticker, preferredMode) {
    const t = String(ticker || "").toUpperCase();
    const stocks = getStockList();
    const funds = getFundList();

    if (preferredMode === "funds") {
      const f = funds.find((x) => x.ticker.toUpperCase() === t);
      if (f) return { item: f, mode: "funds" };
    } else if (preferredMode === "stocks") {
      const s = stocks.find((x) => x.ticker.toUpperCase() === t);
      if (s) return { item: s, mode: "stocks" };
    }

    const s = stocks.find((x) => x.ticker.toUpperCase() === t);
    if (s) return { item: s, mode: "stocks" };
    const f = funds.find((x) => x.ticker.toUpperCase() === t);
    if (f) return { item: f, mode: "funds" };
    return null;
  }

  // --- Formatting Helpers ---
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function fmtMoney(val, signed = false) {
    if (typeof val !== "number" || !Number.isFinite(val)) return "—";
    const abs = Math.abs(val).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (signed) return (val >= 0 ? "+$" : "-$") + abs;
    return (val < 0 ? "-$" : "$") + abs;
  }

  function fmtMoneyCompact(val, signed = false) {
    if (typeof val !== "number" || !Number.isFinite(val)) return "—";
    const absVal = Math.abs(val);
    const digits = absVal >= 1000 ? 0 : 2;
    const abs = absVal.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    if (signed) return (val >= 0 ? "+$" : "-$") + abs;
    return (val < 0 ? "-$" : "$") + abs;
  }

  function fmtPct(val, decimals = 1, signed = true) {
    if (typeof val !== "number" || !Number.isFinite(val)) return "—";
    if (Math.abs(val) > 999) return (val >= 0 ? ">+999%" : "<-999%");
    const sign = signed && val >= 0 ? "+" : "";
    return `${sign}${val.toFixed(decimals)}%`;
  }

  function fmtShares(sh) {
    if (typeof sh !== "number" || !Number.isFinite(sh)) return "—";
    return Number.isInteger(sh)
      ? sh.toLocaleString("en-US")
      : sh.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  }

  // --- Core Financial Math ---
  function calcLotMetrics(lot) {
    const found = findAsset(lot.ticker, lot.mode);
    const item = found ? found.item : null;
    const resolvedMode = found ? found.mode : (lot.mode || "stocks");

    const shares = Number(lot.shares) || 0;
    const buyPrice = Number(lot.buyPrice) || 0;
    const currentPrice = item && typeof item.price === "number" ? item.price : buyPrice;
    const cost = shares * buyPrice;
    const value = shares * currentPrice;
    const gainDollar = value - cost;
    const gainPct = cost > 0 ? (gainDollar / cost) * 100 : 0;

    // Holding duration using local midnight to avoid UTC off-by-one shifts
    const now = new Date();
    const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const buyMid = new Date(`${lot.date}T00:00:00`);
    const validDate = !Number.isNaN(buyMid.getTime());
    const daysHeld = validDate ? Math.max(0, Math.round((todayMid - buyMid) / 86400000)) : 0;
    const yearsHeld = daysHeld / 365.25;

    // Gain for the current calendar year (YTD)
    let ytdPct = null;
    let ytdDollar = null;
    let ytdBase = cost;
    const boughtThisYear = validDate && buyMid.getFullYear() >= now.getFullYear();

    if (boughtThisYear) {
      ytdPct = gainPct;
      ytdDollar = gainDollar;
      ytdBase = cost;
    } else if (item && typeof item.ytd === "number" && Number.isFinite(item.ytd) && item.ytd > -99) {
      ytdPct = item.ytd;
      const startOfYearVal = value / (1 + item.ytd / 100);
      ytdDollar = value - startOfYearVal;
      ytdBase = startOfYearVal;
    }

    // Annualized estimates (require >= 30 days held to prevent distorted extrapolations)
    let estDollarPerYear = null;
    let cagrPct = null;
    if (daysHeld >= 30 && yearsHeld > 0) {
      estDollarPerYear = gainDollar / yearsHeld;
      if (buyPrice > 0 && currentPrice > 0) {
        cagrPct = (Math.pow(currentPrice / buyPrice, 1 / yearsHeld) - 1) * 100;
      }
    }

    // Estimated annual dividend / distribution income
    const yieldPct = item
      ? (resolvedMode === "funds" ? (Number(item.yld) || 0) : (Number(item.div) || 0))
      : 0;
    const estAnnualDiv = value * (yieldPct / 100);

    return {
      lot,
      item,
      mode: resolvedMode,
      name: item ? item.name : `${lot.ticker} (Not in market_data.js)`,
      isMF: resolvedMode === "funds" && item && item.type === "Mutual Fund",
      shares,
      buyPrice,
      currentPrice,
      cost,
      value,
      gainDollar,
      gainPct,
      daysHeld,
      yearsHeld,
      boughtThisYear,
      ytdPct,
      ytdDollar,
      ytdBase,
      estDollarPerYear,
      cagrPct,
      yieldPct,
      estAnnualDiv
    };
  }

  function calcPortfolioSummary(enriched) {
    let totalCost = 0;
    let totalValue = 0;
    let totalYtdDollar = 0;
    let totalYtdBase = 0;
    let totalEstYrDollar = 0;
    let eligibleYrCount = 0;
    let weightedCagrNum = 0;
    let weightedCagrDen = 0;
    let totalAnnualDiv = 0;

    for (const m of enriched) {
      totalCost += m.cost;
      totalValue += m.value;
      if (m.ytdDollar !== null && m.ytdBase > 0) {
        totalYtdDollar += m.ytdDollar;
        totalYtdBase += m.ytdBase;
      }
      if (m.estDollarPerYear !== null) {
        totalEstYrDollar += m.estDollarPerYear;
        eligibleYrCount++;
      }
      if (m.cagrPct !== null && Number.isFinite(m.cagrPct) && Math.abs(m.cagrPct) <= 999) {
        weightedCagrNum += m.cagrPct * m.cost;
        weightedCagrDen += m.cost;
      }
      totalAnnualDiv += m.estAnnualDiv;
    }

    const totalGainDollar = totalValue - totalCost;
    const totalGainPct = totalCost > 0 ? (totalGainDollar / totalCost) * 100 : 0;
    const portfolioYtdPct = totalYtdBase > 0 ? (totalYtdDollar / totalYtdBase) * 100 : null;
    const portfolioCagrPct = weightedCagrDen > 0 ? weightedCagrNum / weightedCagrDen : null;
    const portfolioYieldPct = totalValue > 0 ? (totalAnnualDiv / totalValue) * 100 : 0;

    return {
      lotCount: enriched.length,
      totalCost,
      totalValue,
      totalGainDollar,
      totalGainPct,
      totalYtdDollar,
      portfolioYtdPct,
      totalEstYrDollar: eligibleYrCount > 0 ? totalEstYrDollar : null,
      portfolioCagrPct,
      eligibleYrCount,
      totalAnnualDiv,
      portfolioYieldPct
    };
  }

  function groupEnrichedByTicker(enriched) {
    const map = new Map();
    for (const m of enriched) {
      const key = `${m.mode}::${m.lot.ticker.toUpperCase()}`;
      if (!map.has(key)) {
        map.set(key, {
          ticker: m.lot.ticker,
          mode: m.mode,
          name: m.name,
          isMF: m.isMF,
          currentPrice: m.currentPrice,
          yieldPct: m.yieldPct,
          lots: [],
          shares: 0,
          cost: 0,
          value: 0,
          ytdDollar: 0,
          ytdBase: 0,
          estDollarPerYear: 0,
          eligibleYrCount: 0,
          estAnnualDiv: 0,
          earliestDate: m.lot.date
        });
      }
      const g = map.get(key);
      g.lots.push(m);
      g.shares += m.shares;
      g.cost += m.cost;
      g.value += m.value;
      g.estAnnualDiv += m.estAnnualDiv;
      if (m.lot.date < g.earliestDate) g.earliestDate = m.lot.date;
      if (m.ytdDollar !== null && m.ytdBase > 0) {
        g.ytdDollar += m.ytdDollar;
        g.ytdBase += m.ytdBase;
      }
      if (m.estDollarPerYear !== null) {
        g.estDollarPerYear += m.estDollarPerYear;
        g.eligibleYrCount++;
      }
    }

    return [...map.values()].map((g) => {
      const avgBuy = g.shares > 0 ? g.cost / g.shares : 0;
      const gainDollar = g.value - g.cost;
      const gainPct = g.cost > 0 ? (gainDollar / g.cost) * 100 : 0;
      const ytdPct = g.ytdBase > 0 ? (g.ytdDollar / g.ytdBase) * 100 : null;
      return {
        ...g,
        avgBuy,
        gainDollar,
        gainPct,
        ytdPct,
        estDollarPerYear: g.eligibleYrCount > 0 ? g.estDollarPerYear : null
      };
    });
  }

  function getOwnedSummary(ticker, mode) {
    const t = String(ticker || "").toUpperCase();
    const matching = pfState.lots
      .filter((l) => l.ticker.toUpperCase() === t && (!mode || l.mode === mode))
      .map(calcLotMetrics);

    if (matching.length === 0) return null;
    const shares = matching.reduce((a, m) => a + m.shares, 0);
    const cost = matching.reduce((a, m) => a + m.cost, 0);
    const value = matching.reduce((a, m) => a + m.value, 0);
    const gainDollar = value - cost;
    const gainPct = cost > 0 ? (gainDollar / cost) * 100 : 0;
    return { count: matching.length, shares, cost, value, gainDollar, gainPct };
  }

  function updateStatusBadge() {
    const el = document.getElementById("status-lot-count");
    if (el) el.textContent = String(pfState.lots.length);
  }

  // --- Styles ---
  function injectStyles() {
    if (document.getElementById("pf-styles")) return;
    const style = document.createElement("style");
    style.id = "pf-styles";
    style.textContent = `
      .buy-mini-btn {
        background: rgba(34, 197, 94, 0.14);
        border-color: rgba(34, 197, 94, 0.45);
        color: var(--positive, #22c55e);
        cursor: pointer;
      }
      .buy-mini-btn:hover {
        background: var(--positive, #22c55e);
        border-color: var(--positive, #22c55e);
        color: #ffffff;
      }
      .pf-owned-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 12px;
        border-radius: 8px;
        background: rgba(59, 130, 246, 0.1);
        border: 1px solid rgba(59, 130, 246, 0.35);
        font-size: 0.82rem;
      }
      .pf-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.72);
        z-index: 95;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .pf-backdrop.open {
        display: flex;
      }
      .pf-backdrop.pf-buy-layer {
        z-index: 110;
      }
      .pf-status-modal {
        width: min(1240px, 97vw);
        height: min(88vh, 820px);
        background: var(--bg-surface, #111827);
        color: var(--text-main, #f1f5f9);
        border: 1px solid var(--border, #334155);
        border-radius: 14px;
        box-shadow: var(--shadow, 0 20px 50px rgba(0, 0, 0, 0.55));
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .pf-buy-modal {
        width: min(460px, 95vw);
        background: var(--bg-surface, #111827);
        color: var(--text-main, #f1f5f9);
        border: 1px solid var(--border, #334155);
        border-radius: 14px;
        box-shadow: var(--shadow, 0 20px 50px rgba(0, 0, 0, 0.55));
        overflow: hidden;
      }
      .pf-header {
        padding: 14px 18px;
        background: var(--bg-panel, #1e293b);
        border-bottom: 1px solid var(--border, #334155);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-shrink: 0;
      }
      .pf-header h2 {
        font-size: 1.1rem;
        font-weight: 700;
        line-height: 1.25;
      }
      .pf-header-sub {
        font-size: 0.78rem;
        color: var(--text-muted, #94a3b8);
        margin-top: 2px;
      }
      .pf-header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .pf-summary-grid {
        display: grid;
        grid-template-columns: repeat(6, minmax(0, 1fr));
        gap: 8px;
        padding: 12px 18px;
        background: var(--bg-surface, #111827);
        border-bottom: 1px solid var(--border, #334155);
        flex-shrink: 0;
      }
      @media (max-width: 1020px) {
        .pf-summary-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
      @media (max-width: 600px) {
        .pf-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      .pf-stat-card {
        background: var(--bg-panel, #1e293b);
        border: 1px solid var(--border, #334155);
        border-radius: 9px;
        padding: 9px 11px;
      }
      .pf-stat-card .pf-stat-label {
        font-size: 0.72rem;
        color: var(--text-muted, #94a3b8);
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }
      .pf-stat-card .pf-stat-val {
        font-size: 1.02rem;
        font-weight: 700;
        margin-top: 2px;
        font-variant-numeric: tabular-nums;
      }
      .pf-stat-card .pf-stat-sub {
        font-size: 0.73rem;
        color: var(--text-muted, #94a3b8);
        margin-top: 1px;
        font-variant-numeric: tabular-nums;
      }
      .pf-toolbar {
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
      .pf-toolbar-group {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .pf-body {
        flex: 1;
        overflow: auto;
        padding: 0 18px 18px;
      }
      .pf-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.83rem;
        margin-top: 8px;
      }
      .pf-table thead th {
        position: sticky;
        top: 0;
        background: var(--bg-surface, #111827);
        z-index: 2;
        padding: 9px 8px;
        font-size: 0.72rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-muted, #94a3b8);
        border-bottom: 1px solid var(--border, #334155);
        text-align: left;
        white-space: nowrap;
      }
      .pf-table thead th.num { text-align: right; }
      .pf-table tbody tr {
        border-bottom: 1px solid var(--border, #334155);
        cursor: default;
      }
      .pf-table tbody tr:hover {
        background: var(--bg-hover, #263449);
      }
      .pf-table tbody td {
        padding: 8px 8px;
        vertical-align: middle;
        white-space: nowrap;
      }
      .pf-table tbody td.num {
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .pf-row-actions {
        display: inline-flex;
        gap: 5px;
      }
      .pf-act-btn {
        border: 1px solid var(--border, #334155);
        background: var(--bg-panel, #1e293b);
        color: var(--text-main, #f1f5f9);
        border-radius: 6px;
        padding: 3px 8px;
        font-size: 0.74rem;
        font-weight: 600;
        cursor: pointer;
      }
      .pf-act-btn:hover {
        border-color: var(--accent, #3b82f6);
        background: var(--accent, #3b82f6);
        color: #ffffff;
      }
      .pf-act-btn.danger:hover {
        border-color: var(--negative, #ef4444);
        background: var(--negative, #ef4444);
        color: #ffffff;
      }
      .pf-footer {
        padding: 10px 18px;
        background: var(--bg-panel, #1e293b);
        border-top: 1px solid var(--border, #334155);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-size: 0.76rem;
        color: var(--text-muted, #94a3b8);
        flex-shrink: 0;
      }
      .pf-form {
        padding: 16px 18px 18px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .pf-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .pf-field label {
        font-size: 0.78rem;
        font-weight: 600;
        color: var(--text-muted, #94a3b8);
      }
      .pf-field input,
      .pf-field select {
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--border, #334155);
        background: var(--bg-panel, #1e293b);
        color: var(--text-main, #f1f5f9);
        font-size: 0.88rem;
      }
      .pf-field-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      .pf-preview-box {
        padding: 10px 12px;
        border-radius: 8px;
        background: var(--bg-panel, #1e293b);
        border: 1px solid var(--border, #334155);
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 0.84rem;
      }
      .pf-form-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
      }
    `;
    document.head.appendChild(style);
  }

  // --- Buy / Edit Purchase Modal ---
  function injectBuyModal() {
    if (document.getElementById("pf-buy-backdrop")) return;
    const backdrop = document.createElement("div");
    backdrop.id = "pf-buy-backdrop";
    backdrop.className = "pf-backdrop pf-buy-layer";
    backdrop.setAttribute("aria-hidden", "true");

    backdrop.innerHTML = `
      <div class="pf-buy-modal" role="dialog" aria-modal="true" aria-labelledby="pf-buy-title">
        <div class="pf-header">
          <div>
            <h2 id="pf-buy-title">＋ Log Purchase</h2>
            <div class="pf-header-sub" id="pf-buy-sub">Record buy date, price, and share count</div>
          </div>
          <button type="button" class="btn" id="pf-buy-close">✕</button>
        </div>

        <form class="pf-form" id="pf-buy-form">
          <div class="pf-field">
            <label for="pf-in-asset">Stock or Fund</label>
            <select id="pf-in-asset" required></select>
          </div>

          <div class="pf-field-row">
            <div class="pf-field">
              <label for="pf-in-date">Buy Date</label>
              <input type="date" id="pf-in-date" required />
            </div>
            <div class="pf-field">
              <label for="pf-in-price">Buy Price ($ / share)</label>
              <input type="number" id="pf-in-price" step="0.0001" min="0.0001" required />
            </div>
          </div>

          <div class="pf-field-row">
            <div class="pf-field">
              <label for="pf-in-shares">Shares Purchased</label>
              <input type="number" id="pf-in-shares" step="0.0001" min="0.0001" placeholder="e.g. 10 or 12.5" required />
            </div>
            <div class="pf-field">
              <label for="pf-in-note">Note (optional)</label>
              <input type="text" id="pf-in-note" maxlength="60" placeholder="e.g. Roth IRA, 401k" />
            </div>
          </div>

          <div class="pf-preview-box">
            <span>Total Cost Basis</span>
            <strong id="pf-cost-preview">$0.00</strong>
          </div>

          <div class="pf-form-actions">
            <button type="button" class="btn" id="pf-buy-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary" id="pf-buy-submit">Save Purchase</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdrop);

    document.getElementById("pf-buy-close").addEventListener("click", closeBuyModal);
    document.getElementById("pf-buy-cancel").addEventListener("click", closeBuyModal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeBuyModal();
    });

    const assetSel = document.getElementById("pf-in-asset");
    const priceIn = document.getElementById("pf-in-price");
    const sharesIn = document.getElementById("pf-in-shares");

    function updatePreview() {
      const p = parseFloat(priceIn.value);
      const s = parseFloat(sharesIn.value);
      const total = Number.isFinite(p) && Number.isFinite(s) && p > 0 && s > 0 ? p * s : 0;
      document.getElementById("pf-cost-preview").textContent = fmtMoney(total);
    }

    priceIn.addEventListener("input", updatePreview);
    sharesIn.addEventListener("input", updatePreview);

    assetSel.addEventListener("change", () => {
      if (pfState.editingLotId) return;
      const [mode, ticker] = assetSel.value.split("::");
      const found = findAsset(ticker, mode);
      if (found && typeof found.item.price === "number") {
        priceIn.value = found.item.price.toFixed(2);
        updatePreview();
      }
    });

    document.getElementById("pf-buy-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const [mode, ticker] = assetSel.value.split("::");
      const date = document.getElementById("pf-in-date").value;
      const buyPrice = parseFloat(priceIn.value);
      const shares = parseFloat(sharesIn.value);
      const note = document.getElementById("pf-in-note").value.trim();

      if (!ticker || !date || !Number.isFinite(buyPrice) || buyPrice <= 0 || !Number.isFinite(shares) || shares <= 0) {
        return;
      }

      if (pfState.editingLotId) {
        const idx = pfState.lots.findIndex((l) => l.id === pfState.editingLotId);
        if (idx !== -1) {
          pfState.lots[idx] = {
            ...pfState.lots[idx],
            ticker,
            mode,
            date,
            buyPrice: Math.round(buyPrice * 10000) / 10000,
            shares: Math.round(shares * 10000) / 10000,
            note
          };
        }
      } else {
        pfState.lots.push({
          id: `lot_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          ticker,
          mode,
          date,
          buyPrice: Math.round(buyPrice * 10000) / 10000,
          shares: Math.round(shares * 10000) / 10000,
          note
        });
      }

      saveLots();
      closeBuyModal();
      if (pfState.statusOpen) renderStatusModal();
    });
  }

  function populateAssetDropdown(selectedMode, selectedTicker) {
    const sel = document.getElementById("pf-in-asset");
    const stocks = [...getStockList()].sort((a, b) => a.ticker.localeCompare(b.ticker));
    const funds = [...getFundList()].sort((a, b) => a.ticker.localeCompare(b.ticker));

    const stockOpts = stocks.map((s) =>
      `<option value="stocks::${esc(s.ticker)}">${esc(s.ticker)} — ${esc(s.name)} (${fmtMoney(s.price)})</option>`
    ).join("");
    const fundOpts = funds.map((f) =>
      `<option value="funds::${esc(f.ticker)}">${esc(f.ticker)} — ${esc(f.name)} (${fmtMoney(f.price)})</option>`
    ).join("");

    sel.innerHTML = `
      <optgroup label="Stocks">${stockOpts}</optgroup>
      <optgroup label="Mutual Funds &amp; ETFs">${fundOpts}</optgroup>
    `;

    if (selectedTicker) {
      const targetVal = `${selectedMode || "stocks"}::${selectedTicker}`;
      if ([...sel.options].some((o) => o.value === targetVal)) {
        sel.value = targetVal;
      } else {
        const opt = document.createElement("option");
        opt.value = targetVal;
        opt.textContent = `${selectedTicker} (Custom)`;
        sel.appendChild(opt);
        sel.value = targetVal;
      }
    }
  }

  function openBuyModal({ ticker = "", mode = "stocks", lotId = null } = {}) {
    injectStyles();
    injectBuyModal();

    const existing = lotId ? pfState.lots.find((l) => l.id === lotId) : null;
    pfState.editingLotId = existing ? existing.id : null;

    const targetTicker = existing ? existing.ticker : ticker;
    const targetMode = existing ? existing.mode : mode;
    populateAssetDropdown(targetMode, targetTicker);

    const sel = document.getElementById("pf-in-asset");
    const [curMode, curTicker] = (sel.value || "stocks::AAPL").split("::");
    const found = findAsset(curTicker, curMode);

    document.getElementById("pf-buy-title").textContent = existing
      ? `✏️ Edit Purchase — ${existing.ticker}`
      : (targetTicker ? `＋ Buy ${targetTicker}` : "＋ Record Purchase");
    document.getElementById("pf-buy-sub").textContent = found
      ? `${found.item.name} · Current ${found.mode === "funds" && found.item.type === "Mutual Fund" ? "NAV" : "Price"}: ${fmtMoney(found.item.price)}`
      : "Enter purchase date, price per share, and shares bought";
    document.getElementById("pf-buy-submit").textContent = existing ? "Save Changes" : "Save Purchase";

    document.getElementById("pf-in-date").value = existing ? existing.date : todayISO();
    document.getElementById("pf-in-price").value = existing
      ? String(existing.buyPrice)
      : (found && typeof found.item.price === "number" ? found.item.price.toFixed(2) : "");
    document.getElementById("pf-in-shares").value = existing ? String(existing.shares) : "";
    document.getElementById("pf-in-note").value = existing ? (existing.note || "") : "";

    const previewCost = existing ? existing.buyPrice * existing.shares : 0;
    document.getElementById("pf-cost-preview").textContent = fmtMoney(previewCost);

    pfState.buyOpen = true;
    const backdrop = document.getElementById("pf-buy-backdrop");
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
    document.getElementById("pf-in-shares").focus();
  }

  function closeBuyModal() {
    pfState.buyOpen = false;
    pfState.editingLotId = null;
    const backdrop = document.getElementById("pf-buy-backdrop");
    if (backdrop) {
      backdrop.classList.remove("open");
      backdrop.setAttribute("aria-hidden", "true");
    }
  }

  // --- Portfolio Status Modal ---
  function injectStatusModal() {
    if (document.getElementById("pf-status-backdrop")) return;
    const backdrop = document.createElement("div");
    backdrop.id = "pf-status-backdrop";
    backdrop.className = "pf-backdrop";
    backdrop.setAttribute("aria-hidden", "true");

    backdrop.innerHTML = `
      <div class="pf-status-modal" role="dialog" aria-modal="true" aria-labelledby="pf-status-title">
        <div class="pf-header">
          <div>
            <h2 id="pf-status-title">💼 Portfolio Purchase Status</h2>
            <div class="pf-header-sub" id="pf-status-sub">Live valuation against market_data.js · Modify or remove lots anytime</div>
          </div>
          <div class="pf-header-actions">
            <button type="button" class="btn btn-primary" id="pf-add-lot-btn">＋ Add Purchase</button>
            <button type="button" class="btn" id="pf-status-close">✕ Close</button>
          </div>
        </div>

        <div class="pf-summary-grid" id="pf-summary-grid"></div>

        <div class="pf-toolbar">
          <div class="pf-toolbar-group">
            <input type="search" id="pf-search-input" class="search-input" style="min-width:200px;" placeholder="Filter ticker, name, note..." />
            <select id="pf-sort-select" class="sort-select" aria-label="Sort portfolio">
              <option value="val_desc">Sort: Current Value (High → Low)</option>
              <option value="gain_desc">Sort: Total Gain % (High → Low)</option>
              <option value="ytd_desc">Sort: Year Gain % (High → Low)</option>
              <option value="date_desc">Sort: Buy Date (Newest)</option>
              <option value="ticker_asc">Sort: Ticker (A → Z)</option>
            </select>
          </div>

          <div class="pf-toolbar-group">
            <div class="seg-toggle" role="group" aria-label="Status grouping">
              <button type="button" id="pf-view-lots" class="active">Purchase Lots</button>
              <button type="button" id="pf-view-grouped">Grouped by Ticker</button>
            </div>
          </div>
        </div>

        <div class="pf-body" id="pf-status-body"></div>

        <div class="pf-footer">
          <span>Annualized $/yr and CAGR % appear after 30 days held to avoid skewed short-term projections. Saved locally in browser storage.</span>
          <div class="pf-toolbar-group">
            <button type="button" class="pf-act-btn" id="pf-export-btn">⬇ Export JSON</button>
            <button type="button" class="pf-act-btn" id="pf-import-btn">⬆ Import JSON</button>
            <input type="file" id="pf-import-file" accept=".json,application/json" style="display:none;" />
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    document.getElementById("pf-status-close").addEventListener("click", closeStatusModal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeStatusModal();
    });

    document.getElementById("pf-add-lot-btn").addEventListener("click", () => {
      openBuyModal({ ticker: "", mode: "stocks" });
    });

    document.getElementById("pf-search-input").addEventListener("input", (e) => {
      pfState.search = e.target.value;
      renderStatusModal();
    });

    document.getElementById("pf-sort-select").addEventListener("change", (e) => {
      pfState.sortBy = e.target.value;
      renderStatusModal();
    });

    document.getElementById("pf-view-lots").addEventListener("click", () => {
      pfState.viewMode = "lots";
      renderStatusModal();
    });

    document.getElementById("pf-view-grouped").addEventListener("click", () => {
      pfState.viewMode = "grouped";
      renderStatusModal();
    });

    // Delegated Edit / Remove / Add-Lot actions inside Status table
    document.getElementById("pf-status-body").addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-pf-edit]");
      if (editBtn) {
        openBuyModal({ lotId: editBtn.dataset.pfEdit });
        return;
      }
      const delBtn = e.target.closest("[data-pf-delete]");
      if (delBtn) {
        const id = delBtn.dataset.pfDelete;
        const lot = pfState.lots.find((l) => l.id === id);
        if (lot && confirm(`Remove purchase of ${lot.shares} shares of ${lot.ticker} (${lot.date})?`)) {
          pfState.lots = pfState.lots.filter((l) => l.id !== id);
          saveLots();
          renderStatusModal();
        }
        return;
      }
      const buyMoreBtn = e.target.closest("[data-pf-buymore]");
      if (buyMoreBtn) {
        openBuyModal({ ticker: buyMoreBtn.dataset.pfBuymore, mode: buyMoreBtn.dataset.pfMode });
      }
    });

    // Export / Import JSON backup
    document.getElementById("pf-export-btn").addEventListener("click", exportLotsJson);
    const importInput = document.getElementById("pf-import-file");
    document.getElementById("pf-import-btn").addEventListener("click", () => importInput.click());
    importInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        importLotsJson(e.target.files[0]);
        e.target.value = "";
      }
    });
  }

  function exportLotsJson() {
    const payload = {
      exportedAt: new Date().toISOString(),
      lots: pfState.lots
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `weekend_portfolio_${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importLotsJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        const incoming = Array.isArray(data) ? data : (Array.isArray(data.lots) ? data.lots : null);
        if (!incoming) throw new Error("Invalid format");
        const valid = incoming.filter((l) =>
          l && typeof l.ticker === "string" && typeof l.date === "string" &&
          Number.isFinite(Number(l.buyPrice)) && Number.isFinite(Number(l.shares))
        ).map((l) => ({
          id: l.id || `lot_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          ticker: l.ticker.toUpperCase(),
          mode: l.mode === "funds" ? "funds" : "stocks",
          date: l.date,
          buyPrice: Number(l.buyPrice),
          shares: Number(l.shares),
          note: String(l.note || "")
        }));
        if (confirm(`Import ${valid.length} purchase lots? This will replace your current ${pfState.lots.length} lots.`)) {
          pfState.lots = valid;
          saveLots();
          renderStatusModal();
        }
      } catch {
        alert("Could not import file. Make sure it is a valid exported portfolio JSON file.");
      }
    };
    reader.readAsText(file);
  }

  function renderStatusModal() {
    document.getElementById("pf-view-lots").classList.toggle("active", pfState.viewMode === "lots");
    document.getElementById("pf-view-grouped").classList.toggle("active", pfState.viewMode === "grouped");

    const enrichedAll = pfState.lots.map(calcLotMetrics);
    const summary = calcPortfolioSummary(enrichedAll);

    const gainCls = summary.totalGainDollar >= 0 ? "pos" : "neg";
    const ytdCls = (summary.totalYtdDollar ?? 0) >= 0 ? "pos" : "neg";
    const yrCls = (summary.totalEstYrDollar ?? 0) >= 0 ? "pos" : "neg";

    document.getElementById("pf-summary-grid").innerHTML = `
      <div class="pf-stat-card">
        <div class="pf-stat-label">Current Value</div>
        <div class="pf-stat-val">${fmtMoney(summary.totalValue)}</div>
        <div class="pf-stat-sub">${summary.lotCount} ${summary.lotCount === 1 ? "purchase" : "purchases"}</div>
      </div>
      <div class="pf-stat-card">
        <div class="pf-stat-label">Total Cost Basis</div>
        <div class="pf-stat-val">${fmtMoney(summary.totalCost)}</div>
        <div class="pf-stat-sub">Invested capital</div>
      </div>
      <div class="pf-stat-card">
        <div class="pf-stat-label">Total Gain / Loss</div>
        <div class="pf-stat-val ${gainCls}">${fmtMoney(summary.totalGainDollar, true)}</div>
        <div class="pf-stat-sub ${gainCls}">${fmtPct(summary.totalGainPct, 2)} all-time</div>
      </div>
      <div class="pf-stat-card" title="Gain for the current calendar year across your lots">
        <div class="pf-stat-label">Gain This Year (YTD)</div>
        <div class="pf-stat-val ${ytdCls}">${summary.portfolioYtdPct !== null ? fmtPct(summary.portfolioYtdPct, 1) : "—"}</div>
        <div class="pf-stat-sub ${ytdCls}">${summary.portfolioYtdPct !== null ? fmtMoneyCompact(summary.totalYtdDollar, true) + " YTD" : "No YTD data"}</div>
      </div>
      <div class="pf-stat-card" title="Estimated annualized gain/loss rate based on lots held 30+ days">
        <div class="pf-stat-label">Est. Gain / Year</div>
        <div class="pf-stat-val ${summary.totalEstYrDollar !== null ? yrCls : ""}">${summary.totalEstYrDollar !== null ? fmtMoneyCompact(summary.totalEstYrDollar, true) + "/yr" : "—"}</div>
        <div class="pf-stat-sub">${summary.portfolioCagrPct !== null ? fmtPct(summary.portfolioCagrPct, 1) + " avg CAGR" : "Needs 30+ days held"}</div>
      </div>
      <div class="pf-stat-card" title="Estimated yearly cash dividends/distributions at current yield">
        <div class="pf-stat-label">Est. Dividends / Yr</div>
        <div class="pf-stat-val pos">${fmtMoneyCompact(summary.totalAnnualDiv)}/yr</div>
        <div class="pf-stat-sub">${summary.portfolioYieldPct.toFixed(2)}% portfolio yield</div>
      </div>
    `;

    const bodyEl = document.getElementById("pf-status-body");
    if (enrichedAll.length === 0) {
      bodyEl.innerHTML = `
        <div class="empty-state" style="margin-top: 24px;">
          <h3>No purchases recorded yet</h3>
          <p style="margin-top:6px;">Click <strong>＋ Buy</strong> on any stock/fund card, inside the right-hand chart panel, or click <strong>＋ Add Purchase</strong> above.</p>
        </div>
      `;
      return;
    }

    const q = pfState.search.trim().toLowerCase();
    const filtered = enrichedAll.filter((m) => {
      if (!q) return true;
      return `${m.lot.ticker} ${m.name} ${m.lot.date} ${m.lot.note || ""}`.toLowerCase().includes(q);
    });

    if (pfState.viewMode === "lots") {
      filtered.sort((a, b) => {
        if (pfState.sortBy === "val_desc") return b.value - a.value;
        if (pfState.sortBy === "gain_desc") return b.gainPct - a.gainPct;
        if (pfState.sortBy === "ytd_desc") return (b.ytdPct ?? -9999) - (a.ytdPct ?? -9999);
        if (pfState.sortBy === "date_desc") return b.lot.date.localeCompare(a.lot.date);
        return a.lot.ticker.localeCompare(b.lot.ticker);
      });

      const rows = filtered.map((m) => {
        const gCls = m.gainDollar >= 0 ? "pos" : "neg";
        const yCls = (m.ytdPct ?? 0) >= 0 ? "pos" : "neg";
        const aCls = (m.estDollarPerYear ?? 0) >= 0 ? "pos" : "neg";
        const badge = m.mode === "funds"
          ? `<span class="fund-type-badge ${m.isMF ? "mf" : "etf"}">${m.isMF ? "MF" : "ETF"}</span>`
          : `<span class="exchange-sub">STOCK</span>`;

        return `
          <tr>
            <td>
              <div class="ticker-stack">
                <span class="ticker-badge">${esc(m.lot.ticker)}</span>
                ${badge}
              </div>
            </td>
            <td>
              <div class="stock-name">${esc(m.name)}</div>
              <div class="subgroup-tag">${esc(m.lot.date)} · ${m.daysHeld}d held${m.lot.note ? ` · ${esc(m.lot.note)}` : ""}</div>
            </td>
            <td class="num">${fmtShares(m.shares)}</td>
            <td class="num">
              <div>${fmtMoney(m.buyPrice)}</div>
              <div class="cell-sub">Cost ${fmtMoneyCompact(m.cost)}</div>
            </td>
            <td class="num">
              <strong>${fmtMoney(m.currentPrice)}</strong>
              <div class="cell-sub">Val ${fmtMoneyCompact(m.value)}</div>
            </td>
            <td class="num ${gCls}">
              <strong>${fmtMoney(m.gainDollar, true)}</strong>
              <div class="cell-sub ${gCls}">${fmtPct(m.gainPct, 2)}</div>
            </td>
            <td class="num ${m.ytdPct !== null ? yCls : ""}" title="${m.boughtThisYear ? "Bought this year — equals gain since buy date" : "Asset YTD performance applied to this lot"}">
              <strong>${m.ytdPct !== null ? fmtPct(m.ytdPct, 1) : "—"}</strong>
              <div class="cell-sub">${m.ytdDollar !== null ? fmtMoneyCompact(m.ytdDollar, true) : ""}</div>
            </td>
            <td class="num ${m.estDollarPerYear !== null ? aCls : ""}" title="${m.daysHeld < 30 ? "Annualized pace starts after 30 days held" : "Annualized dollar pace and compound annual growth rate (CAGR)"}">
              ${m.estDollarPerYear !== null
                ? `<strong>${fmtMoneyCompact(m.estDollarPerYear, true)}/yr</strong><div class="cell-sub">${fmtPct(m.cagrPct, 1)}/yr</div>`
                : `<span style="color:var(--text-muted);">— (&lt;30d)</span>`}
            </td>
            <td class="num">
              ${m.estAnnualDiv > 0 ? `<strong>${fmtMoneyCompact(m.estAnnualDiv)}/yr</strong><div class="cell-sub">${m.yieldPct.toFixed(2)}%</div>` : "—"}
            </td>
            <td>
              <div class="pf-row-actions">
                <button type="button" class="pf-act-btn" data-pf-edit="${esc(m.lot.id)}">Edit</button>
                <button type="button" class="pf-act-btn danger" data-pf-delete="${esc(m.lot.id)}" title="Remove purchase">✕</button>
              </div>
            </td>
          </tr>
        `;
      }).join("");

      bodyEl.innerHTML = `
        <table class="pf-table">
          <thead>
            <tr>
              <th>Ticker</th>
              <th>Asset &amp; Buy Date</th>
              <th class="num">Shares</th>
              <th class="num">Buy / Cost</th>
              <th class="num">Now / Value</th>
              <th class="num">Total Gain</th>
              <th class="num">Year Gain (YTD)</th>
              <th class="num">Est. Gain / Yr</th>
              <th class="num">Est. Div / Yr</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    } else {
      const grouped = groupEnrichedByTicker(filtered);
      grouped.sort((a, b) => {
        if (pfState.sortBy === "val_desc") return b.value - a.value;
        if (pfState.sortBy === "gain_desc") return b.gainPct - a.gainPct;
        if (pfState.sortBy === "ytd_desc") return (b.ytdPct ?? -9999) - (a.ytdPct ?? -9999);
        if (pfState.sortBy === "date_desc") return b.earliestDate.localeCompare(a.earliestDate);
        return a.ticker.localeCompare(b.ticker);
      });

      const rows = grouped.map((g) => {
        const gCls = g.gainDollar >= 0 ? "pos" : "neg";
        const yCls = (g.ytdPct ?? 0) >= 0 ? "pos" : "neg";
        const aCls = (g.estDollarPerYear ?? 0) >= 0 ? "pos" : "neg";
        const weightPct = summary.totalValue > 0 ? (g.value / summary.totalValue) * 100 : 0;

        return `
          <tr>
            <td><span class="ticker-badge">${esc(g.ticker)}</span></td>
            <td>
              <div class="stock-name">${esc(g.name)}</div>
              <div class="subgroup-tag">${g.lots.length} ${g.lots.length === 1 ? "lot" : "lots"} · ${weightPct.toFixed(1)}% of portfolio</div>
            </td>
            <td class="num">${fmtShares(g.shares)}</td>
            <td class="num">
              <div>Avg ${fmtMoney(g.avgBuy)}</div>
              <div class="cell-sub">Cost ${fmtMoneyCompact(g.cost)}</div>
            </td>
            <td class="num">
              <strong>${fmtMoney(g.currentPrice)}</strong>
              <div class="cell-sub">Val ${fmtMoneyCompact(g.value)}</div>
            </td>
            <td class="num ${gCls}">
              <strong>${fmtMoney(g.gainDollar, true)}</strong>
              <div class="cell-sub ${gCls}">${fmtPct(g.gainPct, 2)}</div>
            </td>
            <td class="num ${g.ytdPct !== null ? yCls : ""}">
              <strong>${g.ytdPct !== null ? fmtPct(g.ytdPct, 1) : "—"}</strong>
              <div class="cell-sub">${g.ytdPct !== null ? fmtMoneyCompact(g.ytdDollar, true) : ""}</div>
            </td>
            <td class="num ${g.estDollarPerYear !== null ? aCls : ""}">
              ${g.estDollarPerYear !== null ? `<strong>${fmtMoneyCompact(g.estDollarPerYear, true)}/yr</strong>` : `<span style="color:var(--text-muted);">— (&lt;30d)</span>`}
            </td>
            <td class="num">
              ${g.estAnnualDiv > 0 ? `<strong>${fmtMoneyCompact(g.estAnnualDiv)}/yr</strong><div class="cell-sub">${g.yieldPct.toFixed(2)}%</div>` : "—"}
            </td>
            <td>
              <button type="button" class="pf-act-btn" data-pf-buymore="${esc(g.ticker)}" data-pf-mode="${esc(g.mode)}">＋ Buy More</button>
            </td>
          </tr>
        `;
      }).join("");

      bodyEl.innerHTML = `
        <table class="pf-table">
          <thead>
            <tr>
              <th>Ticker</th>
              <th>Asset &amp; Allocation</th>
              <th class="num">Total Shares</th>
              <th class="num">Avg Buy / Cost</th>
              <th class="num">Now / Value</th>
              <th class="num">Total Gain</th>
              <th class="num">Year Gain (YTD)</th>
              <th class="num">Est. Gain / Yr</th>
              <th class="num">Est. Div / Yr</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }
  }

  function openStatusModal() {
    injectStyles();
    injectStatusModal();
    pfState.statusOpen = true;
    renderStatusModal();
    const backdrop = document.getElementById("pf-status-backdrop");
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
  }

  function closeStatusModal() {
    pfState.statusOpen = false;
    const backdrop = document.getElementById("pf-status-backdrop");
    if (backdrop) {
      backdrop.classList.remove("open");
      backdrop.setAttribute("aria-hidden", "true");
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (pfState.buyOpen) closeBuyModal();
    else if (pfState.statusOpen) closeStatusModal();
  });

  window.PortfolioTracker = {
    openBuyModal,
    openStatusModal,
    getOwnedSummary,
    updateStatusBadge
  };

  document.addEventListener("DOMContentLoaded", () => {
    injectStyles();
    updateStatusBadge();
    const btn = document.getElementById("btn-portfolio-status");
    if (btn) btn.addEventListener("click", openStatusModal);
  });
})();
// === END OF portfolio_tracker.js ===