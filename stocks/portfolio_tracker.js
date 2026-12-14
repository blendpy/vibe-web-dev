/* Portfolio Tracker — Buy, Sell, Realized & Unrealized Status Dashboard */

(function () {
  const LOTS_KEY = "weekend_portfolio_lots_v1";
  const SALES_KEY = "weekend_portfolio_sales_v1";

  const pfState = {
    lots: loadArray(LOTS_KEY),
    sales: loadArray(SALES_KEY),
    statusOpen: false,
    buyOpen: false,
    sellOpen: false,
    editingLotId: null,
    editingSaleId: null,
    viewMode: "lots",   // lots | grouped | realized
    sortBy: "val_desc", // val_desc | gain_desc | ytd_desc | date_desc | ticker_asc
    search: ""
  };

  // --- Persistence ---
  function loadArray(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveAll() {
    localStorage.setItem(LOTS_KEY, JSON.stringify(pfState.lots));
    localStorage.setItem(SALES_KEY, JSON.stringify(pfState.sales));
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

  function round4(n) {
    return Math.round(n * 10000) / 10000;
  }

  // --- Lot & Sale Financial Math ---
  function getSoldSharesForLot(lotId, excludeSaleId = null) {
    return round4(
      pfState.sales
        .filter((s) => s.lotId === lotId && s.id !== excludeSaleId)
        .reduce((acc, s) => acc + (Number(s.shares) || 0), 0)
    );
  }

  function calcLotMetrics(lot) {
    const found = findAsset(lot.ticker, lot.mode);
    const item = found ? found.item : null;
    const resolvedMode = found ? found.mode : (lot.mode || "stocks");

    const originalShares = Number(lot.shares) || 0;
    const soldShares = getSoldSharesForLot(lot.id);
    const remainingShares = Math.max(0, round4(originalShares - soldShares));
    const buyPrice = Number(lot.buyPrice) || 0;
    const currentPrice = item && typeof item.price === "number" ? item.price : buyPrice;

    const cost = remainingShares * buyPrice;
    const value = remainingShares * currentPrice;
    const gainDollar = value - cost;
    const gainPct = cost > 0 ? (gainDollar / cost) * 100 : 0;

    const now = new Date();
    const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const buyMid = new Date(`${lot.date}T00:00:00`);
    const validDate = !Number.isNaN(buyMid.getTime());
    const daysHeld = validDate ? Math.max(0, Math.round((todayMid - buyMid) / 86400000)) : 0;
    const yearsHeld = daysHeld / 365.25;

    let ytdPct = null;
    let ytdDollar = null;
    let ytdBase = cost;
    const boughtThisYear = validDate && buyMid.getFullYear() >= now.getFullYear();

    if (remainingShares > 0) {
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
    }

    let estDollarPerYear = null;
    let cagrPct = null;
    if (remainingShares > 0 && daysHeld >= 30 && yearsHeld > 0) {
      estDollarPerYear = gainDollar / yearsHeld;
      if (buyPrice > 0 && currentPrice > 0) {
        cagrPct = (Math.pow(currentPrice / buyPrice, 1 / yearsHeld) - 1) * 100;
      }
    }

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
      originalShares,
      soldShares,
      shares: remainingShares,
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

  function calcSaleMetrics(sale) {
    const lot = pfState.lots.find((l) => l.id === sale.lotId) || null;
    const ticker = lot ? lot.ticker : (sale.ticker || "");
    const mode = lot ? lot.mode : (sale.mode || "stocks");
    const found = findAsset(ticker, mode);
    const item = found ? found.item : null;

    const shares = Number(sale.shares) || 0;
    const buyPrice = lot ? (Number(lot.buyPrice) || 0) : (Number(sale.buyPrice) || 0);
    const sellPrice = Number(sale.sellPrice) || 0;
    const buyDate = lot ? lot.date : (sale.buyDate || "");
    const sellDate = sale.sellDate || todayISO();

    const costBasis = shares * buyPrice;
    const proceeds = shares * sellPrice;
    const realizedGainDollar = proceeds - costBasis;
    const realizedGainPct = costBasis > 0 ? (realizedGainDollar / costBasis) * 100 : 0;

    const buyMid = new Date(`${buyDate}T00:00:00`);
    const sellMid = new Date(`${sellDate}T00:00:00`);
    const validDates = !Number.isNaN(buyMid.getTime()) && !Number.isNaN(sellMid.getTime());
    const daysHeld = validDates ? Math.max(0, Math.round((sellMid - buyMid) / 86400000)) : 0;
    const isLongTerm = daysHeld > 365;

    return {
      sale,
      lot,
      ticker,
      mode,
      name: item ? item.name : `${ticker} (Not in market_data.js)`,
      isMF: mode === "funds" && item && item.type === "Mutual Fund",
      shares,
      buyPrice,
      sellPrice,
      buyDate,
      sellDate,
      costBasis,
      proceeds,
      realizedGainDollar,
      realizedGainPct,
      daysHeld,
      isLongTerm
    };
  }

  function calcPortfolioSummary(activeLots, enrichedSales) {
    let totalCost = 0;
    let totalValue = 0;
    let totalYtdDollar = 0;
    let totalYtdBase = 0;
    let totalEstYrDollar = 0;
    let eligibleYrCount = 0;
    let weightedCagrNum = 0;
    let weightedCagrDen = 0;
    let totalAnnualDiv = 0;

    for (const m of activeLots) {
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

    let realizedCost = 0;
    let realizedProceeds = 0;
    let realizedGainDollar = 0;
    for (const s of enrichedSales) {
      realizedCost += s.costBasis;
      realizedProceeds += s.proceeds;
      realizedGainDollar += s.realizedGainDollar;
    }
    const realizedGainPct = realizedCost > 0 ? (realizedGainDollar / realizedCost) * 100 : 0;

    const totalGainDollar = totalValue - totalCost;
    const totalGainPct = totalCost > 0 ? (totalGainDollar / totalCost) * 100 : 0;
    const portfolioYtdPct = totalYtdBase > 0 ? (totalYtdDollar / totalYtdBase) * 100 : null;
    const portfolioCagrPct = weightedCagrDen > 0 ? weightedCagrNum / weightedCagrDen : null;
    const portfolioYieldPct = totalValue > 0 ? (totalAnnualDiv / totalValue) * 100 : 0;

    return {
      activeLotCount: activeLots.length,
      saleCount: enrichedSales.length,
      totalCost,
      totalValue,
      totalGainDollar,
      totalGainPct,
      realizedCost,
      realizedProceeds,
      realizedGainDollar,
      realizedGainPct,
      totalYtdDollar,
      portfolioYtdPct,
      totalEstYrDollar: eligibleYrCount > 0 ? totalEstYrDollar : null,
      portfolioCagrPct,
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
      g.shares = round4(g.shares + m.shares);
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
      .map(calcLotMetrics)
      .filter((m) => m.shares > 0);

    if (matching.length === 0) return null;
    const shares = round4(matching.reduce((a, m) => a + m.shares, 0));
    const cost = matching.reduce((a, m) => a + m.cost, 0);
    const value = matching.reduce((a, m) => a + m.value, 0);
    const gainDollar = value - cost;
    const gainPct = cost > 0 ? (gainDollar / cost) * 100 : 0;
    return { count: matching.length, shares, cost, value, gainDollar, gainPct };
  }

  function updateStatusBadge() {
    const el = document.getElementById("status-lot-count");
    if (!el) return;
    const activeCount = pfState.lots.map(calcLotMetrics).filter((m) => m.shares > 0).length;
    el.textContent = String(activeCount);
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
      .pf-backdrop.pf-modal-layer {
        z-index: 110;
      }
      .pf-status-modal {
        width: min(1300px, 97vw);
        height: min(88vh, 830px);
        background: var(--bg-surface, #111827);
        color: var(--text-main, #f1f5f9);
        border: 1px solid var(--border, #334155);
        border-radius: 14px;
        box-shadow: var(--shadow, 0 20px 50px rgba(0, 0, 0, 0.55));
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .pf-form-modal {
        width: min(480px, 95vw);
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
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 7px;
        padding: 12px 18px;
        background: var(--bg-surface, #111827);
        border-bottom: 1px solid var(--border, #334155);
        flex-shrink: 0;
      }
      @media (max-width: 1120px) {
        .pf-summary-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
      }
      @media (max-width: 640px) {
        .pf-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      .pf-stat-card {
        background: var(--bg-panel, #1e293b);
        border: 1px solid var(--border, #334155);
        border-radius: 9px;
        padding: 8px 10px;
        min-width: 0;
      }
      .pf-stat-card .pf-stat-label {
        font-size: 0.69rem;
        color: var(--text-muted, #94a3b8);
        text-transform: uppercase;
        letter-spacing: 0.03em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .pf-stat-card .pf-stat-val {
        font-size: 0.98rem;
        font-weight: 700;
        margin-top: 2px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .pf-stat-card .pf-stat-sub {
        font-size: 0.71rem;
        color: var(--text-muted, #94a3b8);
        margin-top: 1px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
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
        gap: 4px;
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
      .pf-act-btn.sell {
        border-color: rgba(245, 158, 11, 0.5);
        color: var(--warn, #f59e0b);
      }
      .pf-act-btn.sell:hover {
        border-color: var(--warn, #f59e0b);
        background: var(--warn, #f59e0b);
        color: #111827;
      }
      .pf-act-btn.danger:hover {
        border-color: var(--negative, #ef4444);
        background: var(--negative, #ef4444);
        color: #ffffff;
      }
      .pf-term-badge {
        display: inline-block;
        font-size: 0.69rem;
        font-weight: 700;
        padding: 2px 6px;
        border-radius: 4px;
        border: 1px solid var(--border, #334155);
      }
      .pf-term-badge.lt {
        background: rgba(34, 197, 94, 0.14);
        border-color: rgba(34, 197, 94, 0.4);
        color: var(--positive, #22c55e);
      }
      .pf-term-badge.st {
        background: rgba(245, 158, 11, 0.14);
        border-color: rgba(245, 158, 11, 0.4);
        color: var(--warn, #f59e0b);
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
        display: flex;
        align-items: center;
        justify-content: space-between;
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
        flex-direction: column;
        gap: 5px;
        font-size: 0.83rem;
      }
      .pf-preview-line {
        display: flex;
        justify-content: space-between;
        align-items: center;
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
    backdrop.className = "pf-backdrop pf-modal-layer";
    backdrop.setAttribute("aria-hidden", "true");

    backdrop.innerHTML = `
      <div class="pf-form-modal" role="dialog" aria-modal="true" aria-labelledby="pf-buy-title">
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
            <div class="pf-preview-line">
              <span>Total Cost Basis</span>
              <strong id="pf-cost-preview">$0.00</strong>
            </div>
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
          const alreadySold = getSoldSharesForLot(pfState.editingLotId);
          if (shares < alreadySold) {
            alert(`You have already sold ${fmtShares(alreadySold)} shares from this lot. Purchased shares cannot be less than ${fmtShares(alreadySold)}.`);
            return;
          }
          pfState.lots[idx] = {
            ...pfState.lots[idx],
            ticker,
            mode,
            date,
            buyPrice: round4(buyPrice),
            shares: round4(shares),
            note
          };
        }
      } else {
        pfState.lots.push({
          id: `lot_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          ticker,
          mode,
          date,
          buyPrice: round4(buyPrice),
          shares: round4(shares),
          note
        });
      }

      saveAll();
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

  // --- Sell / Edit Sale Modal ---
  function injectSellModal() {
    if (document.getElementById("pf-sell-backdrop")) return;
    const backdrop = document.createElement("div");
    backdrop.id = "pf-sell-backdrop";
    backdrop.className = "pf-backdrop pf-modal-layer";
    backdrop.setAttribute("aria-hidden", "true");

    backdrop.innerHTML = `
      <div class="pf-form-modal" role="dialog" aria-modal="true" aria-labelledby="pf-sell-title">
        <div class="pf-header">
          <div>
            <h2 id="pf-sell-title">－ Log Sale</h2>
            <div class="pf-header-sub" id="pf-sell-sub">Sell shares from a purchase lot to realize gains</div>
          </div>
          <button type="button" class="btn" id="pf-sell-close">✕</button>
        </div>

        <form class="pf-form" id="pf-sell-form">
          <div class="pf-field">
            <label for="pf-sell-lot">Purchase Lot</label>
            <select id="pf-sell-lot" required></select>
          </div>

          <div class="pf-field-row">
            <div class="pf-field">
              <label for="pf-sell-date">Sell Date</label>
              <input type="date" id="pf-sell-date" required />
            </div>
            <div class="pf-field">
              <label for="pf-sell-price">Sell Price ($ / share)</label>
              <input type="number" id="pf-sell-price" step="0.0001" min="0.0001" required />
            </div>
          </div>

          <div class="pf-field-row">
            <div class="pf-field">
              <label for="pf-sell-shares">
                <span>Shares to Sell</span>
                <button type="button" class="pf-act-btn" id="pf-sell-max-btn" style="padding:1px 6px;font-size:0.68rem;">Max</button>
              </label>
              <input type="number" id="pf-sell-shares" step="0.0001" min="0.0001" placeholder="e.g. 5" required />
            </div>
            <div class="pf-field">
              <label for="pf-sell-note">Note (optional)</label>
              <input type="text" id="pf-sell-note" maxlength="60" placeholder="e.g. Rebalance, Tax harvest" />
            </div>
          </div>

          <div class="pf-preview-box">
            <div class="pf-preview-line">
              <span>Sale Proceeds / Cost Basis</span>
              <strong id="pf-sell-proceeds-preview">$0.00 / $0.00</strong>
            </div>
            <div class="pf-preview-line">
              <span>Realized Gain / Loss</span>
              <strong id="pf-sell-gain-preview">$0.00 (0.0%)</strong>
            </div>
            <div class="pf-preview-line">
              <span>Holding Period</span>
              <span id="pf-sell-term-preview">—</span>
            </div>
          </div>

          <div class="pf-form-actions">
            <button type="button" class="btn" id="pf-sell-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary" id="pf-sell-submit">Save Sale</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdrop);

    document.getElementById("pf-sell-close").addEventListener("click", closeSellModal);
    document.getElementById("pf-sell-cancel").addEventListener("click", closeSellModal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeSellModal();
    });

    const lotSel = document.getElementById("pf-sell-lot");
    const dateIn = document.getElementById("pf-sell-date");
    const priceIn = document.getElementById("pf-sell-price");
    const sharesIn = document.getElementById("pf-sell-shares");

    function getAvailableForSelectedLot() {
      const lotId = lotSel.value;
      const lot = pfState.lots.find((l) => l.id === lotId);
      if (!lot) return 0;
      const soldOthers = getSoldSharesForLot(lotId, pfState.editingSaleId);
      return Math.max(0, round4((Number(lot.shares) || 0) - soldOthers));
    }

    function updateSellPreview() {
      const lot = pfState.lots.find((l) => l.id === lotSel.value);
      const sp = parseFloat(priceIn.value);
      const sh = parseFloat(sharesIn.value);
      const avail = getAvailableForSelectedLot();

      document.getElementById("pf-sell-max-btn").textContent = `Max (${fmtShares(avail)})`;

      if (!lot || !Number.isFinite(sp) || !Number.isFinite(sh) || sp <= 0 || sh <= 0) {
        document.getElementById("pf-sell-proceeds-preview").textContent = "$0.00 / $0.00";
        document.getElementById("pf-sell-gain-preview").textContent = "$0.00 (0.0%)";
        document.getElementById("pf-sell-gain-preview").className = "";
        document.getElementById("pf-sell-term-preview").textContent = "—";
        return;
      }

      const basis = sh * (Number(lot.buyPrice) || 0);
      const proceeds = sh * sp;
      const gain = proceeds - basis;
      const gainPct = basis > 0 ? (gain / basis) * 100 : 0;

      document.getElementById("pf-sell-proceeds-preview").textContent = `${fmtMoney(proceeds)} / ${fmtMoney(basis)}`;
      const gainEl = document.getElementById("pf-sell-gain-preview");
      gainEl.textContent = `${fmtMoney(gain, true)} (${fmtPct(gainPct, 2)})`;
      gainEl.className = gain >= 0 ? "pos" : "neg";

      const buyMid = new Date(`${lot.date}T00:00:00`);
      const sellMid = new Date(`${dateIn.value}T00:00:00`);
      if (!Number.isNaN(buyMid.getTime()) && !Number.isNaN(sellMid.getTime())) {
        const days = Math.max(0, Math.round((sellMid - buyMid) / 86400000));
        const isLT = days > 365;
        document.getElementById("pf-sell-term-preview").innerHTML =
          `<span class="pf-term-badge ${isLT ? "lt" : "st"}">${isLT ? "Long-Term (> 1 Yr)" : "Short-Term (≤ 1 Yr)"} · ${days}d</span>`;
      } else {
        document.getElementById("pf-sell-term-preview").textContent = "—";
      }
    }

    lotSel.addEventListener("change", () => {
      if (!pfState.editingSaleId) {
        const lot = pfState.lots.find((l) => l.id === lotSel.value);
        if (lot) {
          const found = findAsset(lot.ticker, lot.mode);
          if (found && typeof found.item.price === "number") {
            priceIn.value = found.item.price.toFixed(2);
          }
          sharesIn.value = "";
        }
      }
      updateSellPreview();
    });

    dateIn.addEventListener("input", updateSellPreview);
    priceIn.addEventListener("input", updateSellPreview);
    sharesIn.addEventListener("input", updateSellPreview);

    document.getElementById("pf-sell-max-btn").addEventListener("click", () => {
      const avail = getAvailableForSelectedLot();
      if (avail > 0) {
        sharesIn.value = String(avail);
        updateSellPreview();
      }
    });

    document.getElementById("pf-sell-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const lotId = lotSel.value;
      const lot = pfState.lots.find((l) => l.id === lotId);
      const sellDate = dateIn.value;
      const sellPrice = parseFloat(priceIn.value);
      const shares = round4(parseFloat(sharesIn.value));
      const note = document.getElementById("pf-sell-note").value.trim();

      if (!lot || !sellDate || !Number.isFinite(sellPrice) || sellPrice <= 0 || !Number.isFinite(shares) || shares <= 0) {
        return;
      }

      const avail = getAvailableForSelectedLot();
      if (shares > avail + 0.0001) {
        alert(`Only ${fmtShares(avail)} shares remain available in this purchase lot.`);
        return;
      }

      if (pfState.editingSaleId) {
        const idx = pfState.sales.findIndex((s) => s.id === pfState.editingSaleId);
        if (idx !== -1) {
          pfState.sales[idx] = {
            ...pfState.sales[idx],
            lotId: lot.id,
            ticker: lot.ticker,
            mode: lot.mode,
            buyDate: lot.date,
            buyPrice: lot.buyPrice,
            sellDate,
            sellPrice: round4(sellPrice),
            shares,
            note
          };
        }
      } else {
        pfState.sales.push({
          id: `sale_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          lotId: lot.id,
          ticker: lot.ticker,
          mode: lot.mode,
          buyDate: lot.date,
          buyPrice: lot.buyPrice,
          sellDate,
          sellPrice: round4(sellPrice),
          shares,
          note
        });
      }

      saveAll();
      closeSellModal();
      if (pfState.statusOpen) renderStatusModal();
    });
  }

  function openSellModal({ lotId = null, saleId = null } = {}) {
    injectStyles();
    injectSellModal();

    const existingSale = saleId ? pfState.sales.find((s) => s.id === saleId) : null;
    pfState.editingSaleId = existingSale ? existingSale.id : null;

    const candidateLots = pfState.lots
      .map((l) => {
        const soldOthers = getSoldSharesForLot(l.id, pfState.editingSaleId);
        const avail = Math.max(0, round4((Number(l.shares) || 0) - soldOthers));
        return { lot: l, avail };
      })
      .filter((x) => x.avail > 0);

    if (candidateLots.length === 0) {
      alert("You don't have any open shares available to sell yet. Log a purchase first.");
      return;
    }

    const lotSel = document.getElementById("pf-sell-lot");
    lotSel.innerHTML = candidateLots.map(({ lot, avail }) =>
      `<option value="${esc(lot.id)}">${esc(lot.ticker)} — Bought ${esc(lot.date)} (${fmtShares(avail)} sh avail @ ${fmtMoney(lot.buyPrice)})</option>`
    ).join("");

    const preferredLotId = existingSale ? existingSale.lotId : lotId;
    if (preferredLotId && candidateLots.some((x) => x.lot.id === preferredLotId)) {
      lotSel.value = preferredLotId;
    }

    const selectedEntry = candidateLots.find((x) => x.lot.id === lotSel.value) || candidateLots[0];
    const found = findAsset(selectedEntry.lot.ticker, selectedEntry.lot.mode);

    document.getElementById("pf-sell-title").textContent = existingSale
      ? `✏️ Edit Sale — ${selectedEntry.lot.ticker}`
      : `－ Sell ${selectedEntry.lot.ticker}`;
    document.getElementById("pf-sell-sub").textContent = found
      ? `${found.item.name} · Current Price: ${fmtMoney(found.item.price)}`
      : `Lot bought ${selectedEntry.lot.date} @ ${fmtMoney(selectedEntry.lot.buyPrice)}`;
    document.getElementById("pf-sell-submit").textContent = existingSale ? "Save Sale Changes" : "Record Sale";

    document.getElementById("pf-sell-date").value = existingSale ? existingSale.sellDate : todayISO();
    document.getElementById("pf-sell-price").value = existingSale
      ? String(existingSale.sellPrice)
      : (found && typeof found.item.price === "number" ? found.item.price.toFixed(2) : String(selectedEntry.lot.buyPrice));
    document.getElementById("pf-sell-shares").value = existingSale ? String(existingSale.shares) : "";
    document.getElementById("pf-sell-note").value = existingSale ? (existingSale.note || "") : "";

    pfState.sellOpen = true;
    const backdrop = document.getElementById("pf-sell-backdrop");
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");

    // Trigger live preview
    document.getElementById("pf-sell-shares").dispatchEvent(new Event("input"));
    document.getElementById("pf-sell-shares").focus();
  }

  function closeSellModal() {
    pfState.sellOpen = false;
    pfState.editingSaleId = null;
    const backdrop = document.getElementById("pf-sell-backdrop");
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
            <h2 id="pf-status-title">💼 Portfolio Purchase &amp; Realized Gains Status</h2>
            <div class="pf-header-sub">Live valuation against market_data.js · Log buys or sells, modify lots, or review realized gains</div>
          </div>
          <div class="pf-header-actions">
            <button type="button" class="btn btn-primary" id="pf-add-lot-btn">＋ Add Purchase</button>
            <button type="button" class="btn" id="pf-add-sale-btn">－ Log Sale</button>
            <button type="button" class="btn" id="pf-status-close">✕ Close</button>
          </div>
        </div>

        <div class="pf-summary-grid" id="pf-summary-grid"></div>

        <div class="pf-toolbar">
          <div class="pf-toolbar-group">
            <input type="search" id="pf-search-input" class="search-input" style="min-width:200px;" placeholder="Filter ticker, name, note..." />
            <select id="pf-sort-select" class="sort-select" aria-label="Sort portfolio">
              <option value="val_desc">Sort: Value / Proceeds (High → Low)</option>
              <option value="gain_desc">Sort: Gain % (High → Low)</option>
              <option value="ytd_desc">Sort: Year Gain % (High → Low)</option>
              <option value="date_desc">Sort: Date (Newest)</option>
              <option value="ticker_asc">Sort: Ticker (A → Z)</option>
            </select>
          </div>

          <div class="pf-toolbar-group">
            <div class="seg-toggle" role="group" aria-label="Status view mode">
              <button type="button" id="pf-view-lots" class="active">Purchase Lots</button>
              <button type="button" id="pf-view-grouped">Grouped by Ticker</button>
              <button type="button" id="pf-view-realized">Realized Sales <span class="tab-count" id="pf-realized-count">0</span></button>
            </div>
          </div>
        </div>

        <div class="pf-body" id="pf-status-body"></div>

        <div class="pf-footer">
          <span>Annualized $/yr and CAGR % appear after 30 days held. Long-Term (&gt;1 Yr) vs Short-Term (≤1 Yr) is shown on Realized Sales.</span>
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

    document.getElementById("pf-add-sale-btn").addEventListener("click", () => {
      openSellModal({});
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

    document.getElementById("pf-view-realized").addEventListener("click", () => {
      pfState.viewMode = "realized";
      renderStatusModal();
    });

    // Delegated Sell / Edit / Remove actions inside Status tables
    document.getElementById("pf-status-body").addEventListener("click", (e) => {
      const sellLotBtn = e.target.closest("[data-pf-sell]");
      if (sellLotBtn) {
        openSellModal({ lotId: sellLotBtn.dataset.pfSell });
        return;
      }
      const editBtn = e.target.closest("[data-pf-edit]");
      if (editBtn) {
        openBuyModal({ lotId: editBtn.dataset.pfEdit });
        return;
      }
      const delBtn = e.target.closest("[data-pf-delete]");
      if (delBtn) {
        const id = delBtn.dataset.pfDelete;
        const lot = pfState.lots.find((l) => l.id === id);
        if (!lot) return;
        const linkedSales = pfState.sales.filter((s) => s.lotId === id);
        const msg = linkedSales.length > 0
          ? `Remove ${lot.ticker} (${lot.date}) AND its ${linkedSales.length} recorded sale(s)?`
          : `Remove purchase of ${lot.shares} shares of ${lot.ticker} (${lot.date})?`;
        if (confirm(msg)) {
          pfState.lots = pfState.lots.filter((l) => l.id !== id);
          pfState.sales = pfState.sales.filter((s) => s.lotId !== id);
          saveAll();
          renderStatusModal();
        }
        return;
      }
      const editSaleBtn = e.target.closest("[data-pf-edit-sale]");
      if (editSaleBtn) {
        openSellModal({ saleId: editSaleBtn.dataset.pfEditSale });
        return;
      }
      const delSaleBtn = e.target.closest("[data-pf-del-sale]");
      if (delSaleBtn) {
        const saleId = delSaleBtn.dataset.pfDelSale;
        const sale = pfState.sales.find((s) => s.id === saleId);
        if (sale && confirm(`Delete sale of ${sale.shares} shares of ${sale.ticker} on ${sale.sellDate}? The shares will be restored to your active lot.`)) {
          pfState.sales = pfState.sales.filter((s) => s.id !== saleId);
          saveAll();
          renderStatusModal();
        }
        return;
      }
      const buyMoreBtn = e.target.closest("[data-pf-buymore]");
      if (buyMoreBtn) {
        openBuyModal({ ticker: buyMoreBtn.dataset.pfBuymore, mode: buyMoreBtn.dataset.pfMode });
      }
    });

    document.getElementById("pf-export-btn").addEventListener("click", exportPortfolioJson);
    const importInput = document.getElementById("pf-import-file");
    document.getElementById("pf-import-btn").addEventListener("click", () => importInput.click());
    importInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        importPortfolioJson(e.target.files[0]);
        e.target.value = "";
      }
    });
  }

  function exportPortfolioJson() {
    const payload = {
      exportedAt: new Date().toISOString(),
      lots: pfState.lots,
      sales: pfState.sales
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `weekend_portfolio_${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importPortfolioJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        const incomingLots = Array.isArray(data) ? data : (Array.isArray(data.lots) ? data.lots : null);
        const incomingSales = Array.isArray(data.sales) ? data.sales : [];
        if (!incomingLots) throw new Error("Invalid format");

        const validLots = incomingLots.filter((l) =>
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

        const validSales = incomingSales.filter((s) =>
          s && typeof s.lotId === "string" && typeof s.sellDate === "string" &&
          Number.isFinite(Number(s.sellPrice)) && Number.isFinite(Number(s.shares))
        ).map((s) => ({
          id: s.id || `sale_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          lotId: s.lotId,
          ticker: String(s.ticker || "").toUpperCase(),
          mode: s.mode === "funds" ? "funds" : "stocks",
          buyDate: String(s.buyDate || ""),
          buyPrice: Number(s.buyPrice) || 0,
          sellDate: s.sellDate,
          sellPrice: Number(s.sellPrice),
          shares: Number(s.shares),
          note: String(s.note || "")
        }));

        if (confirm(`Import ${validLots.length} purchase lot(s) and ${validSales.length} sale(s)? This replaces your current portfolio records.`)) {
          pfState.lots = validLots;
          pfState.sales = validSales;
          saveAll();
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
    document.getElementById("pf-view-realized").classList.toggle("active", pfState.viewMode === "realized");

    const allEnrichedLots = pfState.lots.map(calcLotMetrics);
    const activeLots = allEnrichedLots.filter((m) => m.shares > 0);
    const enrichedSales = pfState.sales.map(calcSaleMetrics);
    const summary = calcPortfolioSummary(activeLots, enrichedSales);

    const realizedCountEl = document.getElementById("pf-realized-count");
    if (realizedCountEl) realizedCountEl.textContent = String(enrichedSales.length);

    const gainCls = summary.totalGainDollar >= 0 ? "pos" : "neg";
    const realCls = summary.realizedGainDollar >= 0 ? "pos" : "neg";
    const ytdCls = (summary.totalYtdDollar ?? 0) >= 0 ? "pos" : "neg";
    const yrCls = (summary.totalEstYrDollar ?? 0) >= 0 ? "pos" : "neg";

    document.getElementById("pf-summary-grid").innerHTML = `
      <div class="pf-stat-card">
        <div class="pf-stat-label">Current Value</div>
        <div class="pf-stat-val">${fmtMoney(summary.totalValue)}</div>
        <div class="pf-stat-sub">${summary.activeLotCount} open ${summary.activeLotCount === 1 ? "lot" : "lots"}</div>
      </div>
      <div class="pf-stat-card">
        <div class="pf-stat-label">Open Cost Basis</div>
        <div class="pf-stat-val">${fmtMoney(summary.totalCost)}</div>
        <div class="pf-stat-sub">Remaining shares</div>
      </div>
      <div class="pf-stat-card">
        <div class="pf-stat-label">Unrealized Gain</div>
        <div class="pf-stat-val ${gainCls}">${fmtMoney(summary.totalGainDollar, true)}</div>
        <div class="pf-stat-sub ${gainCls}">${fmtPct(summary.totalGainPct, 2)} on open</div>
      </div>
      <div class="pf-stat-card" title="Locked-in profits and losses from completed sales">
        <div class="pf-stat-label">Realized Gain</div>
        <div class="pf-stat-val ${enrichedSales.length > 0 ? realCls : ""}">${enrichedSales.length > 0 ? fmtMoney(summary.realizedGainDollar, true) : "$0.00"}</div>
        <div class="pf-stat-sub ${enrichedSales.length > 0 ? realCls : ""}">${enrichedSales.length > 0 ? `${fmtPct(summary.realizedGainPct, 2)} (${enrichedSales.length} ${enrichedSales.length === 1 ? "sale" : "sales"})` : "No sales yet"}</div>
      </div>
      <div class="pf-stat-card" title="Gain for the current calendar year across open lots">
        <div class="pf-stat-label">Gain This Year</div>
        <div class="pf-stat-val ${ytdCls}">${summary.portfolioYtdPct !== null ? fmtPct(summary.portfolioYtdPct, 1) : "—"}</div>
        <div class="pf-stat-sub ${ytdCls}">${summary.portfolioYtdPct !== null ? fmtMoneyCompact(summary.totalYtdDollar, true) + " YTD" : "No YTD data"}</div>
      </div>
      <div class="pf-stat-card" title="Estimated annualized gain/loss rate on lots held 30+ days">
        <div class="pf-stat-label">Est. Gain / Year</div>
        <div class="pf-stat-val ${summary.totalEstYrDollar !== null ? yrCls : ""}">${summary.totalEstYrDollar !== null ? fmtMoneyCompact(summary.totalEstYrDollar, true) + "/yr" : "—"}</div>
        <div class="pf-stat-sub">${summary.portfolioCagrPct !== null ? fmtPct(summary.portfolioCagrPct, 1) + " avg CAGR" : "Needs 30+ days"}</div>
      </div>
      <div class="pf-stat-card" title="Estimated yearly cash dividends/distributions at current yield">
        <div class="pf-stat-label">Est. Dividends / Yr</div>
        <div class="pf-stat-val pos">${fmtMoneyCompact(summary.totalAnnualDiv)}/yr</div>
        <div class="pf-stat-sub">${summary.portfolioYieldPct.toFixed(2)}% portfolio yield</div>
      </div>
    `;

    const bodyEl = document.getElementById("pf-status-body");
    const q = pfState.search.trim().toLowerCase();

    // --- Tab 3: Realized Sales ---
    if (pfState.viewMode === "realized") {
      if (enrichedSales.length === 0) {
        bodyEl.innerHTML = `
          <div class="empty-state" style="margin-top: 24px;">
            <h3>No realized sales recorded yet</h3>
            <p style="margin-top:6px;">Click <strong>Sell</strong> on any lot in <strong>Purchase Lots</strong> (or click <strong>－ Log Sale</strong> above) to record a partial or full sale.</p>
          </div>
        `;
        return;
      }

      const filteredSales = enrichedSales.filter((s) => {
        if (!q) return true;
        return `${s.ticker} ${s.name} ${s.buyDate} ${s.sellDate} ${s.sale.note || ""}`.toLowerCase().includes(q);
      });

      filteredSales.sort((a, b) => {
        if (pfState.sortBy === "val_desc") return b.proceeds - a.proceeds;
        if (pfState.sortBy === "gain_desc") return b.realizedGainPct - a.realizedGainPct;
        if (pfState.sortBy === "ytd_desc") return b.realizedGainDollar - a.realizedGainDollar;
        if (pfState.sortBy === "date_desc") return b.sellDate.localeCompare(a.sellDate);
        return a.ticker.localeCompare(b.ticker);
      });

      const rows = filteredSales.map((s) => {
        const gCls = s.realizedGainDollar >= 0 ? "pos" : "neg";
        return `
          <tr>
            <td><span class="ticker-badge">${esc(s.ticker)}</span></td>
            <td>
              <div class="stock-name">${esc(s.name)}</div>
              <div class="subgroup-tag">Bought ${esc(s.buyDate)} → Sold ${esc(s.sellDate)}${s.sale.note ? ` · ${esc(s.sale.note)}` : ""}</div>
            </td>
            <td>
              <span class="pf-term-badge ${s.isLongTerm ? "lt" : "st"}">${s.isLongTerm ? "Long-Term (>1 Yr)" : "Short-Term (≤1 Yr)"}</span>
              <div class="cell-sub">${s.daysHeld} days held</div>
            </td>
            <td class="num">${fmtShares(s.shares)}</td>
            <td class="num">
              <div>${fmtMoney(s.buyPrice)}</div>
              <div class="cell-sub">Basis ${fmtMoneyCompact(s.costBasis)}</div>
            </td>
            <td class="num">
              <strong>${fmtMoney(s.sellPrice)}</strong>
              <div class="cell-sub">Proc. ${fmtMoneyCompact(s.proceeds)}</div>
            </td>
            <td class="num ${gCls}">
              <strong>${fmtMoney(s.realizedGainDollar, true)}</strong>
              <div class="cell-sub ${gCls}">${fmtPct(s.realizedGainPct, 2)}</div>
            </td>
            <td>
              <div class="pf-row-actions">
                <button type="button" class="pf-act-btn" data-pf-edit-sale="${esc(s.sale.id)}">Edit</button>
                <button type="button" class="pf-act-btn danger" data-pf-del-sale="${esc(s.sale.id)}" title="Delete sale">✕</button>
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
              <th>Asset &amp; Trade Dates</th>
              <th>Holding Term</th>
              <th class="num">Shares Sold</th>
              <th class="num">Buy / Basis</th>
              <th class="num">Sell / Proceeds</th>
              <th class="num">Realized Gain</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
      return;
    }

    // --- Tabs 1 & 2: Active Purchase Lots & Grouped by Ticker ---
    if (activeLots.length === 0) {
      bodyEl.innerHTML = `
        <div class="empty-state" style="margin-top: 24px;">
          <h3>${pfState.lots.length > 0 ? "All recorded lots have been sold" : "No purchases recorded yet"}</h3>
          <p style="margin-top:6px;">${pfState.lots.length > 0 ? "Switch to the <strong>Realized Sales</strong> tab to view your closed trades, or click <strong>＋ Add Purchase</strong> to log a new position." : "Click <strong>Buy</strong> on any stock/fund card, inside the right-hand chart panel, or click <strong>＋ Add Purchase</strong> above."}</p>
        </div>
      `;
      return;
    }

    const filtered = activeLots.filter((m) => {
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
            <td class="num">
              <strong>${fmtShares(m.shares)}</strong>
              ${m.soldShares > 0 ? `<div class="cell-sub">of ${fmtShares(m.originalShares)}</div>` : ""}
            </td>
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
                <button type="button" class="pf-act-btn sell" data-pf-sell="${esc(m.lot.id)}">Sell</button>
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
              <th class="num">Unrealized</th>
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
              <div class="pf-row-actions">
                <button type="button" class="pf-act-btn" data-pf-buymore="${esc(g.ticker)}" data-pf-mode="${esc(g.mode)}">＋ Buy</button>
                <button type="button" class="pf-act-btn sell" data-pf-sell="${esc(g.lots[0].lot.id)}">Sell</button>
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
              <th>Asset &amp; Allocation</th>
              <th class="num">Total Shares</th>
              <th class="num">Avg Buy / Cost</th>
              <th class="num">Now / Value</th>
              <th class="num">Unrealized</th>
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
    if (pfState.sellOpen) closeSellModal();
    else if (pfState.buyOpen) closeBuyModal();
    else if (pfState.statusOpen) closeStatusModal();
  });

  window.PortfolioTracker = {
    openBuyModal,
    openSellModal,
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