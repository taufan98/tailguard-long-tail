import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  KNOWN_MINTS,
  base58Decode,
  buildAlerts,
  concentration,
  decideHolding,
  isValidSolanaAddress,
  normalizeMarket,
  normalizeTrending,
  portfolioRisk,
  scoreLiquidity,
  scoreMomentum,
  scoreToken,
  valuateHoldings,
} from "../src/agent.mjs";

const EXAMPLE_WALLET = "GaYzaeTv12xNWTUaU56wSgwBPv371ZMfjdrcr84tKcz7";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

describe("base58 / address validation", () => {
  test("accepts real Solana addresses and mints", () => {
    assert.equal(isValidSolanaAddress(EXAMPLE_WALLET), true);
    assert.equal(isValidSolanaAddress(USDC_MINT), true);
    assert.equal(isValidSolanaAddress("So11111111111111111111111111111111111111112"), true);
    assert.equal(isValidSolanaAddress("11111111111111111111111111111111"), true); // system program
  });

  test("rejects garbage, wrong lengths, and non-base58 characters", () => {
    assert.equal(isValidSolanaAddress(""), false);
    assert.equal(isValidSolanaAddress("not-an-address"), false);
    assert.equal(isValidSolanaAddress("0OIl1111111111111111111111111111"), false); // 0 O I l excluded
    assert.equal(isValidSolanaAddress(EXAMPLE_WALLET.slice(0, 20)), false);
    assert.equal(isValidSolanaAddress(`${EXAMPLE_WALLET}111111111111`), false);
    assert.equal(isValidSolanaAddress(null), false);
    assert.equal(isValidSolanaAddress(42), false);
  });

  test("base58Decode returns 32 bytes for a mint and null for invalid input", () => {
    assert.equal(base58Decode(USDC_MINT).length, 32);
    assert.equal(base58Decode("0"), null);
    assert.equal(base58Decode(""), null);
  });

  test("seed registry keys are all valid mints", () => {
    for (const mint of Object.keys(KNOWN_MINTS)) {
      assert.equal(isValidSolanaAddress(mint), true, mint);
    }
    assert.equal(KNOWN_MINTS[USDC_MINT].id, "usd-coin");
  });
});

describe("normalisation", () => {
  test("normalizeMarket maps CoinGecko fields and keeps missing data null", () => {
    const m = normalizeMarket({
      id: "solana",
      symbol: "sol",
      name: "Solana",
      current_price: 57.61,
      market_cap: 34_240_266_273,
      total_volume: 1_658_585_108,
      price_change_percentage_24h_in_currency: 0.38,
      price_change_percentage_7d_in_currency: -8.06,
    });
    assert.equal(m.symbol, "SOL");
    assert.equal(m.priceUsd, 57.61);
    assert.equal(m.change24h, 0.38);
    assert.equal(m.change7d, -8.06);
    assert.equal(m.athChangePct, null);
    assert.equal(normalizeMarket(null), null);
  });

  test("normalizeTrending flattens items with ranks", () => {
    const out = normalizeTrending({
      coins: [
        { item: { id: "bitcoin", symbol: "BTC", name: "Bitcoin", market_cap_rank: 1, data: { price: 100, price_change_percentage_24h: { usd: -2 } } } },
        { item: { id: "bonk", symbol: "bonk", name: "Bonk", data: {} } },
      ],
    });
    assert.equal(out.length, 2);
    assert.equal(out[0].rank, 1);
    assert.equal(out[0].change24h, -2);
    assert.equal(out[1].symbol, "BONK");
    assert.equal(out[1].priceUsd, null);
    assert.deepEqual(normalizeTrending({}), []);
    assert.deepEqual(normalizeTrending(null), []);
  });
});

describe("momentum and liquidity scoring", () => {
  test("flat market scores 50 momentum; strong rally scores high; crash scores low", () => {
    assert.equal(scoreMomentum({ change24h: 0, change7d: 0 }).score, 50);
    assert.ok(scoreMomentum({ change24h: 20, change7d: 40 }).score >= 85);
    assert.ok(scoreMomentum({ change24h: -30, change7d: -50 }).score <= 10);
  });

  test("missing momentum data is neutral and flagged, never invented", () => {
    const { score, flags } = scoreMomentum({});
    assert.equal(score, 50);
    assert.ok(flags.some((f) => f.includes("unavailable")));
  });

  test("liquidity rewards volume and turnover; thin tokens score near zero", () => {
    const deep = scoreLiquidity({ volume24h: 500_000_000, marketCap: 5_000_000_000 });
    assert.ok(deep.score >= 85, `deep liquidity scored ${deep.score}`);
    assert.equal(deep.turnoverPct, 10);
    const thin = scoreLiquidity({ volume24h: 500, marketCap: 1_000_000 });
    assert.ok(thin.score < 10, `thin liquidity scored ${thin.score}`);
    assert.equal(scoreLiquidity({}).score, 0);
  });
});

describe("scout decisions (WATCH / RESEARCH / AVOID)", () => {
  test("liquid, rising token is WATCH with numeric reasons", () => {
    const r = scoreToken({
      symbol: "JUP",
      priceUsd: 0.5,
      marketCap: 1_500_000_000,
      volume24h: 120_000_000,
      change24h: 6,
      change7d: 12,
    });
    assert.equal(r.decision, "WATCH");
    assert.ok(r.score >= 65);
    assert.ok(r.reasons.some((s) => s.includes("liquidity")));
    assert.ok(r.reasons.some((s) => s.includes("+6.0%")));
  });

  test("thin micro-cap is AVOID even if it pumped", () => {
    const r = scoreToken({
      symbol: "SCAM",
      priceUsd: 0.001,
      marketCap: 40_000,
      volume24h: 800,
      change24h: 45,
      change7d: 90,
    });
    assert.equal(r.decision, "AVOID");
    assert.ok(r.flags.some((f) => f.includes("thin")));
  });

  test("collapsing token is AVOID", () => {
    const r = scoreToken({
      symbol: "DOWN",
      marketCap: 900_000_000,
      volume24h: 80_000_000,
      change24h: -40,
      change7d: -60,
    });
    assert.equal(r.decision, "AVOID");
  });

  test("mid-tier token lands in RESEARCH, stablecoin is capped RESEARCH", () => {
    const mid = scoreToken({
      symbol: "MID",
      marketCap: 300_000_000,
      volume24h: 4_000_000,
      change24h: -2,
      change7d: 3,
    });
    assert.equal(mid.decision, "RESEARCH");

    const stable = scoreToken({
      symbol: "USDC",
      marketCap: 69_000_000_000,
      volume24h: 7_000_000_000,
      change24h: -0.01,
      change7d: 0,
    });
    assert.equal(stable.decision, "RESEARCH");
    assert.ok(stable.score <= 55);
    assert.ok(stable.reasons[0].includes("stablecoin"));
  });

  test("trending membership is cited in reasons", () => {
    const r = scoreToken({
      symbol: "HOT",
      marketCap: 2_000_000_000,
      volume24h: 200_000_000,
      change24h: 9,
      change7d: 20,
      isTrending: true,
      trendingRank: 3,
    });
    assert.ok(r.reasons.some((s) => s.includes("#3")));
  });
});

describe("holding decisions (TRIM / HOLD / ADD-WATCH)", () => {
  test("over-concentrated position trims", () => {
    const r = decideHolding({ priced: true, symbol: "BONK", weightPct: 72, valueUsd: 720, change24h: 3 });
    assert.equal(r.decision, "TRIM");
    assert.ok(r.reasons[0].includes("72.0%"));
  });

  test("falling material position trims; illiquid material position trims", () => {
    assert.equal(
      decideHolding({ priced: true, symbol: "WIF", weightPct: 20, valueUsd: 200, change24h: -22 }).decision,
      "TRIM",
    );
    assert.equal(
      decideHolding({
        priced: true,
        symbol: "THIN",
        weightPct: 15,
        valueUsd: 150,
        change24h: 1,
        liquidityScore: 8,
        volume24h: 2_000,
      }).decision,
      "TRIM",
    );
  });

  test("small rising liquid position is ADD-WATCH; ordinary position holds", () => {
    assert.equal(
      decideHolding({
        priced: true,
        symbol: "JUP",
        weightPct: 5,
        valueUsd: 50,
        change24h: 8,
        liquidityScore: 80,
      }).decision,
      "ADD-WATCH",
    );
    assert.equal(
      decideHolding({ priced: true, symbol: "SOL", weightPct: 25, valueUsd: 250, change24h: 0.4 }).decision,
      "HOLD",
    );
  });

  test("stablecoin holds; unpriced holding holds with explicit unknown-value flag", () => {
    assert.equal(
      decideHolding({ priced: true, symbol: "USDC", weightPct: 80, valueUsd: 800, change24h: 0 }).decision,
      "HOLD",
    );
    const unpriced = decideHolding({ priced: false, symbol: null, weightPct: null, valueUsd: null });
    assert.equal(unpriced.decision, "HOLD");
    assert.ok(unpriced.flags.some((f) => f.includes("unpriced")));
    assert.ok(unpriced.reasons[0].includes("unknown"));
  });
});

describe("valuation, concentration, portfolio risk", () => {
  const prices = new Map([
    ["SOL", { priceUsd: 100, change24h: 1, marketCap: 50_000_000_000, volume24h: 2_000_000_000 }],
    [USDC_MINT, { priceUsd: 1, change24h: 0, marketCap: 69_000_000_000, volume24h: 7_000_000_000 }],
  ]);

  test("weights sum to 100 over priced holdings; unpriced stay null", () => {
    const { holdings, pricedValueUsd } = valuateHoldings(
      [
        { mint: null, native: true, symbol: "SOL", amount: 2 },
        { mint: USDC_MINT, symbol: "USDC", amount: 200 },
        { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", amount: 1_000_000 },
      ],
      prices,
    );
    assert.equal(pricedValueUsd, 400);
    const sol = holdings.find((h) => h.symbol === "SOL");
    const bonk = holdings.find((h) => h.symbol === "BONK");
    assert.equal(sol.valueUsd, 200);
    assert.equal(sol.weightPct, 50);
    assert.equal(bonk.priced, false);
    assert.equal(bonk.valueUsd, null);
    assert.equal(bonk.weightPct, null);
    assert.equal(holdings.at(-1).symbol, "BONK"); // unpriced sorted last
  });

  test("concentration HHI reflects single-asset vs diversified wallets", () => {
    const single = concentration([{ symbol: "SOL", weightPct: 100 }]);
    assert.equal(single.hhi, 1);
    assert.equal(single.topWeightPct, 100);
    const spread = concentration([
      { symbol: "A", weightPct: 25 },
      { symbol: "B", weightPct: 25 },
      { symbol: "C", weightPct: 25 },
      { symbol: "D", weightPct: 25 },
    ]);
    assert.equal(spread.hhi, 0.25);
    assert.equal(concentration([]).hhi, null);
  });

  test("empty wallet risk is null/EMPTY, fully unpriced is null/UNKNOWN", () => {
    const empty = portfolioRisk([]);
    assert.equal(empty.score, null);
    assert.equal(empty.level, "EMPTY");

    const { holdings } = valuateHoldings([{ mint: USDC_MINT, symbol: "???", amount: 5 }], new Map());
    const unknown = portfolioRisk(holdings);
    assert.equal(unknown.score, null);
    assert.equal(unknown.level, "UNKNOWN");
    assert.equal(unknown.unpricedCount, 1);
  });

  test("single volatile asset scores riskier than a stable-heavy spread", () => {
    const risky = valuateHoldings(
      [{ mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", amount: 1 }],
      new Map([
        [
          "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
          { priceUsd: 1000, change24h: -18, marketCap: 900_000, volume24h: 20_000 },
        ],
      ]),
    ).holdings;
    const safe = valuateHoldings(
      [
        { mint: null, native: true, symbol: "SOL", amount: 1 },
        { mint: USDC_MINT, symbol: "USDC", amount: 900 },
      ],
      prices,
    ).holdings;
    const riskyScore = portfolioRisk(risky);
    const safeScore = portfolioRisk(safe);
    assert.ok(riskyScore.score > safeScore.score, `${riskyScore.score} vs ${safeScore.score}`);
    assert.ok(["HIGH", "EXTREME"].includes(riskyScore.level));
    assert.equal(safeScore.level, "LOW");
    assert.equal(safeScore.stablePct, 90);
  });

  test("alerts surface trims, unpriced holdings, and drops", () => {
    const { holdings } = valuateHoldings(
      [
        { mint: null, native: true, symbol: "SOL", amount: 10 },
        { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", amount: 5 },
      ],
      new Map([
        ["SOL", { priceUsd: 100, change24h: -25, marketCap: 50_000_000_000, volume24h: 2_000_000_000 }],
      ]),
    );
    const alerts = buildAlerts(holdings, portfolioRisk(holdings));
    assert.ok(alerts.some((a) => a.startsWith("TRIM SOL")));
    assert.ok(alerts.some((a) => a.startsWith("UNPRICED BONK")));
    assert.ok(alerts.some((a) => a.startsWith("DROP SOL")));
  });
});
