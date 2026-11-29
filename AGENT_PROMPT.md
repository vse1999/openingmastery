# Build "Opening Mastery": a lightweight, personal Chessable-style web app

You are a senior full-stack engineer. Build a complete, deployable web app in this repository (currently empty) that lets me upload chess course PGNs, read them in a study viewer, and train them with spaced repetition and puzzles. It is for **one user (me)**, it must run at **zero cost** on free tiers, and I must be able to use it **from anywhere, mainly on my phone**.

Work in milestones (see below). After each milestone, the app must build, its tests must pass, and it must run locally. Don't stop until all milestones are done and their acceptance criteria are met.

---

## 1. Tech stack (fixed decisions)

| Concern | Choice |
|---|---|
| Frontend | React + TypeScript + Vite, Tailwind CSS, React Router |
| Board | `chessground` (Lichess board): drag and tap-to-move, arrows, square highlights |
| Chess logic / PGN | `chessops` (PGN parsing, move legality, FEN/SAN/UCI). Note: chessground and chessops are GPL-3.0, which is fine for a personal project |
| Scheduling | `ts-fsrs` (FSRS algorithm) |
| Engine | Stockfish WASM in a Web Worker (single-threaded "lite" build, so no COOP/COEP headers are needed) |
| Backend | **One Cloudflare Worker** using **Hono**, which serves the built SPA as static assets and the `/api/*` routes |
| Database | Cloudflare **D1** (SQLite) with **Drizzle ORM** and Drizzle migrations |
| File storage | Cloudflare **R2** for raw PGNs and parsed course JSON |
| Auth | **Cloudflare Access** (Zero Trust, free) protects the whole domain. The Worker must also verify the `Cf-Access-Jwt-Assertion` JWT (team domain + AUD taken from env vars). In local dev, this check is skipped behind a `DEV_AUTH_BYPASS` flag |
| Tooling | pnpm, `wrangler`, Vitest, ESLint + Prettier |

Use a single repo with `/src/client` (SPA), `/src/worker` (Hono API), and `/src/shared` (types, PGN model, scheduling helpers shared by both sides).

### Free-tier constraints (design around these)
- Workers free plan: **~10 ms CPU per request** and 100k requests/day. So **never parse PGNs in the Worker**: parse them in the browser in a Web Worker and upload the results.
- D1 free: 5 GB, 5M rows read/day, **100k rows written/day**. Write progress in **batches** (e.g. one request per finished line or review session, not one per move).
- R2 free: 10 GB, so storing raw and parsed courses there is fine.
- PGN size: **max 5 MB** per file (typically 2–3 MB). Reject larger files with a clear message.

---

## 2. Data model

### Import pipeline (client side)
1. The user picks a `.pgn` file (or several). Detect the encoding (handle UTF-8 with or without a BOM, and fall back to Windows-1252, which ChessBase exports often use).
2. Parse it in a Web Worker with chessops and show a progress bar.
3. **Each game in the PGN = one chapter.** Chapter title = the `Event`/`White`/`Black`/`Annotator` header (pick the most descriptive one; the user can rename chapters later).
4. Keep the full tree for every node: SAN, UCI, FEN, NAGs (render as `!`, `?`, `!?`, `?!`, `!!`, `??`, `+=`, `=+`, `±`, `∓`, `+-`, `-+`, `=`, `∞`, …), pre-move and post-move comments, and graphical annotations `[%cal …]` (arrows) and `[%csl …]` (highlighted squares). Strip those tags from the displayed comment text.
5. Robustness: handle deep nesting, games with a `SetUp`/`FEN` start, null moves (`--`/`Z0`), games without moves (text-only chapters), stray characters, and illegal moves. Skip and report a broken game instead of failing the whole import.
6. Upload: raw PGN → R2 `courses/{courseId}/source.pgn`; parsed course → R2 as `index.json` (course meta + chapter list) plus **one JSON file per chapter** (`chapters/{n}.json`), so the viewer loads chapters lazily; course/chapter metadata → D1.

### Stable identifiers
- **Node ID** = a hash of `chapterId + path of UCI moves from the chapter root`. Comment edits use it.
- **Card** (the unit of spaced repetition) = one **user-side move** in a given position: key = `(courseId, normalizedFEN-without-move-counters, uci)`. Transpositions inside a course therefore share one card.
- **Line** = every path from the chapter root to a leaf, **including sidelines**. Every line is trainable.

### D1 tables (suggested)
`courses` (id, name, color: white|black|both, created_at, stats cache), `chapters` (id, course_id, idx, title, color_override, line_count), `cards` (course_id, fen, uci, FSRS fields: due, stability, difficulty, reps, lapses, state, last_review), `review_log` (card, rating, timestamp, mode), `line_progress` (line id, learned_at), `node_edits` (node_id, comment overrides), `settings` (key/value: daily review limit, new lines per day, auto-play speed, board theme, sound, …).

---

## 3. Features

### 3.1 Library / dashboard (home screen)
- A list of courses with progress (lines learned / total), **due today**, and accuracy.
- Global stats: reviews due today, current daily streak, reviews done today, a 30-day activity heatmap or chart, and per-course accuracy.
- Import button, plus rename/delete course and re-import (keep progress where card keys still match).

### 3.2 Course color
- Auto-detect which side the course is for (from headers such as `Event`/`Annotator`/titles containing "White"/"Black"/"for White", and from which side has more branching: the repertoire side usually has one move per node while the opponent side branches). Allow a **manual override per course and per chapter** (White / Black / Both).
- When training, **I play only my side; the app auto-plays the opponent's moves** (with a configurable delay).

### 3.3 Viewer (Lichess-study-like)
- A board plus a move tree with **variations and comments inline** (indented sidelines, collapsible), NAG glyphs, and arrows/highlights drawn on the board for the current node.
- Navigation: ←/→/↑/↓/Home/End keys, clicking any move, **swiping left/right on the board on mobile**, plus prev/next buttons that are large enough to tap.
- Chapter sidebar (a drawer on mobile) and a board flip button.
- **Stockfish toggle**: evaluation bar + top 1–3 lines with adjustable depth, running in a Web Worker and only while toggled on.
- **Lichess opening explorer panel** (Masters and Lichess databases: move stats and win/draw/loss bars) for the current position. Call it through a small Worker proxy route (with an optional Lichess API token stored as a Worker secret, in case the API requires one) and cache the responses.
- **Edit comments**: click a move → edit its comment. Saved as an overlay in `node_edits` (never mutate the original R2 files).
- **PGN export** of a course or chapter with my comment edits merged in.
- From any position: "Start learning from here" / "Drill this line".

### 3.4 Learn mode (new lines)
- Pick the next unlearned lines (in chapter order; default **N new lines/day** from settings) or let me pick a chapter/line manually.
- Phase 1, **Show**: the line is played move by move; each move shows its comment, arrows, and NAGs. I press "Next" (or tap the board) to advance.
- Phase 2, **Recall**: replay the same line from the start, playing my side's moves myself. A wrong move gets a red flash, the correct move is shown with an arrow, and I must play it. When the line is finished, its cards are created in FSRS (first-time rating based on mistakes) and the line is marked learned.
- Moves already learned in earlier lines (shared prefixes) are auto-played quickly, so I only actively play the new part. Make this configurable.

### 3.5 Review mode (spaced repetition)
- A **daily queue** of lines that contain at least one due card, ordered by most overdue, with a configurable daily limit.
- Each line is played from the start (or from ~3 moves before the first due card, as a setting). Opponent moves are auto-played. **When several opponent replies exist, pick the branch that leads to the most due cards.**
- Rating per card: correct on the first try → Good (Easy if answered quickly, which is optional); a wrong move → Again (show the correct move + comment, then make me play it). A **Hint** button (highlights the piece to move) → Hard.
- If I play a move that is in the repertoire for this position but belongs to a different branch (possible with transpositions or a "both" color setting), show "Playable, but this line expects …" and don't penalize it.
- Batch-write the results to D1 at the end of each line. Show a session summary (accuracy and which moves I missed, with a link to the viewer).

### 3.6 Puzzles
Two sources:
1. **Course exercises**: chapters/games that start from a custom FEN (`SetUp "1"`), or whose headers/titles/comments mark them as an exercise/puzzle/test ("Exercise", "Puzzle", "Test", "Quiz", or a `[%tqu …]` tag). The solution is the main line: I play my side and the opponent replies are auto-played.
2. **"Find the move" quizzes**: random positions from the course where it's my move. I must play the repertoire move. Weighting: moves annotated `!`/`!!` get extra weight, and so do moves I miss often (high lapse count). Filter by course/chapter.
- Track puzzle results separately (`review_log.mode = 'puzzle'`). Show streak/accuracy, and add a "Show solution" button with the comment.

### 3.7 Settings
Daily review limit, new lines per day, opponent auto-play delay, "review from start vs. near the due move", board/piece theme (include a couple of the standard Lichess themes), move sounds on/off, and coordinates on/off.

---

## 4. UX requirements
- **Mobile-first and responsive** (online-only, no offline/PWA needed). On a phone in portrait, the board takes the full width; the controls sit under the board within thumb reach; the move tree/comments sit below in a scrollable panel; panels are drawers or tabs. Desktop gets a three-column layout (chapters | board | moves/comments/engine).
- Tap-to-move must work well on touch screens, and pawn promotion needs a picker.
- Fast: the course index must load in under 1 s for a 5 MB course, and chapters load lazily. Virtualize long move lists if needed.
- Dark mode by default, with a light-mode toggle.
- Clear empty states ("No reviews due 🎉", "Import your first course").

---

## 5. Milestones and acceptance criteria

1. **Scaffold**: Vite + React + Tailwind client, Hono Worker serving the assets and `/api/health`, D1 + Drizzle migrations, R2 binding, and `wrangler.toml` with local dev that works through `pnpm dev`. Access JWT middleware with a dev bypass. ✅ `pnpm dev` serves the app; `pnpm test` passes.
2. **PGN import and storage**: an encoding-aware parser in a Web Worker, the tree model in `/src/shared`, upload to R2/D1, and the library list. ✅ Vitest tests with fixture PGNs covering nested variations, comments, NAGs, `%cal`/`%csl`, FEN-start games, multiple games, a broken game, a Windows-1252 file, and a ~5 MB synthetic file (parse time is logged).
3. **Viewer**: board, move tree, navigation (keys + swipe), arrows, chapter drawer, comment editing, PGN export. ✅ Export → re-import round-trips the moves and comments.
4. **Learn + Review**: color detection/override, card generation, FSRS scheduling, daily queue, opponent branch selection, batched writes, session summary. ✅ Unit tests for card keys (transpositions merge), line enumeration, due-line selection, and the rating logic.
5. **Puzzles**: exercise detection plus weighted "Find the move". ✅ Tests for exercise detection and the weighting.
6. **Engine + Explorer**: Stockfish worker with a toggle, and the explorer proxy with caching.
7. **Dashboard and settings**: stats, streak, heatmap, and all settings persisted in D1.
8. **Deployment docs**: write `README.md` with exact step-by-step instructions: create the D1 database and R2 bucket, run the migrations, `wrangler deploy`, set up Cloudflare Access (a one-user email policy, OTP login) for the Worker's domain, set the env vars/secrets (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, optional `LICHESS_TOKEN`), and add a custom domain (optional). Include free-tier limits and how the app stays within them.

## 6. Quality bar
- Strict TypeScript, no `any` in the shared model. Validate API input (zod).
- Keep the chess/scheduling logic pure and in `/src/shared` so it can be unit tested.
- No paid services, no analytics, no third-party trackers.
- Explain any deviation from these decisions in the README.
