# Opening Mastery — Visual Redesign & 4-Style System Report

Branch: `redesign/glow-up` (baseline snapshot `5b1e7a0`)

---

## 1. Executive Summary

Opening Mastery's entire visual layer was redesigned from the ground up with **zero behavioral changes**, replacing uniform nested rounded cards with a composable primitive architecture and **4 switchable Design Styles** (`studio`, `editorial`, `console`, `arena`) that work independently across all **5 Color Themes** (`midnight`, `obsidian`, `walnut`, `royal`, `light`) — **20 verified combinations**.

### Key Quantitative Outcomes
| Metric | Before (`5b1e7a0`) | After | Target |
|---|---:|---:|---|
| Direct `<Card` usages | 37 | **0** | Near zero |
| `rounded-2xl` occurrences | 19 | **0** | Drastically reduced |
| `rounded-xl` occurrences | 79+ | **0** | Eliminated |
| Non-semantic hardcoded palette colors in `.tsx` | 15 | **0** | 0 (semantic exceptions documented) |
| Client CSS bundle (`index-*.css`, gzipped) | 10.45 kB | **17.01 kB** (+6.56 kB) | ≤ +40 kB gzipped |
| Test suite (`pnpm test`) | 20 files / 175 tests | **21 files / 180 tests** | All passing |
| `pnpm typecheck` / `pnpm lint` / `pnpm build` | Pass | **Pass** | All passing |
| WCAG AA contrast across 20 Style × Theme combos | — | **0 failures** (min 5.02:1) | ≥ 4.5:1 body / ≥ 3:1 large |

---

## 2. Page-by-Page Redesign Summary Across All 4 Styles

### Shell (`src/client/components/Layout.tsx`)
- **Studio (default):** Slim sticky header (`3.75rem`), custom geometric SVG `BrandMark`, centered floating segmented pill dock (`rounded-full`), right-aligned utilities (`Appearance` popover, dark/light toggle, password lock). Mobile bottom nav renders as a floating rounded dock with safe-area padding.
- **Editorial:** Stately print masthead (`5.75rem` desktop) with large serif wordmark, hairline divider, and uppercase tracked nav row with a `2px` accent active underline (`max-w-[1200px]`). Mobile nav renders flat with hairline border and top active indicator.
- **Console:** Desktop left vertical icon rail (`56px`, expands to `220px` on hover/focus or via layout-only pin toggle) with `2px` left accent active edge, slim `2.5rem` breadcrumb topbar, and `1.75rem` bottom status bar hosting `SyncStatusPill`, compact `Appearance` trigger (opens upward), and dark/light toggle. Mobile falls back cleanly to a compact flat bar.
- **Arena:** Full-width `3.5rem` broadcast top bar with bold condensed uppercase wordmark, full-height uppercase nav tabs with a thick `3px` bottom accent bar and subtle accent wash.
- **Accessibility:** Added skip-to-content link (`#main-content`) and preserved `useFocusMode()` ref-counting across all 4 shells.

### Library (`src/client/pages/DashboardPage.tsx` & `ActivityHeatmap.tsx`)
- **Before:** 4 separate identical stat cards, bordered heatmap card, uniform 2-column grid of identical `rounded-2xl` course cards containing nested bordered chapter cards.
- **After:** `PageHeader` with unmistakable primary `Import PGN` CTA; single hero `Panel` + `StatBand` (Studio radial glow hero tile, Editorial borderless serif numerals with hairlines, Console mono KPI bar, Arena chamfered scoreboard); full-width `ActivityHeatmap` feature band with aligned date axis; asymmetric 12-col `BentoGrid` course collection (featured 7/5 bento in Studio, TOC rows with dotted leaders in Editorial, tiled full-width rows in Console, chamfered accent-edge bands in Arena); flat inset expandable chapters with hairline dividers (zero nested boxes); designed `EmptyState`; restyled Delete modal.

### Trainer Cockpit (`TrainerLayout.tsx`, `LearnPage.tsx`, `ReviewPage.tsx`, `PuzzlesPage.tsx`, `MoveNoteCard.tsx`)
- **Before:** Hardcoded `calc(100svh-5.25rem)` height and 3 separate floating cards stacked on the right column.
- **After:** Shell-aware height `calc(100svh - var(--om-shell-top-h) - var(--om-shell-bottom-h) - 1.75rem)` ensuring zero-scroll desktop cockpits in all 4 shells; clean 3-zone session bar with purely decorative `2px` progress hairline parsed from `progressText`; hero board wrapped in `BoardFrame`; **unified single right-column Inspector** (`Panel` with `divide-y divide-border`) uniting embedded `MoveNoteCard`/feedback, scrollable side panel, and docked action bar (fixed thumb bar on mobile); `SegmentedControl` for Learn tabs & Puzzle modes; `<Kbd>` shortcut chips in Console style on existing shortcuts (`←`, `→`, `H`, `F`); Review session summary reworked into a results view with `StatBand` + `DataList`.

### Viewer (`src/client/pages/ViewerPage.tsx` & Analysis Panels)
- **Before:** Multiple separate `rounded-2xl` containers, 5 separate rounded nav buttons under the board, hardcoded `calc(100svh-7.25rem)`.
- **After:** Shell-aware 3-pane workspace (`Navigator | Board | Analysis`) using `Panel`; `BoardFrame` integrating `EvalBar` flush on the left; unified 5-button segmented transport bar under the board; unified right Analysis pane combining embedded `MoveNoteCard` + `SegmentedControl` (`Next` / `Moves`/`Tree` / `Engine` / `Explorer`); refined `om-mono` SAN notation and indentation lines in `MoveTree`; flat hairline rows in `EnginePanel`, `ExplorerPanel`, `MergedMovesPanel`, and `ChapterNavigator`; `SegmentedControl` + `<Kbd>` chips in `TreePracticePanel`.

### Game Scanner (`src/client/pages/ScannerPage.tsx`)
- **Before:** 4 equal-weight stacked `Card` blocks with nested rounded list boxes.
- **After:** Stepped `01 → 02 → 03` workflow with a decorative vertical step rail on desktop (`01 Linked Accounts & Sync`, `02 Repertoire Deviation`, `03 Phase 2 Engine Scanner`); 8/4 split pairing account sync + `DataList` linked accounts with the Repertoire Deviation hero KPI panel (`StatBand`); `SegmentedControl` tabs; `DataList`/`DataRow` for Lapses, Unstudied Lines, and Live Tagged Mistakes; 5/7 split for Opponent Holes with `BoardFrame` + `ExplorerPanel`.

### Player Insights (`src/client/pages/InsightsPage.tsx`)
- **Before:** 7 uniform `Card` containers with nested `rounded-xl` boxes and hardcoded `emerald-`/`red-`/`amber-`/`sky-` badges.
- **After:** Analyst report architecture: `PageHeader` → hero `StatBand` (Pooled Residual, Elo Delta, Advantage Capitalization, Resourcefulness) → numbered sections (`01 Relative Style Profile`, `02 Weakness Clusters & Tag Quality`, `03 Choice-Node Opening Recommendations`, `04 AI Coaching Report`) using 8/4 main/marginalia splits, ranked `DataList` weakness rows with semantic `Badge` tones, and `max-w-[68ch] leading-[1.6]` editorial reading measure for coaching text.

### Settings (`src/client/pages/SettingsPage.tsx`)
- **Before:** Full-width theme card above a 2-column grid of 2 cards with ad-hoc stacked inputs.
- **After:** Two-pane settings layout with a sticky left section index (`01 Design Style`, `02 Site Theme`, `03 Board & Interface`, `04 Training & Spaced Repetition`) and a right column of grouped `Section`s where every setting is a clean horizontal label/description + control row separated by hairlines, plus `DesignStyleCards` with live theme-tinted wireframes and a 7/5 board settings + `BoardFrame` live preview split.

### Overlays & Auth (`AuthGate.tsx`, `ImportModal.tsx`, `PromotionModal.tsx`, `BottomSheet.tsx`, `SyncStatusPill.tsx`)
- Restyled with style-aware tokens (`rounded-panel`, `rounded-control`, `shadow-3`, `bg-canvas/75 backdrop-blur-xs`). `AuthGate` features the large geometric `BrandMark` and centered hero `Panel` composition.

---

## 3. Design Style Token Table (`src/client/styles/design-styles.css`)

| Token | Studio (Default) | Editorial | Console | Arena |
|---|---|---|---|---|
| `--om-radius-xs / sm / md / lg / xl` | `6 / 10 / 14 / 20 / 24px` | `0 / 2 / 2 / 2 / 2px` | `2 / 2 / 3 / 4 / 4px` | `0px` (polygon chamfer) |
| `--om-panel-bg` | `var(--om-surface)` | `transparent` (hairline rules) | `var(--om-surface)` | Subtle `140deg` surface gradient |
| `--om-hero-bg` | `color-mix(accent 8%, surface)` + radial glow | `color-mix(surface 55%, canvas)` + 2px top rule | `var(--om-surface)` + 2px left accent bar | `color-mix(accent 12%, surface)` + 4px left bar + chamfer |
| `--om-shadow-1 / 2 / 3` | Layered theme-aware elevation | `none` on panels; soft on overlays | `none` on panels | Crisp broadcast shadows + stage board underglow |
| `--om-font-display` | Inter / SF Pro / Segoe UI sans | Iowan Old Style / Palatino / Georgia serif | Inter / system sans | Bahnschrift / DIN Condensed / Barlow Condensed |
| `--om-display-weight / transform` | `600` / `none` | `500` / `none` | `600` / `none` | `700` / `uppercase` |
| `--om-control-h-sm / md` | `34px / 40px` | `34px / 40px` | `28px / 32px` | `34px / 40px` |
| `--om-shell-top-h` | `3.75rem` | `5.75rem` (`3.5rem` mobile) | `2.5rem` (`3rem` mobile) | `3.5rem` |
| `--om-shell-side-w / bottom-h` | `0 / 0` | `0 / 0` | `3.5rem / 1.75rem` (`0` mobile) | `0 / 0` |
| `--om-max-w` | `1440px` | `1200px` | `1680px` | `1520px` |
| Signature effect | Faint radial accent glow on hero panel | Oversized low-opacity serif section numbers + dotted TOC leaders | 1px tiled panes + `kbd` shortcut chips + 2px active edge | Diagonal 3% stripe page header + chamfered corners |

---

## 4. Primitive Catalog (`src/client/components/ui/`)

| Primitive | `data-slot` | Usage Notes |
|---|---|---|
| `PageHeader` | `page-header` | Page title zone (`title`, `eyebrow?`, `description?`, `actions?`, `meta?`). Renders broadcast diagonal lower-third in Arena, serif masthead in Editorial, compact strip in Console. |
| `Section` | `section`, `section-index` | Vertical rhythm + optional decorative numbered index (`01`, `02`, `aria-hidden`), eyebrow, heading, description, actions. |
| `Panel` / `PanelHeader` | `panel`, `panel-header`, `panel-footer` | Core surface with `emphasis: 'hero' \| 'default' \| 'flat' \| 'inset'`. Max 1 level of containment. |
| `BentoGrid` / `BentoItem` | `bento-grid` | 12-col responsive grid (`span: {base, sm, md, lg}`, `rows?`). Supports `tiled` for Console's shared 1px border grid. |
| `StatBand` / `Stat` | `stat-band`, `stat`, `stat-value` | Single-surface KPI band with hairline dividers; supports optional `to` prop to render as a `<Link>`. |
| `DataList` / `DataRow` | `data-list`, `data-row`, `data-row-leader` | Hairline list/table rows with `leading`, `title`, `subtitle`, `meta`, `trailing`, `selected`, and optional Editorial `tocLeader`. |
| `Toolbar` | `toolbar` | Consistent horizontal group for filters and actions. |
| `SegmentedControl` | `segmented-control` | Visual-only wrapper + `segmentedItemClasses()` helper preserving existing buttons, roles, and handlers. |
| `Divider` | `divider` | Horizontal or vertical hairline rule. |
| `Badge` / `Tag` | `badge` | Token-derived status pills (`neutral`, `accent`, `warn`, `danger`, `info`). |
| `KeyValue` | `key-value` | Compact 1- or 2-column label/value metadata rows. |
| `EmptyState` | `empty-state` | Framed icon + title + description + actions composition. |
| `BoardFrame` | `board-frame` | Per-style framing around `ChessBoard` + optional flush `EvalBar`, header, and caption. |
| `Kbd` | `kbd` | Decorative (`aria-hidden`) shortcut key chip displayed in Console style only where shortcuts already exist. |
| `Card` | *(alias)* | Exported thin alias over `Panel emphasis="default"` for backwards compatibility; 0 direct usages remain. |

---

## 5. Interactive-Element Parity Table

See full per-file audit and grep command in `docs/redesign/inventory.md`.

| Element Type | Baseline | Post-Redesign | Status |
|---|---:|---:|---|
| `onClick` | 167 | 172 | Pass (+5 for new Appearance Style options & Console rail pin) |
| `<button` | 52 | 55 | Pass (+3 for Design Style radios & mobile shell variant) |
| `<Link` | 43 | 51 | Pass (+8 across 4 desktop shells; Dashboard `Due Today` moved into `StatBand`) |
| `<input` | 20 | 20 | Exact parity |
| `<select` | 9 | 9 | Exact parity |
| `<textarea` | 1 | 1 | Exact parity |
| `role="button"` | 2 | 2 | Exact parity |
| `onKeyDown` | 15 | 15 | Exact parity |

`git diff --stat 5b1e7a0..HEAD` confirms **zero unauthorized changes** in `src/worker/**`, `src/client/api/**`, `src/client/workers/**`, `src/client/hooks/**` (only `useSettings.tsx` for `designStyle`), or `src/shared/**` (only `designStyle` type/metadata/schema/normalization).

---

## 6. Contrast Verification Matrix (4 Styles × 5 Themes = 20 Combos)

All foreground, secondary, muted, accent, warn, danger, and info tokens were verified mathematically against canvas, surface, and every style-specific tinted hero background (`color-mix` 8% Studio, 12% Arena, 55% Editorial):

| Color Theme | Minimum Contrast Ratio Across All 4 Styles | Status (≥ 4.5:1) |
|---|---:|---|
| Midnight | **5.85:1** | PASS |
| Obsidian | **5.73:1** | PASS |
| Walnut | **5.45:1** | PASS |
| Royal | **5.99:1** | PASS |
| Light | **5.02:1** | PASS |

Total failures across all 20 Style × Theme combinations: **0**.

---

## 7. Intentional Exceptions

1. **`EvalBar.tsx` (`bg-slate-900` / `bg-slate-100` / `text-slate-900` / `text-slate-100`):** Preserved verbatim per §0 to maintain unambiguous White vs. Black chess evaluation semantics across all themes.
2. **`EnginePanel.tsx` & `ExplorerPanel.tsx` (`bg-white` / `bg-black`):** Semantic chess-side polarity indicators for White/Black engine advantage badges and WDL result bars.
3. **Modal / Dialog / Board Containment in Editorial Style:** While Editorial strips container chrome from standard panels in favor of hairlines and whitespace, modals (`BottomSheet`, `ImportModal`, `PromotionModal`, Delete dialog, `AuthGate`) and `BoardFrame` retain a crisp `1px` hairline border and solid surface fill for contrast and focus legibility.

---

## 8. Known Limitations & Follow-Ups

- **Typography:** Uses curated cross-platform system font stacks (Inter/SF Pro/Segoe UI, Iowan Old Style/Palatino/Georgia, JetBrains Mono/Cascadia Mono/SF Mono, Bahnschrift/DIN Condensed/Barlow Condensed) for zero network dependency and instant zero-FOUT rendering. Optionally, self-hosted variable `.woff2` files (e.g., Fraunces, Barlow Condensed) can be dropped into `public/fonts/` later without changing any component markup or CSS tokens.
- **Visual Snapshot Suite:** Adding Playwright visual regression snapshots across all 20 Style × Theme combinations and 7 viewport widths (`360`–`1920px`) is a recommended follow-up once Playwright is part of CI.
