# Opening Mastery

A personal, mobile-first Chessable-style web app for studying opening repertoires, training lines with FSRS spaced repetition, and solving course puzzles — running at **zero cost** on Cloudflare's free tier.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, React Router
- **Chess Board & Logic:** `chessground` + `chessops` (GPL-3.0)
- **Spaced Repetition:** `ts-fsrs`
- **Engine:** Stockfish 17.1 WASM (`lite-single` single-threaded build in a Web Worker — no COOP/COEP headers required)
- **Backend:** Single Cloudflare Worker using Hono, serving built SPA assets + `/api/*`
- **Database & Storage:** Cloudflare D1 (SQLite + Drizzle ORM) + Cloudflare R2
- **Auth:** Cloudflare Access (Zero Trust Email OTP) with JWT verification in the Worker

---

## Local Development

1. **Install dependencies:**
   ```bash
   pnpm install
   ```
   *(If `public/stockfish/` was not generated automatically, run `pnpm run copy-stockfish`.)*

2. **Create `.dev.vars`** (already gitignored):
   ```bash
   cp .dev.vars.example .dev.vars
   ```
   Keep `DEV_AUTH_BYPASS=true` in `.dev.vars` for local development.

3. **Apply local D1 migrations:**
   ```bash
   pnpm run db:migrate:local
   ```

4. **Start the dev server:**
   ```bash
   pnpm dev
   ```
   Open the URL printed by Vite (`http://localhost:5173`).

5. **Run tests, typecheck, lint, and production build:**
   ```bash
   pnpm run typecheck
   pnpm run lint
   pnpm test
   pnpm run build
   ```

---

## Production Deployment (Cloudflare Free Tier)

### 1. Create the D1 Database and R2 Bucket

```bash
pnpm exec wrangler login
pnpm exec wrangler d1 create opening-mastery-db
pnpm exec wrangler r2 bucket create opening-mastery-bucket
```

Copy the `database_id` printed by `wrangler d1 create` into `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "opening-mastery-db"
database_id = "<YOUR_DATABASE_ID>"
migrations_dir = "drizzle/migrations"
```

### 2. Apply Remote D1 Migrations

```bash
pnpm exec wrangler d1 migrations apply opening-mastery-db --remote
```

### 3. Build and Deploy the Worker + SPA

```bash
pnpm run build
pnpm exec wrangler deploy
```

Note the deployed `*.workers.dev` URL (or attach a custom domain in Cloudflare Dashboard → Workers & Pages → your Worker → **Settings → Domains & Routes**).

### 4. Authentication (Choose One)

**Option A — Simple One-Password Lock Screen (No Zero Trust dashboard needed):**

Set a personal passphrase as a Worker secret:

```bash
pnpm exec wrangler secret put APP_PASSWORD
```

When `APP_PASSWORD` is set (and `DEV_AUTH_BYPASS = "false"`), Opening Mastery shows a lock screen and stores a 30-day HMAC-SHA256 signed `HttpOnly` session cookie.

**Option B — Cloudflare Access (Zero Trust, Free):**

1. Open **Cloudflare Dashboard → Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Set **Application domain** to your Worker domain (e.g., `opening-mastery.<your-subdomain>.workers.dev` or your custom domain).
3. Under **Identity providers**, enable **One-time PIN** (Email OTP).
4. Create an **Allow** policy with **Include → Emails → `your-email@example.com`** (single-user access).
5. Copy:
   - Your **Team Domain** (e.g. `your-team.cloudflareaccess.com` from Zero Trust → Settings → Custom Pages / Team Domain).
   - Your **Application Audience (AUD) Tag** from the Access Application overview.

### 5. Configure Worker Environment Variables & Secrets

Update `[vars]` in `wrangler.toml` (ensure `DEV_AUTH_BYPASS = "false"`):

```toml
[vars]
DEV_AUTH_BYPASS = "false"
ACCESS_TEAM_DOMAIN = "your-team.cloudflareaccess.com"
ACCESS_AUD = "your-cloudflare-access-aud-tag"
```

Re-deploy after updating `wrangler.toml`:

```bash
pnpm exec wrangler deploy
```

Optional: add a Lichess personal API token as a Worker secret if Lichess Explorer ever requires authentication:

```bash
pnpm exec wrangler secret put LICHESS_TOKEN
```

---

## Free-Tier Constraints & How Opening Mastery Stays Within Them

| Resource | Free-Tier Limit | How This App Stays Within It |
|---|---|---|
| **Cloudflare Workers** | 10 ms CPU / request, 100k req/day | PGN files (max 5 MB) are decoded and parsed **entirely in the browser** inside a Web Worker. The Worker only stores/fetches JSON and runs lightweight SQL queries (< 2 ms CPU). |
| **Cloudflare D1** | 5 GB storage, 5M rows read/day, 100k rows written/day | Training progress is **batched** in `env.DB.batch(...)` once per completed line or review session (never per move). Lichess Explorer responses are cached in D1 (`explorer_cache`). |
| **Cloudflare R2** | 10 GB storage | Raw PGNs (`source.pgn`), `index.json`, and individual `chapters/{idx}.json` files are stored in R2 and loaded lazily per chapter. |
| **Cloudflare Access** | Free up to 50 users | Single-user Email OTP policy protects the domain + Worker verifies `Cf-Access-Jwt-Assertion` RS256 JWKS signature. |

## Notes & Deviations

- `chessground` and `chessops` are GPL-3.0 licensed, which is compatible with personal use.
- Board themes (`brown`, `blue`, `green`, `slate`) and piece style variations (`cburnett`, `merida`, `alpha`) are bundled as local CSS/assets so no third-party CDNs or trackers are ever contacted.
