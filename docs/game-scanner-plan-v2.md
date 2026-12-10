# Game Scanner, Style Profiler & Weakness Detector — Joint Review & Unified Plan (v2)

> **Purpose:** Evidence-backed review of Opus's critique of the v1 plan, verified against the `opening-mastery` codebase and external benchmarks/docs, synthesized into an optimized **v2 architecture and execution plan** for collaborative review.

---

## 1. Evidence-Backed Audit of Opus's Review

### A. Where Opus Is 100% Right (Verified Against Code & External Data)

| Opus Claim | Verification / Proof | Impact on v2 Plan |
| :--- | :--- | :--- |
| **App is currently single-tenant** | Confirmed in `src/worker/db/schema.ts` (0 of 8 tables have `user_id`) and `src/worker/middleware/auth.ts` (shared `APP_PASSWORD` cookie or Cloudflare Access JWT that is verified but not bound to a tenant/user ID). | **Gate #0** must decide **Personal Tool vs. Multi-Tenant SaaS** before any schema or infra work. |
| **`lite-single` WASM needs no COOP/COEP** | Confirmed in `scripts/copy-stockfish.mjs` (lines 10–11: `stockfish-.*lite-single-.*\.wasm`). Single-threaded builds do not require `SharedArrayBuffer`, so `N` parallel Web Workers run out of the box without cross-origin isolation headers. | Major unlock for zero-cost local scanning and hybrid client Tier 1. |
| **`cards` requires a `course_id` FK** | Confirmed in `src/worker/db/schema.ts` (lines 38–40: `courseId: text('course_id').notNull().references(() => courses.id, { onDelete: 'cascade' })`). | Personal mistake puzzles require either a synthetic `"My Game Mistakes"` course or a schema change (`mistake_cards` / nullable `course_id`). |
| **Lichess `[%eval]` is only ~6% of games** | Confirmed via `database.lichess.org`: ~6% of monthly archive games include embedded `[%eval]`; Chess.com PGNs include 0%. `lichess_db_eval.jsonl.zst` contains 400M+ positions (~15–18 GB compressed), exceeding D1's 10 GB database limit. | Must budget to analyze ~90%+ of games ourselves; only seed a **filtered opening-depth subset** of `lichess_db_eval`. |
| **`lichess-puzzler` is AGPL-3.0 & tactics-only** | Confirmed: `ornicar/lichess-puzzler` is licensed under AGPL-3.0, and `cook.py` tags forcing tactical refutations only. | Must write clean-room taggers in TS/Rust (do not port AGPL code into a closed-source hosted SaaS). |
| **Standardize on Win% + Lichess thresholds (`5 / 10 / 15`)** | Confirmed in `lichess-org/scalachess` (`winningChances(cp) = 2 / (1 + e^(-0.00368208 * cp)) - 1` on `[-1, +1]`) and `lichess-org/lila` `Advice.scala` (`0.1 / 0.2 / 0.3` on `[-1, +1]`). Since `Win% = 50 + 50 * winningChances`, drops of `0.1 / 0.2 / 0.3` equal **`5 / 10 / 15` percentage points** in Win%. | Drop ACPL completely; use Win% everywhere. |
| **Use fixed node budgets, not depth** | Confirmed: Lichess Fishnet uses fixed node budgets (~1.5M–2.25M nodes for NNUE) for deterministic cost, latency, and cache reproducibility. | Replace `go depth` with `go nodes N` for batch analysis. |
| **Small-N stats & multiple comparisons destroy naive insights** | Verified mathematically: for `65%` over `n = 18`, `SE = sqrt(0.65 * 0.35 / 18) = 0.1124`, 95% CI = `[43.0%, 87.0%]` (`-49` to `+330` Elo). Testing ~120 hypotheses at `alpha = 0.05` yields ~6 false positives per user by chance. | Require Empirical Bayes shrinkage, min-N gates, Benjamini–Hochberg FDR control, and UI confidence intervals. |
| **Citation-enforced LLM outputs + golden validation set** | Zod schemas alone don't prevent narrative hallucination. Requiring every claim to cite verified `(gameId, ply, tagId)` records—and deterministically rejecting uncited claims—closes the loophole. | Adopt verbatim. |
| **Re-ranking Top-3 difficulties** | Elevating **Statistical Validity + Ground Truth** and **Content Mapping (Opening Knowledge Graph + Remediation Library)** above raw compute cost is a better diagnosis of what makes or breaks product trust. | Adopt the updated ranking, with the SaaS latency/abuse nuance noted below. |

---

### B. Six Codebase Gaps, Subtle Flaws, and Missed Optimizations in Opus's Review

#### 1. Codebase Bug in Opus §1: `cards.fen` Cannot Power Repertoire Gap Detection
* **Opus claimed:** *"`cards.fen` is already a normalized 4-field FEN with a unique index. Strong evidence that Phase 1 is cheap and transposition-aware. A game position can be matched to your repertoire with a single indexed lookup."*
* **What the repository actually shows (two separate issues):**
  1. **Unlearned repertoire lines are not in `cards` at all:** Look at `src/worker/routes/courses.ts` (lines 197–320) and `src/worker/routes/training.ts` (lines 52–160). When a course is imported, only course/chapter metadata is written to D1; the actual move trees live in **R2 JSON chunks** (`courses/${courseId}/chunks/*.json`, cached in IndexedDB via `src/client/api/courseCache.ts`). Rows in D1's `cards` table are **only inserted when a user completes a line or review** (`POST /complete-line` or `POST /complete-review`). Matching games against `cards.fen` misses every imported course line the user hasn't studied yet.
  2. **No standalone index on `cards.fen`:** In `src/worker/db/schema.ts` (line 55), the unique index is `(course_id, fen, uci)`. Because `course_id` is the leftmost column, looking up a game `fen` across all courses cannot efficiently use that B-tree index.
* **Fix for v2:** Reuse the existing `buildPositionRepertoireMap(chapters)` pattern (see `src/shared/puzzles.ts` line 89) to materialize a compact `repertoire_positions (fen_key, course_id, chapter_idx, expected_uci, color)` index (keyed on `(fen_key, color)`) at course import/reimport time—or build it in a Web Worker directly from IndexedDB chunks in personal mode.
  * **Bonus payoff:** Joining `repertoire_positions` with `cards` lets Phase 1 separate **three actionable failure modes**:
    1. **Memory lapse:** Position is in `cards` (already learned), played wrong move in a game → trigger immediate FSRS review/lapse.
    2. **Unstudied chapter:** Position is in `repertoire_positions` (imported course) but not yet in `cards` → deep-link to `LearnPage` for that exact line.
    3. **Repertoire hole:** Opponent played a frequent sideline missing from `repertoire_positions` → surface Explorer stats + offer to add it to the course.

#### 2. SaaS Compute Nuance in Opus §2.2: "Cents per Scan" Misses Wall-Clock Latency & Freemium Abuse
* **Opus's pricing math checks out:** Cloudflare Containers bills `$0.000020/vCPU-s` (active CPU) and `$0.0000025/GiB-s` (allocated RAM), on top of the `$5/mo` Workers Paid plan (which includes `375 vCPU-min/mo` free). At `~2.67 vCPU-h` total per 300-game scan, raw container cost is indeed **~$0.25–0.35**.
* **Two practical SaaS issues Opus downplayed:**
  1. **Wall-clock latency:** `2.67 vCPU-hours` on 1 vCPU takes **~2 hours 40 minutes**. To finish an onboarding scan in ~2–3 minutes so users don't churn, you must fan out across **~50–60 concurrent vCPUs**, adding queue/workflow orchestration, concurrency quotas, and cold-start overhead.
  2. **Freemium unit economics:** `$0.35` per non-converting free user is `$350 per 1,000 tire-kickers` and an easy abuse target if users scan arbitrary handles.
* **Three optimizations both drafts missed (4–6x cost & latency reduction):**
  1. **Static opening-book eval cache:** Skip engine search on plies 1–12 wherever a compact ~1–2M-position opening subset (from `lichess_db_eval`, stored in R2) hits (~15–20% of plies).
  2. **Decided-game cutoff:** Once `Win% > 95%` or `< 5%` (`|cp| > ~800`), stop scanning or slash nodes by 5x—garbage-time moves rarely yield meaningful strategic insights and account for ~25–35% of plies.
  3. **Hybrid Client Tier 1 + Server Tier 2 (for SaaS):** Run Tier 1 (`40k–60k` nodes/ply) across `N` parallel `lite-single` Web Workers on the user's browser (free compute, ~3–5 min for 100 non-book games), and only send the **~3–5 critical candidate FENs per game** to server-side native Stockfish (`1.5M` nodes, Multi-PV=3) for Tier 2 verification. This cuts server cost from **~$0.35 → ~$0.05/scan**, solves freemium abuse, *and* avoids cache poisoning because only server-verified Tier 2 evals enter any shared cache.

#### 3. Opus §5 Point 5 Overstates What `explorer_cache` Provides for Opening Sharpness
* **Opus suggested:** *"Derive opening 'sharpness' empirically (decisive-result rate and eval volatility per opening, by rating band, from the Lichess database or the explorer you already cache in `explorer_cache`)."*
* **Why `explorer_cache` cannot do this:**
  * In `src/worker/routes/explorer.ts` (lines 57–103), `explorer_cache` queries `explorer.lichess.ovh/masters` or `/lichess` **without** `ratings=`/`speeds=` filters, expires entries in 6–24 hours, and returns only `{ white, draws, black }` counts—**no engine evaluations or eval volatility**.
  * Decisive-result rate alone is a weak sharpness proxy below 2000 Elo (at 1200 Elo, virtually every opening has >94% decisive games because draws are rare regardless of structure).
* **Fix for v2:** Precompute opening features **once offline** from a stratified Lichess PGN + eval sample (measuring *rating-normalized draw rate*, *move 10–25 Win% volatility*, *opposite-side castling rate*, and *queen-retention at move 20*), and ship it as a static ~500 KB JSON asset. Zero runtime API hits, zero rate-limit risk.

#### 4. Opus §2.4 Overstates Maia-2 Deployment Friction (While Nailing Its Statistical Caveats)
* **Opus is right** on the semantics: Maia-2's ~53% top-1 accuracy is a soft policy prior, not a literal "80% of peers find this" census, and Chess.com → Lichess rating normalization is required.
* **Where Opus overstates infra burden:** Maia-2 (MIT license) does **not** require a separate Python/PyTorch microservice. INT8/FP16 quantized ONNX exports of Maia-2 are **~22.7 MB** and run directly in the browser via `onnxruntime-web` (WASM/WebGPU) or in-process via C++/Rust `onnxruntime` inside the same container as Stockfish.
* **Agreement on phasing:** Keep Maia-2 in **Phase 3/V2**. In Phase 2/V1, a deterministic **Multi-PV gap + forcingness heuristic** (e.g., 1–3 ply tactical refutation where PV #2 drops ≥15% Win%, vs. a 7-ply quiet prophylactic line) already filters out most inhuman computer moves with zero extra ML dependencies.

#### 5. Two Chess-Domain & Validation Flaws Missed by Both Drafts
1. **Color & Opponent-Choice Asymmetry (Recommender Design):**
   * White does **not** choose whether to play the Sicilian Najdorf—Black does. White chooses `1.e4` and then conditional branches (`3.Bb5` Rossolimo vs. `3.d4` Open Sicilian). Black chooses defenses conditional on `1.e4` vs. `1.d4`.
   * The Opening Knowledge Graph and recommender must model **player-controlled choice nodes per color** (`White vs 1...c5`, `Black vs 1.e4`, `Black vs 1.d4`), not flat opening win rates.
2. **Cold-Start Flaw in Opus's Temporal Holdout Backtest (§4):**
   * Opus proposed: *"Build the profile on games before date T, then check whether performance in 'recommended' structures after T actually beats baseline."*
   * **Logical gap:** If the recommender recommends an opening the player **has never played** (its core job), they will have **0 games** in that opening after date `T` unless they actually saw and adopted the recommendation.
   * **Fix — Two-tier validation:**
     * **Offline backtest (structure-transfer validity):** Split games at date `T`, hold out **20% of the player's own played openings**, predict which held-out openings they will over/underperform in using only style/structure features from the remaining 80%, and evaluate rank correlation (Spearman / NDCG).
     * **Online validation (causal lift):** Measure longitudinal Elo-adjusted performance for users who adopt a recommended opening vs. matched controls who don't.

#### 6. Positional Tagging Has a Practical 80/20 Middle Ground (Not Pure Uncharted Research)
* Opus is right that **GM-level strategic plan diagnosis** ("wrong plan in a Carlsbad minority attack") is an open research problem and must not be promised for V1.
* However, **80% of club-player positional leaks (1000–2000 Elo)** map to concrete, measurable board features—the exact terms Stockfish's own classic HCE used before NNUE, implementable in ~400 lines of clean-room TypeScript with `chessops` bitboards:
  * King shelter damage / uncastled king in an open center past move 10
  * Pawn-structure deltas (newly created isolated, doubled, or backward pawns; surrendered passed pawn)
  * Piece-activity deltas (rook passive while opponent takes open/semi-open file, knight outpost surrendered, bishop trapped behind own fixed pawns)
  * Development tempo leaks in moves 1–12
* Comparing these feature vectors at the **4-ply PV leaf of the played move vs. Stockfish's best move** gives deterministic, zero-AGPL positional candidates. **Opus's golden-set gate enforces quality:** test every candidate tag against 250 hand-labeled mistakes and **ship only tags achieving ≥80% precision** (cut everything else).

---

## 2. Unified Architecture & Execution Plan (v2)

### Decision Gate 0 (Must Be Decided Before Design/Code)
* **Track A — Personal / Small-Group Tool (fits current repo as-is):**
  * Zero multi-tenancy migration.
  * Client-side parallel `lite-single` Web Workers (`N = navigator.hardwareConcurrency - 1`, no COOP/COEP needed), fixed node budgets, resumable checkpoints in IndexedDB/D1.
  * Extra infra cost: **~$0/mo** (plus pennies for occasional LLM summaries).
* **Track B — Public Multi-Tenant SaaS:**
  * **Phase 0 prerequisite (+3–6 weeks):** Add `user_id` to all 8 tables in `src/worker/db/schema.ts`, replace shared-password auth in `src/worker/middleware/auth.ts` with real user auth + session management, add per-user quotas and GDPR delete cascades.
  * **Hybrid compute:** Client-side WASM Tier 1 for free tier (or Cloudflare Workflows + Containers for paid scans), server-side native Stockfish Tier 2 (`1.5M` nodes, Multi-PV=3) on critical moments only; shared R2/D1 eval cache written **exclusively** by server-verified Tier 2 workers.

### System Architecture Diagram

```mermaid
flowchart TD
    G0{"Gate 0: Personal vs SaaS"}
    G0 -->|Personal| W1["Client WASM Pool<br/>N × lite-single workers, fixed nodes,<br/>checkpointed to IndexedDB/D1"]
    G0 -->|SaaS| W2["Multi-Tenant Prereq -> Cloudflare Workflows<br/>Client Tier 1 (or Container) +<br/>Server Container Tier 2 (Native SF, 1.5M nodes)"]

    Ingest["Incremental Importer<br/>Lichess NDJSON + Chess.com Archives<br/>Raw PGNs -> R2 | Metadata -> D1"] --> RepMatch["Repertoire Index<br/>(from R2/IDB chunks + cards join)<br/>4-field FEN -> Memory Lapse / Unstudied / Hole"]
    Ingest --> Book["Static Opening Eval Cache<br/>(Filtered lichess_db_eval subset in R2)"]
    Book -- Miss --> G0
    Book -- Hit --> WinPct

    W1 --> WinPct["Win% Critical-Moment Detector<br/>5/10/15 Win% drops + Decided-Game Cutoff"]
    W2 --> WinPct

    WinPct --> Taggers["Clean-Room Deterministic Taggers<br/>Phase 2: Tactical Refutations + Pawn Structures<br/>Phase 3: 80/20 HCE Positional Deltas (≥80% precision gate)"]
    Taggers --> Stats["Statistical Engine<br/>Elo-Adjusted Win% + Color/Choice Stratification<br/>Empirical Bayes Shrinkage + Min-N + BH FDR"]

    RepMatch --> FSRS["Closed-Loop Training<br/>Synthetic 'My Game Mistakes' Course -> ts-fsrs<br/>+ Direct Links to Existing Courses/Chapters"]
    Stats --> FSRS
    Stats --> Rec["Opening Recommender (Phase 3)<br/>Offline-Computed Choice-Node Opening Graph<br/>Validated via Held-Out Opening Backtest"]
    Stats --> LLM["Citation-Enforced LLM Narrator<br/>Zod Schema + Deterministic Validator<br/>(Every claim MUST cite gameId+ply+tagId)"]
    Rec --> LLM
```

---

### Phased Roadmap & Realistic Estimates (1 Senior Engineer)

| Phase | Scope | Validation Gate | Effort |
| :--- | :--- | :--- | :--- |
| **Phase 0** *(SaaS only)* | Multi-tenancy (`user_id` on all 8 tables, real auth, quotas, GDPR deletion). | Tenant isolation & migration test suite. | **3–6 wks** *(0 wks if Personal)* |
| **Phase 1: Repertoire & Blunder Loop** *(Deterministic, No LLM — Highest ROI)* | Lichess/Chess.com incremental sync → R2 raw PGNs + D1 game index → full `repertoire_positions` index (built from course chunks + joined with `cards`) → **"Where you leave book" report** (Memory Lapse vs. Unstudied Chapter vs. Repertoire Hole) → auto-create personal mistake cards in a synthetic `"My Game Mistakes"` course feeding `ts-fsrs` + `PuzzlesPage`. | Deterministic unit tests for transpositions, `normalizeCastlingUci`, and FSRS card creation. | **3–5 wks** |
| **Phase 2: Tiered Analysis + Tactical/Structure Tagger + Stats Engine** | Fixed-node Stockfish pipeline (opening-book skip + decided-game cutoff) → Lichess Win% curve (`5/10/15%`) → clean-room tactical refutation tagger + pawn structure classifier → Elo-adjusted stats layer with **Empirical Bayes shrinkage, min-N gates, Benjamini–Hochberg FDR, and UI confidence intervals**. | **200–300 hand-labeled golden set:** ship only tags with **≥80% precision**. Ship "Flag bad tag" UI button feeding precision tracking. | **6–10 wks** |
| **Phase 3: Style Recommender + 80/20 Positional Deltas + Cited AI Coach** | Offline-computed Choice-Node Opening Graph (stratified by color & opponent choice, empirical sharpness/volatility) + 80/20 HCE positional delta tagger (same ≥80% precision gate) + **Citation-enforced LLM Coach** (validator rejects any claim lacking valid `gameId + ply + tagId`) + curated remediation lessons per shipped tag + optional Maia-2 ONNX filter. | **Held-out opening backtest** (predicted structure affinity beats Elo baseline on held-out played openings) + 1:1 remediation content mapping for every shipped tag. | **3–5 mo** |

---

## 3. Open Questions for Joint Alignment (With Opus & Product Owner)

1. **Gate 0 decision:** Personal tool or public multi-tenant SaaS?
2. **Phase 1 mistake storage:** Should personal game mistakes live inside a synthetic `"My Game Mistakes"` course (zero breaking changes to `cards` / `LearnPage` / `ReviewPage` / `PuzzlesPage`), or should we generalize `cards` to support non-course mistake decks?
3. **Phase 2 minimum golden-set scope:** Which 10–12 tactical + structural tags deliver the highest immediate value for 1000–2000 Elo players so we can label a tight 250-position golden set quickly?
4. **Tier 1 / Tier 2 node calibration:** Before locking container/worker budgets, run a 10-minute benchmark on `lite-single` WASM vs. native Stockfish 17.1 across 50 representative middlegame FENs at `50k`, `100k`, `500k`, and `1.5M` nodes to measure real wall-clock times and Win%-agreement rates.
