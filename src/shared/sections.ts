import type { EnumeratedLine } from './training';
import type { ChapterMeta } from './types';

export interface ChapterSectionGroup {
  id: string;
  title: string;
  isCollapsible: boolean;
  chapters: ChapterMeta[];
  totalLines: number;
  avgDepth: number | null;
}

export interface VariationDisplayInfo {
  lineId: string;
  index: number;
  branchLabel: string;
  fullPreview: string;
  commentHint: string | null;
  plyCount: number;
}

function isIgnorableHeader(val: string | undefined): boolean {
  if (!val) return true;
  const t = val.trim();
  return t === '' || t === '?' || t === '-' || t.toLowerCase() === 'unknown';
}

/**
 * Extracts a structured section prefix from a chapter title such as:
 * - "6) Classical Variation: 4. Qc2 O-O 5.a3" -> "Classical Variation"
 * - "10) The Rubinstein System: 4.e3 O-O 5.Nf3" -> "The Rubinstein System"
 * - "Part 1 - Basics: Opening Principles" -> "Part 1" or "Basics"
 * Returns null if no clear 3..64-char non-move, non-numeric section prefix is found.
 */
export function extractSectionPrefix(title: string): string | null {
  let cleaned = title.trim();
  if (!cleaned) return null;

  // Reject titles that start with a move sequence like "1.e4 e5: Mainline"
  if (/^\s*\d+\.{1,3}\s*(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-O)/.test(cleaned)) {
    return null;
  }

  // Strip optional leading index prefix like "6) ", "10. ", "Chapter 2: ", "Part 1 - "
  cleaned = cleaned
    .replace(/^\s*(?:chapter|ch\.?|part|section)\s*\d+\s*[:.\-–—]\s*/i, '')
    .replace(/^\s*\d+\s*[).:\-–—]\s*/, '')
    .trim();

  const delimiters = [': ', ' — ', ' – ', ' - '];
  let bestIdx = -1;
  let bestLen = 0;
  for (const delim of delimiters) {
    const idx = cleaned.indexOf(delim);
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
      bestLen = delim.length;
    }
  }

  if (bestIdx === -1) return null;

  const candidate = cleaned.slice(0, bestIdx).trim();
  const rest = cleaned.slice(bestIdx + bestLen).trim();
  if (!rest) return null;
  if (candidate.length < 3 || candidate.length > 64) return null;

  // Reject purely numeric or move-only prefixes like "1.e4", "4. Qc2", or "e4 e5"
  if (/^\d+$/.test(candidate)) return null;
  if (/^\d+\.{1,3}\s*(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-O)/.test(candidate)) return null;
  if (
    /^(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?|O-O(?:-O)?)(?:\s+(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?|O-O(?:-O)?))*$/.test(
      candidate,
    )
  ) {
    return null;
  }

  return candidate;
}

function normalizeSectionKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeWeightedAvgDepth(
  chapters: readonly ChapterMeta[],
  depthByChapterIdx?: ReadonlyMap<number, number>,
): number | null {
  let weightedSum = 0;
  let weightTotal = 0;
  let fallbackSum = 0;
  let fallbackCount = 0;

  for (const ch of chapters) {
    const depth = depthByChapterIdx?.get(ch.idx) ?? ch.avgDepth;
    if (typeof depth === 'number' && Number.isFinite(depth) && depth > 0) {
      if (ch.lineCount > 0) {
        weightedSum += depth * ch.lineCount;
        weightTotal += ch.lineCount;
      } else {
        fallbackSum += depth;
        fallbackCount += 1;
      }
    }
  }

  if (weightTotal > 0) {
    return Math.round((weightedSum / weightTotal) * 10) / 10;
  }
  if (fallbackCount > 0) {
    return Math.round((fallbackSum / fallbackCount) * 10) / 10;
  }
  return null;
}

function extractVsPrefix(chapter: Pick<ChapterMeta, 'title' | 'headers'>): string | null {
  const w = chapter.headers?.White;
  const b = chapter.headers?.Black;
  if (!isIgnorableHeader(w) && !isIgnorableHeader(b)) {
    const trimmed = w!.trim();
    if (trimmed.length >= 2 && trimmed.length <= 80) {
      return trimmed;
    }
  }

  const vsMatch = /\s+vs\s+/i.exec(chapter.title);
  if (vsMatch && vsMatch.index > 0) {
    const left = chapter.title.slice(0, vsMatch.index).trim();
    if (left.length >= 2 && left.length <= 80) {
      return left;
    }
  }
  return null;
}

/**
 * Normalizes redundant "X vs X" titles (e.g. `"2. Crime and Punishment vs 2: Crime and Punishment"`
 * -> `"2. Crime and Punishment"`), while preserving distinct player pairings (`Carlsen vs. Dolmatov`).
 */
export function cleanRedundantVsTitle(raw: string): string {
  const title = raw.trim();
  const vsMatch = /\s+vs\s+/i.exec(title);
  if (!vsMatch) return title;
  const left = title.slice(0, vsMatch.index).trim();
  const right = title.slice(vsMatch.index + vsMatch[0].length).trim();
  if (!left || !right) return title;
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/^\s*(?:chapter|ch\.?|part|section)\s*\d+\s*[:.\-–—)\s]*/i, '')
      .replace(/^\s*\d+\s*[:.\-–—)\s]*/, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  if (norm(left) && norm(left) === norm(right)) {
    return left;
  }
  return title;
}

/**
 * Returns a clean variation/chapter display title when rendered inside a collapsible
 * section, stripping redundant leading section prefixes such as "Quickstarter vs "
 * or "Classical Variation: ".
 */
export function getChapterDisplayTitle(
  chapter: Pick<ChapterMeta, 'title' | 'headers'>,
  sectionTitle: string | null,
): string {
  const cleaned = cleanRedundantVsTitle(chapter.title);
  if (!sectionTitle) return cleaned;
  const title = cleaned.trim();
  const sec = sectionTitle.trim();
  if (!sec) return title;

  const lowerTitle = title.toLowerCase();
  const lowerSec = sec.toLowerCase();

  const vsPrefix = `${lowerSec} vs `;
  if (lowerTitle.startsWith(vsPrefix)) {
    const rest = title.slice(vsPrefix.length).trim();
    if (rest.length > 0) return rest;
  }

  for (const sep of [': ', ' — ', ' – ', ' - ']) {
    const fullPrefix = `${lowerSec}${sep}`;
    if (lowerTitle.startsWith(fullPrefix)) {
      const rest = title.slice(fullPrefix.length).trim();
      if (rest.length >= 3) return rest;
    }
  }

  return title;
}

/**
 * Groups course chapters into Chessable-style collapsible sections while preserving
 * original chapter order.
 *
 * Priority per chapter:
 * 1. Explicit `headers.Section` (or `headers.Chapter` when distinct from `ch.title`).
 * 2. Shared `headers.Event` when >= 2 distinct non-ignorable Events exist and the Event
 *    either groups >= 2 chapters or differs from `ch.title`.
 * 3. Chessable `White vs Black` / `" vs "` prefix when shared by >= 2 chapters.
 * 4. Structured title prefix via `extractSectionPrefix(ch.title)` when shared by >= 2 chapters.
 */
export function groupChaptersIntoSections(
  chapters: readonly ChapterMeta[],
  depthByChapterIdx?: ReadonlyMap<number, number>,
): ChapterSectionGroup[] {
  if (chapters.length === 0) return [];

  const distinctEvents = new Set<string>();
  const eventCounts = new Map<string, number>();
  for (const ch of chapters) {
    const ev = ch.headers?.Event;
    if (!isIgnorableHeader(ev)) {
      const key = normalizeSectionKey(ev!);
      distinctEvents.add(key);
      eventCounts.set(key, (eventCounts.get(key) ?? 0) + 1);
    }
  }

  const vsCounts = new Map<string, number>();
  const vsByIdx = new Map<number, string>();
  for (const ch of chapters) {
    const vs = extractVsPrefix(ch);
    if (vs) {
      const key = normalizeSectionKey(vs);
      vsCounts.set(key, (vsCounts.get(key) ?? 0) + 1);
      vsByIdx.set(ch.idx, vs);
    }
  }

  const prefixCounts = new Map<string, number>();
  const prefixByIdx = new Map<number, string>();
  for (const ch of chapters) {
    const prefix = extractSectionPrefix(ch.title);
    if (prefix) {
      const key = normalizeSectionKey(prefix);
      prefixCounts.set(key, (prefixCounts.get(key) ?? 0) + 1);
      prefixByIdx.set(ch.idx, prefix);
    }
  }

  interface Candidate {
    key: string;
    title: string;
    explicit: boolean;
  }

  const candidateByIdx = new Map<number, Candidate | null>();
  for (const ch of chapters) {
    const explicitSection = ch.headers?.Section;
    if (!isIgnorableHeader(explicitSection)) {
      const title = explicitSection!.trim();
      candidateByIdx.set(ch.idx, {
        key: `sec:${normalizeSectionKey(title)}`,
        title,
        explicit: true,
      });
      continue;
    }

    const explicitChapter = ch.headers?.Chapter;
    if (
      !isIgnorableHeader(explicitChapter) &&
      normalizeSectionKey(explicitChapter!) !== normalizeSectionKey(ch.title)
    ) {
      const title = explicitChapter!.trim();
      candidateByIdx.set(ch.idx, {
        key: `chap:${normalizeSectionKey(title)}`,
        title,
        explicit: true,
      });
      continue;
    }

    const ev = ch.headers?.Event;
    if (!isIgnorableHeader(ev) && distinctEvents.size >= 2) {
      const evKey = normalizeSectionKey(ev!);
      const count = eventCounts.get(evKey) ?? 0;
      if (count >= 2 || evKey !== normalizeSectionKey(ch.title)) {
        const title = ev!.trim();
        candidateByIdx.set(ch.idx, {
          key: `ev:${evKey}`,
          title,
          explicit: false,
        });
        continue;
      }
    }

    const vs = vsByIdx.get(ch.idx);
    if (vs) {
      const vsKey = normalizeSectionKey(vs);
      if ((vsCounts.get(vsKey) ?? 0) >= 2) {
        candidateByIdx.set(ch.idx, {
          key: `vs:${vsKey}`,
          title: vs,
          explicit: false,
        });
        continue;
      }
    }

    const prefix = prefixByIdx.get(ch.idx);
    if (prefix) {
      const pKey = normalizeSectionKey(prefix);
      if ((prefixCounts.get(pKey) ?? 0) >= 2) {
        candidateByIdx.set(ch.idx, {
          key: `pre:${pKey}`,
          title: prefix,
          explicit: false,
        });
        continue;
      }
    }

    candidateByIdx.set(ch.idx, null);
  }

  const groups: ChapterSectionGroup[] = [];
  const groupByKey = new Map<string, ChapterSectionGroup>();

  for (const ch of chapters) {
    const cand = candidateByIdx.get(ch.idx) ?? null;
    if (!cand) {
      groups.push({
        id: `single:${ch.id}`,
        title: ch.title,
        isCollapsible: false,
        chapters: [ch],
        totalLines: ch.lineCount,
        avgDepth: computeWeightedAvgDepth([ch], depthByChapterIdx),
      });
      continue;
    }

    const existing = groupByKey.get(cand.key);
    if (existing) {
      existing.chapters.push(ch);
      existing.totalLines += ch.lineCount;
      existing.avgDepth = computeWeightedAvgDepth(existing.chapters, depthByChapterIdx);
      existing.isCollapsible = existing.chapters.length >= 2 || cand.explicit;
    } else {
      const group: ChapterSectionGroup = {
        id: `group:${cand.key}:${ch.idx}`,
        title: cand.title,
        isCollapsible: cand.explicit,
        chapters: [ch],
        totalLines: ch.lineCount,
        avgDepth: computeWeightedAvgDepth([ch], depthByChapterIdx),
      };
      groupByKey.set(cand.key, group);
      groups.push(group);
    }
  }

  return groups;
}

export function computeChapterAvgDepth(lines: readonly EnumeratedLine[]): number | null {
  if (lines.length === 0) return null;
  let total = 0;
  for (const line of lines) {
    total += line.nodes.length;
  }
  return Math.round((total / lines.length) * 10) / 10;
}

function getStartTurnOffset(startFen?: string): number {
  if (!startFen) return 0;
  const parts = startFen.split(' ');
  const turn = parts[1] === 'b' ? 1 : 0;
  const fullmove = Number(parts[5]);
  const moveBase = Number.isFinite(fullmove) && fullmove >= 1 ? Math.floor(fullmove) - 1 : 0;
  return moveBase * 2 + turn;
}

/**
 * Formats a single move SAN at a given 1-based ply with accurate move number,
 * e.g. "4. Qc2" or "4... d5".
 */
export function formatMoveAtPly(san: string, ply: number, startFen?: string): string {
  if (ply <= 0) return san;
  const startOffset = getStartTurnOffset(startFen);
  const absHalfMove = startOffset + ply - 1;
  const moveNum = Math.floor(absHalfMove / 2) + 1;
  const isWhite = absHalfMove % 2 === 0;
  return isWhite ? `${moveNum}. ${san}` : `${moveNum}... ${san}`;
}

function formatMoveSequence(
  nodes: readonly EnumeratedLine['nodes'][number][],
  startIndex: number,
  maxMoves: number,
  startFen?: string,
): string {
  const slice = nodes.slice(startIndex, startIndex + maxMoves);
  if (slice.length === 0) return '';
  const startOffset = getStartTurnOffset(startFen);
  const parts: string[] = [];

  for (let i = 0; i < slice.length; i++) {
    const n = slice[i]!;
    const absHalfMove = startOffset + n.ply - 1;
    const moveNum = Math.floor(absHalfMove / 2) + 1;
    const isWhite = absHalfMove % 2 === 0;
    if (isWhite) {
      parts.push(`${moveNum}.${n.san}`);
    } else if (i === 0) {
      parts.push(`${moveNum}...${n.san}`);
    } else {
      parts.push(n.san);
    }
  }

  const suffix = nodes.length > startIndex + maxMoves ? '…' : '';
  return parts.join(' ') + suffix;
}

function truncateComment(raw: string, maxLen = 70): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen - 1).trimEnd() + '…';
}

/**
 * Computes human-friendly variation labels for lines within a chapter,
 * starting each label at the diverging branch point so sibling variations
 * never display identical opening prefixes.
 */
export function computeVariationLabels(
  lines: readonly EnumeratedLine[],
): VariationDisplayInfo[] {
  if (lines.length === 0) return [];

  let commonPrefixLen = 0;
  if (lines.length > 1) {
    const minLen = Math.min(...lines.map((l) => l.nodes.length));
    while (commonPrefixLen < minLen) {
      const refUci = lines[0]!.nodes[commonPrefixLen]!.uci;
      if (lines.every((l) => l.nodes[commonPrefixLen]!.uci === refUci)) {
        commonPrefixLen++;
      } else {
        break;
      }
    }
  }

  return lines.map((line, idx) => {
    const branchStart = Math.min(commonPrefixLen, Math.max(0, line.nodes.length - 1));
    const branchLabel =
      formatMoveSequence(line.nodes, branchStart, 5, line.startFen) || 'Starting position';
    const fullPreview =
      formatMoveSequence(line.nodes, 0, 5, line.startFen) || 'Starting position';

    let commentHint: string | null = null;
    for (let i = branchStart; i < Math.min(line.nodes.length, branchStart + 2); i++) {
      const text = line.nodes[i]?.comments.join(' ').trim();
      if (text) {
        commentHint = truncateComment(text, 70);
        break;
      }
    }

    return {
      lineId: line.lineId,
      index: idx + 1,
      branchLabel,
      fullPreview,
      commentHint,
      plyCount: line.nodes.length,
    };
  });
}
