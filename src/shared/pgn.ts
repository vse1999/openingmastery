import { Chess, type Position } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { parsePgn, parseVariant, startingPosition, type ChildNode, type PgnNodeData } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { setupPosition } from 'chessops/variant';
import { detectChapterColor, detectCourseColor } from './colorDetect';
import {
  finalizeStableHash,
  initStableHash,
  stableHash,
  type StableHashState,
  stepNodeIdHash,
} from './hash';
import {
  MAX_PGN_BYTES,
  type ArrowColor,
  type BoardArrow,
  type BoardHighlight,
  type ChapterData,
  type ChapterMeta,
  type CourseIndex,
  type CourseNode,
} from './types';

export { MAX_PGN_BYTES };

export type PgnEncoding = 'utf-8' | 'utf-8-bom' | 'windows-1252';

const CP1252_REVERSE: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

/**
 * Repairs common UTF-8-decoded-as-Windows-1252 mojibake (e.g. `GrÃ¼nfeld` -> `Grünfeld`, `âˆ’` -> `−`).
 */
export function fixMojibake(text: string): string {
  if (!text || !/[ÃâÂ]/.test(text)) return text;

  const preFixed = text.replace(/âˆ’/g, '−');
  if (!/[ÃâÂ]/.test(preFixed)) return preFixed;

  const bytes = new Uint8Array(preFixed.length);
  for (let i = 0; i < preFixed.length; i++) {
    const code = preFixed.charCodeAt(i);
    if (code <= 0xff) {
      bytes[i] = code;
    } else if (CP1252_REVERSE[code] !== undefined) {
      bytes[i] = CP1252_REVERSE[code]!;
    } else {
      return preFixed;
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return preFixed;
  }
}

export function decodePgnBytes(bytes: Uint8Array): { text: string; encoding: PgnEncoding } {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const text = new TextDecoder('utf-8').decode(bytes.subarray(3));
    return { text, encoding: 'utf-8-bom' };
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, encoding: 'utf-8' };
  } catch {
    // Decode line-by-line so a single legacy Windows-1252 byte doesn't corrupt valid UTF-8 lines
    const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
    const win1252 = new TextDecoder('windows-1252');
    const lines: string[] = [];
    let start = 0;
    for (let i = 0; i <= bytes.length; i++) {
      if (i === bytes.length || bytes[i] === 0x0a) {
        const slice = bytes.subarray(start, i);
        try {
          lines.push(utf8Fatal.decode(slice));
        } catch {
          lines.push(win1252.decode(slice));
        }
        start = i + 1;
      }
    }
    return { text: lines.join('\n'), encoding: 'windows-1252' };
  }
}

const COLOR_MAP: Record<string, ArrowColor> = {
  G: 'green',
  R: 'red',
  Y: 'yellow',
  B: 'blue',
};

const COLOR_PREFIX: Record<ArrowColor, string> = {
  green: 'G',
  red: 'R',
  yellow: 'Y',
  blue: 'B',
};

export interface ExtractedComment {
  cleanText: string;
  arrows: BoardArrow[];
  highlights: BoardHighlight[];
  tquTags: string[];
}

const INITIAL_FEN_KEY = INITIAL_FEN.split(' ').slice(0, 4).join(' ');
const EXERCISE_KEYWORD_RE =
  /\b(exercises?|puzzles?|tests?|quiz(?:zes)?|tactics?|drills?|problems?|challenges?)\b/i;
const ROOT_PROMPT_RE =
  /\b(white|black)\s+to\s+(move|play|win|draw)\b|\bwhat\s+(do|would|should)\s+you\s+(do|play)\b/i;
const MAX_TRANSITION_CACHE = 20_000;

const FORWARD_CHESS_FEN_BLOCK_RE = /@@StartFEN@@[\s\S]*?@@EndFEN@@/gi;
const FORWARD_CHESS_MARKER_RE =
  /@@(?:Start|End)?(?:BlockQuote|Header|Bracket|Bold|Italic|Diagram|FEN|NewLine|Move|Variation)[a-zA-Z]*@@/gi;

/**
 * Strips PGN command tags (`[%mdl 32768]`, `[%eval ...]`, etc.), Forward Chess / Chessable
 * `@@...@@` markup, and repairs mojibake in comments.
 */
export function cleanCommentText(raw: string): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(FORWARD_CHESS_FEN_BLOCK_RE, ' ')
    .replace(FORWARD_CHESS_MARKER_RE, ' ')
    .replace(/\[%[a-zA-Z0-9_]+(?:\s+[^\]]*)?\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return fixMojibake(cleaned);
}

/**
 * Strips PGN command tags like `[%mdl 32768]`, `[%eval ...]`, `[%clk ...]`, etc.
 */
export function stripPgnCommandTags(raw: string): string {
  return cleanCommentText(raw);
}

export function extractCommentAnnotations(rawComment: string): ExtractedComment {
  if (!rawComment.includes('[%') && !rawComment.includes('@@')) {
    return {
      cleanText: fixMojibake(rawComment.replace(/\s+/g, ' ').trim()),
      arrows: [],
      highlights: [],
      tquTags: [],
    };
  }

  const arrows: BoardArrow[] = [];
  const highlights: BoardHighlight[] = [];
  const tquTags: string[] = [];

  let clean = rawComment.replace(/\[%cal\s+([^\]]+)\]/gi, (_match, body: string) => {
    for (const token of body.split(',')) {
      const t = token.trim();
      if (t.length === 5) {
        const brush = COLOR_MAP[t[0]!.toUpperCase()] ?? 'green';
        const orig = t.slice(1, 3).toLowerCase();
        const dest = t.slice(3, 5).toLowerCase();
        if (/^[a-h][1-8]$/.test(orig) && /^[a-h][1-8]$/.test(dest)) {
          arrows.push({ orig, dest, brush });
        }
      }
    }
    return '';
  });

  clean = clean.replace(/\[%csl\s+([^\]]+)\]/gi, (_match, body: string) => {
    for (const token of body.split(',')) {
      const t = token.trim();
      if (t.length === 3) {
        const brush = COLOR_MAP[t[0]!.toUpperCase()] ?? 'green';
        const square = t.slice(1, 3).toLowerCase();
        if (/^[a-h][1-8]$/.test(square)) {
          highlights.push({ square, brush });
        }
      }
    }
    return '';
  });

  clean = clean.replace(/\[%tqu\s*([^\]]*)\]/gi, (_match, body: string) => {
    tquTags.push(body.trim());
    return '';
  });

  return {
    cleanText: stripPgnCommandTags(clean),
    arrows,
    highlights,
    tquTags,
  };
}

function isIgnorableHeader(val: string | undefined): boolean {
  if (!val) return true;
  const t = val.trim();
  return t === '' || t === '?' || t === '-' || t.toLowerCase() === 'unknown';
}

export function pickChapterTitle(headers: Record<string, string>, idx: number): string {
  const chapterName = headers.ChapterName;
  if (!isIgnorableHeader(chapterName)) return chapterName!.trim().slice(0, 280);

  const event = headers.Event;
  if (!isIgnorableHeader(event)) {
    const round = headers.Round;
    if (!isIgnorableHeader(round)) {
      return `${event!.trim()} (${round!.trim()})`.slice(0, 280);
    }
    return event!.trim().slice(0, 280);
  }

  const white = headers.White;
  const black = headers.Black;
  if (!isIgnorableHeader(white) || !isIgnorableHeader(black)) {
    const w = isIgnorableHeader(white) ? '?' : white!.trim();
    const b = isIgnorableHeader(black) ? '?' : black!.trim();
    return `${w} vs ${b}`.slice(0, 280);
  }

  const annotator = headers.Annotator;
  if (!isIgnorableHeader(annotator)) return annotator!.trim().slice(0, 280);

  return `Chapter ${idx + 1}`.slice(0, 280);
}

function getHeaderCI(headers: Record<string, string>, key: string): string | undefined {
  if (headers[key] !== undefined) return headers[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/**
 * Sanitizes common real-world FEN quirks (extra whitespace, uppercase W/B turn,
 * missing/dash halfmove & fullmove clocks, invalid castling/ep tokens, trailing EPD opcodes).
 */
export function sanitizeFen(rawFen: string): string {
  const trimmed = rawFen.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const parts = trimmed.split(' ');
  const board = (parts[0] ?? '').replace(/^\/+|\/+$/g, '');
  const rawTurn = (parts[1] ?? 'w').toLowerCase();
  const turn = rawTurn === 'w' || rawTurn === 'b' ? rawTurn : parts[1]!;

  const rawCastling = parts[2] ?? '-';
  let castling = '-';
  if (!/^(0|none|-)$/i.test(rawCastling)) {
    const seen = new Set<string>();
    let filtered = '';
    for (const ch of rawCastling) {
      if (/[KQkqA-Ha-h]/.test(ch) && !seen.has(ch)) {
        seen.add(ch);
        filtered += ch;
      }
    }
    castling = filtered || '-';
  }

  const rawEp = parts[3] ?? '-';
  const ep = /^[a-h][36]$/i.test(rawEp) ? rawEp.toLowerCase() : '-';

  const rawHalf = parts[4] ?? '0';
  const halfmove = /^\d{1,4}$/.test(rawHalf) ? rawHalf : '0';

  const rawFull = parts[5] ?? '1';
  const fullmove = /^\d{1,4}$/.test(rawFull)
    ? String(Math.max(1, parseInt(rawFull, 10)))
    : '1';

  return [board, turn, castling, ep, halfmove, fullmove].join(' ');
}

function hasNonNullMoves(node: { children: ChildNode<PgnNodeData>[] }): boolean {
  for (const child of node.children) {
    if (child.data.san !== '--' && child.data.san !== 'Z0') return true;
    if (hasNonNullMoves(child)) return true;
  }
  return false;
}

function checkIsExercise(
  headers: Record<string, string>,
  title: string,
  startFen: string,
  root: CourseNode,
  hasTqu?: boolean,
): boolean {
  if (
    getHeaderCI(headers, 'SetUp') === '1' ||
    startFen.split(' ').slice(0, 4).join(' ') !== INITIAL_FEN_KEY
  ) {
    return true;
  }

  const headerTextToCheck = [
    title,
    headers.ChapterName,
    headers.Event,
    headers.White,
    headers.Black,
    headers.Annotator,
  ]
    .filter(Boolean)
    .join(' ');
  if (EXERCISE_KEYWORD_RE.test(headerTextToCheck)) {
    return true;
  }

  const rootPromptText = [...root.comments, ...root.preComments].filter(Boolean).join(' ');
  if (ROOT_PROMPT_RE.test(rootPromptText)) {
    return true;
  }

  if (hasTqu !== undefined) {
    return hasTqu;
  }

  const stack: CourseNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.tquTags.length > 0) return true;
    for (const c of cur.children) {
      stack.push(c);
    }
  }
  return false;
}

/**
 * Re-evaluates whether a chapter is genuinely an exercise at runtime (fixing legacy
 * false positives on already-imported standard-FEN opening chapters).
 */
export function isChapterEffectivelyExercise(chapter: ChapterData): boolean {
  return checkIsExercise(chapter.headers, chapter.title, chapter.startFen, chapter.root);
}

function countLinesAndMoves(node: CourseNode): {
  lines: number;
  moves: number;
  totalLeafDepth: number;
} {
  if (node.children.length === 0) {
    return {
      lines: node.ply > 0 ? 1 : 0,
      moves: node.ply > 0 ? 1 : 0,
      totalLeafDepth: node.ply > 0 ? node.ply : 0,
    };
  }
  let lines = 0;
  let moves = node.ply > 0 ? 1 : 0;
  let totalLeafDepth = 0;
  for (const child of node.children) {
    const sub = countLinesAndMoves(child);
    lines += sub.lines;
    moves += sub.moves;
    totalLeafDepth += sub.totalLeafDepth;
  }
  return { lines, moves, totalLeafDepth };
}

function applyNullMove(pos: Chess): Chess | null {
  const setup = pos.toSetup();
  const nextTurn = setup.turn === 'white' ? 'black' : 'white';
  const nextSetup = {
    ...setup,
    turn: nextTurn as 'white' | 'black',
    epSquare: undefined,
    halfmoves: setup.halfmoves + 1,
    fullmoves: nextTurn === 'white' ? setup.fullmoves + 1 : setup.fullmoves,
  };
  const res = Chess.fromSetup(nextSetup);
  return res.isOk ? res.value : null;
}

function splitRawGames(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const games: string[] = [];
  let current: string[] = [];
  let seenMoves = false;
  let braceDepth = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (braceDepth === 0 && trimmed.startsWith('[') && seenMoves) {
      if (current.join('\n').trim().length > 0) {
        games.push(current.join('\n'));
      }
      current = [line];
      seenMoves = false;
    } else {
      if (
        braceDepth === 0 &&
        trimmed.length > 0 &&
        !trimmed.startsWith('[') &&
        !trimmed.startsWith(';')
      ) {
        seenMoves = true;
      }
      current.push(line);
    }

    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (braceDepth === 0) {
        if (ch === '"' && trimmed.startsWith('[')) {
          if (i === 0 || line[i - 1] !== '\\') {
            inQuotes = !inQuotes;
          }
        } else if (!inQuotes) {
          if (ch === ';') break;
          if (ch === '{') braceDepth++;
        }
      } else {
        if (ch === '}') braceDepth--;
        else if (ch === '{') braceDepth++;
      }
    }
  }
  if (current.join('\n').trim().length > 0) {
    games.push(current.join('\n'));
  }
  return games;
}

export interface ParsePgnOptions {
  courseId?: string;
  courseName?: string;
  onProgress?: (current: number, total: number) => void;
}

export interface ParsePgnResult {
  courseIndex: CourseIndex;
  chapters: ChapterData[];
  warnings: string[];
  skippedGames: number;
}

export function parsePgnCourse(rawText: string, options: ParsePgnOptions = {}): ParsePgnResult {
  const courseId = options.courseId ?? stableHash(`course:${Date.now()}:${Math.random()}`);
  const warnings: string[] = [];
  let skippedGames = 0;

  let parsedGames = [] as ReturnType<typeof parsePgn>;
  try {
    parsedGames = parsePgn(rawText);
  } catch {
    // Fallback: split game-by-game so a single broken game doesn't abort the entire file
    const chunks = splitRawGames(rawText);
    for (let i = 0; i < chunks.length; i++) {
      try {
        const sub = parsePgn(chunks[i]!);
        parsedGames.push(...sub);
      } catch (err) {
        skippedGames++;
        const msg = err instanceof Error ? err.message : 'Syntax error';
        warnings.push(`Game ${i + 1} skipped (parse error): ${msg}`);
      }
    }
  }

  const chapters: ChapterData[] = [];
  const chapterMetas: ChapterMeta[] = [];
  const total = parsedGames.length;
  const transitionCache = new Map<
    string,
    { uci: string; san: string; fen: string; turn: 'w' | 'b' }
  >();

  for (let gameIdx = 0; gameIdx < total; gameIdx++) {
    if (options.onProgress && (gameIdx % 5 === 0 || gameIdx === total - 1)) {
      options.onProgress(gameIdx + 1, total);
    }

    const game = parsedGames[gameIdx]!;
    const headers: Record<string, string> = {};
    for (const [k, v] of game.headers.entries()) {
      headers[k] = v;
    }

    let startPos: Position | null = null;
    let startFen: string = INITIAL_FEN;
    let startTurn: 'w' | 'b' = 'w';
    const fenHeader = getHeaderCI(headers, 'FEN');
    const variantHeader = getHeaderCI(headers, 'Variant');
    const setupHeader = getHeaderCI(headers, 'SetUp');

    if (!fenHeader && !variantHeader && setupHeader !== '1') {
      startFen = INITIAL_FEN;
      startTurn = 'w';
    } else if (fenHeader) {
      let rules = parseVariant(variantHeader);
      if (variantHeader && !rules) {
        warnings.push(
          `Game ${gameIdx + 1} ("${pickChapterTitle(headers, gameIdx)}"): unknown variant "${variantHeader}", falling back to standard chess.`,
        );
        rules = 'chess';
      }
      const effectiveRules = rules ?? 'chess';
      const sanitized = sanitizeFen(fenHeader);
      const fenRes = parseFen(sanitized);
      if (fenRes.isErr) {
        skippedGames++;
        warnings.push(
          `Game ${gameIdx + 1} ("${pickChapterTitle(headers, gameIdx)}") skipped: invalid FEN (${fenRes.error.message}).`,
        );
        continue;
      }
      const setup = fenRes.value;
      const posRes =
        effectiveRules === 'chess' ? Chess.fromSetup(setup) : setupPosition(effectiveRules, setup);
      if (posRes.isOk) {
        startPos = posRes.value;
        startFen = makeFen(startPos.toSetup());
        startTurn = startPos.turn === 'white' ? 'w' : 'b';
      } else {
        const errMsg = posRes.error.message;
        let recovered = false;
        if (errMsg === 'ERR_OPPOSITE_CHECK' && game.moves.children.length > 0) {
          const flippedSetup = {
            ...setup,
            turn: (setup.turn === 'white' ? 'black' : 'white') as 'white' | 'black',
          };
          const flippedRes =
            effectiveRules === 'chess'
              ? Chess.fromSetup(flippedSetup)
              : setupPosition(effectiveRules, flippedSetup);
          const firstSan = game.moves.children[0]?.data.san;
          if (flippedRes.isOk && firstSan && firstSan !== '--' && firstSan !== 'Z0') {
            const firstMove =
              parseSan(flippedRes.value, firstSan) ??
              (/^0-0(-0)?([+#!?]*)$/.test(firstSan)
                ? parseSan(flippedRes.value, firstSan.replace(/0/g, 'O'))
                : undefined);
            if (firstMove) {
              startPos = flippedRes.value;
              startFen = makeFen(startPos.toSetup());
              startTurn = startPos.turn === 'white' ? 'w' : 'b';
              recovered = true;
              warnings.push(
                `Game ${gameIdx + 1} ("${pickChapterTitle(headers, gameIdx)}"): flipped side-to-move to resolve ERR_OPPOSITE_CHECK.`,
              );
            }
          }
        }
        if (!recovered) {
          if (!hasNonNullMoves(game.moves)) {
            startPos = null;
            startFen = makeFen(setup);
            startTurn = setup.turn === 'white' ? 'w' : 'b';
            warnings.push(
              `Game ${gameIdx + 1} ("${pickChapterTitle(headers, gameIdx)}"): illegal setup (${errMsg}) kept as static diagram.`,
            );
          } else {
            skippedGames++;
            warnings.push(
              `Game ${gameIdx + 1} ("${pickChapterTitle(headers, gameIdx)}") skipped: invalid starting FEN/SetUp (${errMsg}).`,
            );
            continue;
          }
        }
      }
    } else {
      // Validate starting position from Variant / SetUp headers without FEN
      const setupRes = startingPosition(game.headers);
      if (setupRes.isErr) {
        skippedGames++;
        warnings.push(
          `Game ${gameIdx + 1} ("${pickChapterTitle(headers, gameIdx)}") skipped: invalid starting FEN/SetUp (${setupRes.error.message}).`,
        );
        continue;
      }
      startPos = setupRes.value;
      startFen = makeFen(startPos.toSetup());
      startTurn = startPos.turn === 'white' ? 'w' : 'b';
    }

    const chapterIdx = chapters.length;
    const chapterId = stableHash(`${courseId}:ch:${chapterIdx}`);
    const title = pickChapterTitle(headers, chapterIdx);

    const rootComments: string[] = [];
    const rootPreComments: string[] = [];
    const rootArrows: BoardArrow[] = [];
    const rootHighlights: BoardHighlight[] = [];
    const rootTquTags: string[] = [];

    for (const c of game.comments ?? []) {
      const ext = extractCommentAnnotations(c);
      if (ext.cleanText) rootComments.push(ext.cleanText);
      rootArrows.push(...ext.arrows);
      rootHighlights.push(...ext.highlights);
      rootTquTags.push(...ext.tquTags);
    }

    const rootHashState = initStableHash(`${chapterId}::`);
    const root: CourseNode = {
      id: finalizeStableHash(rootHashState),
      san: '',
      uci: '',
      fen: startFen,
      ply: 0,
      turn: startTurn,
      nags: [],
      preComments: rootPreComments,
      comments: rootComments,
      arrows: rootArrows,
      highlights: rootHighlights,
      tquTags: rootTquTags,
      isNullMove: false,
      children: [],
    };

    let brokenGameError: string | null = null;
    let hasTqu = rootTquTags.length > 0;

    const walkChildren = (
      pgnNode: { children: ChildNode<PgnNodeData>[] },
      parentCourseNode: CourseNode,
      posOrNull: Position | null,
      parentHashState: StableHashState,
      ply: number,
    ) => {
      let reusablePos = posOrNull;
      const childCount = pgnNode.children.length;

      for (let ci = 0; ci < childCount; ci++) {
        const child = pgnNode.children[ci]!;
        const isLastChild = ci === childCount - 1;
        const data = child.data;
        const isNull = data.san === '--' || data.san === 'Z0';

        const cacheKey = `${parentCourseNode.fen}|${isNull ? '--' : data.san}`;
        const cached = transitionCache.get(cacheKey);

        let nextPos: Position | null = null;
        let uci: string;
        let san: string;
        let nextFen: string;
        let nextTurn: 'w' | 'b';

        if (cached) {
          uci = cached.uci;
          san = cached.san;
          nextFen = cached.fen;
          nextTurn = cached.turn;
        } else {
          if (!reusablePos) {
            if (parentCourseNode.fen === INITIAL_FEN) {
              reusablePos = Chess.default();
            } else {
              const setupRes = parseFen(parentCourseNode.fen);
              if (setupRes.isErr) {
                warnings.push(`Game ${gameIdx + 1} ("${title}"): invalid position after "${data.san}"`);
                continue;
              }
              const posRes = Chess.fromSetup(setupRes.value);
              if (posRes.isErr) {
                warnings.push(`Game ${gameIdx + 1} ("${title}"): invalid position after "${data.san}"`);
                continue;
              }
              reusablePos = posRes.value;
            }
          }

          if (isNull) {
            nextPos = reusablePos instanceof Chess ? applyNullMove(reusablePos) : null;
            uci = '--';
            san = '--';
          } else {
            let normalizedSan = data.san;
            let move = parseSan(reusablePos, data.san);
            if (!move && /^0-0(-0)?([+#!?]*)$/.test(data.san)) {
              normalizedSan = data.san.replace(/0/g, 'O');
              move = parseSan(reusablePos, normalizedSan);
            }
            if (!move) {
              const msg = `Game ${gameIdx + 1} ("${title}"): illegal move "${data.san}" at ply ${ply + 1}`;
              warnings.push(msg);
              if (ply === 0 && parentCourseNode.children.length === 0) {
                brokenGameError = msg;
              }
              continue;
            }
            if (isLastChild) {
              reusablePos.play(move);
              nextPos = reusablePos;
              reusablePos = null;
            } else {
              nextPos = reusablePos.clone();
              nextPos.play(move);
            }
            uci = makeUci(move);
            san = normalizedSan;
          }

          if (!nextPos) {
            warnings.push(`Game ${gameIdx + 1} ("${title}"): invalid position after "${data.san}"`);
            continue;
          }

          nextFen = makeFen(nextPos.toSetup());
          nextTurn = nextPos.turn === 'white' ? 'w' : 'b';
          if (transitionCache.size < MAX_TRANSITION_CACHE) {
            transitionCache.set(cacheKey, { uci, san, fen: nextFen, turn: nextTurn });
          }
        }

        const nextHashState = stepNodeIdHash(parentHashState, uci, ply === 0);

        const preComments: string[] = [];
        const comments: string[] = [];
        const arrows: BoardArrow[] = [];
        const highlights: BoardHighlight[] = [];
        const tquTags: string[] = [];

        if (data.startingComments) {
          for (const sc of data.startingComments) {
            const ext = extractCommentAnnotations(sc);
            if (ext.cleanText) preComments.push(ext.cleanText);
            arrows.push(...ext.arrows);
            highlights.push(...ext.highlights);
            tquTags.push(...ext.tquTags);
          }
        }
        if (data.comments) {
          for (const c of data.comments) {
            const ext = extractCommentAnnotations(c);
            if (ext.cleanText) comments.push(ext.cleanText);
            arrows.push(...ext.arrows);
            highlights.push(...ext.highlights);
            tquTags.push(...ext.tquTags);
          }
        }
        if (tquTags.length > 0) {
          hasTqu = true;
        }

        // Merge duplicate move if same UCI already exists as sibling
        const existing = parentCourseNode.children.find((c) => c.uci === uci);
        if (existing) {
          existing.comments.push(...comments);
          existing.preComments.push(...preComments);
          if (data.nags) {
            for (const nag of data.nags) {
              if (!existing.nags.includes(nag)) existing.nags.push(nag);
            }
          }
          existing.arrows.push(...arrows);
          existing.highlights.push(...highlights);
          existing.tquTags.push(...tquTags);
          walkChildren(child, existing, nextPos, nextHashState, ply + 1);
        } else {
          const courseNode: CourseNode = {
            id: finalizeStableHash(nextHashState),
            san,
            uci,
            fen: nextFen,
            ply: ply + 1,
            turn: nextTurn,
            nags: data.nags ? [...data.nags] : [],
            preComments,
            comments,
            arrows,
            highlights,
            tquTags,
            isNullMove: isNull,
            children: [],
          };
          parentCourseNode.children.push(courseNode);
          walkChildren(child, courseNode, nextPos, nextHashState, ply + 1);
        }
      }
    };

    walkChildren(game.moves, root, startPos, rootHashState, 0);

    if (brokenGameError && root.children.length === 0) {
      skippedGames++;
      continue;
    }

    const counts = countLinesAndMoves(root);
    const avgDepth =
      counts.lines > 0 ? Math.round((counts.totalLeafDepth / counts.lines) * 10) / 10 : 0;
    const detectedColor = detectChapterColor(headers, root);
    const isExercise = checkIsExercise(headers, title, startFen, root, hasTqu);

    const chapterData: ChapterData = {
      idx: chapterIdx,
      id: chapterId,
      title,
      headers,
      detectedColor,
      lineCount: counts.lines,
      isExercise,
      startFen,
      root,
    };

    const meta: ChapterMeta = {
      idx: chapterIdx,
      id: chapterId,
      title,
      headers,
      detectedColor,
      colorOverride: null,
      lineCount: counts.lines,
      isExercise,
      startFen,
      moveCount: counts.moves,
      avgDepth,
    };

    chapters.push(chapterData);
    chapterMetas.push(meta);
  }

  const now = Date.now();
  const rawCourseName =
    options.courseName?.trim() ||
    (chapters.length === 1 ? chapters[0]!.title : `Imported Course (${chapters.length} chapters)`);
  const courseName = rawCourseName.slice(0, 180);

  const courseIndex: CourseIndex = {
    id: courseId,
    name: courseName,
    color: detectCourseColor(chapterMetas),
    createdAt: now,
    updatedAt: now,
    chapters: chapterMetas,
  };

  return { courseIndex, chapters, warnings, skippedGames };
}

function buildCommentBlock(
  comments: string[],
  arrows: BoardArrow[],
  highlights: BoardHighlight[],
  tquTags: string[],
): string {
  const parts: string[] = [];
  if (comments.length > 0) {
    const joined = comments.join(' ').trim();
    if (joined) parts.push(joined);
  }
  if (arrows.length > 0) {
    const cal = arrows.map((a) => `${COLOR_PREFIX[a.brush]}${a.orig}${a.dest}`).join(',');
    parts.push(`[%cal ${cal}]`);
  }
  if (highlights.length > 0) {
    const csl = highlights.map((h) => `${COLOR_PREFIX[h.brush]}${h.square}`).join(',');
    parts.push(`[%csl ${csl}]`);
  }
  for (const tqu of tquTags) {
    parts.push(tqu ? `[%tqu ${tqu}]` : `[%tqu]`);
  }
  const text = parts.join(' ').trim();
  return text ? `{ ${text.replace(/[{}]/g, '')} }` : '';
}

function formatMoveTree(
  node: CourseNode,
  nodeEdits: Record<string, string>,
  forceMoveNumber: boolean,
  startFullmove: number,
  startTurn: 'w' | 'b',
): string {
  if (node.children.length === 0) return '';

  const tokens: string[] = [];
  const main = node.children[0]!;
  const variations = node.children.slice(1);
  const startOffset = startTurn === 'b' ? 1 : 0;

  const computeMovePrefixInfo = (ply: number) => {
    const absHalfMove = ply - 1 + startOffset;
    const moveNumber = startFullmove + Math.floor(absHalfMove / 2);
    const isWhiteMove = absHalfMove % 2 === 0;
    return { moveNumber, isWhiteMove };
  };

  const emitNodePrefix = (n: CourseNode, showNumber: boolean) => {
    for (const pc of n.preComments) {
      if (pc.trim()) tokens.push(`{ ${pc.replace(/[{}]/g, '')} }`);
    }
    const { moveNumber, isWhiteMove } = computeMovePrefixInfo(n.ply);
    if (isWhiteMove) {
      tokens.push(`${moveNumber}. ${n.san}`);
    } else if (showNumber) {
      tokens.push(`${moveNumber}... ${n.san}`);
    } else {
      tokens.push(n.san);
    }
    for (const nag of n.nags) {
      tokens.push(`$${nag}`);
    }
    const edited = nodeEdits[n.id];
    const commentList = edited !== undefined ? (edited.trim() ? [edited.trim()] : []) : n.comments;
    const commentBlock = buildCommentBlock(commentList, n.arrows, n.highlights, n.tquTags);
    if (commentBlock) {
      tokens.push(commentBlock);
    }
  };

  emitNodePrefix(main, forceMoveNumber);

  for (const variation of variations) {
    const varTokens: string[] = [];
    const varPre = variation.preComments
      .filter((c) => c.trim())
      .map((c) => `{ ${c.replace(/[{}]/g, '')} }`);
    varTokens.push(...varPre);

    const { moveNumber, isWhiteMove } = computeMovePrefixInfo(variation.ply);
    varTokens.push(isWhiteMove ? `${moveNumber}. ${variation.san}` : `${moveNumber}... ${variation.san}`);
    for (const nag of variation.nags) {
      varTokens.push(`$${nag}`);
    }
    const editedVar = nodeEdits[variation.id];
    const varCommentList =
      editedVar !== undefined
        ? editedVar.trim()
          ? [editedVar.trim()]
          : []
        : variation.comments;
    const varCommentBlock = buildCommentBlock(
      varCommentList,
      variation.arrows,
      variation.highlights,
      variation.tquTags,
    );
    if (varCommentBlock) varTokens.push(varCommentBlock);

    const sub = formatMoveTree(variation, nodeEdits, false, startFullmove, startTurn);
    if (sub) varTokens.push(sub);
    tokens.push(`(${varTokens.join(' ')})`);
  }

  const mainHasCommentOrVar =
    variations.length > 0 ||
    main.comments.length > 0 ||
    nodeEdits[main.id] !== undefined ||
    main.arrows.length > 0 ||
    main.highlights.length > 0 ||
    main.tquTags.length > 0;

  const rest = formatMoveTree(main, nodeEdits, mainHasCommentOrVar, startFullmove, startTurn);
  if (rest) tokens.push(rest);

  return tokens.join(' ');
}

export function exportChapterToPgn(
  chapter: ChapterData,
  nodeEdits: Record<string, string> = {},
  titleOverride?: string,
): string {
  const headers: Record<string, string> = { ...chapter.headers };
  if (titleOverride) {
    headers.Event = titleOverride;
    if (headers.ChapterName !== undefined) {
      headers.ChapterName = titleOverride;
    }
  } else if (!headers.Event) {
    headers.Event = chapter.title;
  }

  const startFenKey = chapter.startFen.split(' ').slice(0, 4).join(' ');
  const initFenKey = INITIAL_FEN.split(' ').slice(0, 4).join(' ');
  if (startFenKey !== initFenKey) {
    headers.SetUp = '1';
    headers.FEN = chapter.startFen;
  }

  if (!headers.Result) headers.Result = '*';

  const headerLines = Object.entries(headers).map(([k, v]) => {
    const safeVal = v.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `[${k} "${safeVal}"]`;
  });

  const rootEdit = nodeEdits[chapter.root.id];
  const rootComments =
    rootEdit !== undefined
      ? rootEdit.trim()
        ? [rootEdit.trim()]
        : []
      : chapter.root.comments;
  const rootBlock = buildCommentBlock(
    rootComments,
    chapter.root.arrows,
    chapter.root.highlights,
    chapter.root.tquTags,
  );

  const fenParts = chapter.startFen.split(' ');
  const startTurn: 'w' | 'b' = fenParts[1] === 'b' ? 'b' : 'w';
  const parsedFullmove = parseInt(fenParts[5] ?? '1', 10);
  const startFullmove = Number.isFinite(parsedFullmove) && parsedFullmove >= 1 ? parsedFullmove : 1;

  const movesText = formatMoveTree(chapter.root, nodeEdits, true, startFullmove, startTurn);
  const bodyParts = [rootBlock, movesText, headers.Result].filter(Boolean);

  return `${headerLines.join('\n')}\n\n${bodyParts.join(' ')}\n`;
}

export function exportCourseToPgn(
  chapters: ChapterData[],
  nodeEdits: Record<string, string> = {},
  chapterTitles?: Record<number, string>,
): string {
  return chapters
    .map((ch) => exportChapterToPgn(ch, nodeEdits, chapterTitles?.[ch.idx]))
    .join('\n');
}

export function validateFenString(fen: string): boolean {
  const parsed = parseFen(fen);
  return parsed.isOk;
}
