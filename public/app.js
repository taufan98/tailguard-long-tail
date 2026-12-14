/* TailGuard frontend — vanilla JS, no external dependencies.
 *
 * API consumed (same origin):
 *   GET /api/health            -> { ok|status, coingecko?, rpc?, ... }
 *   GET /api/scout             -> { tokens|candidates|results: [...] } or [...]
 *   GET /api/wallet/:address   -> { totalValueUsd, riskScore, decision, holdings: [...] }
 *
 * The schema is deliberately tolerated: common field aliases are accepted,
 * optional fields may be missing, and failures are shown honestly instead
 * of being replaced with invented data.
 */
"use strict";

/* ---------------- state ---------------- */
const state = {
  wallet: null,          // normalized wallet result
  walletRaw: null,
  walletAddress: "",
  scout: [],             // normalized scout tokens
  scoutRaw: null,
  health: null,
  log: [],               // newest first
  logSignatures: new Map(),
  autoRefresh: true,
  countdown: 60,
  refreshing: false,
  phantomAddress: "",
};
const AUTO_REFRESH_SECONDS = 60;
const $ = (id) => document.getElementById(id);

/* ---------------- small helpers ---------------- */
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function pick(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  return undefined;
}
function num(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "string" ? Number(v.replace(/[$,%\s]/g, "")) : Number(v);
  return Number.isFinite(n) ? n : null;
}
/** Scores may arrive as 0–1 or 0–100; normalize to 0–100 (null if absent). */
function score100(v) {
  const n = num(v);
  if (n === null) return null;
  return Math.max(0, Math.min(100, n <= 1 ? n * 100 : n));
}
function fmtUsd(v, { compact = false } = {}) {
  const n = num(v);
  if (n === null) return "—";
  const abs = Math.abs(n);
  if (compact && abs >= 10000) return "$" + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : abs > 0 ? 6 : 2;
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtAmount(v) {
  const n = num(v);
  if (n === null) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) >= 1000 ? 2 : 6 });
}
function fmtPct(v, digits = 1) {
  const n = num(v);
  return n === null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}
function truncAddr(a) {
  const s = String(a || "");
  return s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-6)}` : s;
}
function fmtTime(d = new Date()) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(d);
}
function decisionClass(decision) {
  const d = String(decision || "").trim().toUpperCase();
  if (["HOLD", "BUY", "ACCUMULATE", "LOW"].includes(d)) return "badge-" + d.toLowerCase();
  if (["WATCH", "MEDIUM", "MODERATE"].includes(d)) return "badge-" + d.toLowerCase();
  if (["TRIM", "REDUCE", "SELL", "AVOID", "HIGH", "CRITICAL"].includes(d)) return "badge-" + d.toLowerCase();
  return d ? "badge-info" : "badge-unknown";
}
function badge(decision) {
  const d = String(decision || "").trim().toUpperCase();
  return d ? `<span class="badge ${decisionClass(d)}">${esc(d)}</span>` : `<span class="badge badge-unknown">No verdict</span>`;
}
function changeHtml(v) {
  const n = num(v);
  if (n === null) return `<span class="flat">—</span>`;
  const cls = n > 0.05 ? "up" : n < -0.05 ? "down" : "flat";
  const arrow = n > 0.05 ? "▲ " : n < -0.05 ? "▼ " : "";
  return `<span class="${cls}">${arrow}${fmtPct(n)}</span>`;
}
let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove("show"); setTimeout(() => { el.hidden = true; }, 220); }, 3400);
}

/* ---------------- API ---------------- */
async function fetchJSON(path, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(path, { headers: { Accept: "application/json" }, signal: ctrl.signal });
  } catch (err) {
    throw new Error(err.name === "AbortError"
      ? `Request to ${path} timed out after ${Math.round(timeoutMs / 1000)}s.`
      : `Could not reach ${path} (${err.message}). Is the TailGuard server running?`);
  } finally { clearTimeout(timer); }

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!res.ok) {
    const serverMsg = data && pick(data, ["error", "message", "detail"]);
    throw new Error(serverMsg ? `${serverMsg} (HTTP ${res.status})` : `${path} returned HTTP ${res.status}.`);
  }
  if (data === null) throw new Error(`${path} returned a non-JSON response.`);
  if (data && typeof data === "object" && data.error && !Array.isArray(data)) {
    throw new Error(String(pick(data, ["error", "message"]) || "API reported an error."));
  }
  return data;
}

/* ---------------- normalization (tolerant schema) ---------------- */
function asArray(data, keys) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  for (const k of keys) if (Array.isArray(data[k])) return data[k];
  if (data.data && typeof data.data === "object") return asArray(data.data, keys);
  return [];
}
function reasonsOf(obj) {
  const r = pick(obj, ["reasons", "signals", "notes", "rationale", "explanations", "factors"]);
  if (Array.isArray(r)) return r.map((x) => (typeof x === "string" ? x : pick(x, ["text", "label", "message", "name"]) || "")).filter(Boolean);
  if (typeof r === "string" && r.trim()) return [r.trim()];
  return [];
}
function normalizeToken(t, totalValue) {
  const value = num(pick(t, ["valueUsd", "value_usd", "usdValue", "value", "valueUSD"]));
  let weight = num(pick(t, ["weightPct", "weight_pct", "allocationPct", "allocation_pct", "weight", "sharePct", "share"]));
  if (weight !== null && weight <= 1 && pick(t, ["weightPct", "allocationPct", "sharePct"]) === undefined) weight *= 100;
  if (weight === null && value !== null && totalValue) weight = (value / totalValue) * 100;
  return {
    symbol: String(pick(t, ["symbol", "ticker"]) || "?").toUpperCase(),
    name: String(pick(t, ["name", "tokenName"]) || pick(t, ["symbol", "ticker"]) || "Unknown token"),
    mint: String(pick(t, ["mint", "address", "mintAddress", "id", "contractAddress"]) || ""),
    amount: num(pick(t, ["amount", "balance", "uiAmount", "quantity", "tokenAmount"])),
    price: num(pick(t, ["priceUsd", "price_usd", "price", "usdPrice", "currentPrice"])),
    value,
    weight,
    change24h: num(pick(t, ["change24h", "priceChange24h", "change_24h", "price_change_percentage_24h", "change24hPct", "pctChange24h"])),
    change7d: num(pick(t, ["change7d", "priceChange7d", "price_change_percentage_7d_in_currency", "change7dPct"])),
    marketCap: num(pick(t, ["marketCap", "market_cap", "mcap"])),
    volume24h: num(pick(t, ["volume24h", "total_volume", "volume_24h", "volume"])),
    liquidity: num(pick(t, ["liquidityUsd", "liquidity_usd", "liquidity"])),
    score: score100(pick(t, ["score", "opportunityScore", "safetyScore", "scoutScore", "agentScore"])),
    riskScore: score100(pick(t, ["riskScore", "risk_score"])),
    decision: String(pick(t, ["decision", "action", "verdict", "recommendation"]) || "").toUpperCase(),
    riskLevel: String(pick(t, ["riskLevel", "risk_level", "risk"]) || "").toUpperCase(),
    reasons: reasonsOf(t),
    image: String(pick(t, ["image", "logoUrl", "logo", "icon"]) || ""),
    coingeckoId: String(pick(t, ["coingeckoId", "coinId", "cgId"]) || ""),
  };
}
function metricOf(container, keys) {
  const raw = pick(container, keys);
  if (raw === undefined) return null;
  if (raw && typeof raw === "object") {
    return { score: score100(pick(raw, ["score", "value", "riskScore"])), label: String(pick(raw, ["label", "level", "note", "description"]) || "") };
  }
  return { score: score100(raw), label: "" };
}
function normalizeWallet(data, address) {
  const root = (data && typeof data === "object" && data.data && !Array.isArray(data.data) && !data.holdings) ? data.data : data;
  const summary = (root && (root.summary || root.portfolio || root.risk)) || {};
  const merged = { ...summary, ...root };
  const holdingsRaw = asArray(root, ["holdings", "tokens", "assets", "positions", "balances"]);
  let total = num(pick(merged, ["totalValueUsd", "portfolioValueUsd", "totalUsd", "total_value_usd", "valueUsd", "netWorthUsd", "total"]));
  const holdings = holdingsRaw.map((h) => normalizeToken(h, total));
  if (total === null) {
    const sum = holdings.reduce((acc, h) => acc + (h.value || 0), 0);
    total = holdings.some((h) => h.value !== null) ? sum : null;
    holdings.forEach((h) => { if (h.weight === null && h.value !== null && total) h.weight = (h.value / total) * 100; });
  }
  holdings.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const metricsSrc = { ...(root.metrics || {}), ...merged };
  return {
    address: String(pick(root, ["address", "wallet", "owner"]) || address),
    total,
    riskScore: score100(pick(merged, ["riskScore", "risk_score", "score", "overallRisk", "portfolioRiskScore"])),
    riskLevel: String(pick(merged, ["riskLevel", "risk_level", "level"]) || "").toUpperCase(),
    decision: String(pick(merged, ["decision", "verdict", "action", "recommendation"]) || "").toUpperCase(),
    summary: String(pick(merged, ["summary", "explanation", "rationale", "headline", "message"]) || ""),
    reasons: reasonsOf(merged),
    holdings,
    metrics: {
      concentration: metricOf(metricsSrc, ["concentration", "concentrationRisk", "concentrationScore"]),
      momentum: metricOf(metricsSrc, ["momentum", "momentumScore"]),
      liquidity: metricOf(metricsSrc, ["liquidity", "liquidityScore", "liquidityRisk"]),
    },
    alerts: asArray(root, ["alerts", "decisions", "log", "events"]),
    updatedAt: pick(root, ["updatedAt", "timestamp", "asOf"]) || null,
  };
}
function normalizeScout(data) {
  return asArray(data, ["tokens", "candidates", "results", "scout", "items", "coins"])
    .map((t) => normalizeToken(t, null))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
}

/* ---------------- decision log ---------------- */
function addLog({ decision = "", source = "agent", message, signature, force = false }) {
  const sig = signature || `${source}|${decision}|${message}`;
  if (!force && state.logSignatures.get(sig) === message) return; // unchanged verdict — don't flood on refresh
  state.logSignatures.set(sig, message);
  state.log.unshift({ time: new Date(), decision: String(decision || "").toUpperCase(), source, message });
  state.log = state.log.slice(0, 80);
  renderLog();
}
function renderLog() {
  const body = $("logBody");
  if (!state.log.length) {
    body.innerHTML = `<div class="state"><h3>No decisions yet</h3><p>Analyze a wallet or wait for the Market Scout — every agent verdict will be recorded here with a timestamp.</p></div>`;
    return;
  }
  body.innerHTML = `<ul class="log-list">${state.log.map((e) => `
    <li class="log-item">
      <span class="log-time">${esc(fmtTime(e.time))}</span>
      <span>${e.decision ? badge(e.decision) : `<span class="badge badge-unknown">Info</span>`}</span>
      <span class="log-msg"><span class="log-source">${esc(e.source)}</span> · ${e.message}</span>
    </li>`).join("")}</ul>`;
}
function logWalletDecision(w) {
  if (w.decision || w.riskScore !== null) {
    addLog({
      decision: w.decision, source: "wallet agent",
      signature: `wallet|${w.address}`,
      message: `<strong>${esc(truncAddr(w.address))}</strong> — ${w.total !== null ? esc(fmtUsd(w.total)) + " across " : ""}${w.holdings.length} holding${w.holdings.length === 1 ? "" : "s"}${w.riskScore !== null ? `, risk <strong>${Math.round(w.riskScore)}/100</strong>` : ""}${w.decision ? ` → <strong>${esc(w.decision)}</strong>` : ""}.`,
    });
  }
  for (const h of w.holdings) {
    if (!h.decision) continue;
    addLog({
      decision: h.decision, source: "holding",
      signature: `holding|${w.address}|${h.mint || h.symbol}`,
      message: `<strong>${esc(h.symbol)}</strong>${h.weight !== null ? ` (${h.weight.toFixed(1)}% of wallet)` : ""} → <strong>${esc(h.decision)}</strong>${h.reasons[0] ? ` — ${esc(h.reasons[0])}` : ""}`,
    });
  }
  for (const a of w.alerts) {
    const msg = typeof a === "string" ? a : pick(a, ["message", "text", "summary", "title"]);
    if (!msg) continue;
    addLog({ decision: pick(a, ["decision", "action", "level"]) || "", source: "alert", signature: `alert|${msg}`, message: esc(msg) });
  }
}
function logScoutDecisions(tokens) {
  for (const t of tokens.slice(0, 8)) {
    if (!t.decision && t.score === null) continue;
    addLog({
      decision: t.decision, source: "market scout",
      signature: `scout|${t.mint || t.symbol}`,
      message: `<strong>${esc(t.symbol)}</strong>${t.score !== null ? ` scored <strong>${Math.round(t.score)}/100</strong>` : ""}${t.decision ? ` → <strong>${esc(t.decision)}</strong>` : ""}${t.reasons[0] ? ` — ${esc(t.reasons[0])}` : ""}`,
    });
  }
}

/* ---------------- shared render pieces ---------------- */
function avatarHtml(token, alt) {
  const initial = esc((token.symbol || "?").slice(0, 2));
  if (/^https:\/\//i.test(token.image)) {
    return `<span class="asset-avatar ${alt ? "alt" : ""}"><img src="${esc(token.image)}" alt="" loading="lazy" data-initial="${initial}" /></span>`;
  }
  return `<span class="asset-avatar ${alt ? "alt" : ""}" aria-hidden="true">${initial}</span>`;
}
function bindAvatarFallbacks(root) {
  root.querySelectorAll("img[data-initial]").forEach((img) => {
    img.addEventListener("error", () => { img.parentElement.textContent = img.dataset.initial; }, { once: true });
  });
}
function loadingHtml(label) {
  return `<div class="state" role="status"><div class="spinner" aria-hidden="true"></div><h3>${esc(label)}</h3><p>Reading Solana and pricing with CoinGecko…</p></div>
          <div class="skeleton" aria-hidden="true"><div class="skel"></div><div class="skel"></div><div class="skel"></div></div>`;
}
function errorHtml(title, err, retryAction) {
  return `<div class="state state-error" role="alert">
    <h3>${esc(title)}</h3>
    <p>The API request failed — nothing below is guessed or cached as live data.</p>
    <p style="margin-top:8px"><code>${esc(err.message || String(err))}</code></p>
    <button class="btn" type="button" data-retry="${esc(retryAction)}">↻ Retry</button>
  </div>`;
}
function emptyHtml(title, text) {
  return `<div class="state"><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;
}

/* ---------------- wallet panel ---------------- */
function riskColor(score) { return score === null ? "#64748e" : score < 35 ? "#8dd63f" : score < 65 ? "#ffb224" : "#ff5c6c"; }
function riskWord(score, level) {
  if (level) return level;
  if (score === null) return "UNKNOWN";
  return score < 35 ? "LOW" : score < 65 ? "MEDIUM" : "HIGH";
}
function metricHtml(label, metric, { goodWhenHigh = false, fallback = "" } = {}) {
  if (!metric || metric.score === null) {
    return `<div class="metric"><dt>${esc(label)}</dt><dd>—</dd><small>${esc(fallback || "not reported by API")}</small></div>`;
  }
  const s = Math.round(metric.score);
  return `<div class="metric"><dt>${esc(label)}</dt><dd>${s}<small style="display:inline"> /100</small></dd>
    ${metric.label ? `<small>${esc(metric.label)}</small>` : ""}
    <div class="meter ${goodWhenHigh ? "is-good" : ""}"><i style="width:${s}%"></i></div></div>`;
}
function renderWallet(w) {
  const body = $("walletBody");
  const top = w.holdings[0];
  const summary = w.summary || (w.holdings.length
    ? `${w.holdings.length} holding${w.holdings.length === 1 ? "" : "s"} priced via CoinGecko${top && top.weight !== null ? `; largest position is ${top.symbol} at ${top.weight.toFixed(1)}% of the wallet` : ""}.`
    : "No priced holdings were returned for this address.");
  const arc = 251.3; // semicircle r=80
  const filled = w.riskScore === null ? 0 : (w.riskScore / 100) * arc;

  const rows = w.holdings.map((h, i) => `
    <tr>
      <td><div class="asset-cell">${avatarHtml(h, i % 2 === 1)}
        <span><span class="asset-name">${esc(h.symbol)}</span> <span class="flat">${esc(h.name !== h.symbol ? h.name : "")}</span>
        ${h.mint ? `<br /><span class="asset-sub" title="${esc(h.mint)}">${esc(truncAddr(h.mint))}</span>` : ""}</span></div></td>
      <td class="num">${fmtAmount(h.amount)}</td>
      <td class="num">${h.price === null ? `<span class="unpriced" title="CoinGecko returned no price for this token">unpriced</span>` : fmtUsd(h.price)}</td>
      <td class="num"><strong>${fmtUsd(h.value)}</strong></td>
      <td class="weight-cell">${h.weight === null ? "—" : h.weight.toFixed(1) + "%"}
        ${h.weight !== null ? `<div class="weight-bar"><i style="width:${Math.min(100, h.weight)}%"></i></div>` : ""}</td>
      <td class="num">${changeHtml(h.change24h)}</td>
      <td>${h.decision ? badge(h.decision) : (h.riskLevel ? badge(h.riskLevel) : `<span class="flat">—</span>`)}</td>
    </tr>`).join("");

  body.innerHTML = `
  <div class="wallet-result">
    <div class="verdict-row">
      <div class="gauge-wrap" role="img" aria-label="Risk score ${w.riskScore === null ? "unknown" : Math.round(w.riskScore) + " out of 100"}">
        <svg class="gauge" viewBox="0 0 200 112" aria-hidden="true">
          <path class="gauge-track" d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke-width="15" stroke-linecap="round"/>
          <path class="gauge-value" d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="${riskColor(w.riskScore)}" stroke-width="15" stroke-linecap="round"
                stroke-dasharray="${arc}" stroke-dashoffset="${arc - filled}"/>
        </svg>
        <div class="gauge-score" style="color:${riskColor(w.riskScore)}">${w.riskScore === null ? "—" : Math.round(w.riskScore)}</div>
        <div class="gauge-label">Risk score · ${esc(riskWord(w.riskScore, w.riskLevel))}</div>
      </div>
      <div class="verdict-main">
        <div class="verdict-line">
          <span class="verdict-total">${fmtUsd(w.total)}</span>
          ${badge(w.decision)}
          ${w.riskLevel && w.riskLevel !== w.decision ? badge(w.riskLevel) : ""}
        </div>
        <div class="verdict-addr" title="${esc(w.address)}">${esc(w.address)}</div>
        <p class="verdict-summary">${esc(summary)}</p>
        <dl class="metric-grid">
          ${metricHtml("Concentration risk", w.metrics.concentration, { fallback: top && top.weight !== null ? `top holding ${top.symbol} ${top.weight.toFixed(1)}%` : "" })}
          ${metricHtml("Momentum", w.metrics.momentum, { goodWhenHigh: true })}
          ${metricHtml("Liquidity", w.metrics.liquidity, { goodWhenHigh: true })}
        </dl>
      </div>
    </div>
    ${w.reasons.length ? `<ul class="reasons">${w.reasons.slice(0, 6).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
    ${w.holdings.length ? `
    <div class="table-wrap"><table>
      <thead><tr><th>Asset</th><th class="num">Amount</th><th class="num">Price</th><th class="num">Value</th><th>Weight</th><th class="num">24h</th><th>Agent</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>` : emptyHtml("No holdings found", "This wallet returned no SOL or SPL token balances the API could price. It may be empty, or its tokens may be too illiquid for CoinGecko coverage.")}
  </div>`;
  bindAvatarFallbacks(body);
  $("walletUpdated").textContent = `Updated ${fmtTime()}`;
  updateKpis();
}
async function analyzeWallet(address, { silent = false } = {}) {
  const btn = $("analyzeBtn");
  if (!silent) { $("walletBody").innerHTML = loadingHtml("Analyzing wallet…"); btn.disabled = true; btn.textContent = "Analyzing…"; }
  try {
    const data = await fetchJSON(`/api/wallet/${encodeURIComponent(address)}`);
    const w = normalizeWallet(data, address);
    state.wallet = w; state.walletRaw = data; state.walletAddress = address;
    renderWallet(w);
    logWalletDecision(w);
    state.logSignatures.delete(`error|wallet|${address}`);
    return true;
  } catch (err) {
    if (!silent || !state.wallet) $("walletBody").innerHTML = errorHtml("Wallet analysis failed", err, "wallet");
    addLog({ decision: "WATCH", source: "wallet agent", signature: `error|wallet|${address}`, message: `Analysis of <strong>${esc(truncAddr(address))}</strong> failed — ${esc(err.message)}` });
    return false;
  } finally {
    btn.disabled = false; btn.textContent = "Analyze";
  }
}

/* ---------------- scout panel ---------------- */
function renderScout(tokens) {
  const body = $("scoutBody");
  if (!tokens.length) {
    body.innerHTML = emptyHtml("No scout candidates", "The Market Scout returned an empty list. Trending Solana tokens may be unavailable from CoinGecko right now — try refreshing in a minute.");
    updateKpis();
    return;
  }
  body.innerHTML = `<div class="scout-grid">${tokens.map((t, i) => `
    <article class="scout-card">
      <div class="scout-top">
        <div class="scout-id">${avatarHtml(t, i % 2 === 0)}
          <span><span class="asset-name">${esc(t.symbol)}</span> <span class="flat">${esc(t.name !== t.symbol ? t.name : "")}</span>
          ${t.mint ? `<br /><span class="asset-sub" title="${esc(t.mint)}">${esc(truncAddr(t.mint))}</span>` : (t.coingeckoId ? `<br /><span class="asset-sub">${esc(t.coingeckoId)}</span>` : "")}</span>
        </div>
        <div class="scout-price"><strong>${fmtUsd(t.price)}</strong><span>${changeHtml(t.change24h)} <span class="flat">24h</span></span></div>
      </div>
      <div class="score-row">
        <span class="score-num">${t.score === null ? "—" : Math.round(t.score)}<small>/100</small></span>
        <span class="score-track"><span class="score-fill" style="display:block;width:${t.score ?? 0}%"></span></span>
        ${badge(t.decision || t.riskLevel)}
      </div>
      <div class="score-label">Agent score · higher = stronger setup</div>
      ${(t.marketCap !== null || t.volume24h !== null || t.liquidity !== null || t.change7d !== null) ? `
      <div class="scout-meta">
        ${t.marketCap !== null ? `<span>MCap ${fmtUsd(t.marketCap, { compact: true })}</span>` : ""}
        ${t.volume24h !== null ? `<span>Vol 24h ${fmtUsd(t.volume24h, { compact: true })}</span>` : ""}
        ${t.liquidity !== null ? `<span>Liquidity ${fmtUsd(t.liquidity, { compact: true })}</span>` : ""}
        ${t.change7d !== null ? `<span>7d ${fmtPct(t.change7d)}</span>` : ""}
      </div>` : ""}
      ${t.reasons.length ? `<ul class="scout-reasons">${t.reasons.slice(0, 3).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
    </article>`).join("")}</div>`;
  bindAvatarFallbacks(body);
  updateKpis();
}
async function loadScout({ silent = false } = {}) {
  if (!silent) $("scoutBody").innerHTML = loadingHtml("Scouting the long tail…");
  try {
    const data = await fetchJSON("/api/scout");
    state.scout = normalizeScout(data);
    state.scoutRaw = data;
    renderScout(state.scout);
    logScoutDecisions(state.scout);
    state.logSignatures.delete("error|scout");
    return true;
  } catch (err) {
    if (!silent || !state.scout.length) $("scoutBody").innerHTML = errorHtml("Market Scout unavailable", err, "scout");
    addLog({ decision: "WATCH", source: "market scout", signature: "error|scout", message: `Scout fetch failed — ${esc(err.message)}` });
    return false;
  }
}

/* ---------------- health + KPIs ---------------- */
async function loadHealth() {
  const pill = $("healthPill"), text = $("healthText");
  try {
    const data = await fetchJSON("/api/health", 10000);
    state.health = data;
    const status = String(pick(data, ["status", "state"]) || "").toLowerCase();
    const ok = data.ok === true || ["ok", "healthy", "up", "online"].includes(status) || (data.ok === undefined && !status);
    pill.className = "health-pill " + (ok ? "is-ok" : "is-down");
    const parts = [];
    const cg = pick(data, ["coingecko", "coinGecko", "dataSource"]);
    const rpc = pick(data, ["rpc", "solanaRpc", "solana"]);
    if (cg) parts.push(`CoinGecko: ${typeof cg === "object" ? pick(cg, ["status", "state"]) || "connected" : cg}`);
    if (rpc) parts.push(`Solana RPC: ${typeof rpc === "object" ? pick(rpc, ["status", "state"]) || "connected" : rpc}`);
    text.textContent = ok ? "Agent online" : `API ${status || "degraded"}`;
    pill.title = parts.length ? parts.join(" · ") : "GET /api/health";
    $("footerHealth").textContent = parts.length ? parts.join(" · ") : (ok ? "API healthy" : "API degraded");
    return ok;
  } catch (err) {
    pill.className = "health-pill is-down";
    text.textContent = "API offline";
    pill.title = err.message;
    $("footerHealth").textContent = "API unreachable — start the server with npm start";
    return false;
  }
}
function updateKpis() {
  const w = state.wallet;
  $("kpiValue").textContent = w ? fmtUsd(w.total, { compact: true }) : "—";
  $("kpiValueSub").textContent = w ? truncAddr(w.address) : "analyze a wallet";
  $("kpiRisk").textContent = w && w.riskScore !== null ? `${Math.round(w.riskScore)}/100` : "—";
  $("kpiRisk").style.color = w ? riskColor(w.riskScore) : "";
  $("kpiRiskSub").textContent = w ? `${riskWord(w.riskScore, w.riskLevel).toLowerCase()} risk${w.decision ? " · " + w.decision : ""}` : "0 low · 100 high";
  $("kpiHoldings").textContent = w ? String(w.holdings.length) : "—";
  $("kpiHoldingsSub").textContent = w && w.holdings.length ? `top: ${w.holdings[0].symbol}${w.holdings[0].weight !== null ? " " + w.holdings[0].weight.toFixed(1) + "%" : ""}` : "priced positions";
  $("kpiScout").textContent = state.scout.length ? String(state.scout.length) : "—";
  $("kpiScoutSub").textContent = state.scout.length && state.scout[0].score !== null
    ? `top: ${state.scout[0].symbol} ${Math.round(state.scout[0].score)}/100` : "Solana ecosystem";
}

/* ---------------- export brief (markdown download) ---------------- */
function mdCell(v) { return String(v ?? "—").replace(/\|/g, "\\|").replace(/\n/g, " "); }
function buildBrief() {
  const now = new Date();
  const lines = [
    `# TailGuard Brief — ${now.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    "> Autonomous Solana long-tail risk agent. Market data by CoinGecko.",
    "> Automated heuristics only — **not financial advice**.",
    "",
  ];
  const w = state.wallet;
  if (w) {
    lines.push("## Wallet Agent", "",
      `- **Wallet:** \`${w.address}\``,
      `- **Portfolio value:** ${fmtUsd(w.total)}`,
      `- **Risk score:** ${w.riskScore === null ? "—" : Math.round(w.riskScore) + "/100"} (${riskWord(w.riskScore, w.riskLevel)})`,
      `- **Agent decision:** ${w.decision || "—"}`,
      "");
    if (w.summary) lines.push(w.summary, "");
    if (w.reasons.length) lines.push(...w.reasons.map((r) => `- ${r}`), "");
    if (w.holdings.length) {
      lines.push("| Asset | Amount | Price | Value | Weight | 24h | Agent |",
        "|---|---:|---:|---:|---:|---:|---|",
        ...w.holdings.map((h) => `| ${mdCell(h.symbol)} | ${fmtAmount(h.amount)} | ${h.price === null ? "unpriced" : fmtUsd(h.price)} | ${fmtUsd(h.value)} | ${h.weight === null ? "—" : h.weight.toFixed(1) + "%"} | ${fmtPct(h.change24h)} | ${mdCell(h.decision || h.riskLevel || "—")} |`),
        "");
    }
  } else {
    lines.push("## Wallet Agent", "", "_No wallet analyzed yet._", "");
  }
  lines.push("## Market Scout", "");
  if (state.scout.length) {
    lines.push("| Token | Price | 24h | Score | Decision | Why |",
      "|---|---:|---:|---:|---|---|",
      ...state.scout.map((t) => `| ${mdCell(t.symbol)} | ${fmtUsd(t.price)} | ${fmtPct(t.change24h)} | ${t.score === null ? "—" : Math.round(t.score) + "/100"} | ${mdCell(t.decision || "—")} | ${mdCell(t.reasons[0] || "—")} |`),
      "");
  } else lines.push("_Scout data unavailable at export time._", "");

  lines.push("## Agent Decision Log", "");
  if (state.log.length) {
    lines.push(...state.log.map((e) => `- ${fmtTime(e.time)} · [${e.source}] ${e.decision ? "**" + e.decision + "** · " : ""}${e.message.replace(/<[^>]+>/g, "")}`), "");
  } else lines.push("_No decisions logged yet._", "");
  lines.push("---", "Data by CoinGecko · Solana read-only · Generated by TailGuard. Not financial advice.");
  return lines.join("\n");
}
function exportBrief() {
  if (!state.wallet && !state.scout.length) toast("Nothing to export yet — analyze a wallet or wait for the scout first.");
  const blob = new Blob([buildBrief()], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `tailguard-brief-${new Date().toISOString().slice(0, 10)}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast("Brief downloaded as markdown.");
}

/* ---------------- Phantom (connect only — no transactions) ---------------- */
function phantomProvider() {
  const p = window.solana;
  return p && (p.isPhantom || p.isSolana) ? p : null;
}
function renderPhantom() {
  const slot = $("phantomSlot"), hint = $("phantomHint");
  const provider = phantomProvider();
  if (!provider) {
    slot.innerHTML = "";
    hint.textContent = "Phantom not detected — paste any address to analyze it read-only.";
    return;
  }
  hint.textContent = "Or connect Phantom to analyze your own wallet (connect only, no transaction).";
  if (state.phantomAddress) {
    slot.innerHTML = `<span class="phantom-addr" title="${esc(state.phantomAddress)}">👻 ${esc(truncAddr(state.phantomAddress))}</span>`;
    return;
  }
  slot.innerHTML = `<button id="phantomBtn" class="btn btn-phantom" type="button">Connect Phantom</button>`;
  $("phantomBtn").addEventListener("click", connectPhantom);
}
async function connectPhantom() {
  const provider = phantomProvider();
  if (!provider) { toast("Phantom wallet not detected in this browser."); return; }
  const btn = $("phantomBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Connecting…"; }
  try {
    const resp = await provider.connect(); // connect only — never sign, never transact
    const addr = String(resp?.publicKey?.toString?.() || provider.publicKey?.toString?.() || "");
    if (!addr) throw new Error("Phantom returned no public key.");
    state.phantomAddress = addr;
    $("walletInput").value = addr;
    renderPhantom();
    addLog({ source: "phantom", signature: `phantom|${addr}`, message: `Connected <strong>${esc(truncAddr(addr))}</strong> (read-only, no transaction).` });
    toast(`Phantom connected: ${truncAddr(addr)}`);
    analyzeWallet(addr);
  } catch (err) {
    toast(`Phantom connection cancelled or failed: ${err.message || err}`);
    renderPhantom();
  }
}

/* ---------------- auto-refresh ---------------- */
async function refreshAll({ silent = true } = {}) {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const jobs = [loadHealth(), loadScout({ silent })];
    const addr = state.walletAddress || $("walletInput").value.trim();
    if (isValidSolanaAddress(addr)) jobs.push(analyzeWallet(addr, { silent: silent && !!state.wallet }));
    await Promise.allSettled(jobs);
  } finally {
    state.refreshing = false;
    state.countdown = AUTO_REFRESH_SECONDS;
  }
}
function tickCountdown() {
  const el = $("autoRefreshCountdown");
  if (!state.autoRefresh) { el.textContent = "off"; return; }
  if (document.hidden || state.refreshing) { el.textContent = `${state.countdown}s`; return; }
  state.countdown -= 1;
  if (state.countdown <= 0) { el.textContent = "…"; refreshAll({ silent: true }); return; }
  el.textContent = `${state.countdown}s`;
}

/* ---------------- validation + wiring ---------------- */
function isValidSolanaAddress(a) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(a || "").trim());
}
function submitWallet(ev) {
  ev.preventDefault();
  const addr = $("walletInput").value.trim();
  const errEl = $("walletFormError");
  if (!isValidSolanaAddress(addr)) {
    errEl.textContent = "That doesn't look like a Solana address — it should be 32–44 base58 characters (no 0, O, I or l).";
    errEl.hidden = false;
    $("walletInput").focus();
    return;
  }
  errEl.hidden = true;
  state.countdown = AUTO_REFRESH_SECONDS;
  analyzeWallet(addr);
}

document.addEventListener("DOMContentLoaded", () => {
  renderLog();
  renderPhantom();
  setTimeout(renderPhantom, 900); // Phantom may inject after load
  window.addEventListener("solana#initialized", renderPhantom, { once: true });

  $("walletForm").addEventListener("submit", submitWallet);
  $("clearWalletBtn").addEventListener("click", () => { $("walletInput").value = ""; $("walletInput").focus(); });
  $("scoutRefreshBtn").addEventListener("click", () => { state.countdown = AUTO_REFRESH_SECONDS; loadScout(); });
  $("exportBtn").addEventListener("click", exportBrief);
  $("logClearBtn").addEventListener("click", () => {
    state.log = []; state.logSignatures.clear(); renderLog(); toast("Decision log cleared.");
  });
  $("autoRefreshToggle").addEventListener("click", () => {
    state.autoRefresh = !state.autoRefresh;
    const t = $("autoRefreshToggle");
    t.classList.toggle("is-on", state.autoRefresh);
    t.setAttribute("aria-checked", String(state.autoRefresh));
    state.countdown = AUTO_REFRESH_SECONDS;
    $("autoRefreshCountdown").textContent = state.autoRefresh ? `${AUTO_REFRESH_SECONDS}s` : "off";
    toast(state.autoRefresh ? "Auto-refresh on — every 60 seconds." : "Auto-refresh off.");
  });
  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-retry]");
    if (!btn) return;
    if (btn.dataset.retry === "scout") loadScout();
    if (btn.dataset.retry === "wallet") {
      const addr = $("walletInput").value.trim();
      if (isValidSolanaAddress(addr)) analyzeWallet(addr);
    }
  });

  setInterval(tickCountdown, 1000);
  refreshAll({ silent: false }); // health + scout + pre-filled example wallet
});
