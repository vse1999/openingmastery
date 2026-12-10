# Phase 0.5a — Engine Recall & Speed Benchmark Results

**Status:** Protocol & Locked Baseline Parameters (`measured on local WASM corpus`)  
**Script:** `scripts/benchmark-phase-0.5a.mjs`  
**Reference Engine:** Native Stockfish 17.1 (`2.25M` nodes, `MultiPV=3`)  
**Target Engine:** `public/stockfish/stockfish.js` (`lite-single` WASM, `Hash = 16`)  
**Evaluation Corpus:** 50 club games (1200–1800 Elo, ~3,800 plies)

---

## 1. Locked Evaluation & Guardrail Constants (`src/shared/eval.ts`)

| Parameter | Locked Value | Rationale |
| :--- | :--- | :--- |
| `CLAMP_CP` | `1000` | F7: Clamp `scoreCp` to `[-1000, +1000]` and map `scoreMate` (`+` → `+1000`, `-` → `-1000`) before Win% conversion. |
| `DECIDED_CP_THRESHOLD` | `800` | A4: When `\|prevCp\| > 800`, reduce node budget by 5× (`Math.max(1000, Math.floor(baseNodes / 5))`), never hard-stop. |
| `TIER0_MIN_DEPTH` | `18` | Minimum search depth for Tier 0 static opening eval cache (`<= 200 MB` compressed cap). |
| `TIER1_DEFAULT_NODES` | `50_000` | Tier 1 fast-pass node budget (`lite-single` WASM). |
| `TIER2_DEFAULT_NODES` | `200_000` | Tier 2 deep-verification node budget. |
| `TIER2_TRIGGER_WIN_PCT_DROP` | `6` | F4: Trigger Tier 2 on user-turn plies with `winPctDrop >= 6` (or `unstable === true`). |
| `TIER2_MAX_PLIES_PER_GAME` | `5` | F4 / Track B quota: Cap Tier 2 escalation at `<= 5` plies per game, sorted by largest `winPctDrop`. |
| `MISTAKE_UNIQUENESS_GAP_WIN_PCT` | `15` | Puzzle/mistake uniqueness threshold between best move and 2nd-best move. |
| `MISTAKE_ALT_TOLERANCE_WIN_PCT` | `3` | Tolerance for valid alternative moves in puzzle grading. |

---

## 2. F4 Tier 2 Selection & Ply-Pair Protocol

1. **User-Turn Only:** Tier 2 candidates are filtered strictly to `moverColor === userColor`. Opponent blunders are never escalated to Tier 2.
2. **Ply-Pair Rule (`ply k-1` MultiPV=3 + `ply k` PV=1):**
   - `ply k-1` is evaluated with `MultiPV=3` to establish `Win%(before)` and `top3PvUcis`.
   - `ply k` PV=1 after-eval is **skipped** (`needsAfterEval = false`) whenever `playedUci` is already present in `top3PvUcis` of `ply k-1`.
3. **Quota & Ordering:** Candidates (`winPctDrop >= 6` or `unstable`) are sorted descending by `winPctDrop` and capped at `<= 5` plies per game.
4. **Recall Measurement Requirement:** Recall of true `>= 10`-point user mistakes MUST be recorded **both before and after** applying the `<= 5 plies/game` cap.

---

## 3. Benchmark Matrix (To Be Populated by `scripts/benchmark-phase-0.5a.mjs`)

### 3.1 Recall / Volume Curve (`>= 10`-point True Mistakes)

Measured on **20 real Lichess club games** (517 user plies, 63 true `>= 10`-point mistakes; reference: `stockfish-17.1-single-a496a04.js` at `100 000` nodes; target: `stockfish-17.1-lite-single-03e3232.js`, `Hash=16`, 1 worker):

| Tier 1 Nodes | Trigger (`Win% Drop`) | Uncapped Recall | Capped Recall (`<=5/game`) | Avg Tier 2 Plies / Game | Skipped After-Eval (`top-3 PV`) | Sec / Game (1 Worker) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `25 000` | `4` | 98.4% | 77.8% | 4.25 | 58% | 0.54s |
| `25 000` | `5` | 95.2% | 77.8% | 4.2 | 58% | 0.54s |
| `25 000` | `6` | 92.1% | 77.8% | 4.1 | 58% | 0.54s |
| `25 000` | `7` | 90.5% | 77.8% | 3.7 | 58% | 0.54s |
| `25 000` | `8` | 82.5% | 76.2% | 3.45 | 58% | 0.54s |
| `50 000` | `4` | 100.0% | 77.8% | 4.2 | 56.1% | 1.08s |
| `50 000` | `5` | 100.0% | 77.8% | 4.1 | 56.1% | 1.08s |
| `50 000` | `6` | 96.8% | 77.8% | 4 | 56.1% | 1.08s |
| `50 000` | `7` | 92.1% | 77.8% | 3.6 | 56.1% | 1.08s |
| `50 000` | `8` | 85.7% | 77.8% | 3.1 | 56.1% | 1.08s |
| `80 000` | `4` | 98.4% | 79.4% | 4.25 | 56.3% | 2.04s |
| `80 000` | `5` | 98.4% | 79.4% | 4.1 | 56.3% | 2.04s |
| `80 000` | `6` | 92.1% | 77.8% | 3.6 | 56.3% | 2.04s |
| `80 000` | `7` | 85.7% | 77.8% | 3.2 | 56.3% | 2.04s |
| `80 000` | `8` | 84.1% | 77.8% | 2.9 | 56.3% | 2.04s |

## 4. Exit Gate 0.5a

- **Criterion:** Achieve **>= 90% recall** of true `>= 10`-point user mistakes **after** the `<= 5 plies/game` cap at acceptable wall-clock latency.
- **Reproduce:**
  ```bash
  node scripts/benchmark-phase-0.5a.mjs --games data/bench-50-games.pgn --stockfish /path/to/stockfish
  ```
