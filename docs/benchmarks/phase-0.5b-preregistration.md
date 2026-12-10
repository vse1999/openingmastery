# Phase 0.5b — Offline Lichess Population Study Pre-Registration

**Status:** Pre-Registered Baseline (`studyStatus: "preregistered-baseline"`, `validated: false`)  
**Study Script:** `scripts/phase-0.5b-study.mjs`  
**Output Artifact:** `public/data/opening-feature-graph.json`  
**Blocks:** Phase 3 Style→Opening Recommender (Go/No-Go Gate)

---

## 1. Hypothesis & Study Objective

Test whether players who switch to an opening choice node that is **style-congruent** with their historical style profile achieve a statistically significant positive Elo-adjusted performance lift compared to matched players who switch to a **style-incongruent** opening choice node.

---

## 2. Sampling & Anti-Bias Design (F5 / F9 / A9)

1. **Uniform Random Sampling (F9/A9):**
   - Sample **50,000 games** uniformly across rating bands from Lichess monthly `.pgn.zst` archives.
   - **Strict Exclusion:** Never sample from the ~6% Lichess pre-analyzed game subset (which is heavily biased toward sharp/tactical/short games). All 50,000 games are evaluated fresh with native Stockfish 17.1 (`50k` nodes × 40 plies).
2. **Split-Sample Anti-Double-Dipping (F5):**
   - For each player with an opening switch at game index $t$:
     - **Style Estimation Window:** Games $[t - 300,\; t - 150)$ — used exclusively to estimate the player's style vector (`tactical`, `structural`, `endgame`, `attack`).
     - **Baseline Performance Window:** Games $[t - 150,\; t)$ — used exclusively to estimate the player's pre-switch baseline residual performance.
   - Zero overlap between style estimation and baseline estimation prevents circular regression-to-the-mean artifacts.

---

## 3. Pre-Registered Variables & Windows (F5)

- **Exclusion / Washout Window:** Games **1–25** immediately post-switch (`[t + 1, t + 25]`) are excluded to remove initial unfamiliarity/book-learning noise.
- **Evaluation Window:** Games **30–150** post-switch (`[t + 30, t + 150]`).
- **Outcome Metric (Per-Game Elo-Adjusted Residual):**
  $$r_g = S_g - E(\text{Elo}_{\text{player}}, \text{Elo}_{\text{opp}})$$
  where $S_g \in \{0, 0.5, 1\}$ is the game score and $E$ is the standard logistic Elo expected score, additionally controlling for the destination opening's population baseline win rate.
- **Congruence Metric:** Cosine similarity (and L2 distance sensitivity check) between the player's `[t-300, t-150)` style vector and the destination `ChoiceNodeFeature.targetStyleVector`.
- **Treatment vs. Control (Switch DiD):**
  - **Treatment:** Style-congruent switchers (top quartile of congruence).
  - **Control:** Style-incongruent switchers (bottom quartile of congruence), matched on rating band and monthly game activity.

---

## 4. Empirical Bayes Population Priors (`populationTauSq`)

The Opening Feature Graph records population between-category variance $\tau^2$ per category family for F3 Fay–Herriot shrinkage with Morris variance correction:

| Category Family | Baseline Prior `tau^2` |
| :--- | :--- |
| `color` | `0.0004` |
| `pawn_structure` | `0.0009` |
| `phase` | `0.0006` |
| `choice_node` | `0.0012` |

---

## 5. Significance Threshold & Go/No-Go Decision Rule

- **Significance Threshold:** Two-sided $\alpha = 0.05$ on the Difference-in-Differences estimator $\hat{\delta}_{\text{DiD}}$ with cluster-robust standard errors by player.
- **Greenlight (Go):** Phase 3 Style→Opening Recommender is greenlit **only if** the 95% confidence interval for style-congruent residual lift is strictly positive (`95% CI > 0`).
- **No-Go Fallback:** If the 95% CI includes 0 or is negative, set `studyStatus: "rejected"`, cancel the Phase 3 Style→Opening Recommender UI, and allocate Phase 3 exclusively to weakness coaching and mistake puzzles.
