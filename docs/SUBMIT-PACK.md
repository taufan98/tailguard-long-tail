# TailGuard — Submit Pack (Superteam Earn, Long Tail: AI Agents)

Deadline: **15 Dec 2026 23:59 UTC / 16 Dec 2026 06:59 WIB**.
Listing: https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/
Semua field di bawah siap copy-paste. Ganti placeholder `[…]` sebelum submit.
Dokumen ini internal — jangan ikut di-upload apa adanya ke repo publik tanpa cek placeholder & catatan akun di §5–§6.

---

## 1. Field submit (copy-paste)

### Project name
```
TailGuard
```

### Tagline (one-liner)
```
An autonomous Solana risk agent that reads your wallet, prices it with CoinGecko, and explains every TRIM / HOLD / WATCH call.
```

### Description (short — kalau field-nya pendek)
```
TailGuard watches the long tail of your Solana wallet. Paste any wallet (read-only, no keys): the agent pulls SOL + SPL holdings from Solana RPC, prices every position with the CoinGecko API, scores concentration, momentum, and liquidity risk per token, and emits grounded TRIM / HOLD / WATCH decisions with reasons, an alert log, and an exportable brief. A market scout ranks trending Solana-ecosystem tokens with the same scoring. It never moves funds — it reads, reasons, and reports.
```

### Description (long — kalau field-nya panjang / "what did you build")
```
Problem: Solana wallets accumulate long-tail tokens, but explorers only show balances and price sites only show charts. Nobody tells you where the risk actually sits — one oversized position, a token losing momentum, or liquidity too thin to exit — and checking token by token by hand doesn't scale.

What we built: TailGuard, an autonomous risk agent for Solana long-tail wallets, built during the Long Tail hackathon.

- Wallet agent: paste any Solana wallet address (read-only, no keys, no signing required). TailGuard reads SOL and SPL token holdings via public Solana RPC, prices each position with CoinGecko, and computes three risk scores per token: concentration (share of wallet value), momentum (price trend), and liquidity (market depth / volume signals).
- Grounded decisions: every position gets a TRIM, HOLD, or WATCH call with the evidence attached — the exact numbers behind the call, not a black-box label. Decisions are written to an alert log and can be exported as a shareable brief.
- Market scout: the same scoring engine ranks trending Solana-ecosystem tokens from CoinGecko data, so discovery and risk-checking use one consistent, traceable method.
- Optional Phantom connect + sign-memo proof of wallet ownership. No funds ever move; there are no mainnet transactions with value.

Stack: zero-dependency Node.js (>=18) server + vanilla frontend. Judges can run it with `npm start` -> http://localhost:4173. No API key required (public CoinGecko API); an optional COINGECKO_API_KEY enables the demo-plan header. CoinGecko data is attributed wherever it is shown.

Try it: paste the example wallet GaYzaeTv12xNWTUaU56wSgwBPv371ZMfjdrcr84tKcz7, or any Solana wallet you want audited.
```

### How is the CoinGecko API used? (field wajib)
```
CoinGecko API data is the pricing and market-signal core of TailGuard — every number the agent reasons over comes from it:

- token_price (by Solana contract address): prices each SPL holding found on-chain, so wallet value and concentration scores are computed from live CoinGecko prices, not hardcoded values.
- coins/markets: market cap, 24h price change, and total volume per holding and per scout candidate — these feed the momentum and liquidity risk scores.
- search/trending + Solana-ecosystem market data: powers the market scout that ranks trending long-tail tokens with the same scoring engine used for wallet positions.

The agent's TRIM / HOLD / WATCH decisions cite these CoinGecko values directly (price, 24h change, volume, market cap), so every call is traceable to the underlying data. It runs keyless on the public API; an optional COINGECKO_API_KEY (demo header) raises rate limits. CoinGecko attribution is shown in the UI wherever CoinGecko data appears, and in the README.
```

> ⚠️ Sebelum submit: sesuaikan nama endpoint persis dengan implementasi final (cek kode `src/`). Kalau ada endpoint tambahan (mis. `coins/{id}/market_chart`), tambahkan; kalau ada yang tidak jadi dipakai, hapus. Klaim harus sama dengan kode.

### How is Solana used? (field wajib)
```
TailGuard is built on Solana on-chain data and wallet tooling:

- Public Solana RPC reads: the agent fetches the wallet's SOL balance and all SPL token accounts for any pasted address (read-only — no private keys, no signing needed for analysis).
- SPL token mints from those on-chain accounts are matched to CoinGecko token_price by contract address, joining on-chain holdings to live market data.
- Optional Phantom wallet connect with a sign-memo proof: the user can prove wallet ownership by signing a memo message. No funds move and no value-bearing mainnet transaction is ever sent.

Solana is the source of truth for what the user holds; CoinGecko is the source of truth for what it's worth and how risky it is.
```

### Links (placeholder — isi setelah hosting/upload beres, lihat §5)
```
Live demo:  [DEMO_URL]
GitHub repo: [REPO_URL]
Demo video: [VIDEO_URL]
```
Contoh format yang diharapkan: demo `https://tailguard.onrender.com`, repo `https://github.com/taufan98/tailguard`, video `https://youtu.be/…` (unlisted boleh — yang penting anyone with the link bisa nonton).

### Team / X handles (field "team's names on X" bila diminta)
```
@sadewa0981
```
Tambahkan handle anggota tim lain hanya kalau memang ada dan mereka setuju dicantumkan.

---

## 2. X post draft (JANGAN posting dari dokumen ini — Topan yang posting)

Aturan listing: "Build in public. Share your progress on X and tag @coingecko_api and @superteam."
Satu post utama (≤280 karakter sebelum link diganti — cek ulang setelah link asli masuk):

```
Built TailGuard for Long Tail 🛡️

Autonomous Solana risk agent: paste a wallet, it reads holdings on-chain, prices them via @coingecko_api, explains each TRIM/HOLD/WATCH call. No keys, no funds moved.

Demo: [VIDEO_URL]
Repo: [REPO_URL]
@superteam
```

(X menghitung tiap URL sebagai 23 karakter; draft ini ±272 karakter efektif setelah link asli masuk — tetap cek counter X sebelum posting.)

Catatan:
- Kalau video di-upload native ke X: akun gratis maks **2:20** — pakai X cut di `VIDEO-SCRIPT.md`, atau posting link YouTube (rekomendasi: satu rekaman 2:45 di YouTube, X post menaut ke sana).
- Screenshot dashboard (keputusan TRIM/HOLD/WATCH terlihat) sebagai gambar postingan menaikkan peluang dilihat juri — ambil dari aset README.
- Jangan klaim angka/return yang tidak ada di demo. Jangan tag akun lain selain dua itu.

---

## 3. Checklist submit

Kode & repo:
- [ ] App jalan end-to-end dari clone bersih: `npm start` → http://localhost:4173, contoh wallet menghasilkan holdings + harga + keputusan.
- [ ] Server membaca `process.env.PORT` (fallback 4173) dan bind `0.0.0.0` — wajib untuk Render/hosting PaaS (lihat §5). Cek sebelum deploy.
- [ ] README: setup steps, cara jalanin, contoh wallet, 2–4 screenshot/GIF, section "How CoinGecko API is used", "How Solana is used", atribusi CoinGecko.
- [ ] `.env.example` ada, TANPA key asli. Tidak ada key/seed/private key ter-commit di history mana pun.
- [ ] Atribusi CoinGecko tampil di UI di semua tempat data CoinGecko ditampilkan.
- [ ] Repo publik di GitHub.

Demo & video:
- [ ] Live demo URL bisa dibuka dari jaringan luar (tes mode incognito / HP), contoh wallet bisa di-analyze di sana.
- [ ] Video ≤3:00 (target 2:45), link publik/unlisted yang bisa dibuka tanpa login — tes di incognito.
- [ ] X post terposting dari akun Topan dengan tag @coingecko_api + @superteam.

Submit:
- [ ] Login Superteam Earn, buka listing AI Agents, isi semua field dari §1.
- [ ] Track yang dipilih: **AI Agents** (satu proyek satu track).
- [ ] Submit sebelum 15 Dec 2026 23:59 UTC — target internal: selesai ≥6 jam sebelum deadline, jangan mepet.
- [ ] Screenshot halaman konfirmasi submit + simpan link submission.

---

## 4. Langkah yang PERSIS butuh akun Topan (tidak bisa diwakilkan agent)

1. **Superteam Earn** — login/daftar akun Earn atas nama Topan, lalu klik submit final di listing AI Agents. (Payout USDC kalau menang masuk ke akun/profil ini — cek alamat payout di profil Earn benar sebelum submit.)
2. **GitHub** — repo publik dibuat/di-push dari akun GitHub Topan (`taufan98`). Agent menyiapkan kode lokal; pembuatan repo + push butuh kredensial/izin akun itu.
3. **Hosting live demo** — kalau pilih Render/Railway/Vercel/Cloudflare: daftar/login pakai akun GitHub Topan dan authorize akses repo. (GitHub Pages tidak butuh akun baru, tapi butuh refactor static — lihat §5.)
4. **Upload video** — YouTube: upload dari akun Google Topan, set Public/Unlisted. Loom: butuh akun Loom/Atlassian baru. X native: dari @sadewa0981.
5. **X post** — posting draft §2 dari @sadewa0981.
6. **Phantom (opsional, hanya kalau difilmkan)** — connect + sign memo hanya dari wallet Topan sendiri, oleh Topan. Seed phrase tidak pernah diminta/ditampilkan.

Yang TIDAK butuh akun Topan: menulis kode, README, naskah, rekaman layar + narasi (siapa pun bisa merekam), screenshot, menyiapkan semua teks di dokumen ini.

---

## 5. Riset hosting live demo (gratis, tanpa akun baru sebisa mungkin)

Konteks: app = Node server (`server.mjs`) + frontend vanilla. Aturan listing: "A link to your live app or demo. **If there's no UI (an agent or bot), link the repo.**" Kita **punya UI**, jadi repo-link saja secara harfiah tidak memenuhi klausul itu — juri bisa menganggapnya tidak ada live demo. Repo-link hanya layak sebagai fallback darurat (lebih baik submit daripada kelewat deadline; README `npm start` jadi jalur juri), bukan rencana utama.

| Opsi | Akun baru? | Jalanin Node backend? | Batasan penting | Verdict |
|---|---|---|---|---|
| **Render (free web service)** | Ya — tapi signup via GitHub Topan, tanpa kartu | Ya, persis `npm start` | 512 MB RAM, 0.1 CPU, 750 jam/bln, 5 GB egress; **tidur setelah 15 menit idle, cold start ~30–60 dtk** | **Rekomendasi utama.** Deploy dari repo GitHub, set start command `npm start`, pastikan server pakai `process.env.PORT`. Tulis di deskripsi submit/README: "free tier — first load may take ~1 min to wake". Bangunkan (buka URL) beberapa kali menjelang deadline & masa penjurian. |
| **GitHub Pages** | Tidak — pakai GitHub Topan yang sudah ada | **Tidak** — static only, tidak ada server-side code | Hanya HTML/CSS/JS; API key tidak boleh ditaruh di frontend | Hanya bisa kalau frontend di-refactor memanggil Solana RPC + CoinGecko langsung dari browser (keyless). Perlu tes CORS kedua API + buang jalur API-key. Layak sebagai rencana B kalau tim build sanggup refactor + tes sebelum deadline; URL stabil & tidak tidur. |
| Railway | Ya — signup via GitHub | Ya | Trial $5/30 hari tanpa kartu, lalu free plan $1/bln (tidak cukup always-on); plan berbayar butuh kartu | Cadangan kalau Render bermasalah. Trial cukup untuk masa hackathon+penjurian, tapi akun baru + risiko kredit habis. |
| Vercel / Netlify / Cloudflare Pages | Ya — signup via GitHub | Tidak untuk server persisten; hanya static + serverless functions | Vercel Hobby non-commercial only; perlu adaptasi handler | Butuh refactor seperti GitHub Pages tapi tetap akun baru — kalah dari dua opsi di atas. |
| Fly.io | Ya + kartu untuk lanjut | Ya | Tidak ada free tier untuk akun baru; trial kecil 7 hari | Lewati. |
| Tunnel dari VM (ngrok/Cloudflare Tunnel) | Tergantung | Ya, dari VM ini | Mati kalau VM/agent mati; URL berubah; mengekspos VM | Jangan untuk submit — juri membuka setelah deadline, demo harus tetap hidup tanpa kita. |
| Repo link saja | Tidak | — | Melanggar semangat aturan karena kita punya UI | Fallback darurat saja, bukan rencana. |

**Keputusan yang diusulkan:** Render free dari repo GitHub Topan (satu-satunya opsi yang menjalankan `server.mjs` apa adanya tanpa refactor dan tanpa kartu). Syarat teknis untuk tim build: `PORT` dari env + bind `0.0.0.0`. Kalau signup Render ditolak/bermasalah dan waktu masih ada, fallback berurutan: (1) refactor static → GitHub Pages, (2) Railway trial, (3) repo link + instruksi `npm start` yang sangat jelas di field deskripsi.

## 6. Riset upload video publik

Aturan: video ≤3 menit di **YouTube, Loom, atau X**, bisa dilihat siapa pun yang punya link.

| Opsi | Akun siapa | Batasan | Verdict |
|---|---|---|---|
| **YouTube (Public/Unlisted)** | Akun Google Topan yang sudah ada — bukan akun baru | Unlisted = anyone with link bisa nonton tanpa login; upload gratis, 2:45 jauh di bawah limit | **Rekomendasi utama.** Unlisted cukup dan sah ("viewable by anyone with the link"); Public juga boleh kalau Topan mau sekalian build-in-public. |
| X native | @sadewa0981 (sudah ada) | Akun gratis maks **2:20** / 512 MB — naskah 2:45 tidak muat; Premium menaikkan limit | Hanya dengan X cut ≤2:20 (ada di VIDEO-SCRIPT.md), atau posting link YouTube di X. Jangan beli Premium hanya untuk ini. |
| Loom | Akun Loom/Atlassian **baru** | Free Starter: maks 5 mnt/video (cukup), 25 video, 720p, ada watermark; upload file terbatas di free (Loom pada dasarnya recorder) | Bisa, tapi akun baru + watermark + 720p. Kalah dari YouTube kecuali Topan memang sudah punya Loom. |

**Keputusan yang diusulkan:** rekam sekali (2:45) → upload YouTube Unlisted dari akun Google Topan → link itu masuk field video + X post. X post tetap wajib untuk build-in-public, isinya menaut ke video/repo/demo.

Sumber riset (dicek 14 Dec 2026): listing Superteam Earn Long Tail AI Agents; perbandingan free-tier hosting 2026 (Render sleep 15 mnt/750 jam, Railway trial, Fly tanpa free tier, Vercel Hobby non-commercial); GitHub Pages static-only; limit video X gratis 2:20; Loom Starter 5 mnt/25 video/720p; YouTube unlisted anyone-with-link.
