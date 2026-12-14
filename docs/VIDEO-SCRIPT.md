# TailGuard — Demo Video Script (≤ 2:45)

Track: Long Tail — AI Agents with CoinGecko Data (Superteam Earn)
Rule: demo video up to 3 minutes, public link (YouTube / Loom / X), viewable by anyone with the link.
This script targets **2:45** to leave a safety margin. Narration ≈ 360 words ≈ 2:25 of speech at a calm pace, leaving room for clicks and loading.

> **Read the live numbers, never invent them.** Lines marked `[LIVE: …]` mean: say the value actually on screen at record time. If a value is empty/zero, use the fallback line in the recording notes — do not fake a number.

---

## Script

### 0:00–0:12 — Hook

**On screen:** TailGuard dashboard already loaded with the example wallet analyzed. Cursor rests on the risk score / top decision card. No logo intro, no title slide.

**On-screen text:** `TailGuard — an autonomous risk agent for Solana long-tail wallets`

**Narration:**
> "Your Solana wallet holds ten long-tail tokens. Which one do you trim first — and why? TailGuard answers that, with evidence."

### 0:12–0:32 — The problem

**On screen:** Slow scroll over a raw holdings list (or the wallet holdings table before analysis). Highlight a small, illiquid position.

**On-screen text:** `Prices are easy. Risk decisions are not.`

**Narration:**
> "Explorers show balances. Price sites show charts. Neither tells you where your risk actually sits: one oversized position, a token losing momentum, or liquidity too thin to exit. Checking that by hand, token by token, doesn't scale — so it doesn't happen."

### 0:32–1:15 — Demo: the wallet agent

**On screen:** Paste the example wallet `GaYzaeTv12xNWTUaU56wSgwBPv371ZMfjdrcr84tKcz7`, click **Analyze** (or the equivalent run button). Let the holdings table, total value, and risk breakdown populate. Hover/click one holding to show its concentration, momentum, and liquidity scores.

**On-screen text:** `1 · Paste wallet → on-chain holdings + live prices`
then `Concentration · Momentum · Liquidity`

**Narration:**
> "TailGuard is an autonomous agent that does this check for you. I paste a Solana wallet — no keys, read-only. It pulls the SOL and SPL holdings straight from Solana RPC, prices every position with CoinGecko, and scores three risks per token: concentration, momentum, and liquidity. This wallet is worth [LIVE: total USD]. Its biggest risk isn't the biggest position — it's [LIVE: token + reason shown on screen]."

### 1:15–1:45 — Demo: market scout

**On screen:** Open the **Scout** view. Show the ranked Solana-ecosystem / trending list with scores. Click one token to show why it scored that way.

**On-screen text:** `2 · Scout — what's moving in the Solana long tail`

**Narration:**
> "The same agent also scouts the market. It ranks trending Solana-ecosystem tokens from CoinGecko data and scores them the same way — so a token only looks interesting if momentum is real and there's liquidity behind it. Every score is traceable to the data underneath it. No black box."

### 1:45–2:10 — The decision

**On screen:** Back to the decision panel: TRIM / HOLD / WATCH cards with reasons. Show the alert log, then click **Export brief** and flash the exported brief.

**On-screen text:** `3 · TRIM / HOLD / WATCH — every call explained`

**Narration:**
> "Then it decides. Each position gets a grounded call — TRIM, HOLD, or WATCH — with the reason attached, logged as an alert, and exportable as a brief you can share or archive. The agent never touches your funds. It reads, reasons, and reports. You stay in control of every trade."

### 2:10–2:32 — Under the hood: Solana + CoinGecko

**On screen:** Split view or quick cuts: (a) Phantom connect + sign-memo proof prompt (do not complete with a real funded wallet on camera unless it's the owner's own deliberate action), (b) the "Powered by CoinGecko" attribution / data-source labels in the UI, (c) terminal: `npm start` → `http://localhost:4173`.

**On-screen text:** `Solana RPC + Phantom sign-memo · CoinGecko token_price / markets / trending`
then `Zero-dependency Node — npm start, no API key required`

**Narration:**
> "Under the hood: Solana RPC for on-chain holdings, optional Phantom connect with a sign-memo proof that moves no funds, and CoinGecko's token price, markets, and trending endpoints as the pricing core — attributed wherever data is shown. It runs anywhere with one command, no API key required."

### 2:32–2:45 — Closing

**On screen:** Return to the dashboard hero / decision panel. End card with project name, repo URL placeholder, live demo URL placeholder.

**On-screen text:** `TailGuard — know your tail risk. [REPO_URL] · [DEMO_URL]`

**Narration:**
> "TailGuard: an agent that watches your long tail so a thin, fading position never surprises you. Built for Long Tail with CoinGecko data on Solana. Try it from the repo — link below."

**Total: 2:45.** Hard limit is 3:00 — if a take runs long, cut pauses first, then the scout click-through (1:15–1:45), never the decision section.

---

## X cut (≤ 2:20) — required if posting the video natively on X

Free (non-Premium) X accounts cap video at **2:20 / 512 MB**, so the full 2:45 cut will not post natively on a free account. Either upload the full cut to YouTube (unlisted or public) and link it in the X post, or record this trimmed version for X:

- Hook 0:00–0:10 (same)
- Problem: cut to one sentence — "Explorers show balances; nobody shows you where the risk sits." (0:10–0:18)
- Wallet agent 0:18–0:58 (skip the per-token hover)
- Scout 0:58–1:22
- Decision 1:22–1:45
- Under the hood 1:45–2:05
- Closing 2:05–2:15, end card held to 2:20

Recommendation: **YouTube for the submission link (full 2:45), X post links to it** — one recording, no second take. See `SUBMIT-PACK.md` § Hosting & video options.

## Recording checklist

- [ ] Pre-load the app and run one warm-up analysis **before** recording (CoinGecko public API + Solana RPC can be slow/rate-limited on first call; a spinner eats the budget). Record the paste-and-click anyway, but know it completes.
- [ ] Use the example wallet from the brief unless the owner supplies another. Confirm it actually returns holdings + prices right before recording.
- [ ] Fallbacks if data is empty at record time: if total value is ~$0 or holdings are empty, say "this demo wallet is nearly empty, so watch how the agent still scores and explains" and lean on the Scout section — or switch to a wallet with real holdings. Never narrate a number that isn't on screen.
- [ ] Browser zoom ~110–125%, window maximized, notifications off, no other tabs visible. Hide bookmarks bar.
- [ ] **Secrets sweep before recording:** no `.env`, no API key, no seed phrase/private key, no personal email/notifications anywhere on screen or in the terminal scrollback. The Phantom segment shows only the connect/sign prompt — never a seed-phrase screen.
- [ ] Captions: burn in the on-screen text lines above, or upload captions on YouTube. Judges often watch muted.
- [ ] Audio: quiet room, mic close, one full take preferred over stitched cuts; speak slower than feels natural.
- [ ] Export 1080p MP4 (720p minimum). Check final duration ≤ 2:45 (submission) / ≤ 2:20 (X native).
- [ ] Title for upload: `TailGuard — Autonomous Solana Long-Tail Risk Agent | Long Tail Hackathon Demo`
- [ ] Description for upload: one line + repo link + demo link + "Market data by CoinGecko. Built on Solana for the Long Tail hackathon (Superteam × CoinGecko API)."
