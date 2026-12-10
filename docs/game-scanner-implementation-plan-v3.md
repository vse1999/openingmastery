# Opening Mastery — Game Scanner, Style Profiler & Weakness Detector
## Master Implementation Plan & System Design Blueprint (v3.0 — Ready to Execute)

> **Status:** Final converged specification integrating v2.2, Opus's Final Review (`F1–F10`), direct source-code verification of `opening-mastery`, and structured system-design principles (`system-design.md`).
> **Default Launch Track:** **Track A (Personal / Beta, `$0/mo`)** — following System Design Principle §24 (*"Implement the simplest and cheapest solution that works; complexity must be earned, not assumed"*). Every module is structured to migrate cleanly to **Track B (Multi-Tenant SaaS)** without rewrites.

---

## 1. Analysis of Opus's Final Review (`F1–F10`) & Two Final Codebase Refinements

All 10 items in `plan_v22_final_review.md` were verified against the repository and accepted. Two tiny, high-impact refinements emerged while verifying `outbox.ts` and Tier 2 evaluation mechanics:

| ID | Opus Finding | Codebase / Math Verification | Final Resolution Locked into v3.0 |
| :--- | :--- | :--- | :--- |
| **F1** *(Blocking)* | Server-side FSRS lapses race client-side `scheduleCardReview` (`useTrainingSession.ts L325`, `outbox.ts`, `training.ts L81/152`). | **Confirmed.** Also found a subtle bug trap in `outbox.ts L269–274`: `isPermanentClientError` treats HTTP `409` as a permanent error and sets `lastError` in `SyncStatusPill`. | Compute FSRS game evidence **client-side** via a new `game-evidence` outbox mutation. Server applies `cards` + `game_repertoire_events` atomically in one `DB.batch` with optimistic guard (`baseLastReview`). **Extra guardrail:** Treat `409 Conflict` on `game-evidence` in `outbox.ts` as a silent, expected stale-skip (delete entry without showing a red sync error). |
| **F2** *(Blocking)* | `PuzzlesPage.tsx L323–345` uses exact `uci === expected.uci` (no castling normalization, no alternatives), passes `cardId = null` (L338), and uses index-based IDs (`puzzles.ts L58`). | **Confirmed.** | (1) Uniqueness filter: `Win%(best) - Win%(2nd) >= 15` at MultiPV=3; truncate PV when forcing line ends. (2) Store MultiPV moves within 3 Win% as variations; update `handleExerciseMove` to use `checkUserMove` + `normalizeCastlingUci`. (3) Stable `cardId = makeCardId('sys:my-game-mistakes', fenKey, bestUci)` passed to `recordResult`, append-only chapters, dedupe/weight by `(fenKey, playedUci)` recurrence count. (4) Keep mistake puzzles on `PuzzlesPage` weighted-random repetition first; optionally opt into `ReviewPage` FSRS cards later via `courses.kind = 'system'`. |
| **F3** *(Blocking)* | Surfacing `P(θ_i > 0) >= 0.95` detects rating lag, not relative style; small-K plug-in EB intervals undercover (Morris 1983); "30 Elo" needs an exact formula. | **Confirmed.** $\frac{dE}{dD} = \frac{\ln 10}{400}\bar{E}(1-\bar{E}) \Rightarrow 30\text{ Elo} \approx 0.0432$ residual at $\bar{E}=0.5$. | Surface style outliers relative to the player's own pooled baseline: $\theta_i - \hat{\mu}$. Add Morris variance correction $v_i \leftarrow (1-B_i)s_i^2 + B_i^2 \operatorname{Var}(\hat{\mu})$ (or plug in Phase 0.5b population $\tau^2$ prior). Convert 30 Elo using each category's actual mean $\bar{E}_i$. Show "outperforming rating overall" as a separate headline. |
| **F4** | Tier 2 trigger is a benchmark output, not a guarantee; run Tier 2 on user plies only; measure recall *after* Track B quota. | **Confirmed — with one ply-pair clarification:** Computing `Win%(before) - Win%(after)` for a user move at ply `k` requires an accurate eval *before* (`ply k-1`, MultiPV=3) AND *after* (`ply k`, PV=1, skipped if the played move was already in MultiPV=3!). | Lock exact Tier 2 rule: trigger **only on user-turn plies**, evaluating `ply k-1` (MultiPV=3) + `ply k` (PV=1 only if played move $\notin$ top-3 PV). Pick trigger threshold empirically from Phase 0.5a recall/volume curve; measure recall *after* applying the Track B `<= 5 plies/game` cap. |
| **F5** | Phase 0.5 has a dependency inversion (needs pawn-structure classifier + opening feature graph) and takes longer than 1–2 wks. | **Confirmed.** | Split into **Phase 0.5a (Benchmark, 3–5 days — blocks Phase 2)** and **Phase 0.5b (Lichess Population Study, 4–6 wks — runs in parallel with Phases 1–2, blocks only Phase 3)**. Pre-register 0.5b; split player history ($t-300\dots t-150$ style vs. $t-150\dots t$ baseline) to prevent circular double-dipping; use residual outcomes. |
| **F6** | Missing product proof: does training actually reduce mistakes? | **Confirmed.** | Add **North-Star Closed-Loop Metrics**: Phase 1 = repertoire deviation rate per game (before vs. after drilling); Phase 2/3 = within-user staggered tag recurrence rate per 100 eligible positions (trained vs. not-yet-trained tags). |
| **F7** | Missing ingestion/eval specs: Lichess `since`, Chess.com mutable current month, mate→cp ceiling, Tier 0 depth/source trust. | **Confirmed.** | Lichess sync via `since` (ms) + platform game ID dedupe; Chess.com past months cached immutable, current month re-fetched with `ETag`/`If-Modified-Since` + `User-Agent`; clamp `cp` to `±1000` and map mate to `±1000` before Win% curve; store `(depth, source)` on Tier 0 cache entries with minimum depth threshold (`>= 18`). |
| **F8** | LLM `summary` field could still hallucinate chess moves/squares. | **Confirmed.** | Deterministic lint rejects any `summary` containing square coordinates (`/\b[a-h][1-8]\b/`), SAN tokens, or piece-move phrases not appearing verbatim in cited evidence records. |
| **F9** | Synthetic `"My Game Mistakes"` course leaks into `courses`, `dashboard`, re-import (`courses.ts L456`), and delete flows. | **Confirmed.** | Add explicit migration: `ALTER TABLE courses ADD COLUMN kind TEXT NOT NULL DEFAULT 'user'` (`'user' | 'system'`). Filter `kind = 'user'` cleanly in user course lists, import/re-import, and deletion routes. |
| **F10** | Human labeling & lesson authoring sit on the critical path. | **Confirmed.** | Book/schedule two ≥2000 labelers (~12–15 hrs each) and author 12+ per-tag remediation templates *before* Phase 2 exits. (MVP shortcut: launch Phase 2.0 with 6 ultra-clear tactical tags first, expanding to 12 in Phase 2.1.) |

---

## 2. System Design Foundation (Applying `system-design.md`)

### 2.1 System Characteristics & Strict Boundaries (§1–2, §16)
* **Inputs:**
  * User's Lichess username and/or Chess.com username (plus optional time-control filters).
  * User's existing imported opening courses (R2 chunks + IndexedDB cache) and FSRS card state (D1 `cards`).
  * Static offline artifacts: Tier 0 opening eval subset (R2), unbiased Opening Feature Graph (Phase 0.5b, static JSON).
* **Outputs:**
  * **Phase 1:** Repertoire Deviation Report (`Memory Lapse` / `Unstudied Chapter` / `Repertoire Hole`), FSRS game-evidence sync, deviation-rate trend.
  * **Phase 2:** Analyzed game curves (Win%), recurring mistake clusters (Fay–Herriot credible intervals), Advantage Capitalization & Resourcefulness metrics, personalized `"My Game Mistakes"` puzzle deck on `PuzzlesPage`.
  * **Phase 3:** Validated Choice-Node Opening Recommendations (weighted by `review_log` theory capacity), quiet-loss positional diagnostics, semantically validated AI coaching summary.
* **Explicit Out-of-Scope Boundaries (Anti-Scope-Creep Guardrails):**
  * **No live in-game coaching / cheating features** (post-game archive analysis only).
  * **No custom PGN bulk-upload engine farming** in free cloud tiers (Tier 2 cloud quota restricted to verified platform-synced games).
  * **No real-time WebSockets** (§21: unnecessary here — scanning runs locally in Web Workers in Track A, or uses simple REST polling / SSE in Track B).
  * **No message broker / queue infrastructure in Track A** (§33: *"Do not introduce queues just because they seem scalable."* Client IndexedDB checkpoints + Web Worker pool handle background scanning cleanly with zero server queues).
  * **No GraphQL** (§22: existing Hono REST API maps cleanly to entities with trivial HTTP/R2 caching).

### 2.2 Functional vs. Non-Functional Requirements (§14, §17)

| Category | Concrete Requirements & Constraints |
| :--- | :--- |
| **Functional** | Incremental Lichess/Chess.com sync; transposition-aware repertoire matching across active courses; watermarked FSRS game-evidence updates; resumable background Stockfish analysis; recurring weakness clustering; personalized multi-move mistake puzzles; gated opening recommendations + cited coaching summaries. |
| **Workload Profile (§17)** | **Bursty Write on Sync, Strongly Read-Heavy Everywhere Else.** A user imports 50–300 games once, then views dashboards, puzzles, and reports dozens of times. **Implication:** Optimize for precomputed summaries in D1, immutable compressed blobs in R2, aggressive client caching (IndexedDB), and batched writes to avoid D1 thrashing (§28). |
| **Performance** | Phase 1 Repertoire Report renders in **< 3 seconds** for 200 games (0 engine calls). Phase 2 streams newest-game insights progressively within **< 60 seconds** of scan start. Worker API endpoints stay **< 10 ms CPU** (Cloudflare Free Tier hard cap). |
| **Reliability & Consistency (§25–26)** | **Strong consistency** on `cards` + `game_repertoire_events` (atomic `DB.batch` + optimistic `baseLastReview` check, preventing lost FSRS lapses). **Eventual consistency / snapshotting** on game analysis scans & aggregate player profiles (checkpointed locally per game; flushed in batches every 10 games or on pause/finish so interrupted scans resume cleanly without D1 thrashing). |
| **Security & Compliance (§20, §30–31)** | TLS terminated at Cloudflare Edge (HTTPS everywhere); R2 & D1 encrypted at rest by default; Cloudflare Access / `APP_PASSWORD` in Track A (OAuth + per-tenant `user_id` + GDPR cascade deletion in Track B); zero raw-FEN server engine endpoints; `LICHESS_TOKEN` & LLM keys stored strictly as Wrangler secrets (never exposed to client). |
| **Cost Constraint** | **`$0/month` recurring for Track A MVP** (strictly within Cloudflare Free Tier: 100k Worker req/day, 10 ms CPU/req, 5M D1 reads/day, 100k D1 writes/day, 500 MB D1 DB, 10 GB R2 + $0 egress; Workers AI 10k free Neurons/day or Gemini Free Tier). |

---

## 3. API Design & Data Model (Literal Translation of Requirements — §23, §27–28)

### 3.1 REST API Endpoints (Hono Routes under `/api/scanner/*`)

Keep endpoints minimal, resource-oriented, and <10 ms Worker CPU:

```txt
# Phase 1: Sync & Repertoire Loop
GET    /api/scanner/accounts                 # Connected Lichess/Chess.com handles & sync cursors
PUT    /api/scanner/accounts                 # Save handle(s), time-control prefs, opt-in FSRS Good toggle
POST   /api/scanner/sync                     # Store batched/compressed delta bundle -> R2 (1-2 puts) + D1 metadata
GET    /api/scanner/games                    # List imported games (paginated, filterable by color/status/time_class)
GET    /api/scanner/bundles/:bundleKey       # Stream compressed game/analysis bundle from R2 (Cache-Control: immutable)
POST   /api/training/game-evidence           # Atomic FSRS card update + game_repertoire_events insert (optimistic lock)
GET    /api/scanner/repertoire-report        # Aggregated Memory Lapses / Unstudied / Holes + deviation-rate trend

# Phase 2: Analysis, Taggers, Stats & Mistake Deck
GET    /api/scanner/book-evals?fens=...      # Pass-through Tier 0 lookup (R2 static opening eval shards)
POST   /api/scanner/analysis/batch           # Persist batched analysis JSON -> R2 + tagged mistakes/stats -> D1
POST   /api/scanner/tier2-eval               # [Track B only] Verified (gameId, ply) -> native Stockfish MultiPV=3
GET    /api/scanner/profile                  # Fay-Herriot style & weakness profile (credible intervals + conversion stats)
POST   /api/scanner/mistakes/sync-course     # Append new unique mistakes to R2 'sys:my-game-mistakes' + bump content_version
POST   /api/scanner/tags/:tagEventId/flag    # User "This tag is wrong" feedback -> precision observability table

# Phase 3: Recommender & Semantically Validated Coach
GET    /api/scanner/recommendations          # Choice-node opening recs (style + review_log theory capacity)
POST   /api/scanner/coach-report             # Generate + semantically validate + cache cited LLM coaching summary
```

### 3.2 Data Model: Cache vs. Database Split (§27–28)

| Storage Tier | Role | What Lives Here | Anti-Thrashing / Size Guardrail |
| :--- | :--- | :--- | :--- |
| **Browser IndexedDB** *(Hot Local Cache & Queue)* | Fast local reads, offline outbox, scan checkpoints | Course chunks (`opening-mastery-course-cache`), FSRS outbox (`opening-mastery-outbox`), per-game Tier 1 scan progress (`scanner-checkpoints`). | Prevents D1 write thrashing: buffer ply evals locally and flush to `/api/scanner/analysis/batch` once per 10 games (or on pause/finish). |
| **Cloudflare R2** *(Immutable Blob Store — 10 GB Free)* | Cheap bulk storage for batched PGNs, full ply arrays, static artifacts | `games/{platform}/{YYYY-MM}.ndjson.gz`, `analysis/{batchId}.json.gz`, `static/tier0-opening-evals/{prefix}.json` (≤200 MB total), `static/opening-feature-graph.json`, `courses/sys:my-game-mistakes/chunks/*.json`, optional `static/models/maia2.onnx`. | **Batch bundles only (1–2 R2 puts per sync, never 1 file/game)** to stay well under Workers Free Tier's 50-subrequest & 10 ms CPU limits; cap Tier 0 ≤200 MB so total R2 stays far below the 10 GB free ceiling. |
| **Cloudflare D1** *(Durable Relational Index — 500 MB Free)* | Queryable metadata, FSRS state, aggregated events, observability | Existing 8 tables + `courses.kind` migration + 6 compact new tables below. | Every query uses an explicit index (D1 Free Tier counts *scanned* rows toward the 5M/day read cap). |

#### New D1 Schema Additions (Drizzle Migration)

1. **`courses` alteration (F9):**
   - `ALTER TABLE courses ADD COLUMN kind TEXT NOT NULL DEFAULT 'user';` (`'user' | 'system'`)
2. **`linked_accounts`:**
   - `(id PK, platform ['lichess'|'chesscom'], username, last_sync_ms, current_month_etag, time_classes_json, fsrs_credit_good_enabled, updated_at)`
3. **`imported_games`:**
   - `(id PK [platform:gameId], platform, source_verified, end_time, time_class, player_color, player_elo, opp_elo, result [1|0.5|0], expected_score, eco, r2_pgn_key, r2_analysis_key, analysis_version, analysis_status ['pending'|'rep_done'|'analyzed'], max_advantage_cp, min_advantage_cp, created_at)`
   - Indexes: `(end_time DESC)`, `(analysis_status, end_time DESC)`, `(player_color, eco)`.
4. **`game_repertoire_events` (replaces `review_log` for games — zero dashboard/streak pollution):**
   - `(id PK, game_id FK, ply, course_id, chapter_idx, card_id, fen_key, played_uci, expected_uci, outcome ['correct'|'alternative'|'wrong'|'unstudied'|'hole'], fsrs_applied, game_end_time)`
   - Unique index: `(game_id, ply, card_id)` for strict idempotency.
   - Index: `(outcome, game_end_time DESC)` for the Phase 1 deviation-rate north-star metric.
5. **`mistake_events` (Phase 2):**
   - `(id PK, game_id FK, ply, fen_key, played_uci, best_uci, win_pct_before, win_pct_after, win_pct_drop, pv_gap_win_pct, phase, pawn_structure, tag_id, is_quiet_loss, is_puzzle_eligible, mistake_card_id, user_flagged_wrong, game_end_time)`
   - Indexes: `(tag_id, game_end_time DESC)`, `(fen_key, played_uci)` (recurrence counting), `(user_flagged_wrong)`.
6. **`player_profile_snapshots` (Phase 2/3 — Snapshotting §26):**
   - `(id PK, computed_at, games_count, profile_json, coach_report_json, model_version)`
   - Keeps last N snapshots for rollback & longitudinal progress comparisons without recomputing from scratch on every page view.

---

## 4. High-Level Architecture, Failure Modes & Observability (§18–19, §35)

### 4.1 Architecture Diagram

```mermaid
flowchart LR
    subgraph Client["Client (React 19 + Chessground + Web Workers)"]
        UI[Scanner / Insights / Puzzles UI]
        IDB[(IndexedDB<br/>Course Cache + Outbox +<br/>Scan Checkpoints)]
        RepW[Repertoire Matcher Worker<br/>chessops + Color-Scoped Index]
        SFW[Stockfish lite-single Pool<br/>min cores-1, 4 workers, Hash=16]
    end

    subgraph Edge["Cloudflare Edge (TLS Termination + CDN + Hono Worker <10ms CPU)"]
        API[Hono REST API]
        D1[(Cloudflare D1<br/>Metadata, Cards, Events, Snapshots)]
        R2[(Cloudflare R2<br/>PGNs, Analysis JSON, Tier 0 Book,<br/>Opening Graph, Mistake Chunks)]
        AI[Workers AI / Gemini Free<br/>Semantically Validated Narrator]
    end

    subgraph Ext["External Chess Platforms"]
        Lichess[Lichess API<br/>NDJSON since=ms]
        ChessCom[Chess.com PubAPI<br/>ETag Mutable Month]
    end

    subgraph TrackB["Track B Upgrade Only (Deferred Until Earned)"]
        WF[Cloudflare Workflows +<br/>Native SF Containers]
    end

    UI <--> IDB
    UI --> RepW
    UI --> SFW
    UI <--> API
    API <--> D1
    API <--> R2
    API --> Lichess
    API --> ChessCom
    API --> AI
    API -. Track B only .-> WF
```

### 4.2 Failure Modes & Recovery Playbook (§35 Step 7)

| Failure Mode | Impact | Concrete Mitigation |
| :--- | :--- | :--- |
| **Mobile tab killed / browser closed mid-scan** | Loses in-progress Stockfish sweep. | Save checkpoint to IndexedDB after every single game; flush to D1/R2 every 10 games. Re-opening app resumes from the next unanalyzed game (`analysis_status != 'analyzed'`). |
| **Client FSRS review races game-evidence sync (F1)** | Stale update could erase a lapse or review. | All FSRS math runs client-side through `trainingOutbox` FIFO queue. Server enforces `baseLastReview === cards.last_review` (optimistic lock); `409` on `game-evidence` silently drops stale evidence instead of overwriting newer reviews. |
| **Lichess / Chess.com `429` rate limit or outage** | Sync fails mid-import. | Exponential backoff + honor `Retry-After` (60s for Lichess). Commit each fetched batch incrementally with `since` / month-ETag cursors so re-running resumes without duplicating games. |
| **D1 Free Tier daily write limit (100k rows/day)** | Queries fail until 00:00 UTC. | Never write per-ply rows to D1 (all per-ply data goes to R2 JSON). D1 gets only 1 row per game + ~2–5 rows for mistakes/repertoire events (<1,500 rows for a full 300-game scan = 1.5% of daily cap). |
| **LLM hallucinates chess move or crashes** | Misleading advice or broken UI. | Deterministic semantic validator rejects uncited claims, mismatched `tagId`s, or unverified squares/SAN in `summary`. On validation failure or API 429, fall back gracefully to pure curated per-tag templates (zero UI breakage). |
| **Browser OOM from too many Stockfish workers** | Tab crash on mobile. | Hard cap workers at `min(navigator.hardwareConcurrency - 1, 4)` (or `2` on mobile/low-memory `navigator.deviceMemory <= 4`) and set `Hash = 16`. |

### 4.3 Observability & North-Star Metrics (§18–19, F6)

Track these lightweight metrics in D1 + structured Worker JSON logs from day one:
1. **Product North-Star Metrics (F6):**
   - *Phase 1:* Repertoire deviation rate per game (pre-drill vs. post-drill per course/line).
   - *Phase 2/3:* Within-user staggered tag recurrence rate per 100 eligible positions (trained tags vs. not-yet-trained tags).
2. **Tag Quality Observability:**
   - Live `"Flagged wrong / Total shown"` ratio per `tagId` from the UI feedback button; auto-disable any tag whose live precision drops below 70%.
3. **Engine & Quota Health:**
   - Tier 0 cache hit rate (%), median ms/game on desktop vs. mobile, D1 daily write count, LLM validator rejection rate (%).

---

## 5. Step-by-Step Phased Implementation Plan

### Pre-Flight Gate 0 (Day 0 — 15 Minutes)
- [ ] **Confirm Launch Track:** Default to **Track A (Personal / Beta, `$0/mo`)**. *(If Track B SaaS is chosen immediately, execute Phase 0 multi-tenancy migration before Phase 1.)*
- [ ] **Configure Free Secrets:** Create a free Lichess Personal Access Token (`LICHESS_TOKEN`) for Explorer/API headroom; verify R2 & D1 bindings work locally via `pnpm run preview`.

---

### Phase 0.5a — Engine Recall & Speed Benchmark *(3–5 Days — Blocks Phase 2, Runs Before or Alongside Phase 1)*

**Goal:** Replace every guessed compute/recall number with hard measurements on real hardware.

* **Exact Tools:** Node.js script + native Stockfish 17.1 binary (reference) + existing `public/stockfish/stockfish.js` (`lite-single` WASM) + 50 real club games (1200–1800 Elo, ~3,800 plies) from Lichess.
* **Step-by-Step Workflow:**
  1. Run native Stockfish at `2.25M` nodes (MultiPV=3) on all user plies across the 50 games to generate ground-truth Win% drops (clamping `cp` to `±1000`, mate mapped to `±1000`).
  2. Run `lite-single` WASM on the same 50 games at `25k`, `50k`, `80k`, and `120k` nodes (desktop + 1 mid-range mobile browser via dev preview).
  3. Measure and record in `docs/benchmarks/phase-0.5a-results.md`:
     - Exact recall/volume curve of true `≥ 10`-point Win% drops across Tier 1 trigger thresholds (`4`, `5`, `6`, `7`, `8` Win% + unstable-ply flag), **both before and after** a `<= 5 plies/game` quota cap.
     - Actual wall-clock seconds per game (4 workers desktop, 2 workers mobile, `Hash = 16`).
     - Actual % of plies hit by a Tier 0 opening cache (e.g., top 1M FENs from `lichess_db_eval`, `depth >= 18`) and % of plies in decided positions (`|cp| > 800`).
* **Exit Gate 0.5a:** Lock the exact Tier 1 node budget and Tier 2 trigger threshold that achieves **≥ 90% recall** of true `≥ 10`-point user mistakes at acceptable wall-clock time.

---

### Phase 1 — Deterministic Repertoire Loop *(3.5–4.5 Weeks — First Shipped Value, `$0/mo`, Zero Engine)*

**Goal:** User links Lichess/Chess.com → imports last 200 games → sees exact repertoire lapses, unstudied chapters, and opponent holes in < 3 seconds → syncs watermarked game evidence to FSRS safely.

#### Step 1.1 — Schema Migration & Course `kind` Guardrail
* **Files:** `src/worker/db/schema.ts`, `drizzle/migrations/`, `src/worker/routes/courses.ts`, `src/worker/routes/dashboard.ts`.
* **Work:**
  1. Add `kind` column (`'user' | 'system'`, default `'user'`) to `courses` (F9).
  2. Create `linked_accounts`, `imported_games`, and `game_repertoire_events` tables with exact indexes from §3.2.
  3. Audit `courses.ts` & `dashboard.ts` queries to filter `kind = 'user'` where appropriate (import/re-import, course deletion, user course lists).
* **Guardrail:** Never write game events into `review_log`; verify existing `dashboard` and `courses` tests stay 100% green.

#### Step 1.2 — Incremental Platform Importer (Lichess & Chess.com — Free-Tier Subrequest Safe)
* **Files:** `src/client/api/platformSync.ts` (client fetcher), `src/worker/routes/scanner.ts`, `src/shared/validation.ts`, `src/worker/index.ts`.
* **Work:**
  1. **Browser-side archive fetch (staying under Workers Free Tier's 50-subrequest & 10 ms CPU caps):** Fetch delta archives directly from the browser (both Lichess NDJSON and Chess.com PubAPI support CORS) or paginate small batches, parsing PGNs in `pgnParser.worker.ts` (never in the Worker).
  2. Lichess incremental sync uses `since` (ms) watermark, `clocks=true&evals=true&opening=true`, dedupe by `lichess:{id}`. Chess.com caches past months as immutable and refetches only the mutable current month with `ETag` / `If-Modified-Since` (F7), dedupe by `chesscom:{gameId}`.
  3. **R2 Batch Bundling:** Upload 1 compressed bundle per sync/month (`games/{platform}/{YYYY-MM}.ndjson.gz`) instead of 1 R2 object per game — reduces 200 subrequests down to **1–2 R2 puts** and **< 2 ms Worker CPU**. Insert metadata rows into `imported_games` in D1 batches of 50 (under D1's 100-param limit).
  4. Handle `429` cleanly with exponential backoff & `Retry-After` surfacing to UI.

#### Step 1.3 — Color-Scoped Repertoire Index & Deviation Engine
* **Files:** `src/shared/repertoireScan.ts` (new, pure deterministic module), `src/client/workers/training.worker.ts`.
* **Work:**
  1. Write `buildColorScopedRepertoireIndex(courses, chaptersByCourse)`:
     - Excludes `chapter.isExercise === true`.
     - Uses chapter effective color (`colorOverride ?? detectedColor`).
     - Splits strictly into `whiteIndex` and `blackIndex`, indexing **only** user-turn edges (`isUserTurn(parent.turn, effectiveColor)`).
     - Normalizes castling via `normalizeCastlingUci` on insert and lookup.
     - Unions across all active courses of that color so valid lines in Course B classify as `'alternative'`, not `'wrong'`.
  2. Walk each imported game (using `chessops`) from move 1 until first deviation:
     - Classify with `checkUserMove` (`correct | alternative | wrong`).
     - Join against loaded `cards` map → tag as **`Memory Lapse`** (learned card + `wrong`), **`Unstudied Chapter`** (in index, not in `cards`), or **`Repertoire Hole`** (opponent deviated first out of book).

#### Step 1.4 — Race-Free Client-Side FSRS Sync (`outbox.ts` + F1 Fix)
* **Files:** `src/client/api/outbox.ts`, `src/client/api/client.ts`, `src/worker/routes/training.ts`.
* **Work:**
  1. Add `'game-evidence'` mutation type to `OutboxMutationPayload` in `outbox.ts`.
  2. Refetch fresh `cards` before computing FSRS updates; compute `Again` (for lapses) and opt-in `Good` (only if `State.Review`, `elapsedDays >= 0.5 * scheduledDays`, max 1/card/day) **client-side** via `scheduleCardReview`.
  3. Enforce strict watermark: only apply when `game.endTime > max(card.lastReview ?? 0, cardFirstLearnedAt)`.
  4. Server `POST /api/training/game-evidence` executes `cards` upsert (guarded by `baseLastReview`) + `game_repertoire_events` `INSERT OR IGNORE` in a single atomic `DB.batch`.
  5. **Outbox `409` Guardrail:** In `outbox.ts`, handle `409 Conflict` on `game-evidence` as a silent stale-skip (delete entry, clear error, do not flash red sync pill).

#### Step 1.5 — Phase 1 UI & North-Star Metric
* **Files:** `src/client/pages/ScannerPage.tsx` (new), `src/client/components/Layout.tsx`, `src/client/App.tsx`.
* **Work:**
  1. Account link & incremental "Sync Games" button with progress indicator.
  2. Three clean tabs: **Memory Lapses** (one-click jump to Review/Board), **Unstudied Lines** (one-click jump to `LearnPage`), **Opponent Holes** (ranked by frequency, with Explorer preview).
  3. **North-Star Card (F6):** Repertoire deviation rate per game (rolling 30-day trend, before vs. after drilling).
* **Exit Gate Phase 1:** Unit tests pass for transpositions, castling UCI normalization, `isExercise` exclusion, multi-course `'alternative'` handling, FSRS race/watermark/`409` handling, and zero `review_log` pollution.

---

### Phase 0.5b — Offline Lichess Population Study *(4–6 Weeks — Runs in Parallel with Phases 1–2, Blocks Only Phase 3)*

**Goal:** Scientifically test whether the Phase 3 Style→Opening Recommender works *before* building it, and generate the unbiased static Opening Feature Graph + population $\tau^2$ priors.

* **Exact Tools:** Offline Rust or Python + `python-chess` script running locally overnight on your own PC (`$0`) using free Lichess open monthly `.pgn.zst` dumps + free native Stockfish 17.1.
* **Step-by-Step Workflow:**
  1. **Pre-register** the exact congruence metric, transition window (games 30–150 post-switch), outcome metric (per-game Elo-adjusted residuals), and significance threshold in `docs/benchmarks/phase-0.5b-preregistration.md` *before* running the script (F5).
  2. Implement the clean-room **Pawn Structure Classifier** (shared spec with Phase 2: IQP, Carlsbad, Hanging Pawns, French Chain, KID Chain, Slav, Maroczy, Open Sicilian, Symmetrical, Benoni).
  3. **Unbiased Opening Feature Graph (F9/A9):** Sample **50,000 random games** uniformly across rating bands (never the biased ~6% pre-analyzed subset!), run native Stockfish (`50k` nodes × 40 plies ≈ 28 core-hours once), and output `public/data/opening-feature-graph.json` (~500 KB): choice-node sharpness (move 10–25 Win% volatility), rating-normalized draw rate, opposite-side castling rate, queen-retention at move 20, theory branching depth, and **population $\tau^2$ per category family** (for F3 Morris prior).
  4. **Split-Sample Structure Transfer & Switch DiD (F5):**
     - Split player history: style estimated on games $t-300\dots t-150$, baseline on $t-150\dots t$ (zero double-dipping).
     - Compare **style-congruent switchers vs. style-incongruent switchers** (matched on rating & activity), excluding games `1–25` post-switch and controlling for destination-opening baseline win rate.
* **Exit Gate 0.5b (Go/No-Go):** Phase 3 Style→Opening Recommender is greenlit **only** if style-congruent switches show statistically significant positive residual lift (95% CI > 0). If negative/null, cancel the recommender UI and invest Phase 3 purely in weakness coaching & puzzles!

---

### Phase 2 — Tiered Engine, Clean-Room Taggers, Stats & Mistake Puzzles *(8–11 Weeks)*

**Pre-Phase 2 Checklist (Hard Prerequisites):**
- [ ] Phase 0.5a benchmark locked (Tier 1 nodes + Tier 2 trigger).
- [ ] Two ≥2000 labelers scheduled (~12–15 hrs each) and remediation templates drafted (F10). *(MVP option: launch Phase 2.0 with 6 tactical tags first, add 6 structural tags in Phase 2.1.)*

#### Step 2.1 — Tier 0 Opening Cache & Browser Stockfish Worker Pool (100% `$0` Tier 1 + Tier 2)
* **Files:** `scripts/build-tier0-book.mjs` (one-off offline builder), `src/client/workers/analysisPool.ts`, `src/client/api/scannerCheckpoints.ts`.
* **Work:**
  1. Filter `lichess_db_eval.jsonl.zst` offline to popular opening positions (plies 1–10/12, `depth >= 18`), **hard-capped at `≤ 200 MB` compressed** (2% of R2's 10 GB free quota), sharded by FEN hash prefix into R2 (`static/tier0-opening-evals/`), storing `(cp, mate, depth, source)` (F7).
  2. Build `analysisPool.ts` managing `min(navigator.hardwareConcurrency - 1, 4)` (max 2 on low-RAM mobile) `lite-single` Web Workers with `Hash = 16`, fixed `go nodes N` from Phase 0.5a, mate clamped to `±1000` cp before Win% conversion (F7).
  3. **Decided-position rule (A4):** When `|cp| > 800`, reduce nodes 5× (never hard-stop) so Advantage Capitalization (`≥ +5`) and Resourcefulness (`≤ -5`) are captured accurately.
  4. **Zero-Cost Browser Tier 2 (F4 + Free-Tier Lock):** Until paid users exist, run **both** Tier 1 and Tier 2 (`MultiPV = 3`) in the browser WASM pool (deferring Cloudflare Containers' `$5/mo` Workers Paid requirement). Trigger Tier 2 only on user-turn candidate drops (`ply k-1` MultiPV=3 + `ply k` PV=1 if played move $\notin$ top-3; ~4–6s/game across 4 browser workers).
  5. **Streaming + Anti-Thrashing (§28):** Process **newest games first**, checkpoint each finished game in IndexedDB, and batch-upload 1 compressed analysis bundle + metadata every 10 games (or on pause/finish) to `POST /api/scanner/analysis/batch`.

#### Step 2.2 — Clean-Room Tactical & Structural Taggers + Golden-Set Gate
* **Files:** `src/shared/taggers/tactical.ts`, `src/shared/taggers/structural.ts`, `src/shared/taggers/pawnStructure.ts`.
* **Work:**
  1. Write clean-room TypeScript taggers (zero AGPL code) using `chessops` bitboards + attack maps for the 12 Phase 2 tags:
     - *Tactical (8):* `hanging_piece`, `fork`, `pin`, `skewer`, `discovered_attack`, `back_rank_mate`, `mate_in_le_3`, `trapped_piece`.
     - *Structural (4):* `uncastled_king_open_center_after_10`, `isolated_pawn_created`, `doubled_pawns_created`, `passed_pawn_allowed`.
  2. **Golden-Set Certification (A7):** Run taggers on real games, sample **≥ 60 flagged positions per tag** + balanced 50/50 calibration overlap (25–30% double-labeled by two ≥2000 players).
  3. **Hard Gate:** Ship a tag **only** if Wilson 95% LB **≥ 0.70**, balanced-set Cohen’s $\kappa \ge 0.60$ (with Gwet's AC1 reported), and non-trivial firing rate. Cut or rewrite any failing tag.

#### Step 2.3 — Statistical Engine (Baseline-Relative Fay–Herriot — F3)
* **Files:** `src/shared/stats/empiricalBayes.ts`.
* **Work:**
  1. Compute per-game Elo-adjusted residuals $r_g = S_g - E_g$ (within-platform, no rating conversion needed), stratified by color & choice-node / pawn structure / phase.
  2. Implement unequal-variance Fay–Herriot shrinkage (~60 LOC TS) with **Morris variance correction** (`v_i += B_i^2 * Var(μ̂)`) and optional Phase 0.5b population $\tau^2$ prior.
  3. **Surfacing Rule (F3):** Surface category $i$ as a relative style strength/weakness **only** if $P(\theta_i - \hat{\mu} > 0) \ge 0.95$ (or $\le 0.05$) **and** $|\theta_i - \hat{\mu}|$ exceeds the per-category 30-Elo residual threshold $\frac{\ln 10}{400}\bar{E}_i(1-\bar{E}_i) \cdot 30$.
  4. Render **"Overall Rating Trend"** separately from **"Relative Style Profile"**, always showing 95% credible intervals.
  5. Compute **Advantage Capitalization** (win% from `≥ +5`) and **Resourcefulness** (draw/win% from `≤ -5`).

#### Step 2.4 — Personalized `"My Game Mistakes"` Puzzle Deck (F2 + F9)
* **Files:** `src/client/pages/PuzzlesPage.tsx`, `src/shared/puzzles.ts`, `src/worker/routes/scanner.ts`.
* **Work:**
  1. **Uniqueness filter (F2):** Emit a mistake puzzle only when `Win%(best) - Win%(2nd) >= 15` at MultiPV=3; truncate PV when forcing line stabilizes. Store MultiPV alternatives within 3 Win% as child variations.
  2. **Fix `PuzzlesPage.tsx` (F2, ~15 LOC):** Update `handleExerciseMove` to accept MultiPV alternatives via `checkUserMove` + `normalizeCastlingUci`, and pass stable `cardId = makeCardId('sys:my-game-mistakes', fenKey, bestUci)` to `recordResult` instead of `null`.
  3. **Append-Only R2 Deck:** Store mistakes in `courses` (`id = 'sys:my-game-mistakes'`, `kind = 'system'`) as append-only `isExercise: true` chapters in R2, deduped by `(fenKey, playedUci)` with recurrence weight, bumping `courses.content_version` to invalidate `IndexedDbCourseCache`.
  4. **UI Feedback Loop:** Add `"This tag is wrong"` button on every tagged mistake → `POST /api/scanner/tags/:id/flag`.
* **Exit Gate Phase 2:** All shipped tags clear the golden-set gate; `PuzzlesPage` passes unit tests for alternative moves, castling UCI, stable IDs, and recurrence weighting; `courses` `kind='system'` does not leak into user course import/delete UI; D1 write budget stays < 2,000 rows per 300-game scan.

---

### Phase 3 — Recommender, Quiet-Loss Positional Taggers & Cited AI Coach *(3–5 Months)*

#### Step 3.1 — Choice-Node Opening Recommender *(Build ONLY if Phase 0.5b Passed)*
* **Files:** `src/shared/recommender/choiceNodeMatcher.ts`, `src/client/pages/InsightsPage.tsx`.
* **Work:**
  1. Load static `opening-feature-graph.json` (choice nodes scoped strictly by color + opponent branch: e.g., `White 1.e4 vs 1...c5`, `Black vs 1.e4`, `Black vs 1.d4`).
  2. Match user’s Fay–Herriot relative style vector against choice-node feature vectors, **weighted by user’s `review_log` theory capacity** (daily review throughput & average card difficulty).
  3. Filter out already-played openings; flag underperforming current openings as "Review / Consider Switching."

#### Step 3.2 — Quiet-Loss Positional Delta Taggers
* **Files:** `src/shared/taggers/positional.ts`.
* **Work:**
  1. Run **only** on quiet losses: `Win% drop >= 10`, no capture/check in first 2 plies of refutation, and equal material at the **first quiet ply along both PVs** ($k \in [2..6]$).
  2. Compute clean-room HCE feature deltas (king shelter, mobility, pawn islands/weaknesses, outposts, rook open files) and attribute using logistic-regression weights fitted on the Phase 0.5b random sample.
  3. Certify every positional tag through the exact same **A7 golden-set gate** (≥ 60 flagged positions, Wilson LB ≥ 0.70, κ ≥ 0.60) and author 1:1 curated remediation templates.

#### Step 3.3 — Semantically Validated LLM Narrator (`$0/mo` Hard-Capped Free Tier)
* **Files:** `src/worker/routes/coach.ts`, `src/shared/coach/validator.ts`, `src/shared/coach/templates.ts`.
* **Work:**
  1. Provider abstraction defaulting to **Cloudflare Workers AI Free Tier** (`10,000` free Neurons/day, **hard-stops** on Workers Free Plan with zero surprise billing and no data-training) or **Google AI Studio Gemini Free Tier** (`$0`, no card required, hard-stops with `429`; strip usernames/PII before sending).
  2. Input: compact anonymized aggregated JSON (~3k–5k tokens) of Fay–Herriot outliers, top weakness clusters, and cited `(gameId, ply, tagId)` records.
  3. Output: Zod-validated `{ claims: [{ tagId, evidenceIds[], severity, summary }] }`.
  4. **Three-Layer Deterministic Validator (A11 + F8):**
     - Every `evidenceId` exists in the user's analyzed games.
     - Every cited record's `tagId` matches the claim's `tagId`.
     - **Summary Lint (F8):** Reject any `summary` containing square coordinates (`/\b[a-h][1-8]\b/`), SAN tokens, or piece-move phrases not appearing verbatim in the cited evidence records.
  5. Render factual chess lessons from `templates.ts` (curated per-tag templates); cache validated report in `player_profile_snapshots`. On daily free-quota exhaustion (`429`) or validation rejection, gracefully render pure curated templates (`$0` uninterrupted UX).

#### Step 3.4 — Optional Maia-2 ONNX Human-Move Prior *(Only After Benchmarking)*
* Benchmark quantized ONNX size (~37 MB MatMul-INT8 vs. full INT8 accuracy) and Chess.com ↔ Lichess rating mapping before shipping; run locally via `onnxruntime-web` (`$0` server cost).
* **Free-Tier Hosting Guardrail:** Serve the ONNX weights from **R2** (`static/models/maia2.onnx`, `$0` egress), **not** Cloudflare Workers static assets (which enforce a 25 MiB per-file ceiling).
* **Exit Gate Phase 3:** 100% validator pass rate on LLM reports (with graceful template-only fallback); positional tags pass golden-set gate; **North-Star Metric (F6)** confirms trained weakness tags show lower recurrence per 100 eligible positions than untrained tags.

---

### Phase 0 / Track B Upgrade Path *(Deferred Until Multi-User Launch Is Earned — 3–6 Weeks)*

Only execute when moving beyond personal/beta usage:
1. Add `user_id` to all D1 tables + composite indexes `(user_id, ...)` + R2 key prefix `users/{userId}/...`.
2. Replace `APP_PASSWORD` / Cloudflare Access with **Lichess OAuth** (free, zero friction for chess users) + Google OAuth + GDPR cascade delete endpoint.
3. Enable Cloudflare Workers Paid (`$5/mo`) + **Cloudflare Workflows & Containers** for server-side Tier 2 (`POST /api/scanner/tier2-eval`), accepting **only** `(gameId, ply)` for `source_verified = true` games, capped at `<= 5 plies/game` and daily per-user quota, writing server-verified evals into the shared Tier 2 cache.

---

## 6. Master Execution Checklist & Guardrails Summary

| Guardrail | Enforced Where | Prevents |
| :--- | :--- | :--- |
| **No `review_log` writes from game sync** | `game_repertoire_events` table | Corrupting 30-day study heatmap, streaks, and course accuracy. |
| **Client-side FSRS via `trainingOutbox` + `409` silent skip** | `outbox.ts`, `POST /api/training/game-evidence` | Silent erasure of game lapses by offline/open-tab reviews. |
| **Color-scoped index excluding `isExercise`** | `buildColorScopedRepertoireIndex` | False lapses from opponent moves, puzzle chapters, or secondary courses. |
| **Mate→±1000 cp clamp before Win%** | `src/shared/eval.ts` | Fake blunders when eval shifts from `M12` to `+6.0`. |
| **No hard stop in decided positions (5× node cut only)** | `analysisPool.ts` | Losing Advantage Capitalization & Resourcefulness coaching stats. |
| **MultiPV uniqueness (`>=15 Win%`) + alternatives (`<=3 Win%`) + stable `cardId`** | `PuzzlesPage.tsx`, mistake builder | Marking equally good moves wrong & losing per-mistake retention tracking. |
| **Baseline-relative Fay–Herriot + Morris variance** | `empiricalBayes.ts` | Flagging every opening as a "strength" during rating climb. |
| **Wilson LB `>=0.70` + balanced `κ>=0.60` golden set** | Phase 2 & 3 exit gates | Shipping noisy horoscope tags. |
| **Semantic citation + SAN/square regex lint** | `src/shared/coach/validator.ts` | LLM citing a pin while narrating a fork or inventing illegal moves. |
| **Batch D1 flushes (10 games/flush, plies in R2 only)** | `scannerCheckpoints.ts` | Hitting Cloudflare D1 Free Tier's 100k rows/day write cap. |
| **R2 batch bundles (never 1 file/game) + client PGN parse** | `platformSync.ts`, `scanner.ts` | Hitting Cloudflare Workers Free Tier's 50 subrequests & 10 ms CPU cap. |
| **Browser-side Tier 1 + Tier 2 until revenue + R2 Tier 0 ≤200 MB** | `analysisPool.ts`, `build-tier0-book.mjs` | Triggering paid Cloudflare Containers (`$5/mo`) or R2 >10 GB overage billing. |
| **Hard-capped free AI + template-only fallback** | `coach.ts`, `templates.ts` | Surprise LLM API bills or broken coaching UI on daily free-quota exhaustion. |

---

## 7. Zero-Cost (`$0/mo`) Free-Tier Lock-In & Budget Safety Matrix

Until paying users justify upgrading to Track B, every single phase (0.5a, 0.5b, 1, 2, 3) stays strictly inside permanent `$0` free tiers via five hard rules:

1. **Both Tier 1 & Tier 2 run in browser WASM (`lite-single`):** Defer Cloudflare Containers (`$5/mo` Workers Paid) until launching a paid *"Instant Cloud Deep Scan"* tier.
2. **Batch R2 uploads + client-side archive fetch/parse:** Keep every Worker invocation under **50 subrequests** and **10 ms CPU** (upload 1 compressed monthly/batch bundle instead of 1 file per game).
3. **Cap Tier 0 static opening cache at `≤ 200 MB` + set a `$1` Cloudflare billing alert:** R2 is the only component that bills on overage above 10 GB; capping Tier 0 at 2% of free storage eliminates surprise-bill risk.
4. **Hard-capped `$0` AI + template fallback:** Default to Cloudflare Workers AI Free (10k Neurons/day, hard-stops, no data training) or Gemini AI Studio Free (anonymized JSON, no card required), degrading seamlessly to curated templates if daily quota hits `429`.
5. **Zero-cost offline compute, auth, hosting & labeling:** Run Phases 0.5a & 0.5b locally on your own PC (`$0`); host on `*.workers.dev` (`$0`); use Cloudflare Access Free (≤50 beta users) → Lichess OAuth + D1 sessions (`$0`, unlimited users); start Phase 2.0 with 6 clear tactical tags (~6 hrs total) and trade free lifetime Pro access with 1–2 ≥2000 chess friends/beta testers for inter-rater labeling (`$0` cash).

| Layer | Free Tool | Hard Free Ceiling | Surprise-Bill Risk |
| :--- | :--- | :--- | :--- |
| **API + Frontend** | Cloudflare Workers Free | 100k req/day, 10 ms CPU, 50 subreq, 25 MiB/static asset | **None** (hard-stops) |
| **Database** | Cloudflare D1 Free | 5M reads/day, 100k writes/day, 500 MB/DB | **None** (hard-stops) |
| **Object Storage** | Cloudflare R2 Free | 10 GB storage, 1M writes/mo, 10M reads/mo, `$0` egress | **Low** (only if >10 GB → mitigated by ≤200 MB Tier 0 cap + `$1` alert) |
| **Engine (Tier 1 & 2)** | Stockfish 17.1 `lite-single` WASM | User's browser CPU | **None** (`$0` forever) |
| **Chess Data** | Lichess API + Chess.com PubAPI + `database.lichess.org` | Free (respect rate limits) | **None** |
| **AI Coach (Phase 3)** | Cloudflare Workers AI Free *or* Gemini API Free | 10k Neurons/day (CF) / Free Flash RPM (Google) | **None** (hard-stops on Free plan) |
| **Offline 0.5a / 0.5b** | Local PC + Native Stockfish 17.1 + Node/Python/Rust | Local hardware | **None** (`$0`) |
| **Auth & Domain** | Cloudflare Access Free (≤50 users) → Lichess OAuth + `*.workers.dev` | Free | **None** |
| **Total Until First Paid User** | | | **`$0.00 / month`** |
