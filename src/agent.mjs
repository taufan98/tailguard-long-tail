// TailGuard decision engine — pure, dependency-free, unit-testable.
// Every number that reaches a decision comes from the caller (CoinGecko /
// Solana RPC responses normalised by server.mjs). This module never fetches,
// never invents a price, and marks anything it cannot value as unpriced.

export const ATTRIBUTION = {
  coingecko: "Market data provided by CoinGecko (https://www.coingecko.com)",
  solana: "On-chain data via public Solana JSON-RPC endpoints",
  disclaimer:
    "TailGuard is a research aid, not financial advice. Decisions are rule-based signals computed from the numbers shown.",
};

// Seed mint -> CoinGecko id registry. Each entry was verified against
// CoinGecko's own `platforms.solana` field. At runtime the server extends
// this with the full CoinGecko coins/list?include_platform=true mapping
// (thousands of Solana mints); the seed only guarantees the most common
// holdings still price if that list call is rate-limited.
export const KNOWN_MINTS = Object.freeze({
  So11111111111111111111111111111111111111112: { id: "wrapped-solana", symbol: "wSOL", name: "Wrapped Solana" },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { id: "usd-coin", symbol: "USDC", name: "USDC" },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { id: "tether", symbol: "USDT", name: "Tether" },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { id: "jupiter-exchange-solana", symbol: "JUP", name: "Jupiter" },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { id: "bonk", symbol: "BONK", name: "Bonk" },
});

export const NATIVE_SOL = Object.freeze({ id: "solana", symbol: "SOL", name: "Solana" });

const STABLE_SYMBOLS = new Set(["usdc", "usdt", "dai", "usds", "pyusd", "fdusd", "usdg", "usdx", "usd1", "sofid", "usde", "susde", "frax", "lusd", "tusd", "usdp", "gusd", "usdd", "crvusd", "eurc", "xaut", "paxg"]);

// ---------------------------------------------------------------- utilities

export function clamp(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

export function round(n, dp = 2) {
  if (!Number.isFinite(n)) return null;
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

function num(v) {
  const n = typeof v === "string" ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
}

export function fmtUsd(v) {
  if (!Number.isFinite(v)) return "n/a";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(2)}K`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  if (abs > 0) return `$${v.toPrecision(3)}`;
  return "$0";
}

export function fmtPct(v, dp = 1) {
  if (!Number.isFinite(v)) return "n/a";
  return `${v >= 0 ? "+" : ""}${v.toFixed(dp)}%`;
}

export function isStableSymbol(symbol) {
  return STABLE_SYMBOLS.has(String(symbol || "").toLowerCase());
}

// ------------------------------------------------------- base58 validation

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_INDEX = new Map([...B58_ALPHABET].map((c, i) => [c, i]));

/** Decode base58 to bytes, or null if any character is outside the alphabet. */
export function base58Decode(str) {
  if (typeof str !== "string" || str.length === 0) return null;
  let leadingZeros = 0;
  while (leadingZeros < str.length && str[leadingZeros] === "1") leadingZeros++;
  const bytes = [0];
  for (const ch of str) {
    const val = B58_INDEX.get(ch);
    if (val === undefined) return null;
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const body = leadingZeros === str.length ? [] : bytes.reverse();
  // A lone "1...1" string decodes to zero bytes; strip the seed zero byte
  // when the value itself is zero.
  const trimmed = body.length === 1 && body[0] === 0 ? [] : body;
  return Uint8Array.from([...new Array(leadingZeros).fill(0), ...trimmed]);
}

/** A Solana address / mint is base58 that decodes to exactly 32 bytes. */
export function isValidSolanaAddress(str) {
  if (typeof str !== "string" || str.length < 32 || str.length > 44) return false;
  const decoded = base58Decode(str);
  return decoded !== null && decoded.length === 32;
}

// ------------------------------------------------------------ normalisation

/** Normalise one CoinGecko /coins/markets row. Missing fields stay null. */
export function normalizeMarket(row) {
  if (!row || typeof row !== "object") return null;
  return {
    id: row.id ?? null,
    symbol: row.symbol ? String(row.symbol).toUpperCase() : null,
    name: row.name ?? null,
    image: row.image ?? null,
    priceUsd: num(row.current_price),
    marketCap: num(row.market_cap),
    marketCapRank: num(row.market_cap_rank),
    volume24h: num(row.total_volume),
    change24h: num(row.price_change_percentage_24h_in_currency ?? row.price_change_percentage_24h),
    change7d: num(row.price_change_percentage_7d_in_currency),
    change30d: num(row.price_change_percentage_30d_in_currency),
    athChangePct: num(row.ath_change_percentage),
    circulatingSupply: num(row.circulating_supply),
    totalSupply: num(row.total_supply),
    lastUpdated: row.last_updated ?? null,
  };
}

/** Normalise CoinGecko /search/trending into a flat, rank-ordered list. */
export function normalizeTrending(payload) {
  const coins = Array.isArray(payload?.coins) ? payload.coins : [];
  return coins.map((entry, i) => {
    const item = entry?.item ?? {};
    return {
      rank: i + 1,
      id: item.id ?? null,
      symbol: item.symbol ? String(item.symbol).toUpperCase() : null,
      name: item.name ?? null,
      image: item.small ?? item.thumb ?? null,
      marketCapRank: num(item.market_cap_rank),
      priceUsd: num(item.data?.price),
      change24h: num(item.data?.price_change_percentage_24h?.usd),
    };
  });
}

// ------------------------------------------------------------------ scoring

/**
 * Momentum 0-100 from 24h/7d change. 50 = flat. The 24h move dominates;
 * the 7d move confirms or fades it. No data -> neutral 50, flagged.
 */
export function scoreMomentum({ change24h = null, change7d = null } = {}) {
  const flags = [];
  if (change24h === null && change7d === null) {
    flags.push("momentum data unavailable from CoinGecko");
    return { score: 50, flags };
  }
  let score = 50;
  if (change24h !== null) score += clamp(change24h * 1.2, -35, 35);
  else flags.push("24h change unavailable");
  if (change7d !== null) score += clamp(change7d * 0.5, -15, 15);
  else flags.push("7d change unavailable");
  return { score: round(clamp(score, 0, 100), 1), flags };
}

/**
 * Liquidity 0-100: absolute 24h volume (log scale, $1K -> 0, $100M -> 70)
 * plus turnover (volume / market cap, 10% daily turnover -> full 30).
 */
export function scoreLiquidity({ volume24h = null, marketCap = null } = {}) {
  const flags = [];
  if (volume24h === null) {
    flags.push("24h volume unavailable from CoinGecko");
    return { score: 0, turnoverPct: null, flags };
  }
  const volumeScore = clamp(((Math.log10(Math.max(volume24h, 1)) - 3) / 5) * 70, 0, 70);
  let turnoverPct = null;
  let turnoverScore = 0;
  if (marketCap !== null && marketCap > 0) {
    turnoverPct = (volume24h / marketCap) * 100;
    turnoverScore = clamp((turnoverPct / 10) * 30, 0, 30);
  } else {
    flags.push("market cap unavailable, turnover not scored");
  }
  return { score: round(clamp(volumeScore + turnoverScore, 0, 100), 1), turnoverPct: round(turnoverPct, 3), flags };
}

/**
 * Scout decision for one market token: WATCH / RESEARCH / AVOID.
 * AVOID is reserved for genuinely thin or collapsing tokens; everything
 * in between is RESEARCH so the agent never over-claims.
 */
export function scoreToken(token) {
  const t = token ?? {};
  const momentum = scoreMomentum(t);
  const liquidity = scoreLiquidity(t);
  const flags = [...momentum.flags, ...liquidity.flags];
  const reasons = [];
  const stable = isStableSymbol(t.symbol);

  let score = 0.45 * momentum.score + 0.55 * liquidity.score;
  if (t.change24h !== null && t.change24h !== undefined && t.change24h < -20) {
    score -= 15;
    flags.push(`sharp 24h drop (${fmtPct(t.change24h)})`);
  }
  if (t.athChangePct !== null && t.athChangePct !== undefined && t.athChangePct < -90) {
    score -= 5;
    flags.push(`${fmtPct(t.athChangePct, 0)} below all-time high`);
  }
  if (t.marketCap !== null && t.marketCap !== undefined && t.marketCap > 0 && t.marketCap < 100_000) {
    flags.push(`micro market cap (${fmtUsd(t.marketCap)})`);
  }
  if (t.volume24h !== null && t.volume24h !== undefined && t.volume24h < 10_000) {
    flags.push(`thin 24h volume (${fmtUsd(t.volume24h)})`);
  }
  score = round(clamp(score, 0, 100), 1);

  let decision;
  if (stable) {
    // Stablecoins are dry powder, not scout opportunities: cap the score so
    // real long-tail setups rank above them, and never call them WATCH.
    score = round(Math.min(score, 55), 1);
    decision = "RESEARCH";
    reasons.push(
      `stablecoin ${t.symbol ?? ""}: 24h change ${fmtPct(t.change24h, 2)}, liquidity score ${liquidity.score}/100 on ${fmtUsd(t.volume24h)} volume — dry powder, score capped at 55 in scout ranking`,
    );
  } else if (
    liquidity.score < 20 ||
    (t.volume24h !== null && t.volume24h !== undefined && t.volume24h < 10_000) ||
    (t.change24h !== null && t.change24h !== undefined && t.change24h < -25) ||
    score < 35
  ) {
    decision = "AVOID";
  } else if (score >= 65 && liquidity.score >= 50 && (t.change24h ?? 0) > -10) {
    decision = "WATCH";
  } else if (score >= 40) {
    decision = "RESEARCH";
  } else {
    decision = "AVOID";
  }

  reasons.push(
    `momentum ${momentum.score}/100 (24h ${fmtPct(t.change24h)}, 7d ${fmtPct(t.change7d)})`,
    `liquidity ${liquidity.score}/100 (volume ${fmtUsd(t.volume24h)}, market cap ${fmtUsd(t.marketCap)}${
      liquidity.turnoverPct !== null ? `, turnover ${liquidity.turnoverPct}%/day` : ""
    })`,
    `composite score ${score}/100 -> ${decision}`,
  );
  if (t.isTrending) reasons.push(`currently #${t.trendingRank} on CoinGecko trending`);

  return {
    score,
    momentumScore: momentum.score,
    liquidityScore: liquidity.score,
    turnoverPct: liquidity.turnoverPct,
    decision,
    reasons,
    flags,
  };
}

// ------------------------------------------------------------ wallet engine

/**
 * Per-asset decision: TRIM / HOLD / ADD-WATCH.
 * Input is one valued holding (weightPct may be null when unpriced).
 */
export function decideHolding(h) {
  const reasons = [];
  const flags = [];
  const weight = num(h?.weightPct);
  const change24h = num(h?.change24h);
  const liquidityScore = num(h?.liquidityScore);
  const stable = isStableSymbol(h?.symbol);

  if (!h?.priced) {
    flags.push("unpriced: no CoinGecko price for this mint");
    reasons.push(
      "no CoinGecko price found for this mint, so its value and portfolio weight are unknown — verify manually before acting",
    );
    return { decision: "HOLD", reasons, flags };
  }

  if (stable) {
    reasons.push(
      `stablecoin at ${weight?.toFixed(1)}% of priced value (24h ${fmtPct(change24h, 2)}) — acts as dry powder, no trim signal`,
    );
    return { decision: "HOLD", reasons, flags };
  }

  if (weight !== null && weight > 40) {
    reasons.push(
      `concentration: ${weight.toFixed(1)}% of priced portfolio value in one asset (value ${fmtUsd(h.valueUsd)}) — trim toward a smaller weight`,
    );
    return { decision: "TRIM", reasons, flags };
  }
  if (change24h !== null && change24h < -15 && weight !== null && weight > 15) {
    reasons.push(
      `falling and material: 24h ${fmtPct(change24h)} at ${weight.toFixed(1)}% weight (${fmtUsd(h.valueUsd)}) — trim to cut drawdown exposure`,
    );
    return { decision: "TRIM", reasons, flags };
  }
  if (liquidityScore !== null && liquidityScore < 20 && weight !== null && weight > 10) {
    reasons.push(
      `illiquid and material: liquidity score ${liquidityScore}/100 (volume ${fmtUsd(h.volume24h)}) at ${weight.toFixed(1)}% weight — exit may slip, trim while possible`,
    );
    return { decision: "TRIM", reasons, flags };
  }
  if (
    weight !== null &&
    weight < 10 &&
    change24h !== null &&
    change24h > 2 &&
    (liquidityScore === null || liquidityScore >= 50)
  ) {
    reasons.push(
      `small weight (${weight.toFixed(1)}%) with positive momentum (24h ${fmtPct(change24h)}) and adequate liquidity${
        liquidityScore !== null ? ` (${liquidityScore}/100)` : ""
      } — candidate to add on a watchlist, not a buy order`,
    );
    return { decision: "ADD-WATCH", reasons, flags };
  }

  reasons.push(
    `weight ${weight !== null ? `${weight.toFixed(1)}%` : "n/a"}, 24h ${fmtPct(change24h)}, value ${fmtUsd(h.valueUsd)} — no trim or add trigger met`,
  );
  return { decision: "HOLD", reasons, flags };
}

/**
 * Value raw holdings against a price map.
 * rawHoldings: [{mint, symbol, name, coingeckoId, amount, decimals, native?}]
 * pricesByMint: Map/object mint -> {priceUsd, change24h, marketCap, volume24h}
 *               (native SOL uses the key "SOL").
 * Unpriced holdings keep valueUsd/weightPct null — never estimated.
 */
export function valuateHoldings(rawHoldings, pricesByMint) {
  const get = (key) =>
    pricesByMint instanceof Map ? pricesByMint.get(key) : pricesByMint?.[key];

  const holdings = (rawHoldings ?? []).map((h) => {
    const key = h.native ? "SOL" : h.mint;
    const p = get(key) ?? null;
    const priceUsd = num(p?.priceUsd);
    const amount = num(h.amount) ?? 0;
    const priced = priceUsd !== null;
    const liquidity = priced
      ? scoreLiquidity({ volume24h: num(p.volume24h), marketCap: num(p.marketCap) })
      : { score: null, turnoverPct: null };
    return {
      mint: h.mint ?? null,
      native: Boolean(h.native),
      symbol: h.symbol ?? p?.symbol ?? null,
      name: h.name ?? p?.name ?? null,
      coingeckoId: h.coingeckoId ?? p?.coingeckoId ?? null,
      amount,
      decimals: h.decimals ?? null,
      tokenAccount: h.tokenAccount ?? null,
      program: h.program ?? null,
      priced,
      priceUsd,
      valueUsd: priced ? amount * priceUsd : null,
      change24h: num(p?.change24h),
      marketCap: num(p?.marketCap),
      volume24h: num(p?.volume24h),
      liquidityScore: liquidity.score,
      turnoverPct: liquidity.turnoverPct,
      weightPct: null,
    };
  });

  const pricedValueUsd = holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
  for (const h of holdings) {
    h.weightPct =
      h.priced && pricedValueUsd > 0 ? round((h.valueUsd / pricedValueUsd) * 100, 2) : null;
    const { decision, reasons, flags } = decideHolding(h);
    h.decision = decision;
    h.reasons = reasons;
    h.flags = flags;
    h.valueUsd = h.valueUsd === null ? null : round(h.valueUsd, 6);
  }

  holdings.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
  return { holdings, pricedValueUsd: round(pricedValueUsd, 6) };
}

/** Herfindahl concentration over priced weights (0-1; 1 = single asset). */
export function concentration(holdings) {
  const priced = (holdings ?? []).filter((h) => h.weightPct !== null && h.weightPct !== undefined);
  if (priced.length === 0) return { hhi: null, topSymbol: null, topWeightPct: null, pricedAssets: 0 };
  const hhi = priced.reduce((sum, h) => sum + (h.weightPct / 100) ** 2, 0);
  const top = priced.reduce((a, b) => (b.weightPct > a.weightPct ? b : a));
  return {
    hhi: round(hhi, 4),
    topSymbol: top.symbol,
    topWeightPct: top.weightPct,
    pricedAssets: priced.length,
  };
}

/**
 * Portfolio risk score 0-100 (higher = riskier), or null for an empty /
 * fully unpriced wallet. Components: concentration (HHI + top weight),
 * weighted 24h volatility, illiquid share, unpriced count; stablecoin
 * share dampens the total.
 */
export function portfolioRisk(holdings) {
  const list = holdings ?? [];
  const priced = list.filter((h) => h.priced && h.weightPct !== null);
  const unpriced = list.filter((h) => !h.priced);
  const conc = concentration(list);
  const reasons = [];

  if (list.length === 0) {
    return {
      score: null,
      level: "EMPTY",
      ...conc,
      stablePct: null,
      illiquidPct: null,
      unpricedCount: 0,
      reasons: ["wallet holds no SOL and no SPL tokens — nothing to risk-score"],
    };
  }
  if (priced.length === 0) {
    return {
      score: null,
      level: "UNKNOWN",
      ...conc,
      stablePct: null,
      illiquidPct: null,
      unpricedCount: unpriced.length,
      reasons: [
        `${unpriced.length} holding(s) found but none could be priced via CoinGecko — risk cannot be scored without fabricating prices`,
      ],
    };
  }

  const stablePct = round(
    priced.filter((h) => isStableSymbol(h.symbol)).reduce((s, h) => s + h.weightPct, 0),
    2,
  );
  const illiquidPct = round(
    priced
      .filter((h) => h.liquidityScore !== null && h.liquidityScore < 30)
      .reduce((s, h) => s + h.weightPct, 0),
    2,
  );
  const weightedAbsChange = priced.reduce(
    (s, h) => s + (h.weightPct / 100) * Math.abs(h.change24h ?? 0),
    0,
  );

  // Concentration risk is dampened by stablecoin share: 90% USDC + 10% SOL
  // is concentrated on paper but not risky in the way 90% in one memecoin is.
  const stableShare = clamp(stablePct / 100, 0, 1);
  const concentrationScore =
    ((conc.hhi ?? 0) * 45 + clamp(((conc.topWeightPct ?? 0) - 25) / 75, 0, 1) * 20) *
    (1 - 0.8 * stableShare);
  let score = concentrationScore;
  score += clamp(weightedAbsChange / 20, 0, 1) * 20; // 20% weighted daily move -> +20
  score += clamp(illiquidPct / 100, 0, 1) * 10;
  score += clamp(unpriced.length * 2.5, 0, 10);
  score = round(clamp(score, 0, 100), 1);

  const level = score >= 70 ? "EXTREME" : score >= 50 ? "HIGH" : score >= 30 ? "MEDIUM" : "LOW";

  reasons.push(
    `concentration HHI ${conc.hhi} (top asset ${conc.topSymbol ?? "n/a"} at ${conc.topWeightPct ?? "n/a"}% of priced value)`,
    `weighted 24h move ${weightedAbsChange.toFixed(2)}% across priced holdings`,
    `stablecoins ${stablePct}% of priced value, illiquid (liquidity score <30) ${illiquidPct}%`,
  );
  if (unpriced.length > 0) {
    reasons.push(`${unpriced.length} unpriced holding(s) excluded from weights — true risk may be higher`);
  }
  reasons.push(`risk score ${score}/100 -> ${level}`);

  return {
    score,
    level,
    ...conc,
    stablePct,
    illiquidPct,
    unpricedCount: unpriced.length,
    weightedAbsChange24h: round(weightedAbsChange, 2),
    reasons,
  };
}

/** Human-readable alert log lines derived from valued holdings + risk. */
export function buildAlerts(holdings, risk) {
  const alerts = [];
  for (const h of holdings ?? []) {
    const label = h.symbol ?? (h.mint ? `${h.mint.slice(0, 4)}…${h.mint.slice(-4)}` : "asset");
    if (h.decision === "TRIM") alerts.push(`TRIM ${label}: ${h.reasons[0]}`);
    if (!h.priced) alerts.push(`UNPRICED ${label}: amount ${h.amount}, no CoinGecko price — value unknown`);
    if (h.change24h !== null && h.change24h !== undefined && h.change24h < -20) {
      alerts.push(`DROP ${label}: 24h ${fmtPct(h.change24h)}`);
    }
  }
  if (risk && (risk.level === "HIGH" || risk.level === "EXTREME")) {
    alerts.push(`PORTFOLIO RISK ${risk.level} (${risk.score}/100): ${risk.reasons[0]}`);
  }
  if (alerts.length === 0) alerts.push("No alerts: no trim triggers, drops, or unpriced holdings detected.");
  return alerts;
}
