// TailGuard server — zero-dependency Node >=18 http server.
// Serves public/ (frontend, owned by another team) plus a JSON API:
//   GET /api/health
//   GET /api/scout            CoinGecko trending + Solana-ecosystem markets, scored
//   GET /api/wallet/:address  Solana RPC holdings priced via CoinGecko, risk-scored
//   GET /api/token/:mint      single-mint due diligence (CoinGecko + on-chain supply/authorities)
//
// Pricing honesty rules:
//  - With COINGECKO_API_KEY set, mint pricing uses simple/token_price/solana.
//  - Without a key that endpoint is not usable for batch mint pricing, so we
//    fall back to a mint -> CoinGecko id mapping (coins/list?include_platform=true,
//    seeded with verified popular mints) + simple/price by id.
//  - A mint with no CoinGecko price is reported `priced:false`. Prices are
//    never estimated or fabricated. On upstream 429/failure we serve the
//    last cached payload marked `stale:true` instead of inventing data.

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ATTRIBUTION,
  KNOWN_MINTS,
  NATIVE_SOL,
  buildAlerts,
  concentration,
  isValidSolanaAddress,
  normalizeMarket,
  normalizeTrending,
  portfolioRisk,
  round,
  scoreMomentum,
  scoreToken,
  valuateHoldings,
} from "./src/agent.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const VERSION = "1.0.0";

// ------------------------------------------------------------- .env (tiny)
// Optional local .env for judges running outside a host that injects env.
// Existing process.env always wins; values are never logged.
(function loadDotEnv() {
  const file = path.join(ROOT, ".env");
  if (!existsSync(file)) return;
  try {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m || line.trim().startsWith("#")) continue;
      const [, key, raw] = m;
      if (process.env[key] === undefined) {
        process.env[key] = raw.replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    /* unreadable .env is non-fatal; real env still applies */
  }
})();

const PORT = Number(process.env.PORT) || 4173;
const COINGECKO_API_KEY = process.env.COINGECKO_API_KEY?.trim() || null;
const COINGECKO_BASE = "https://api.coingecko.com/api/v3";

// Public Solana RPCs, best-first. publicnode answers getBalance reliably;
// it blocks getTokenAccountsByOwner, so token-account reads race the rest.
// Override with SOLANA_RPC_URLS="https://a,https://b" (e.g. a keyed RPC).
const RPC_ENDPOINTS = (process.env.SOLANA_RPC_URLS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (RPC_ENDPOINTS.length === 0) {
  RPC_ENDPOINTS.push(
    "https://solana-rpc.publicnode.com",
    "https://api.mainnet-beta.solana.com",
    "https://solana-mainnet.public.blastapi.io",
    "https://solana-mainnet.rpc.extrnode.com",
    "https://solana.api.onfinality.io/public",
  );
}

const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const CACHE_TTL_MS = 60_000; // API payloads / CoinGecko market data
const MAPPING_TTL_MS = 6 * 60 * 60_000; // mint->id list changes slowly
const UPSTREAM_TIMEOUT_MS = 12_000;
const RPC_TIMEOUT_MS = 8_000;

// ------------------------------------------------------------------- cache

class TtlCache {
  #map = new Map();

  get size() {
    return this.#map.size;
  }

  peek(key) {
    return this.#map.get(key) ?? null;
  }

  /**
   * Return fresh data, loading via `loader` when expired. If the loader
   * fails (e.g. CoinGecko 429) and a previous value exists, serve it with
   * stale:true — real old data, clearly labelled, never fabricated.
   */
  async fetch(key, ttlMs, loader) {
    const hit = this.#map.get(key);
    if (hit && Date.now() - hit.fetchedAt < ttlMs) {
      return { data: hit.data, stale: false, fetchedAt: hit.fetchedAt, cached: true };
    }
    try {
      const data = await loader();
      const fetchedAt = Date.now();
      this.#map.set(key, { data, fetchedAt });
      return { data, stale: false, fetchedAt, cached: false };
    } catch (err) {
      if (hit) {
        return {
          data: hit.data,
          stale: true,
          fetchedAt: hit.fetchedAt,
          cached: true,
          error: describeError(err),
        };
      }
      throw err;
    }
  }
}

const cache = new TtlCache();

function describeError(err) {
  if (!err) return "unknown error";
  const status = err.status ? `HTTP ${err.status}` : null;
  return [status, err.message].filter(Boolean).join(" ") || "unknown error";
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// -------------------------------------------------------------- http helpers

async function fetchJson(url, { headers = {}, timeoutMs = UPSTREAM_TIMEOUT_MS, method = "GET", body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { accept: "application/json", "user-agent": `TailGuard/${VERSION}`, ...headers },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON upstream body */
  }
  if (!res.ok) {
    const detail =
      json?.status?.error_message || json?.error?.message || json?.error || text.slice(0, 160);
    const err = new Error(`upstream ${new URL(url).hostname}: ${detail || res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function coingecko(pathname) {
  const headers = {};
  if (COINGECKO_API_KEY) headers["x-cg-demo-api-key"] = COINGECKO_API_KEY;
  return fetchJson(`${COINGECKO_BASE}${pathname}`, { headers });
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// ------------------------------------------------------------- Solana RPC

async function rpcOnce(endpoint, method, params, signal) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: signal ?? AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.error) {
    const msg = json?.error?.message || `HTTP ${res.status}`;
    const err = new Error(`${new URL(endpoint).hostname} ${method}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  if (!json || !("result" in json)) throw new Error(`${new URL(endpoint).hostname} ${method}: malformed response`);
  return json.result;
}

/**
 * Staggered race across RPC endpoints: the first endpoint starts
 * immediately (publicnode by default — it answers getBalance reliably),
 * the rest join after a short stagger if it has not answered, and the
 * first success wins with the losers aborted. This keeps the preferred
 * endpoint first in the normal case while capping worst-case latency at
 * roughly one timeout instead of one timeout per endpoint — important
 * because publicnode blocks getTokenAccountsByOwner outright.
 */
async function rpcCall(method, params) {
  const STAGGER_MS = 1200;
  const failures = [];
  const controllers = RPC_ENDPOINTS.map(() => new AbortController());
  const timers = [];
  try {
    const winner = await Promise.any(
      RPC_ENDPOINTS.map(async (endpoint, i) => {
        if (i > 0) {
          await new Promise((resolve) => {
            const t = setTimeout(resolve, STAGGER_MS * i);
            timers.push(t);
            controllers[i].signal.addEventListener("abort", () => {
              clearTimeout(t);
              resolve();
            });
          });
          if (controllers[i].signal.aborted) throw new Error("aborted (another endpoint won)");
        }
        const timeout = setTimeout(() => controllers[i].abort(), RPC_TIMEOUT_MS);
        timers.push(timeout);
        try {
          return { result: await rpcOnce(endpoint, method, params, controllers[i].signal), endpoint };
        } catch (err) {
          if (!controllers[i].signal.aborted || err.name !== "AbortError") {
            failures.push(describeError(err));
          }
          throw err;
        } finally {
          clearTimeout(timeout);
        }
      }),
    );
    controllers.forEach((c) => c.abort());
    return winner;
  } catch {
    throw new Error(
      `Solana RPC ${method} failed on all endpoints: ${failures.join("; ") || "all timed out"}`,
    );
  } finally {
    timers.forEach(clearTimeout);
  }
}

// ------------------------------------------------- CoinGecko mint mapping

/**
 * mint -> {id, symbol, name} for every CoinGecko-listed Solana token,
 * from coins/list?include_platform=true (platforms.solana), seeded with
 * KNOWN_MINTS so popular holdings price even if the list call is limited.
 */
async function getMintMapping() {
  const { data, stale, error } = await cache.fetch("cg:mint-mapping", MAPPING_TTL_MS, async () => {
    const list = await coingecko("/coins/list?include_platform=true");
    if (!Array.isArray(list)) throw new Error("CoinGecko coins/list returned unexpected shape");
    const map = new Map();
    for (const coin of list) {
      const mint = coin?.platforms?.solana;
      if (mint && coin.id) {
        map.set(mint, { id: coin.id, symbol: coin.symbol?.toUpperCase() ?? null, name: coin.name ?? null });
      }
    }
    if (map.size === 0) throw new Error("CoinGecko coins/list contained no Solana platform mints");
    return map;
  }).catch((err) => ({ data: null, stale: false, error: describeError(err) }));

  const mapping = new Map(Object.entries(KNOWN_MINTS));
  if (data) for (const [mint, info] of data) mapping.set(mint, info);
  return {
    mapping,
    source: data ? "coingecko coins/list?include_platform=true (+verified seed)" : "verified seed only",
    mappedMints: mapping.size,
    stale: Boolean(stale),
    warning: error ? `mint mapping degraded (${error}); using ${data ? "stale mapping" : "seed registry only"}` : null,
  };
}

// ------------------------------------------------------------------ pricing

function priceEntry(raw, extra = {}) {
  if (!raw || typeof raw.usd !== "number") return null;
  return {
    priceUsd: raw.usd,
    marketCap: typeof raw.usd_market_cap === "number" ? raw.usd_market_cap : null,
    volume24h: typeof raw.usd_24h_vol === "number" ? raw.usd_24h_vol : null,
    change24h: typeof raw.usd_24h_change === "number" ? raw.usd_24h_change : null,
    ...extra,
  };
}

/**
 * Price a set of mints (+ native SOL under key "SOL").
 * Returns {prices: Map mint->entry, method, warnings, stale, mappingInfo}.
 * Mints CoinGecko cannot price are simply absent from the map.
 */
async function priceMints(mints) {
  const warnings = [];
  const prices = new Map();
  let stale = false;

  const { mapping, source, mappedMints, stale: mappingStale, warning: mappingWarning } =
    await getMintMapping();
  if (mappingWarning) warnings.push(mappingWarning);
  stale = stale || mappingStale;

  const uniqueMints = [...new Set(mints)];
  let method = null;

  if (COINGECKO_API_KEY && uniqueMints.length > 0) {
    try {
      for (const part of chunk(uniqueMints, 50)) {
        const qs = new URLSearchParams({
          contract_addresses: part.join(","),
          vs_currencies: "usd",
          include_24hr_change: "true",
          include_market_cap: "true",
          include_24hr_vol: "true",
        });
        const { data, stale: s, error } = await cache.fetch(
          `cg:token-price:${part.join(",")}`,
          CACHE_TTL_MS,
          () => coingecko(`/simple/token_price/solana?${qs}`),
        );
        if (s) {
          stale = true;
          warnings.push(`CoinGecko token_price served stale cache (${error})`);
        }
        const byLower = new Map(Object.entries(data ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
        for (const mint of part) {
          const entry = priceEntry(data?.[mint] ?? byLower.get(mint.toLowerCase()), {
            symbol: mapping.get(mint)?.symbol ?? null,
            name: mapping.get(mint)?.name ?? null,
            coingeckoId: mapping.get(mint)?.id ?? null,
          });
          if (entry) prices.set(mint, entry);
        }
      }
      method = "coingecko simple/token_price/solana (API key)";
    } catch (err) {
      warnings.push(
        `CoinGecko token_price failed (${describeError(err)}); fell back to mint->id mapping + simple/price`,
      );
      prices.clear();
    }
  }

  if (method === null) {
    // No key (or token_price failed): map mints to CoinGecko ids, then
    // batch simple/price by id. Native SOL rides along in the same call.
    const idToMints = new Map();
    for (const mint of uniqueMints) {
      const info = mapping.get(mint);
      if (info?.id) {
        if (!idToMints.has(info.id)) idToMints.set(info.id, []);
        idToMints.get(info.id).push(mint);
      }
    }
    const ids = [...new Set([NATIVE_SOL.id, ...idToMints.keys()])];
    for (const part of chunk(ids, 100)) {
      const qs = new URLSearchParams({
        ids: part.join(","),
        vs_currencies: "usd",
        include_24hr_change: "true",
        include_market_cap: "true",
        include_24hr_vol: "true",
      });
      const { data, stale: s, error } = await cache.fetch(
        `cg:simple-price:${part.join(",")}`,
        CACHE_TTL_MS,
        () => coingecko(`/simple/price?${qs}`),
      );
      if (s) {
        stale = true;
        warnings.push(`CoinGecko simple/price served stale cache (${error})`);
      }
      for (const id of part) {
        if (id === NATIVE_SOL.id) {
          const entry = priceEntry(data?.[id], { ...NATIVE_SOL, coingeckoId: id });
          if (entry) prices.set("SOL", entry);
          continue;
        }
        for (const mint of idToMints.get(id) ?? []) {
          const info = mapping.get(mint);
          const entry = priceEntry(data?.[id], {
            symbol: info?.symbol ?? null,
            name: info?.name ?? null,
            coingeckoId: id,
          });
          if (entry) prices.set(mint, entry);
        }
      }
    }
    method = "coingecko mint->id mapping + simple/price (no API key)";
  } else if (!prices.has("SOL")) {
    // token_price path still needs native SOL via simple/price.
    const qs = new URLSearchParams({
      ids: NATIVE_SOL.id,
      vs_currencies: "usd",
      include_24hr_change: "true",
      include_market_cap: "true",
      include_24hr_vol: "true",
    });
    const { data, stale: s, error } = await cache.fetch("cg:simple-price:solana", CACHE_TTL_MS, () =>
      coingecko(`/simple/price?${qs}`),
    );
    if (s) {
      stale = true;
      warnings.push(`CoinGecko simple/price served stale cache (${error})`);
    }
    const entry = priceEntry(data?.[NATIVE_SOL.id], { ...NATIVE_SOL, coingeckoId: NATIVE_SOL.id });
    if (entry) prices.set("SOL", entry);
  }

  return {
    prices,
    method,
    warnings,
    stale,
    mappingInfo: { source, mappedMints },
    mapping,
  };
}

// ------------------------------------------------------------------- routes

function fmtUsdLocal(v) {
  return Number.isFinite(v) ? `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "n/a";
}

function meta({ stale = false, fetchedAt = Date.now(), sources = [] } = {}) {
  return {
    fetchedAt: new Date(fetchedAt).toISOString(),
    stale,
    sources,
    attribution: ATTRIBUTION,
  };
}

async function handleHealth() {
  return {
    ok: true,
    status: "ok",
    service: "TailGuard",
    version: VERSION,
    uptimeSec: round(process.uptime(), 1),
    port: PORT,
    coingecko: {
      status: "configured",
      apiKeyConfigured: Boolean(COINGECKO_API_KEY),
      pricingMode: COINGECKO_API_KEY
        ? "simple/token_price/solana with demo key header"
        : "mint->id mapping + simple/price (public, no key)",
    },
    rpc: { status: "configured", endpoints: RPC_ENDPOINTS.map((u) => new URL(u).hostname) },
    solanaRpcEndpoints: RPC_ENDPOINTS.map((u) => new URL(u).hostname),
    cacheEntries: cache.size,
    endpoints: ["GET /api/health", "GET /api/scout", "GET /api/wallet/:address", "GET /api/token/:mint"],
    ...meta({ sources: ["local process state"] }),
  };
}

async function handleScout(url) {
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 25));
  const warnings = [];
  let stale = false;

  const marketsQs = new URLSearchParams({
    vs_currency: "usd",
    category: "solana-ecosystem",
    order: "market_cap_desc",
    per_page: "50",
    page: "1",
    price_change_percentage: "24h,7d",
  });

  const [trendingRes, marketsRes] = await Promise.allSettled([
    cache.fetch("cg:trending", CACHE_TTL_MS, () => coingecko("/search/trending")),
    cache.fetch("cg:markets:solana-ecosystem", CACHE_TTL_MS, () =>
      coingecko(`/coins/markets?${marketsQs}`),
    ),
  ]);

  let trending = [];
  if (trendingRes.status === "fulfilled") {
    trending = normalizeTrending(trendingRes.value.data);
    if (trendingRes.value.stale) {
      stale = true;
      warnings.push(`CoinGecko trending served stale cache (${trendingRes.value.error})`);
    }
  } else {
    warnings.push(`CoinGecko trending unavailable: ${describeError(trendingRes.reason)}`);
  }

  let markets = [];
  if (marketsRes.status === "fulfilled") {
    markets = (Array.isArray(marketsRes.value.data) ? marketsRes.value.data : [])
      .map(normalizeMarket)
      .filter(Boolean);
    if (marketsRes.value.stale) {
      stale = true;
      warnings.push(`CoinGecko markets served stale cache (${marketsRes.value.error})`);
    }
  } else {
    warnings.push(`CoinGecko markets unavailable: ${describeError(marketsRes.reason)}`);
  }

  if (trending.length === 0 && markets.length === 0) {
    throw new HttpError(502, "upstream_unavailable", `CoinGecko scout data unavailable: ${warnings.join("; ")}`);
  }

  const trendingById = new Map(trending.map((t) => [t.id, t]));
  // Reverse mint mapping so scout cards can show the Solana mint, not just
  // the CoinGecko id. Mapping is cached for hours; failure just omits mints.
  const mintById = new Map();
  try {
    const { mapping } = await getMintMapping();
    for (const [mint, info] of mapping) if (info?.id && !mintById.has(info.id)) mintById.set(info.id, mint);
  } catch {
    /* mints are enrichment only */
  }
  const tokens = markets
    .map((m) => {
      const trend = trendingById.get(m.id);
      const scored = scoreToken({ ...m, isTrending: Boolean(trend), trendingRank: trend?.rank ?? null });
      return {
        ...m,
        mint: mintById.get(m.id) ?? null,
        coingeckoId: m.id,
        isTrending: Boolean(trend),
        trendingRank: trend?.rank ?? null,
        ...scored,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const counts = { WATCH: 0, RESEARCH: 0, AVOID: 0 };
  for (const t of tokens) counts[t.decision] = (counts[t.decision] ?? 0) + 1;

  return {
    ok: true,
    category: "solana-ecosystem",
    tokens,
    trending,
    summary: { scored: tokens.length, decisions: counts, trendingCount: trending.length },
    warnings,
    ...meta({
      stale,
      sources: [
        "CoinGecko GET /search/trending",
        "CoinGecko GET /coins/markets?category=solana-ecosystem",
      ],
    }),
  };
}

async function fetchTokenAccounts(address) {
  const programs = [
    { programId: SPL_TOKEN_PROGRAM, label: "SPL Token" },
    { programId: TOKEN_2022_PROGRAM, label: "Token-2022" },
  ];
  const results = await Promise.allSettled(
    programs.map(async ({ programId, label }) => {
      const { result, endpoint } = await rpcCall("getTokenAccountsByOwner", [
        address,
        { programId },
        { encoding: "jsonParsed" },
      ]);
      return { label, endpoint, slot: result?.context?.slot ?? null, value: result?.value ?? [] };
    }),
  );

  const accounts = [];
  const warnings = [];
  const endpoints = {};
  let slot = null;
  let anySuccess = false;
  results.forEach((res, i) => {
    const { label } = programs[i];
    if (res.status === "fulfilled") {
      anySuccess = true;
      endpoints[label] = new URL(res.value.endpoint).hostname;
      slot = slot ?? res.value.slot;
      for (const entry of res.value.value) {
        const info = entry?.account?.data?.parsed?.info;
        const tokenAmount = info?.tokenAmount;
        if (!info?.mint || !tokenAmount) continue;
        accounts.push({
          mint: info.mint,
          amount: Number(tokenAmount.uiAmountString ?? tokenAmount.uiAmount ?? 0),
          rawAmount: tokenAmount.amount ?? null,
          decimals: tokenAmount.decimals ?? null,
          tokenAccount: entry.pubkey ?? null,
          program: label,
        });
      }
    } else {
      warnings.push(`getTokenAccountsByOwner (${label}) failed: ${describeError(res.reason)}`);
    }
  });
  return { accounts, warnings, endpoints, slot, anySuccess };
}

async function buildWallet(address) {
  const warnings = [];

  const [balanceRes, tokenRes] = await Promise.allSettled([
    rpcCall("getBalance", [address]),
    fetchTokenAccounts(address),
  ]);

  if (balanceRes.status === "rejected" && tokenRes.status === "rejected") {
    throw new HttpError(502, "rpc_unavailable", `Solana RPC unavailable: ${describeError(balanceRes.reason)}`);
  }

  let lamports = null;
  let balanceEndpoint = null;
  let slot = null;
  if (balanceRes.status === "fulfilled") {
    lamports = balanceRes.value.result?.value ?? null;
    slot = balanceRes.value.result?.context?.slot ?? null;
    balanceEndpoint = new URL(balanceRes.value.endpoint).hostname;
  } else {
    warnings.push(`getBalance failed: ${describeError(balanceRes.reason)}`);
  }

  let tokenAccounts = [];
  let tokenEndpoints = {};
  let tokenAccountsComplete = false;
  if (tokenRes.status === "fulfilled") {
    tokenAccounts = tokenRes.value.accounts;
    tokenEndpoints = tokenRes.value.endpoints;
    tokenAccountsComplete = tokenRes.value.anySuccess && tokenRes.value.warnings.length === 0;
    slot = slot ?? tokenRes.value.slot;
    warnings.push(...tokenRes.value.warnings);
    if (!tokenRes.value.anySuccess) {
      warnings.push(
        "SPL token accounts could not be read from any public RPC endpoint; holdings below cover native SOL only and may be incomplete",
      );
    }
  } else {
    warnings.push(`token account lookup failed: ${describeError(tokenRes.reason)}`);
  }

  const nonZero = tokenAccounts.filter((a) => a.amount > 0);
  const zeroAccounts = tokenAccounts.length - nonZero.length;

  // Aggregate multiple token accounts of the same mint.
  const byMint = new Map();
  for (const a of nonZero) {
    const prev = byMint.get(a.mint);
    if (prev) {
      prev.amount += a.amount;
      prev.tokenAccounts.push(a.tokenAccount);
    } else {
      byMint.set(a.mint, { ...a, tokenAccounts: [a.tokenAccount] });
    }
  }

  const { prices, method, warnings: priceWarnings, stale, mappingInfo, mapping } = await priceMints([
    ...byMint.keys(),
  ]);
  warnings.push(...priceWarnings);

  const rawHoldings = [];
  const solBalance = lamports === null ? null : lamports / 1e9;
  if (solBalance !== null && solBalance > 0) {
    rawHoldings.push({
      mint: null,
      native: true,
      symbol: NATIVE_SOL.symbol,
      name: NATIVE_SOL.name,
      coingeckoId: NATIVE_SOL.id,
      amount: solBalance,
      decimals: 9,
      program: "native",
    });
  }
  for (const a of byMint.values()) {
    const info = mapping.get(a.mint);
    rawHoldings.push({
      mint: a.mint,
      symbol: info?.symbol ?? null,
      name: info?.name ?? null,
      coingeckoId: info?.id ?? null,
      amount: a.amount,
      decimals: a.decimals,
      tokenAccount: a.tokenAccounts[0] ?? null,
      program: a.program,
    });
  }

  const { holdings, pricedValueUsd } = valuateHoldings(rawHoldings, prices);
  const risk = portfolioRisk(holdings);
  const pricedHoldings = holdings.filter((h) => h.priced && h.weightPct !== null);
  const weighted = (pick) =>
    pricedHoldings.length
      ? round(pricedHoldings.reduce((sum, h) => sum + (h.weightPct / 100) * (pick(h) ?? 0), 0), 1)
      : null;
  const portfolioDecision = holdings.some((h) => h.decision === "TRIM")
    ? "TRIM"
    : holdings.length === 0
      ? "HOLD"
      : holdings.some((h) => h.decision === "ADD-WATCH")
        ? "ADD-WATCH"
        : "HOLD";
  const conc = concentration(holdings);
  const unpriced = holdings.filter((h) => !h.priced);

  return {
    ok: true,
    address,
    sol: {
      lamports,
      balanceSol: solBalance,
      priceUsd: prices.get("SOL")?.priceUsd ?? null,
      change24h: prices.get("SOL")?.change24h ?? null,
      valueUsd:
        solBalance !== null && prices.get("SOL")
          ? round(solBalance * prices.get("SOL").priceUsd, 6)
          : null,
    },
    holdings,
    // Top-level aliases (same numbers, flatter shape for simple clients).
    totalValueUsd: pricedValueUsd,
    riskScore: risk.score,
    riskLevel: risk.level,
    decision: portfolioDecision,
    summary:
      holdings.length === 0
        ? "Wallet holds no SOL and no SPL tokens that could be read — nothing to risk-score."
        : `${holdings.length} holding(s), ${fmtUsdLocal(pricedValueUsd)} priced value, risk ${risk.score ?? "unknown"}/100 (${risk.level}) -> ${portfolioDecision}.`,
    reasons: risk.reasons,
    metrics: {
      concentration: {
        score: conc.hhi === null ? null : round(conc.hhi * 100, 1),
        label: conc.topSymbol ? `top ${conc.topSymbol} ${conc.topWeightPct}% · HHI ${conc.hhi}` : "no priced holdings",
      },
      momentum: {
        score: weighted((h) => scoreMomentum({ change24h: h.change24h }).score),
        label: "value-weighted 24h momentum",
      },
      liquidity: {
        score: weighted((h) => h.liquidityScore),
        label: "value-weighted liquidity score",
      },
    },
    totals: {
      pricedValueUsd,
      assetCount: holdings.length,
      pricedCount: holdings.length - unpriced.length,
      unpricedCount: unpriced.length,
      zeroBalanceTokenAccounts: zeroAccounts,
      tokenAccountsComplete,
    },
    concentration: conc,
    risk,
    alerts: buildAlerts(holdings, risk),
    pricing: {
      method,
      mappingSource: mappingInfo.source,
      mappedMints: mappingInfo.mappedMints,
      unpricedMints: unpriced.map((h) => h.mint).filter(Boolean),
    },
    rpc: { balanceEndpoint, tokenEndpoints, slot },
    warnings,
    ...meta({
      stale,
      sources: [
        "Solana RPC getBalance",
        "Solana RPC getTokenAccountsByOwner (SPL Token + Token-2022)",
        COINGECKO_API_KEY
          ? "CoinGecko GET /simple/token_price/solana"
          : "CoinGecko GET /coins/list?include_platform=true + GET /simple/price",
      ],
    }),
  };
}

async function handleWallet(address) {
  if (!isValidSolanaAddress(address)) {
    throw new HttpError(400, "invalid_address", `"${address}" is not a valid Solana address (base58, 32 bytes)`);
  }
  const { data, stale, fetchedAt, error } = await cache.fetch(`wallet:${address}`, CACHE_TTL_MS, () =>
    buildWallet(address),
  );
  if (!stale) return data;
  return {
    ...data,
    stale: true,
    fetchedAt: new Date(fetchedAt).toISOString(),
    warnings: [...(data.warnings ?? []), `served stale cached wallet payload (${error})`],
  };
}

async function handleToken(mint) {
  if (!isValidSolanaAddress(mint)) {
    throw new HttpError(400, "invalid_mint", `"${mint}" is not a valid Solana mint address (base58, 32 bytes)`);
  }
  const { data, stale, fetchedAt, error } = await cache.fetch(`token:${mint}`, CACHE_TTL_MS, () =>
    buildToken(mint),
  );
  if (!stale) return data;
  return {
    ...data,
    stale: true,
    fetchedAt: new Date(fetchedAt).toISOString(),
    warnings: [...(data.warnings ?? []), `served stale cached token payload (${error})`],
  };
}

async function buildToken(mint) {
  const warnings = [];
  const { mapping, source, stale: mappingStale, warning: mappingWarning } = await getMintMapping();
  if (mappingWarning) warnings.push(mappingWarning);
  const info = mapping.get(mint) ?? null;

  const [marketRes, supplyRes, accountRes] = await Promise.allSettled([
    info?.id
      ? cache.fetch(`cg:markets:id:${info.id}`, CACHE_TTL_MS, () =>
          coingecko(
            `/coins/markets?${new URLSearchParams({
              vs_currency: "usd",
              ids: info.id,
              price_change_percentage: "24h,7d,30d",
            })}`,
          ),
        )
      : Promise.reject(new Error("mint not listed on CoinGecko (no id in mint mapping)")),
    rpcCall("getTokenSupply", [mint]),
    rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed" }]),
  ]);

  let market = null;
  let stale = mappingStale;
  if (marketRes.status === "fulfilled") {
    const rows = Array.isArray(marketRes.value.data) ? marketRes.value.data : [];
    market = rows.length ? normalizeMarket(rows[0]) : null;
    if (marketRes.value.stale) {
      stale = true;
      warnings.push(`CoinGecko market data served stale cache (${marketRes.value.error})`);
    }
    if (!market) warnings.push(`CoinGecko returned no market row for id "${info.id}"`);
  } else {
    warnings.push(describeError(marketRes.reason));
  }

  const onchain = {
    supply: null,
    supplyRaw: null,
    decimals: null,
    mintAuthority: null,
    freezeAuthority: null,
    ownerProgram: null,
    exists: null,
    rpcEndpoint: null,
    slot: null,
  };
  if (supplyRes.status === "fulfilled") {
    const v = supplyRes.value.result?.value;
    onchain.supply = v ? Number(v.uiAmountString ?? v.uiAmount ?? NaN) : null;
    if (!Number.isFinite(onchain.supply)) onchain.supply = null;
    onchain.supplyRaw = v?.amount ?? null;
    onchain.decimals = v?.decimals ?? null;
    onchain.slot = supplyRes.value.result?.context?.slot ?? null;
    onchain.rpcEndpoint = new URL(supplyRes.value.endpoint).hostname;
  } else {
    warnings.push(`getTokenSupply failed: ${describeError(supplyRes.reason)}`);
  }
  if (accountRes.status === "fulfilled") {
    const v = accountRes.value.result?.value;
    onchain.exists = Boolean(v);
    onchain.ownerProgram = v?.owner ?? null;
    const parsed = v?.data?.parsed?.info;
    if (parsed) {
      onchain.mintAuthority = parsed.mintAuthority ?? null;
      onchain.freezeAuthority = parsed.freezeAuthority ?? null;
      onchain.decimals = onchain.decimals ?? parsed.decimals ?? null;
    }
    onchain.rpcEndpoint = onchain.rpcEndpoint ?? new URL(accountRes.value.endpoint).hostname;
  } else {
    warnings.push(`getAccountInfo failed: ${describeError(accountRes.reason)}`);
  }

  if (!market && onchain.exists === null && supplyRes.status === "rejected") {
    throw new HttpError(
      502,
      "upstream_unavailable",
      `No CoinGecko market data and Solana RPC lookup failed for mint ${mint}: ${warnings.join("; ")}`,
    );
  }

  const riskFlags = [];
  if (!info) riskFlags.push("not listed on CoinGecko: no price, volume, or market cap available");
  if (onchain.exists === false) riskFlags.push("mint account does not exist on Solana mainnet");
  if (onchain.mintAuthority) {
    riskFlags.push(`mint authority still active (${onchain.mintAuthority}): supply can be inflated`);
  }
  if (onchain.freezeAuthority) {
    riskFlags.push(`freeze authority still active (${onchain.freezeAuthority}): holder accounts can be frozen`);
  }

  let decision;
  let reasons;
  let scored = null;
  if (market) {
    scored = scoreToken(market);
    decision = scored.decision;
    reasons = [...scored.reasons];
    riskFlags.push(...scored.flags);
    if ((onchain.mintAuthority || onchain.freezeAuthority) && decision === "WATCH") {
      decision = "RESEARCH";
      reasons.push("downgraded WATCH -> RESEARCH: mint/freeze authority still active on-chain");
    }
  } else {
    decision = onchain.exists === false ? "AVOID" : "RESEARCH";
    reasons = [
      info
        ? `CoinGecko id "${info.id}" known but no market data returned — cannot score momentum/liquidity`
        : "mint is not in CoinGecko's Solana mapping, so price/liquidity are unknown — unpriced, not estimated",
      onchain.supply !== null
        ? `on-chain supply ${onchain.supply} (decimals ${onchain.decimals})`
        : "on-chain supply unavailable",
      `decision ${decision} until market data exists`,
    ];
  }

  return {
    ok: true,
    mint,
    coingeckoId: info?.id ?? null,
    symbol: market?.symbol ?? info?.symbol ?? null,
    name: market?.name ?? info?.name ?? null,
    priced: Boolean(market && market.priceUsd !== null),
    market,
    score: scored?.score ?? null,
    momentumScore: scored?.momentumScore ?? null,
    liquidityScore: scored?.liquidityScore ?? null,
    turnoverPct: scored?.turnoverPct ?? null,
    decision,
    reasons,
    riskFlags,
    onchain,
    mappingSource: source,
    warnings,
    ...meta({
      stale,
      sources: [
        "CoinGecko GET /coins/list?include_platform=true (mint mapping)",
        ...(info ? ["CoinGecko GET /coins/markets?ids=…"] : []),
        "Solana RPC getTokenSupply",
        "Solana RPC getAccountInfo (jsonParsed)",
      ],
    }),
  };
}

// ------------------------------------------------------------------- static

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

async function serveStatic(req, res, pathname) {
  const decoded = decodeURIComponent(pathname);
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendJson(res, 403, { ok: false, error: "path outside public/", code: "forbidden" });
  }

  let target = filePath;
  let info = await stat(target).catch(() => null);
  if (info?.isDirectory()) {
    target = path.join(target, "index.html");
    info = await stat(target).catch(() => null);
  }
  if (!info?.isFile()) {
    // SPA fallback for extensionless routes; real 404 for missing assets.
    const index = path.join(PUBLIC_DIR, "index.html");
    if (!path.extname(relative) && existsSync(index)) {
      target = index;
      info = await stat(target).catch(() => null);
    }
  }
  if (!info?.isFile()) {
    if (decoded === "/") {
      return sendJson(res, 200, {
        ok: true,
        service: "TailGuard API",
        note: "Frontend (public/index.html) is not present yet; API is live.",
        endpoints: ["GET /api/health", "GET /api/scout", "GET /api/wallet/:address", "GET /api/token/:mint"],
        attribution: ATTRIBUTION,
      });
    }
    return sendJson(res, 404, { ok: false, error: `no such file: ${decoded}`, code: "not_found" });
  }

  const body = await readFile(target);
  res.writeHead(200, {
    "content-type": MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream",
    "content-length": body.length,
    "cache-control": target.endsWith(".html") ? "no-cache" : "public, max-age=300",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
    "cache-control": "no-store",
  });
  res.end(body);
}

// --------------------------------------------------------------------- main

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname } = url;
    try {
      if (req.method === "OPTIONS" && pathname.startsWith("/api/")) {
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "content-type",
        });
        return res.end();
      }

      if (pathname.startsWith("/api/")) {
        if (req.method !== "GET") {
          throw new HttpError(405, "method_not_allowed", "TailGuard API is read-only; use GET");
        }
        if (pathname === "/api/health") return sendJson(res, 200, await handleHealth());
        if (pathname === "/api/scout") return sendJson(res, 200, await handleScout(url));
        const wallet = pathname.match(/^\/api\/wallet\/([^/]+)$/);
        if (wallet) return sendJson(res, 200, await handleWallet(decodeURIComponent(wallet[1])));
        const token = pathname.match(/^\/api\/token\/([^/]+)$/);
        if (token) return sendJson(res, 200, await handleToken(decodeURIComponent(token[1])));
        throw new HttpError(404, "not_found", `unknown API route: ${pathname}`);
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        throw new HttpError(405, "method_not_allowed", "static hosting is GET/HEAD only");
      }
      return await serveStatic(req, res, pathname);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const code = err instanceof HttpError ? err.code : "internal_error";
      if (status >= 500) console.error(`[tailguard] ${req.method} ${pathname} -> ${describeError(err)}`);
      return sendJson(res, status, {
        ok: false,
        error: err.message || "internal error",
        code,
        ...meta({ sources: [] }),
      });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createServer();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(
      `TailGuard listening on http://0.0.0.0:${PORT} ` +
        `(CoinGecko key: ${COINGECKO_API_KEY ? "configured" : "none, public mapping mode"}; ` +
        `RPC first: ${new URL(RPC_ENDPOINTS[0]).hostname})`,
    );
  });
}
