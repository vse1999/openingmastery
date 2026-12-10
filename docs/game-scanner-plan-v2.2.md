# Game Scanner, Style Profiler & Weakness Detector — Master Architecture & Plan (v2.2)

> **Status:** Converged Joint Engineering Specification (merged from v1, Opus Review, v2, Opus v2.1 Amendments A1–A12, and v2.2 Codebase & Statistical Audit).
> **Target Codebase:** `opening-mastery` (React 19, Vite 6, `chessground`, `chessops`, Stockfish 17.1 `lite-single` WASM, `ts-fsrs`, Cloudflare Workers + Hono + D1 + R2).
> **Scope:** Planning & architecture blueprint only — no code changes yet.

---

## 1. Core Design Principles (Locked In)

1. **Neuro-Symbolic Separation:** Engines (Stockfish) and clean-room deterministic taggers analyze the board. The LLM **never** reads raw PGNs/FENs to discover chess patterns; it only narrates verified structured facts using curated per-tag chess templates and semantically validated citations.
2. **Win% Everywhere (Drop ACPL):** Standardize on Lichess’s empirical win-probability curve:
   - $\text{winningChances}(cp) = \text{clamp}_{[-1, 1]}\!\left(\frac{2}{1 + e^{-0.00368208 \cdot cp}} - 1\right)$
   - $\text{Win\%}(cp) = 50 + 50 \cdot \text{winningChances}(cp)$
   - Classifications (matching `lichess-org/lila` `Advice.scala` `0.1 / 0.2 / 0.3` on `[-1, 1]`): **5 / 10 / 15 Win% point drops** = Inaccuracy / Mistake / Blunder.
3. **Fixed Node Budgets, Not Depth:** Batch analysis uses `go nodes N` (as Lichess Fishnet does) for reproducible evaluations, predictable latency/cost, and clean cache keys.
4. **Statistical Honesty Over Horoscopes:** Never surface raw small-sample win rates. Use one unified **unequal-variance Empirical Bayes (Fay–Herriot)** model with dual significance + effect-size thresholds, and display confidence intervals in the UI.
5. **Prove Before Building:** Validate the recommender’s core causal premise offline on the Lichess open database (**Phase 0.5**) before writing recommender UI; validate every mistake tag against a real-game golden set before shipping it.
6. **Zero AGPL Contamination:** Do not port code from `ornicar/lichess-puzzler` (AGPL-3.0). All taggers are clean-room TypeScript/Rust implementations using `chessops`.

---

## 2. Decision Gate 0 — Personal Tool vs. Multi-Tenant SaaS

The repository is currently **single-tenant**: none of the 8 tables in `src/worker/db/schema.ts` has a `user_id` column, and `src/worker/middleware/auth.ts` uses a shared `APP_PASSWORD` cookie or Cloudflare Access JWT without tenant scoping.

| Dimension | Track A: Personal / Small-Group Tool *(Recommended First)* | Track B: Public Multi-Tenant SaaS |
| :--- | :--- | :--- |
| **Auth & DB Prereq** | None — fits current codebase as-is (`0 wks`). | **Phase 0 (+3–6 wks):** `user_id` on all 8 tables, real user auth (e.g., OAuth + sessions), per-user quotas, GDPR cascade deletes. |
| **Tier 1 Compute** | Client-side parallel `lite-single` Web Workers (`scripts/copy-stockfish.mjs` needs **no COOP/COEP** headers). | Hybrid: Client-side WASM Tier 1 for free tier (or Cloudflare Workflows + Containers for paid scans). |
| **Tier 2 Compute** | Client-side WASM workers at higher node budget (checkpointed to IndexedDB/D1). | Server-side native Stockfish (`1.5M–2.25M` nodes, Multi-PV=3) in Cloudflare Containers / Fly.io, invoked strictly via `(gameId, ply)`. |
| **Shared Eval Cache** | Per-instance D1/R2 cache. | Shared R2/D1 cache written **exclusively** by server-verified Tier 2 workers (prevents cache poisoning). |
| **Extra Monthly Infra** | **~$0/mo** (+ pennies for optional LLM coaching reports). | Workers Paid (`$5/mo`) + ~$0.05/hybrid scan (or ~$0.25–0.35 full cloud scan). |

*Note:* Every Track A component (importer, repertoire index, taggers, stats engine, FSRS integration, UI) carries over cleanly if migrating to Track B later.

---

## 3. Unified System Architecture

```mermaid
flowchart TD
    G0{"Gate 0: Track A (Personal) vs Track B (SaaS)"}
    G0 -->|Track A| W1["Client WASM Pool<br/>min(cores-1, 4) lite-single workers, Hash=16<br/>Fixed nodes, checkpointed to IndexedDB/D1"]
    G0 -->|Track B| W2["Multi-Tenant Prereq -> Cloudflare Workflows<br/>Client Tier 1 (or Container) +<br/>Server Tier 2 via (gameId, ply) only (Native SF)"]

    Ingest["Incremental Game Importer<br/>Lichess NDJSON + Chess.com Archives<br/>Raw PGNs -> R2 | Metadata -> D1"] --> RepIdx["Color-Scoped Repertoire Index<br/>(from R2/IDB chunks, excl. isExercise)<br/>checkUserMove + cards join -> Lapse / Unstudied / Hole"]
    Ingest --> Book["Static Opening Eval Cache<br/>(Filtered lichess_db_eval subset in R2)"]
    Book -- Miss --> G0
    Book -- Hit --> WinPct

    W1 --> WinPct["Win% Engine Curve<br/>5/10/15 Win% drops | 5x reduced nodes in decided pos<br/>Trigger Tier 2 on >=6-7 Win% drop or ply instability"]
    W2 --> WinPct

    RepIdx --> Events["game_repertoire_events (D1)<br/>Idempotent (game_id, ply, card_id)<br/>Watermarked FSRS lapse / guarded Good credit"]

    WinPct --> Taggers["Clean-Room Deterministic Taggers<br/>Phase 2: Tactical Refutations + Structural Leaks<br/>Phase 3: Quiet-Loss HCE Deltas (weighted attribution)"]
    Taggers --> Stats["Statistical Engine<br/>Elo-Adjusted Win% Residuals + Color/Choice Stratification<br/>Fay-Herriot Unequal-Variance Empirical Bayes<br/>Conversion (+5) & Save (-5) Metrics"]

    Taggers --> Mistakes["Synthetic 'My Game Mistakes' Course (Phase 2)<br/>R2 isExercise:true chapters (startFen + SF PV)<br/>+ courses.content_version bump -> PuzzlesPage"]
    Stats --> Rec["Choice-Node Opening Recommender (Phase 3)<br/>Gated on Phase 0.5 Lichess Study<br/>Offline Unbiased Sharpness + review_log Theory Capacity"]
    Stats --> LLM["Semantically Validated LLM Narrator<br/>Structured Claims {tagId, evidenceIds[], severity}<br/>Curated Per-Tag Chess Templates + Tag-Match Validator"]
    Rec --> LLM
```

---

## 4. Detailed Component Specifications

### 4.1 Ingestion & Storage (R2 + D1)
* **Sources:**
  * **Lichess:** Streaming NDJSON (`/api/games/user/{username}?evals=true&opening=true&clocks=true`). Reuse embedded `[%eval]` when present, but budget to analyze **~90%+ of games** ourselves (only ~6% of Lichess archive games carry evals; Chess.com carries 0%).
  * **Chess.com:** Monthly archive endpoints (`/pub/player/{user}/games/{YYYY}/{MM}`), tracking last-synced month + game URL watermark in D1 for incremental delta syncs.
* **Storage Split:**
  * **R2 (`games/{gameId}.pgn` / `analysis/{gameId}.json.gz`):** Raw PGNs and full per-ply evaluation/tag JSON payloads. Keeps D1 well below its 10 GB cap.
  * **D1 (`imported_games`):** Compact indexed metadata (`game_id`, `platform`, `source_verified`, `end_time`, `time_class`, `player_color`, `player_elo`, `opp_elo`, `result`, `eco`, `analysis_status`, `r2_key`).
* **Time-Control Hygiene:** Parse `[%clk]` tags where available; allow filtering out Ultrabullet/Bullet from strategic style profiling while still tracking time-trouble blunder rates separately.

---

### 4.2 Phase 1 — Deterministic Repertoire Loop (No Engine, No LLM)

1. **Color-Scoped Repertoire Index (`buildColorScopedRepertoireIndex`):**
   * *Why not query `cards.fen`?* Verified in `src/worker/routes/courses.ts` and `src/worker/routes/training.ts`: `cards` only holds positions from **completed** lines/reviews; unstudied lines exist only in R2 / IndexedDB chapter chunks (`src/client/api/courseCache.ts`).
   * *Why not reuse `buildPositionRepertoireMap` raw?* Verified in `src/shared/training.ts` (L128–152): it mixes White and Black edges, includes `isExercise: true` puzzle chapters, and does not normalize castling UCI on insert.
   * **Specification:** Build two maps (`whiteIndex`, `blackIndex`) across **all active non-exercise chapters**, indexing only edges where `isUserTurn(parent.turn, effectiveColor)` is true (`effectiveColor = colorOverride ?? detectedColor`), normalizing castling via `normalizeCastlingUci` on insert and lookup.
   * **Multi-course alternative handling:** Union expected moves across all active courses of that color, and classify each player move using `checkUserMove` (`correct | alternative | wrong`). Playing a prepared move from another active course of the same color is `'alternative'`, never a false lapse.

2. **Three-Way Deviation Classification (Joining Index + `cards`):**
   * **Memory Lapse:** Position is in `repertoireIndex` **and** in `cards` (previously learned), user played `'wrong'` → surface in Deviation Report + optionally apply FSRS `Again`.
   * **Unstudied Chapter:** Position is in `repertoireIndex` but **not** in `cards` → deep-link directly to `LearnPage` for that chapter/line.
   * **Repertoire Hole:** Opponent deviated first to a move absent from `repertoireIndex` → group by `(fen_key, opp_uci)` frequency across games, show Explorer stats, and let the user add the sideline to their course.

3. **Clean FSRS Integration Without Polluting Dashboard/Course Stats:**
   * *Codebase constraint:* Verified in `src/worker/routes/dashboard.ts` (L61–75) and `src/worker/routes/courses.ts` (L155–158): neither filters `review_log` by `mode`. Writing `mode = 'game'` into `review_log` would corrupt the 30-day study heatmap, daily review streak, "reviews today", and course review accuracy.
   * **Solution:** Store game-repertoire outcomes in a dedicated **`game_repertoire_events`** table with unique idempotency key `(game_id, ply, card_id)` (never polluting `review_log`).
   * **Strict FSRS Ordering & Watermark Rules:**
     * Apply game evidence **only** when `game.endTime > max(card.lastReview ?? 0, cardFirstLearnedAt)` (prevents historical games played before learning the course from corrupting FSRS stability or triggering fake lapses).
     * **Opt-in `Good` credit for real-game recall:** If enabled by the user, a `'correct'` move on a learned card in `State.Review` that is at least `50%` through its scheduled interval (`elapsedDays >= 0.5 * scheduledDays`, capped at 1 credit per card per day) advances the FSRS schedule—eliminating redundant drills on lines the player already executes over the board.

---

### 4.3 Phase 2 — Tiered Analysis Pipeline & Synthetic Mistake Deck

1. **Three-Tier Evaluation Funnel:**
   * **Tier 0 (Static Opening Cache):** Filtered opening-depth subset of `lichess_db_eval` (popular plies 1–12) stored in R2/SQLite. Hits skip engine search completely.
   * **Tier 1 (Fast Sweep):** Fixed node budget (calibrated in Phase 0.5, target ~`40k–80k` nodes/ply) across all remaining plies.
     * **Decided-position node reduction (Never Hard Stop):** When `Win% > 95%` or `< 5%` (`|cp| > ~800`), **reduce nodes 5×** (e.g., `10k–15k` nodes) rather than stopping. A throw from `+8 → 0` is obvious at 10k nodes, and keeping these plies preserves **Advantage Capitalization** (conversion rate from `≥ +5`) and **Resourcefulness** (save rate from `≤ -5`).
     * **Tier 2 Trigger:** Flag plies where Tier 1 detects a **≥ 6–7 Win% drop** (looser than the 10% mistake cutoff to guarantee **≥ 90% recall** of true ≥ 10% mistakes) OR consecutive-ply eval instability without a capture.
   * **Tier 2 (Deep Multi-PV Verification):** Fixed `1.5M–2.25M` nodes, `MultiPV = 3`, strictly on Tier 1 candidate plies.
     * **Track B Security Boundary:** Client requests Tier 2 by sending **`(gameId, ply)` only**—never raw FENs. The worker checks tenant ownership, confirms `source_verified = true` (ingested from Lichess/Chess.com, not arbitrary uploaded PGNs), enforces per-game (≤ 5 plies) and daily quotas, derives the FEN from the R2 PGN, runs native Stockfish, and writes only server-verified outputs to the shared cache.

2. **Browser Compute & Streaming UX (Track A / Hybrid Tier 1):**
   * Cap mobile/browser workers at `min(navigator.hardwareConcurrency - 1, 4)` with `Hash = 16` (~7 MB WASM + 16 MB hash per worker) and resumable checkpoints in IndexedDB/D1 (handling mobile background-tab throttling gracefully).
   * **Streaming UX:** Deliver the Phase 1 Repertoire Report in seconds (zero engine wait), then scan **newest games first** and stream mistake cards and insights progressively as categories clear statistical thresholds.

3. **Synthetic `"My Game Mistakes"` Course (Zero D1 Schema Changes to `cards`):**
   * Verified in `src/client/pages/PuzzlesPage.tsx` (L125–140) and `src/shared/puzzles.ts` (L36–70): `PuzzlesPage` loads puzzles from **R2 chapter JSON chunks** (`courses/{id}/index.json` + chunks), not directly from `cards` rows, and `extractExercisePuzzle` natively supports custom `startFen` + multi-move `solutionPath` when `isExercise = true`.
   * **Implementation:** Maintain one synthetic course (`id = 'sys:my-game-mistakes'`) whose chapters are generated mistake exercises (`isExercise: true`, `startFen = mistakeFen`, mainline = Stockfish best PV, `comments` = deterministic tag + game link). On update, write updated R2 chunks and increment `courses.content_version` to invalidate `IndexedDbCourseCache`. This unlocks **multi-move blunder puzzles** on the existing `PuzzlesPage` Exercises tab with zero breaking changes.

---

### 4.4 Deterministic Taggers & Golden-Set Quality Gate

1. **Initial Club-Level Tag Set (Phase 2 — High Inter-Rater Clarity):**
   * **Tactical (refutation-line analysis):** `hanging_piece`, `fork`, `pin`, `skewer`, `discovered_attack`, `back_rank_mate`, `mate_in_le_3`, `trapped_piece`.
   * **Structural (position/move rules):** `uncastled_king_open_center_after_10`, `isolated_pawn_created`, `doubled_pawns_created`, `passed_pawn_allowed`.
   * **Pawn Structure Taxonomy (for style profiling):** IQP, Carlsbad, Hanging Pawns, French Chain, King's Indian Chain, Slav/Triangle, Maroczy, Open Sicilian, Symmetrical, Benoni.

2. **Positional Delta Taggers (Phase 3 — Controlled for Confounders):**
   * Supported by McGrath et al. (2022, *PNAS*), classic HCE positional features (king safety, mobility, pawn structure, outposts, rook open files) are meaningful, linearly decodable engine concepts.
   * **Quiet-Loss Filter:** Run positional delta taggers **only** when:
     1. Win% drop is `≥ 10` points,
     2. No forcing refutation (no capture or check in the first 2 plies of Stockfish's refutation), and
     3. Equal material at the **first quiet ply along both PVs** ($k \in [2..6]$, avoiding false rejection from a harmless trade recaptured on ply 5).
   * **Attribution:** Fit a logistic regression of Win% loss on HCE feature deltas over the unbiased Phase 0.5 population sample, and attribute each quiet loss to the feature with the largest weighted contribution.

3. **Mandatory Golden-Set Validation Gate (Every Tag, Phase 2 & 3):**
   * Sample **≥ 60 real-game tagger-flagged positions per tag** (not hand-picked demos).
   * **Precision Gate:** Ship a tag **only** if its 95% Wilson lower bound is **≥ 0.70** (e.g., ≥ 49/60 = 81.7% observed precision → Wilson LB = 70.1%).
   * **Inter-Rater Reliability:** Two labelers rated ≥ 2000 double-label a **stratified 25–30% overlap** (~180–210 positions) drawn from a **balanced calibration set** (~50% flagged / ~50% unflagged mistakes, avoiding the Cohen’s $\kappa$ prevalence paradox). Require **Cohen’s $\kappa \ge 0.60$** (and report Gwet’s AC1 alongside $\kappa$). Single-label the remaining ~70% after rubric lock.
   * **Minimum Firing Rate:** Require a non-trivial firing rate so tags cannot game precision by never firing.
   * **Production Feedback Loop:** Every surfaced tag in the UI carries a `"This tag is wrong"` button feeding a live per-tag precision dashboard.

---

### 4.5 Statistical Engine (One Clean Hierarchical Model)

* **Outcome Metric:** Per-game Elo-adjusted score residual $r_g = S_g - E_g$, where $E_g = \frac{1}{1 + 10^{(R_{\text{opp}} - R_{\text{player}})/400}}$, plus mean Win% loss per phase/structure.
  * *Platform note:* Within-platform expected score needs no cross-platform Elo conversion (both players share the platform scale). Cross-platform Elo mapping is required only when pooling Lichess + Chess.com games or invoking Maia.
* **Color & Choice-Node Stratification:** Never pool White and Black openings together. Model **player-controlled choice nodes**: e.g., `White 1.e4 vs 1...c5` (`3.Bb5` vs `3.d4`), `Black vs 1.e4`, `Black vs 1.d4`.
* **Unequal-Variance Empirical Bayes (Fay–Herriot / DerSimonian–Laird, ~50 LOC TS):**
  * Partial pooling already controls multiple-comparisons inflation (Gelman, Hill & Yajima, 2012) without stacking separate Benjamini–Hochberg adjustments.
  * Because game counts $n_i$ vary across categories, each category $i$ has known within-category sampling variance $s_i^2 = \hat{\sigma}_w^2 / n_i$.
  * Estimate between-category prior variance $\hat{\tau}^2 \ge 0$ via method of moments across categories:
    $$B_i = \frac{s_i^2}{s_i^2 + \hat{\tau}^2}, \qquad \hat{\theta}_i = (1 - B_i) y_i + B_i \hat{\mu}, \qquad v_i = (1 - B_i) s_i^2$$
  * **Surfacing Rule:** Report a strength or weakness **only** if $P(\theta_i > 0) \ge 0.95$ (or $\le 0.05$) **and** $|\hat{\theta}_i|$ corresponds to **≥ 30 Elo equivalent** (both statistical certainty and practical relevance). Always render the 95% credible interval in the UI. When $\hat{\tau}^2 = 0$, the system honestly reports zero style outliers.

---

### 4.6 Phase 0.5 Offline Validation, Opening Knowledge Graph & Maia

1. **Phase 0.5 Population Study (Lichess Open Database — Go/No-Go for Phase 3 Recommender):**
   * *Why:* Within a single user (3–8 openings), holding out 20% leaves 1–2 data points—statistically underpowered. The Lichess open DB provides long histories across tens of thousands of players with zero engine compute required for skeletons + results.
   * **Test 1 (Pooled Structure Transfer):** Does a player's residual performance in pawn structure $X$ predict Elo-adjusted performance in held-out openings that lead to $X$?
   * **Test 2 (Natural-Experiment Difference-in-Differences):** Identify players who switched openings; compare Elo trajectories of **style-congruent switchers vs. style-incongruent switchers** (both share the "decided to study" confounder), matched on rating and activity:
     * Exclude the first **20–30 transition games** post-switch (measure games 30–150) so unfamiliarity dips don't mask real lift.
     * Control for **destination-opening baseline win rate** at that rating band (so switching from a dubious gambit to a mainline isn't misattributed to style fit).
   * **Go/No-Go Gate:** Build the Phase 3 Style→Opening Recommender **only** if style-congruent switches show statistically significant positive lift (95% CI > 0).

2. **Unbiased Opening Feature Graph (Static ~500 KB Artifact):**
   * Do **not** derive sharpness from `explorer_cache` (no rating/speed filters, no evals, 401 without `LICHESS_TOKEN`) and do **not** use the ~6% pre-analyzed Lichess games (heavy selection bias toward losses and wild games).
   * Run a one-off native Stockfish pass on a **uniform random sample** (~50k games × 40 plies × 50k nodes ≈ 28 core-hours) to compute per choice-node and rating band: rating-normalized draw rate, move 10–25 Win% volatility, opposite-side castling rate, queen-retention at move 20, and theory branching depth.
   * **App-Native Differentiator (`Theory Capacity`):** Weight opening recommendations by each user’s observed review throughput and card difficulty in `review_log` / `cards`, so a player sustaining 15 reviews/day isn't recommended a 600-line Najdorf repertoire.

3. **Maia-2 (Optional Phase 3 Enhancement):**
   * MIT license, exportable to ONNX (`onnxruntime-web` or in-process container runtime), with Maia-1 (~3 MB/band, 1100–1900) as a lighter fallback.
   * Must be benchmarked for quantized model size (FP32 ~85 MB vs. MatMul-INT8 ~37 MB vs. full INT8 accuracy drop) and requires Chess.com ↔ Lichess rating mapping before shipping. In Phase 2, Stockfish `MultiPV = 3` gap + PV forcingness filters inhuman computer moves without extra ML dependencies.

---

### 4.7 Semantically Validated LLM Narrator (Phase 3)

* **Structured Claim Schema (Zod):** The LLM outputs `{ claims: Array<{ tagId, evidenceIds: string[], severity, summary }> }` from compact aggregated JSON (~3k–6k tokens, ~$0.005–0.03 per refresh).
* **Template-Backed Chess Facts:** Factual chess explanations and study remedies come from **curated per-tag templates** (1:1 mapped to every shipped tag). The LLM only writes connective, motivational framing and prioritization across clusters.
* **Semantic Validator (Hard Reject):** Before rendering or caching any LLM output, deterministic code verifies that:
  1. Every `evidenceId` resolves to a real `(gameId, ply)` in the user's analyzed games, **and**
  2. Every cited record actually carries the claimed `tagId` (prevents citing a real pin while narrating it as a fork).

---

## 5. Phased Execution Roadmap & Exit Gates (1 Senior Engineer)

| Phase | Scope | Mandatory Exit Gate | Estimate |
| :--- | :--- | :--- | :--- |
| **Phase 0** *(Track B only)* | Multi-tenancy (`user_id` on all 8 tables, real auth, quotas, GDPR deletion). | Tenant-isolation & migration tests pass. | **3–6 wks** *(0 wks Track A)* |
| **Phase 0.5: Offline Validation & Benchmarks** | (1) Lichess DB population study (structure transfer + controlled DiD switch test) + unbiased 50k-game sharpness artifact.<br>(2) Node/recall benchmark: `lite-single` WASM (`50k`/`100k` nodes) vs. native SF (`2.25M` nodes) on 50 middlegame games (desktop + 1 mid-range phone), measuring Tier 1 recall, wall-clock speed, book-hit %, and decided-ply %. | Tier 1 achieves **≥ 90% recall** of true ≥ 10-point Win% drops.<br>Style-congruent switch lift > 0 at 95% CI (gates Phase 3 recommender). | **1–2 wks** |
| **Phase 1: Deterministic Repertoire Loop** | Incremental Lichess/Chess.com importer → R2 PGNs + D1 `imported_games` → `buildColorScopedRepertoireIndex` + `checkUserMove` across active courses → **Memory Lapse / Unstudied / Hole** report → `game_repertoire_events` + watermarked FSRS lapse & opt-in guarded `Good` credit. | Unit tests covering transpositions, castling UCI normalization, `isExercise` exclusion, multi-course `'alternative'` handling, FSRS watermarks, and zero `review_log` pollution. | **3–4 wks** |
| **Phase 2: Tiered Engine + Tactical/Structural Taggers + Stats + Mistake Puzzles** | Tier 0 book cache + fixed-node Tier 1/Tier 2 (no hard stop in decided positions; `(gameId, ply)` API in Track B; newest-games-first streaming) → 12 clean-room tactical & structural taggers → Fay–Herriot Empirical Bayes stats + Advantage Capitalization / Resourcefulness → synthetic `"My Game Mistakes"` R2 exercise course (`content_version` bump) feeding `PuzzlesPage`. | **Golden-set gate:** ≥ 60 real flagged positions/tag, Wilson 95% LB ≥ 0.70, balanced-set κ ≥ 0.60 (25–30% double-labeled overlap), min firing rate. Live "Flag bad tag" button shipped. | **7–10 wks** |
| **Phase 3: Recommender + Quiet-Loss Positional Taggers + Cited AI Coach** | *(Recommender built only if Phase 0.5 passed)* Choice-node Opening Recommender with `review_log` theory-capacity weighting + quiet-loss quiescence positional delta taggers (regression-attributed) + curated lesson mapping per shipped tag + semantically validated LLM narrator + optional benchmarked Maia-2 ONNX filter. | Same golden-set gate for positional tags; 1:1 remediation content per shipped tag; 100% citation validator pass rate; pooled recommender backtest passed. | **3–5 mo** |

---

## 6. Immediate Next Decisions to Start Execution

1. **Lock Gate 0:** Confirm **Track A (Personal Tool)** vs. **Track B (Public SaaS)**.
2. **Kick off Phase 0.5 first (1–2 weeks):** Run the Stockfish `lite-single` vs. native recall/speed benchmark and the Lichess open-DB DiD script—both produce hard numbers that lock node budgets and de-risk Phase 3 before writing feature code.
