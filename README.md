# TailGuard — Solana Long-Tail Risk Agent

**Guard the tail. Decide with data.**

TailGuard is an autonomous AI agent for Solana's long tail, built for the
**Long Tail hackathon (CoinGecko API × Superteam), AI Agents track**.
Paste any Solana wallet address and the agent reads it on-chain, prices every
holding with CoinGecko, and turns concentration, momentum and liquidity into
grounded **TRIM / HOLD / ADD-WATCH** decisions — every number traceable to a
live API response, nothing invented, and no funds ever move.

![TailGuard home](assets/screenshot-home.png)

## What it does

- **Wallet Agent** — reads SOL + SPL + Token-2022 balances for any address via
  Solana JSON-RPC (`getBalance`, `getTokenAccountsByOwner`), prices holdings
  through CoinGecko, then computes portfolio value, per-asset weights,
  concentration (HHI), value-weighted momentum/liquidity, a 0–100 risk score,
  per-holding decisions and alerts. Tokens CoinGecko cannot price are reported
  honestly as *unpriced* and excluded from weights — never estimated.
- **Market Scout** — scores Solana-ecosystem tokens from CoinGecko
  `coins/markets?category=solana-ecosystem` plus `search/trending`, ranking
  **WATCH / RESEARCH / AVOID** setups with numeric reasons (momentum, turnover,
  market cap, trending rank). Stablecoins are capped so real long-tail setups
  rank above dry powder.
- **Token due diligence** — `GET /api/token/:mint` combines CoinGecko market
  data with on-chain supply and mint/freeze authority checks; a live mint
  authority downgrades the agent's call.
- **Agent Decision Log + auto-refresh** — the agent re-checks every 60s and
  logs only when a decision actually changes.
- **Export Brief** — one click downloads a markdown brief (wallet, holdings,
  scout, decision log, attribution) you can paste anywhere.
- **Phantom connect (optional)** — if Phantom is present you can connect to
  pre-fill your address. Read-only: TailGuard never asks for keys and never
  sends a transaction.

![Market Scout](assets/screenshot-scout.png)
![Decision log](assets/screenshot-log.png)

## Run it (judges: 30 seconds)

Requires Node.js ≥ 18. No dependencies to install, no API key required.

```bash
git clone https://github.com/taufan98/tailguard-long-tail.git
cd tailguard-long-tail
npm start
# open http://localhost:4173
```

A public demo wallet is pre-filled so the agent produces a full risk report
immediately; paste your own address to analyze it instead.

```bash
npm test   # 23 unit tests for the decision engine
```

### Optional configuration

Copy `.env.example` to `.env`. Everything is optional:

| Variable | Purpose |
| --- | --- |
| `PORT` | Port to listen on (default `4173`, binds `0.0.0.0`) |
| `COINGECKO_API_KEY` | CoinGecko Demo key — switches mint pricing to `simple/token_price/solana` (`x-cg-demo-api-key` header). Without it, public endpoints are used. |
| `SOLANA_RPC_URLS` | Comma-separated Solana RPC URLs, best first. Defaults to public endpoints with staggered fallback. |

Deploy anywhere that runs Node: set the start command to `npm start` and the
host's `PORT` is picked up automatically (e.g. Render free web service).

## How CoinGecko API is used

CoinGecko data is the core of every decision — remove it and the agent has
nothing to reason about:

- `coins/markets?category=solana-ecosystem` — Market Scout universe: price,
  market cap, 24h volume, 24h/7d change, ATH distance.
- `search/trending` — trending flag + rank fed into scout scoring.
- `coins/list?include_platform=true` — builds a mint → CoinGecko-id map for
  ~6,900 Solana tokens so wallet holdings can be priced keylessly.
- `simple/price` — prices holdings by id (keyless path).
- `simple/token_price/solana` — prices holdings directly by mint when a
  `COINGECKO_API_KEY` is configured, with automatic fallback to the mapping
  path on error/rate-limit.
- Responses are cached 60s; on upstream 429/failure the last good payload is
  served with `stale: true` — the UI never presents stale data as live.

**Attribution:** market data by [CoinGecko](https://www.coingecko.com), shown
in the UI header, every API response, and every exported brief.

## How Solana is used

- Reads real mainnet state via JSON-RPC: `getBalance`,
  `getTokenAccountsByOwner` (SPL + Token-2022, aggregated per mint),
  `getTokenSupply`, `getAccountInfo` (mint/freeze authority).
- Multiple public RPC endpoints with staggered racing + fallback, because
  individual public endpoints rate-limit `getTokenAccountsByOwner`.
- Optional Phantom wallet connection (`window.solana.connect()`) to analyze
  your own wallet in one click. Strictly read-only — no signing, no transfers.

## API

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | Service, pricing mode, RPC endpoints |
| `GET /api/scout?limit=25` | Scored Solana-ecosystem tokens + decisions |
| `GET /api/wallet/:address` | Full wallet risk report + per-holding decisions |
| `GET /api/token/:mint` | Token due diligence (market + on-chain authority) |

Every response carries `attribution`, `sources`, `fetchedAt`, `stale` and
`warnings` so a judge can trace each number to its origin.

## Built during the hackathon

TailGuard was built from scratch during the Long Tail build window
(1–15 Dec 2026): decision engine, CoinGecko + Solana integrations, UI, tests
and docs are all new work for this entry.

## Disclaimer

TailGuard is a research/monitoring agent, not financial advice. Decisions are
deterministic rules over public market data; always do your own research.

## License

MIT
