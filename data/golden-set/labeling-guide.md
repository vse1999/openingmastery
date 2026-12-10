# Golden-Set Labeling Guide (Phase 2 & 3 Certification)

- **Total Samples Extracted:** 63
- **Double-Labeled Overlap:** 19 (30%)
- **Rater 1 Sheet:** `rater1-sheet.jsonl` (41 items)
- **Rater 2 Sheet:** `rater2-sheet.jsonl` (41 items)

## Instructions for >=2000 Elo Labelers
1. Open your assigned JSONL sheet (`rater1-sheet.jsonl` or `rater2-sheet.jsonl`).
2. For each line, inspect `fen`, `playedUci`, `bestUci`, and `tagId`.
3. Set `"rater1": true` (or `false`) / `"rater2": true` (or `false`) depending on whether `tagId` accurately describes the primary tactical/structural/positional reason `playedUci` loses vs `bestUci`.
4. Merge the overlap items and certify with:
   ```bash
   node scripts/golden-set-evaluate.mjs --input data/golden-set/merged-labeled.jsonl
   ```
   Gate criteria per tag: `n >= 60`, Wilson 95% LB `>= 0.70`, Cohen's kappa `>= 0.60`, firingRate `> 0.005`.
