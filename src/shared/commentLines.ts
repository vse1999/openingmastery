import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan, parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { normalizeFenKey } from './hash';
import { sanitizeFen } from './pgn';
import { fixMojibake } from './text';

export interface CommentLineStep {
  san: string;
  uci: string;
  fen: string;
  turn: 'w' | 'b';
  fullmove: number;
  isWhite: boolean;
  isNullMove: boolean;
  nags: number[];
}

export interface CommentLineMoveChip {
  stepIndex: number;
  label: string;
  fen: string;
  san: string;
  uci: string;
  isNullMove: boolean;
  nags: number[];
}

export interface CommentLineSegment {
  type: 'line';
  id: string;
  anchorKind: 'current' | 'parent' | 'ancestor' | 'fen';
  anchorNodeId: string;
  anchorFen?: string;
  steps: CommentLineStep[];
  chips: CommentLineMoveChip[];
}

export interface CommentTextSegment {
  type: 'text';
  text: string;
}

export type CommentSegment = CommentTextSegment | CommentLineSegment;

export interface CommentAncestorRef {
  nodeId: string;
  fen: string;
  san?: string;
}

export interface ParseCommentLinesContext {
  anchorNodeId: string;
  anchorFen: string;
  anchorSan?: string;
  parentNodeId?: string | null;
  parentFen?: string | null;
  ancestors?: ReadonlyArray<CommentAncestorRef>;
}

interface FenMarker {
  offset: number;
  fen: string;
  fenKey: string;
  pos: Chess;
}

interface PreprocessedComment {
  displayText: string;
  fenMarkers: FenMarker[];
}

interface ParsedMoveToken {
  start: number;
  end: number;
  raw: string;
  explicitMoveNum?: number;
  explicitTurn?: 'w' | 'b';
  hasLeadingEllipsis: boolean;
  sanBody: string;
  isNullMove: boolean;
  nagStr: string;
  nags: number[];
}

interface ActiveBranch {
  id: string;
  anchorKind: 'current' | 'parent' | 'ancestor' | 'fen';
  anchorNodeId: string;
  anchorFen: string;
  steps: CommentLineStep[];
  positions: Chess[];
  endPos: Chess;
  lastEndOffset: number;
  startOffsets: Array<{ segIndex: number; start: number; end: number }>;
  scopeId: number;
  closed: boolean;
}

interface CandidateMatch {
  priority: number;
  kind: 'branch-end' | 'branch-fork' | 'branch-null' | 'current' | 'parent' | 'ancestor' | 'fen' | 'relaxed';
  branch: ActiveBranch | null;
  forkIdx: number;
  anchorKind: 'current' | 'parent' | 'ancestor' | 'fen';
  anchorNodeId: string;
  anchorFen: string;
  startPos: Chess;
  firstPlay: { step: CommentLineStep; nextPos: Chess };
  nullStep?: { step: CommentLineStep; nextPos: Chess };
  relaxMoveNumOnStart: boolean;
  isStaleBranch: boolean;
}

const FAST_MOVE_HINT_RE =
  /\d+\s*(?:\.|…)|(?:\.{2,3}|…)\s*(?:O-O|0-0|[KQRBN]|[a-h][1-8])|(?:O-O|0-0)|(?:[KQRBN][a-h1-8]?x?[a-h][1-8])|(?:[a-h]x[a-h][1-8])|@@StartFEN@@|@@StartBracket@@|@@EndBracket@@|\[%[a-zA-Z0-9_]+/;

const SQUARE_REF_BEFORE_RE =
  /\b(?:on|at|to|from|via|square|squares|pawn|pawns|diagonal|file|rank)\s*$/i;

const BARE_PAWN_REJECT_BEFORE_RE =
  /\b(?:on|at|to|from|via|square|squares|pawn|pawns|diagonal|file|rank|the)\s*$/i;

const SQUARE_NOUN_AFTER_RE =
  /^\s*(?:square|squares|pawn|pawns|file|files|rank|ranks|diagonal)\b/i;

const HYPHEN_SQUARE_NOUN_AFTER_RE =
  /^-(?:square|squares|pawn|pawns|file|files|rank|ranks|diagonal)\b/i;

const MOVE_INTENT_BEFORE_RE =
  /\b(?:play|playing|plays|played|try|trying|consider|with|after|by|intending|threatening|threatens|instead of|or|and|even|then|like|go|goto|also)\s*$/i;

const THREAT_INTENT_BEFORE_RE =
  /\b(?:threatens?|threatening|intends?|intending|with the idea(?: of)?|prepares?|preparing|threatening to|ideas? of)\s*$/i;

const ALTERNATIVE_CUE_BEFORE_RE =
  /(?:\bor\b|\binstead of\b|\balternatively\b|\brather than\b|\bvs\.?\b)\s*$/i;

const FRESH_CONTEXT_RE =
  /\b(?:in this position|on the other hand|alternatively|instead|meanwhile|compare this)\b/i;

const SENTENCE_BREAK_RE = /[;]|[.!?](?:\s|$)/;

const MOVE_TOKEN_RE =
  /(?:(\d{1,3})\s*(\.{2,3}|\.\s*\.{3}|…|\.(?!\.))\s*|(\.{2,3}|…)\s*)?(O-O-O|O-O|0-0-0|0-0|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=[QRBN])?|--)(?:([+#])|)(?:(\s*)(!!|\?\?|!\?|\?!|!|\?))?/g;

const MARKER_RE =
  /@@StartFEN@@([\s\S]*?)@@EndFEN@@|@@StartBracket@@|@@EndBracket@@|@@[A-Za-z][A-Za-z0-9_-]*@@|\[%[a-zA-Z0-9_]+(?:\s+[^\]]*)?\]/gi;

const NAG_MAP: Record<string, number> = {
  '!': 1,
  '?': 2,
  '!!': 3,
  '??': 4,
  '!?': 5,
  '?!': 6,
};

const MAX_CACHE_ENTRIES = 2000;
const parseCache = new Map<string, CommentSegment[]>();

function cacheGet(key: string): CommentSegment[] | undefined {
  return parseCache.get(key);
}

function cacheSet(key: string, value: CommentSegment[]): void {
  if (parseCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = parseCache.keys().next().value;
    if (firstKey !== undefined) parseCache.delete(firstKey);
  }
  parseCache.set(key, value);
}

function parseChessFromFen(fen: string | null | undefined): Chess | null {
  if (!fen) return null;
  const setupRes = parseFen(fen);
  if (setupRes.isErr) return null;
  const posRes = Chess.fromSetup(setupRes.value);
  return posRes.isOk ? posRes.value : null;
}

function applyNullMoveToChess(pos: Chess): Chess | null {
  const setup = pos.toSetup();
  const nextTurn: 'white' | 'black' = setup.turn === 'white' ? 'black' : 'white';
  const nextSetup = {
    ...setup,
    turn: nextTurn,
    epSquare: undefined,
    halfmoves: setup.halfmoves + 1,
    fullmoves: nextTurn === 'white' ? setup.fullmoves + 1 : setup.fullmoves,
  };
  const res = Chess.fromSetup(nextSetup);
  return res.isOk ? res.value : null;
}

function makeNullStep(pos: Chess): { step: CommentLineStep; nextPos: Chess } | null {
  const nextPos = applyNullMoveToChess(pos);
  if (!nextPos) return null;
  return {
    nextPos,
    step: {
      san: '--',
      uci: '--',
      fen: makeFen(nextPos.toSetup()),
      turn: posTurnChar(nextPos),
      fullmove: pos.fullmoves,
      isWhite: pos.turn === 'white',
      isNullMove: true,
      nags: [],
    },
  };
}

function posTurnChar(pos: Chess): 'w' | 'b' {
  return pos.turn === 'white' ? 'w' : 'b';
}

function isUnambiguousSan(sanBody: string): boolean {
  if (/^(?:O-O(?:-O)?|0-0(?:-0)?)[+#]?$/.test(sanBody)) return true;
  if (/^[KQRBN]/.test(sanBody)) return true;
  if (sanBody.includes('x') || sanBody.includes('+') || sanBody.includes('#') || sanBody.includes('=')) {
    return true;
  }
  return false;
}

function isBarePawnMove(sanBody: string): boolean {
  return /^[a-h][1-8]$/.test(sanBody);
}

function preprocessCommentForParsing(rawText: string): PreprocessedComment {
  const normalized = fixMojibake(rawText);
  if (!normalized.includes('@@') && !normalized.includes('[%')) {
    return { displayText: normalized, fenMarkers: [] };
  }

  let out = '';
  const fenMarkers: FenMarker[] = [];
  let lastIndex = 0;

  MARKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MARKER_RE.exec(normalized)) !== null) {
    out += normalized.slice(lastIndex, m.index);
    const full = m[0]!;
    const fenBody = m[1];

    if (fenBody !== undefined) {
      const sanitized = sanitizeFen(fenBody);
      const pos = parseChessFromFen(sanitized);
      if (out.length > 0 && !/[\s(]$/.test(out)) {
        out += ' ';
      }
      if (pos) {
        const canonicalFen = makeFen(pos.toSetup());
        fenMarkers.push({
          offset: out.length,
          fen: canonicalFen,
          fenKey: normalizeFenKey(canonicalFen),
          pos,
        });
      }
    } else if (/^@@StartBracket@@$/i.test(full)) {
      if (out.length > 0 && !/[\s([]$/.test(out)) {
        out += ' ';
      }
      out += '(';
    } else if (/^@@EndBracket@@$/i.test(full)) {
      out = out.replace(/[ \t]+$/, '');
      out += ')';
      const nextChar = normalized[m.index + full.length] ?? '';
      if (nextChar && !/[\s),.;:!?]/.test(nextChar)) {
        out += ' ';
      }
    } else {
      // Unknown @@...@@ or [%...] command tag: replace with space if gluing words
      const prevChar = out[out.length - 1] ?? '';
      const nextChar = normalized[m.index + full.length] ?? '';
      if (prevChar && nextChar && !/\s/.test(prevChar) && !/\s/.test(nextChar)) {
        out += ' ';
      }
    }

    lastIndex = m.index + full.length;
  }

  out += normalized.slice(lastIndex);

  // Collapse repeated horizontal spaces while shifting fenMarker offsets accurately
  let compact = '';
  const oldToNew: number[] = new Array(out.length + 1);
  let prevSpace = false;
  for (let i = 0; i < out.length; i++) {
    oldToNew[i] = compact.length;
    const ch = out[i]!;
    if (ch === ' ' || ch === '\t') {
      if (compact.length === 0 || prevSpace || compact[compact.length - 1] === '(') {
        continue;
      }
      compact += ' ';
      prevSpace = true;
    } else if (ch === ')' && prevSpace) {
      compact = compact.slice(0, -1) + ')';
      prevSpace = false;
    } else {
      compact += ch;
      prevSpace = false;
    }
  }
  oldToNew[out.length] = compact.length;

  const adjustedMarkers = fenMarkers.map((fm) => ({
    ...fm,
    offset: oldToNew[Math.min(fm.offset, out.length)] ?? compact.length,
  }));

  return { displayText: compact, fenMarkers: adjustedMarkers };
}

function tryPlayTokenOnPos(
  pos: Chess,
  token: ParsedMoveToken,
): { step: CommentLineStep; nextPos: Chess } | null {
  const fullmove = pos.fullmoves;
  const isWhite = pos.turn === 'white';

  if (token.isNullMove) {
    if (token.explicitMoveNum === undefined && !token.hasLeadingEllipsis) return null;
    const nextPos = applyNullMoveToChess(pos);
    if (!nextPos) return null;
    return {
      nextPos,
      step: {
        san: '--',
        uci: '--',
        fen: makeFen(nextPos.toSetup()),
        turn: posTurnChar(nextPos),
        fullmove,
        isWhite,
        isNullMove: true,
        nags: [...token.nags],
      },
    };
  }

  const normalizedSan = /^0-0(-0)?([+#]?)$/.test(token.sanBody)
    ? token.sanBody.replace(/0/g, 'O')
    : token.sanBody;

  const move = parseSan(pos, normalizedSan);
  if (!move) return null;

  const nextPos = pos.clone();
  const canonicalSan = makeSan(nextPos, move);
  nextPos.play(move);

  return {
    nextPos,
    step: {
      san: canonicalSan,
      uci: makeUci(move),
      fen: makeFen(nextPos.toSetup()),
      turn: posTurnChar(nextPos),
      fullmove,
      isWhite,
      isNullMove: false,
      nags: [...token.nags],
    },
  };
}

function formatChipLabel(step: CommentLineStep, showMoveNum: boolean, nagStr: string): string {
  const prefix = step.isWhite
    ? showMoveNum
      ? `${step.fullmove}.`
      : ''
    : showMoveNum
      ? `${step.fullmove}...`
      : '';
  return `${prefix}${step.san}${nagStr}`;
}

function isWordBoundaryBefore(text: string, idx: number, hasMoveNum: boolean, hasLeadingEllipsis: boolean): boolean {
  if (idx === 0) return true;
  const prev = text[idx - 1]!;
  if (hasMoveNum) {
    if (!/[A-Za-z0-9]/.test(prev)) return true;
    // Allow missing whitespace between previous SAN square and next move number (e.g. `dxc412.Qe5+`)
    const back = text.slice(Math.max(0, idx - 6), idx);
    return /[a-h][1-8][+#]?$/.test(back);
  }
  if (hasLeadingEllipsis) {
    return !/[A-Za-z0-9]/.test(prev);
  }
  return !/[A-Za-z0-9-]/.test(prev);
}

function isWordBoundaryAfter(text: string, endIdx: number): boolean {
  if (endIdx >= text.length) return true;
  const next = text[endIdx]!;
  // Reject hyphenated coordinate notation like e2-e4
  if (next === '-' && endIdx + 1 < text.length && /[a-h1-8]/.test(text[endIdx + 1]!)) {
    return false;
  }
  // Reject hyphenated square nouns like e4-square, d5-pawn
  if (next === '-' && HYPHEN_SQUARE_NOUN_AFTER_RE.test(text.slice(endIdx))) {
    return false;
  }
  // Allow glued move number immediately following a SAN move (e.g. `dxc412.Qe5+`)
  if (/\d/.test(next) && /^\d{1,3}\s*(?:\.|…)/.test(text.slice(endIdx))) {
    return true;
  }
  // Allow glued piece move immediately following a SAN move (e.g. `5...Na66.a3Bxc3+`)
  if (/[KQRBN]/.test(next) && /^[KQRBN][a-h1-8]?x?[a-h][1-8]/.test(text.slice(endIdx))) {
    return true;
  }
  return !/[A-Za-z0-9]/.test(next);
}

function tokenizeMoveCandidates(text: string): ParsedMoveToken[] {
  const tokens: ParsedMoveToken[] = [];
  MOVE_TOKEN_RE.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = MOVE_TOKEN_RE.exec(text)) !== null) {
    const start = m.index;
    const numStr = m[1];
    const dotsStr = m[2];
    const leadingDotsStr = m[3];
    const coreSan = m[4]!;
    const checkChar = m[5] ?? '';
    const nagWs = m[6] ?? '';
    const rawNag = m[7] ?? '';

    const hasMoveNum = Boolean(numStr && dotsStr);
    const hasLeadingEllipsis = !hasMoveNum && Boolean(leadingDotsStr);
    const isNullMove = coreSan === '--';
    if (isNullMove && !hasMoveNum && !hasLeadingEllipsis) {
      continue;
    }

    if (!isWordBoundaryBefore(text, start, hasMoveNum, hasLeadingEllipsis)) {
      continue;
    }

    const sanOnlyEnd = start + m[0].length - nagWs.length - rawNag.length;
    if (!isWordBoundaryAfter(text, sanOnlyEnd)) {
      continue;
    }

    let end = sanOnlyEnd;
    let nagStr = '';
    const nags: number[] = [];

    if (rawNag) {
      const nagCode = NAG_MAP[rawNag];
      if (nagCode !== undefined) {
        const nagEnd = sanOnlyEnd + nagWs.length + rawNag.length;
        const afterNag = nagEnd < text.length ? text[nagEnd]! : '';
        if (nagWs.length === 0 || !/[A-Za-z0-9]/.test(afterNag)) {
          end = nagEnd;
          nagStr = rawNag;
          nags.push(nagCode);
        }
      }
    }

    const explicitMoveNum = hasMoveNum ? parseInt(numStr!, 10) : undefined;
    const explicitTurn: 'w' | 'b' | undefined = hasMoveNum
      ? dotsStr!.includes('..') || dotsStr!.includes('…') || /\.\s+\./.test(dotsStr!)
        ? 'b'
        : 'w'
      : hasLeadingEllipsis
        ? 'b'
        : undefined;

    tokens.push({
      start,
      end,
      raw: text.slice(start, end),
      explicitMoveNum,
      explicitTurn,
      hasLeadingEllipsis,
      sanBody: `${coreSan}${checkChar}`,
      isNullMove,
      nagStr,
      nags,
    });

    if (MOVE_TOKEN_RE.lastIndex !== end) {
      MOVE_TOKEN_RE.lastIndex = end;
    }
  }

  return tokens;
}

function countInterveningWords(slice: string): number {
  const cleaned = slice.replace(/[()[\]{},:;—–-]+/g, ' ').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function hasSentenceBreak(slice: string): boolean {
  return SENTENCE_BREAK_RE.test(slice);
}

function moveNumMatchesPos(token: ParsedMoveToken, pos: Chess): boolean {
  if (token.explicitMoveNum !== undefined) {
    return pos.fullmoves === token.explicitMoveNum && posTurnChar(pos) === token.explicitTurn;
  }
  if (token.hasLeadingEllipsis) {
    return posTurnChar(pos) === 'b';
  }
  return true;
}

function isStrictlyWhitespaceSeparated(
  rawText: string,
  tokens: ParsedMoveToken[],
  firstIdx: number,
  secondIdx: number,
): boolean {
  if (secondIdx >= tokens.length) return false;
  const gap = rawText.slice(tokens[firstIdx]!.end, tokens[secondIdx]!.start);
  return /^\s+$/.test(gap);
}

function countContiguousLegalFromPos(
  startPos: Chess,
  tokens: ParsedMoveToken[],
  startIdx: number,
): number {
  let pos = startPos;
  let count = 0;
  for (let i = startIdx; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (i > startIdx) {
      const prev = tokens[i - 1]!;
      if (tok.start < prev.end) break;
    }
    if (!moveNumMatchesPos(tok, pos)) break;
    const played = tryPlayTokenOnPos(pos, tok);
    if (!played) break;
    pos = played.nextPos;
    count++;
  }
  return count;
}

function countLookaheadMoves(
  startPos: Chess,
  text: string,
  tokens: ParsedMoveToken[],
  startIdx: number,
  maxLookahead = 3,
): number {
  let pos = startPos;
  let score = 0;
  let prevEnd = startIdx > 0 ? tokens[startIdx - 1]!.end : 0;

  for (let i = startIdx; i < tokens.length && score < maxLookahead; i++) {
    const tok = tokens[i]!;
    const gap = text.slice(prevEnd, tok.start);
    if (hasSentenceBreak(gap) || countInterveningWords(gap) > 3) break;
    if (!moveNumMatchesPos(tok, pos)) break;
    const played = tryPlayTokenOnPos(pos, tok);
    if (!played) break;
    pos = played.nextPos;
    prevEnd = tok.end;
    score++;
  }
  return score;
}

function coalesceTextSegments(segments: CommentSegment[]): CommentSegment[] {
  const out: CommentSegment[] = [];
  for (const seg of segments) {
    if (seg.type === 'text') {
      if (!seg.text) continue;
      const last = out[out.length - 1];
      if (last && last.type === 'text') {
        last.text += seg.text;
      } else {
        out.push({ type: 'text', text: seg.text });
      }
    } else {
      out.push(seg);
    }
  }
  return out;
}

interface NormalizedAncestor {
  nodeId: string;
  fen: string;
  fenKey: string;
  san?: string;
  pos: Chess;
}

function buildNormalizedAncestors(ctx: ParseCommentLinesContext): NormalizedAncestor[] {
  const result: NormalizedAncestor[] = [];
  const seenIds = new Set<string>([ctx.anchorNodeId]);

  if (ctx.parentNodeId) {
    seenIds.add(ctx.parentNodeId);
  }

  if (ctx.ancestors && ctx.ancestors.length > 0) {
    for (const anc of ctx.ancestors) {
      if (!anc.nodeId || seenIds.has(anc.nodeId)) continue;
      const pos = parseChessFromFen(anc.fen);
      if (!pos) continue;
      seenIds.add(anc.nodeId);
      result.push({
        nodeId: anc.nodeId,
        fen: anc.fen,
        fenKey: normalizeFenKey(anc.fen),
        san: anc.san,
        pos,
      });
    }
  }

  return result;
}

export function parseCommentWithLines(
  rawText: string,
  ctx: ParseCommentLinesContext,
): CommentSegment[] {
  if (!rawText) return [];
  if (!FAST_MOVE_HINT_RE.test(rawText)) {
    const fixed = fixMojibake(rawText);
    return [{ type: 'text', text: fixed }];
  }

  const ancKey =
    ctx.ancestors && ctx.ancestors.length > 0
      ? `${ctx.ancestors.length}:${ctx.ancestors[0]!.nodeId}:${ctx.ancestors[ctx.ancestors.length - 1]!.nodeId}`
      : '';
  const cacheKey = `${ctx.anchorNodeId}|${ctx.anchorFen}|${ctx.anchorSan ?? ''}|${ctx.parentNodeId ?? ''}|${ctx.parentFen ?? ''}|${ancKey}|${rawText}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const { displayText, fenMarkers } = preprocessCommentForParsing(rawText);
  if (!displayText) {
    cacheSet(cacheKey, []);
    return [];
  }

  const anchorPos = parseChessFromFen(ctx.anchorFen);
  const parentPos = ctx.parentNodeId ? parseChessFromFen(ctx.parentFen) : null;
  const ancestors = buildNormalizedAncestors(ctx);

  if (!anchorPos && !parentPos && ancestors.length === 0 && fenMarkers.length === 0) {
    const fallback: CommentSegment[] = [{ type: 'text', text: displayText }];
    cacheSet(cacheKey, fallback);
    return fallback;
  }

  const tokens = tokenizeMoveCandidates(displayText);
  if (tokens.length === 0) {
    const fallback: CommentSegment[] = [{ type: 'text', text: displayText }];
    cacheSet(cacheKey, fallback);
    return fallback;
  }

  const segments: CommentSegment[] = [];
  const branches: ActiveBranch[] = [];
  let cursor = 0;
  let tokenIdx = 0;
  let branchSeq = 0;
  let fenMarkerIdx = 0;
  let pendingStartFen: FenMarker | null = null;
  let failedNumberedMoveOffset = -1;

  // Bracket scope tracking for @@StartBracket@@...@@EndBracket@@ and (...)
  const scopeStack: number[] = [0];
  let nextScopeId = 1;
  let scannedScopeOffset = 0;

  const advanceScopesTo = (targetOffset: number) => {
    for (let i = scannedScopeOffset; i < targetOffset && i < displayText.length; i++) {
      const ch = displayText[i]!;
      if (ch === '(') {
        scopeStack.push(nextScopeId++);
      } else if (ch === ')') {
        if (scopeStack.length > 1) {
          const closingId = scopeStack.pop()!;
          for (const br of branches) {
            if (br.scopeId === closingId) {
              br.closed = true;
            }
          }
        }
      }
    }
    scannedScopeOffset = Math.max(scannedScopeOffset, targetOffset);
  };

  const canBarePawnStartAtAnchor = (
    pos: Chess,
    idx: number,
    beforeSlice: string,
    tokEnd: number,
  ): boolean => {
    if (BARE_PAWN_REJECT_BEFORE_RE.test(beforeSlice)) return false;
    if (SQUARE_NOUN_AFTER_RE.test(displayText.slice(tokEnd))) return false;
    const contiguous = countContiguousLegalFromPos(pos, tokens, idx);
    if (contiguous >= 2 && isStrictlyWhitespaceSeparated(displayText, tokens, idx, idx + 1)) {
      return true;
    }
    if (MOVE_INTENT_BEFORE_RE.test(beforeSlice)) return true;
    // Allow list pattern like "e4, Na4 and even Rxc3"
    if (idx + 1 < tokens.length) {
      const nextTok = tokens[idx + 1]!;
      const between = displayText.slice(tokEnd, nextTok.start);
      if (/^(?:,\s*|\s+(?:and|or)\s+(?:even\s+)?)$/.test(between)) {
        const playedFirst = tryPlayTokenOnPos(pos, tokens[idx]!);
        if (playedFirst && tryPlayTokenOnPos(pos, nextTok)) {
          return true;
        }
      }
    }
    return false;
  };

  const canUnnumberedMatchAnchor = (
    pos: Chess,
    tok: ParsedMoveToken,
    idx: number,
    beforeSlice: string,
  ): boolean => {
    if (tok.hasLeadingEllipsis) return true;
    if (SQUARE_REF_BEFORE_RE.test(beforeSlice)) return false;
    if (isBarePawnMove(tok.sanBody)) {
      return canBarePawnStartAtAnchor(pos, idx, beforeSlice, tok.end);
    }
    if (isUnambiguousSan(tok.sanBody)) {
      return true;
    }
    const contiguous = countContiguousLegalFromPos(pos, tokens, idx);
    return contiguous >= 2 && isStrictlyWhitespaceSeparated(displayText, tokens, idx, idx + 1);
  };

  const canContinueBranchUnnumbered = (
    tok: ParsedMoveToken,
    between: string,
    beforeSlice: string,
  ): boolean => {
    if (tok.hasLeadingEllipsis) return true;
    if (isBarePawnMove(tok.sanBody) && (BARE_PAWN_REJECT_BEFORE_RE.test(beforeSlice) || SQUARE_NOUN_AFTER_RE.test(displayText.slice(tok.end)))) {
      return false;
    }
    if (SQUARE_REF_BEFORE_RE.test(beforeSlice)) return false;
    return countInterveningWords(between) <= 4 && !hasSentenceBreak(between);
  };

  while (tokenIdx < tokens.length) {
    const tok = tokens[tokenIdx]!;
    advanceScopesTo(tok.start);
    const currentScopeId = scopeStack[scopeStack.length - 1]!;

    // Consume any @@StartFEN@@ markers appearing before this token
    const prevGapStart = cursor;
    let sawFenMarker = false;
    while (fenMarkerIdx < fenMarkers.length && fenMarkers[fenMarkerIdx]!.offset <= tok.start) {
      pendingStartFen = fenMarkers[fenMarkerIdx]!;
      fenMarkerIdx++;
      sawFenMarker = true;
    }
    if (!sawFenMarker && pendingStartFen) {
      const gapSincePrev = displayText.slice(prevGapStart, tok.start);
      if (hasSentenceBreak(gapSincePrev)) {
        pendingStartFen = null;
      }
    }

    const beforeSlice = displayText.slice(Math.max(0, tok.start - 28), tok.start);
    const candidates: CandidateMatch[] = [];

    if (pendingStartFen) {
      const fm = pendingStartFen;
      pendingStartFen = null;

      // 1. Resolve against active branches' positions (latest branch, deepest matching ply)
      let resolvedBranch = false;
      for (let bi = branches.length - 1; bi >= Math.max(0, branches.length - 12); bi--) {
        const br = branches[bi]!;
        for (let k = br.positions.length - 1; k >= 0; k--) {
          const p = br.positions[k]!;
          if (
            normalizeFenKey(makeFen(p.toSetup())) === fm.fenKey &&
            p.turn === fm.pos.turn &&
            p.fullmoves === fm.pos.fullmoves
          ) {
            if (!moveNumMatchesPos(tok, p)) continue;
            const played = tryPlayTokenOnPos(p, tok);
            if (!played) continue;
            if (k === br.positions.length - 1) {
              candidates.push({
                priority: 100,
                kind: 'branch-end',
                branch: br,
                forkIdx: -1,
                anchorKind: br.anchorKind,
                anchorNodeId: br.anchorNodeId,
                anchorFen: br.anchorFen,
                startPos: p,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: false,
              });
            } else {
              candidates.push({
                priority: 95,
                kind: 'branch-fork',
                branch: br,
                forkIdx: k,
                anchorKind: br.anchorKind,
                anchorNodeId: br.anchorNodeId,
                anchorFen: br.anchorFen,
                startPos: p,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: false,
              });
            }
            resolvedBranch = true;
            break;
          }
        }
        if (resolvedBranch) break;
      }

      // 2. Resolve against current / parent / ancestors
      if (!resolvedBranch) {
        if (anchorPos && normalizeFenKey(ctx.anchorFen) === fm.fenKey && anchorPos.turn === fm.pos.turn) {
          const played = tryPlayTokenOnPos(anchorPos, tok);
          if (played && moveNumMatchesPos(tok, anchorPos)) {
            candidates.push({
              priority: 90,
              kind: 'current',
              branch: null,
              forkIdx: -1,
              anchorKind: 'current',
              anchorNodeId: ctx.anchorNodeId,
              anchorFen: ctx.anchorFen,
              startPos: anchorPos,
              firstPlay: played,
              relaxMoveNumOnStart: false,
              isStaleBranch: false,
            });
            resolvedBranch = true;
          }
        }
        if (!resolvedBranch && parentPos && ctx.parentNodeId && ctx.parentFen && normalizeFenKey(ctx.parentFen) === fm.fenKey && parentPos.turn === fm.pos.turn) {
          const played = tryPlayTokenOnPos(parentPos, tok);
          if (played && moveNumMatchesPos(tok, parentPos)) {
            candidates.push({
              priority: 85,
              kind: 'parent',
              branch: null,
              forkIdx: -1,
              anchorKind: 'parent',
              anchorNodeId: ctx.parentNodeId,
              anchorFen: ctx.parentFen,
              startPos: parentPos,
              firstPlay: played,
              relaxMoveNumOnStart: false,
              isStaleBranch: false,
            });
            resolvedBranch = true;
          }
        }
        if (!resolvedBranch) {
          for (const anc of ancestors) {
            if (anc.fenKey === fm.fenKey && anc.pos.turn === fm.pos.turn) {
              const played = tryPlayTokenOnPos(anc.pos, tok);
              if (played && moveNumMatchesPos(tok, anc.pos)) {
                candidates.push({
                  priority: 80,
                  kind: 'ancestor',
                  branch: null,
                  forkIdx: -1,
                  anchorKind: 'ancestor',
                  anchorNodeId: anc.nodeId,
                  anchorFen: anc.fen,
                  startPos: anc.pos,
                  firstPlay: played,
                  relaxMoveNumOnStart: false,
                  isStaleBranch: false,
                });
                resolvedBranch = true;
                break;
              }
            }
          }
        }
      }

      // 3. Standalone FEN diagram anchor
      if (!resolvedBranch) {
        const played = tryPlayTokenOnPos(fm.pos, tok);
        if (played && moveNumMatchesPos(tok, fm.pos)) {
          candidates.push({
            priority: 75,
            kind: 'fen',
            branch: null,
            forkIdx: -1,
            anchorKind: 'fen',
            anchorNodeId: ctx.anchorNodeId,
            anchorFen: fm.fen,
            startPos: fm.pos,
            firstPlay: played,
            relaxMoveNumOnStart: false,
            isStaleBranch: false,
          });
        }
      }
    } else {
      const barrierActive =
        failedNumberedMoveOffset >= 0 &&
        !hasSentenceBreak(displayText.slice(failedNumberedMoveOffset, tok.start)) &&
        countInterveningWords(displayText.slice(failedNumberedMoveOffset, tok.start)) <= 4;

      const recentStart = Math.max(0, branches.length - 12);

      // A. Open-scope active branch endPos (most recent first)
      for (let bi = branches.length - 1; bi >= recentStart; bi--) {
        const br = branches[bi]!;
        if (barrierActive && br.lastEndOffset < failedNumberedMoveOffset) continue;
        const between = displayText.slice(br.lastEndOffset, tok.start);
        const isStale = hasSentenceBreak(between) || FRESH_CONTEXT_RE.test(between);
        const scopeBonus = br.closed ? -30 : br.scopeId === currentScopeId ? 10 : 0;

        if (tok.explicitMoveNum !== undefined) {
          if (moveNumMatchesPos(tok, br.endPos)) {
            const played = tryPlayTokenOnPos(br.endPos, tok);
            if (played) {
              const isNumStale =
                FRESH_CONTEXT_RE.test(between) ||
                (hasSentenceBreak(between) && countInterveningWords(between) > 8);
              candidates.push({
                priority: (isNumStale ? 35 : 80) + scopeBonus,
                kind: 'branch-end',
                branch: br,
                forkIdx: -1,
                anchorKind: br.anchorKind,
                anchorNodeId: br.anchorNodeId,
                anchorFen: br.anchorFen,
                startPos: br.endPos,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: isNumStale,
              });
            }
          }
        } else if (tok.hasLeadingEllipsis) {
          if (posTurnChar(br.endPos) === 'b') {
            const played = tryPlayTokenOnPos(br.endPos, tok);
            if (played && (!isStale || THREAT_INTENT_BEFORE_RE.test(beforeSlice) || countInterveningWords(between) <= 6)) {
              candidates.push({
                priority: (isStale ? 30 : 72) + scopeBonus,
                kind: 'branch-end',
                branch: br,
                forkIdx: -1,
                anchorKind: br.anchorKind,
                anchorNodeId: br.anchorNodeId,
                anchorFen: br.anchorFen,
                startPos: br.endPos,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: isStale,
              });
            }
          } else if (THREAT_INTENT_BEFORE_RE.test(beforeSlice)) {
            // Threat null-move candidate: e.g. `11.Rd1 Qc7 prevents Nd6 and threatens ...f5`
            const nullStep = makeNullStep(br.endPos);
            if (nullStep) {
              const played = tryPlayTokenOnPos(nullStep.nextPos, tok);
              if (played) {
                candidates.push({
                  priority: 74 + scopeBonus,
                  kind: 'branch-null',
                  branch: br,
                  forkIdx: -1,
                  anchorKind: br.anchorKind,
                  anchorNodeId: br.anchorNodeId,
                  anchorFen: br.anchorFen,
                  startPos: br.endPos,
                  firstPlay: played,
                  nullStep,
                  relaxMoveNumOnStart: false,
                  isStaleBranch: false,
                });
              }
            }
          }
        } else if (!br.closed && canContinueBranchUnnumbered(tok, between, beforeSlice)) {
          const played = tryPlayTokenOnPos(br.endPos, tok);
          if (played) {
            candidates.push({
              priority: 76 + scopeBonus,
              kind: 'branch-end',
              branch: br,
              forkIdx: -1,
              anchorKind: br.anchorKind,
              anchorNodeId: br.anchorNodeId,
              anchorFen: br.anchorFen,
              startPos: br.endPos,
              firstPlay: played,
              relaxMoveNumOnStart: false,
              isStaleBranch: false,
            });
          } else if (
            isUnambiguousSan(tok.sanBody) &&
            /\b(?:and|or)\s+(?:even\s+|also\s+)?$|,\s*$/i.test(beforeSlice)
          ) {
            // Allow same-side threat list (e.g. `14.Kb1 Rc8 ... e4, Na4 and even Rxc3`) via null move
            const nullStep = makeNullStep(br.endPos);
            if (nullStep) {
              const nullPlayed = tryPlayTokenOnPos(nullStep.nextPos, tok);
              if (nullPlayed) {
                candidates.push({
                  priority: 52 + scopeBonus,
                  kind: 'branch-null',
                  branch: br,
                  forkIdx: -1,
                  anchorKind: br.anchorKind,
                  anchorNodeId: br.anchorNodeId,
                  anchorFen: br.anchorFen,
                  startPos: br.endPos,
                  firstPlay: nullPlayed,
                  nullStep,
                  relaxMoveNumOnStart: false,
                  isStaleBranch: false,
                });
              }
            }
          }
        }
      }

      // B. Intermediate-ply branch forks (most recent branch, deepest ply first)
      if (
        tok.explicitMoveNum !== undefined ||
        tok.hasLeadingEllipsis ||
        (isUnambiguousSan(tok.sanBody) &&
          (ALTERNATIVE_CUE_BEFORE_RE.test(beforeSlice) || /\b(?:and|or)\s+(?:even\s+|also\s+)?$|,\s*$/i.test(beforeSlice)))
      ) {
        for (let bi = branches.length - 1; bi >= recentStart; bi--) {
          const br = branches[bi]!;
          if (barrierActive && br.lastEndOffset < failedNumberedMoveOffset) continue;
          const scopeBonus = br.closed ? -25 : br.scopeId === currentScopeId ? 5 : 0;
          for (let k = br.positions.length - 2; k >= 0; k--) {
            const p = br.positions[k]!;
            if (!moveNumMatchesPos(tok, p)) continue;
            const played = tryPlayTokenOnPos(p, tok);
            if (!played) continue;
            candidates.push({
              priority: 68 + scopeBonus,
              kind: 'branch-fork',
              branch: br,
              forkIdx: k,
              anchorKind: br.anchorKind,
              anchorNodeId: br.anchorNodeId,
              anchorFen: br.anchorFen,
              startPos: p,
              firstPlay: played,
              relaxMoveNumOnStart: false,
              isStaleBranch: false,
            });
            break;
          }
        }
      }

      // C. Current anchor
      if (anchorPos) {
        if (tok.explicitMoveNum !== undefined) {
          if (moveNumMatchesPos(tok, anchorPos)) {
            const played = tryPlayTokenOnPos(anchorPos, tok);
            if (played) {
              candidates.push({
                priority: 64,
                kind: 'current',
                branch: null,
                forkIdx: -1,
                anchorKind: 'current',
                anchorNodeId: ctx.anchorNodeId,
                anchorFen: ctx.anchorFen,
                startPos: anchorPos,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: false,
              });
            }
          }
        } else if (canUnnumberedMatchAnchor(anchorPos, tok, tokenIdx, beforeSlice)) {
          if (moveNumMatchesPos(tok, anchorPos)) {
            const played = tryPlayTokenOnPos(anchorPos, tok);
            if (played) {
              candidates.push({
                priority: 60,
                kind: 'current',
                branch: null,
                forkIdx: -1,
                anchorKind: 'current',
                anchorNodeId: ctx.anchorNodeId,
                anchorFen: ctx.anchorFen,
                startPos: anchorPos,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: false,
              });
            }
          } else if (
            tok.hasLeadingEllipsis &&
            posTurnChar(anchorPos) === 'w' &&
            (THREAT_INTENT_BEFORE_RE.test(beforeSlice) || ALTERNATIVE_CUE_BEFORE_RE.test(beforeSlice) || /\b(?:and|,)\s*$/i.test(beforeSlice))
          ) {
            const nullStep = makeNullStep(anchorPos);
            if (nullStep) {
              const played = tryPlayTokenOnPos(nullStep.nextPos, tok);
              if (played) {
                candidates.push({
                  priority: 59,
                  kind: 'current',
                  branch: null,
                  forkIdx: -1,
                  anchorKind: 'current',
                  anchorNodeId: ctx.anchorNodeId,
                  anchorFen: ctx.anchorFen,
                  startPos: anchorPos,
                  firstPlay: played,
                  nullStep,
                  relaxMoveNumOnStart: false,
                  isStaleBranch: false,
                });
              }
            }
          }
        }
      }

      // D. Parent anchor
      if (parentPos && ctx.parentNodeId && ctx.parentFen) {
        if (tok.explicitMoveNum !== undefined) {
          if (moveNumMatchesPos(tok, parentPos)) {
            const played = tryPlayTokenOnPos(parentPos, tok);
            if (played) {
              candidates.push({
                priority: 58,
                kind: 'parent',
                branch: null,
                forkIdx: -1,
                anchorKind: 'parent',
                anchorNodeId: ctx.parentNodeId,
                anchorFen: ctx.parentFen,
                startPos: parentPos,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: false,
              });
            }
          }
        } else if (canUnnumberedMatchAnchor(parentPos, tok, tokenIdx, beforeSlice)) {
          if (moveNumMatchesPos(tok, parentPos)) {
            const played = tryPlayTokenOnPos(parentPos, tok);
            if (played) {
              candidates.push({
                priority: 54,
                kind: 'parent',
                branch: null,
                forkIdx: -1,
                anchorKind: 'parent',
                anchorNodeId: ctx.parentNodeId,
                anchorFen: ctx.parentFen,
                startPos: parentPos,
                firstPlay: played,
                relaxMoveNumOnStart: false,
                isStaleBranch: false,
              });
            }
          }
        }
      }

      // E. Ancestor anchors (explicit move numbers or leading ellipsis)
      if (tok.explicitMoveNum !== undefined || tok.hasLeadingEllipsis) {
        for (const anc of ancestors) {
          if (!moveNumMatchesPos(tok, anc.pos)) continue;
          const played = tryPlayTokenOnPos(anc.pos, tok);
          if (!played) continue;
          candidates.push({
            priority: 46,
            kind: 'ancestor',
            branch: null,
            forkIdx: -1,
            anchorKind: 'ancestor',
            anchorNodeId: anc.nodeId,
            anchorFen: anc.fen,
            startPos: anc.pos,
            firstPlay: played,
            relaxMoveNumOnStart: false,
            isStaleBranch: false,
          });
          break;
        }
      }

      // F2. Threat-list null-move fallback on recent branches for unambiguous SAN (e.g. `14.Kb1 Rc8 ... e4, Na4 and even Rxc3`)
      if (
        candidates.length === 0 &&
        isUnambiguousSan(tok.sanBody) &&
        /\b(?:and|or)\s+(?:even\s+|also\s+)?$|,\s*$/i.test(beforeSlice)
      ) {
        for (let bi = branches.length - 1; bi >= recentStart; bi--) {
          const br = branches[bi]!;
          if (br.closed) continue;
          const nullStep = makeNullStep(br.endPos);
          if (!nullStep) continue;
          const nullPlayed = tryPlayTokenOnPos(nullStep.nextPos, tok);
          if (!nullPlayed) continue;
          candidates.push({
            priority: 42,
            kind: 'branch-null',
            branch: br,
            forkIdx: -1,
            anchorKind: br.anchorKind,
            anchorNodeId: br.anchorNodeId,
            anchorFen: br.anchorFen,
            startPos: br.endPos,
            firstPlay: nullPlayed,
            nullStep,
            relaxMoveNumOnStart: false,
            isStaleBranch: false,
          });
          break;
        }
      }

      // F. Relaxed custom-FEN fallback when starting position fullmove === 1
      if (candidates.length === 0 && tok.explicitMoveNum !== undefined) {
        const relaxedCands: Array<{
          kind: 'current' | 'parent';
          id: string;
          fen: string;
          pos: Chess;
        }> = [];
        if (anchorPos && anchorPos.fullmoves === 1) {
          relaxedCands.push({ kind: 'current', id: ctx.anchorNodeId, fen: ctx.anchorFen, pos: anchorPos });
        }
        if (parentPos && ctx.parentNodeId && ctx.parentFen && parentPos.fullmoves === 1) {
          relaxedCands.push({ kind: 'parent', id: ctx.parentNodeId, fen: ctx.parentFen, pos: parentPos });
        }
        for (const cand of relaxedCands) {
          if (posTurnChar(cand.pos) !== tok.explicitTurn) continue;
          const played = tryPlayTokenOnPos(cand.pos, tok);
          if (!played) continue;
          if (tokenIdx + 1 < tokens.length) {
            const nextTok = tokens[tokenIdx + 1]!;
            const gap = displayText.slice(tok.end, nextTok.start);
            if (/^\s+$/.test(gap) && tryPlayTokenOnPos(played.nextPos, nextTok)) {
              candidates.push({
                priority: 40,
                kind: 'relaxed',
                branch: null,
                forkIdx: -1,
                anchorKind: cand.kind,
                anchorNodeId: cand.id,
                anchorFen: cand.fen,
                startPos: cand.pos,
                firstPlay: played,
                relaxMoveNumOnStart: true,
                isStaleBranch: false,
              });
              break;
            }
          }
        }
      }
    }

    if (candidates.length === 0) {
      if (tok.explicitMoveNum !== undefined) {
        failedNumberedMoveOffset = tok.end;
      }
      tokenIdx++;
      continue;
    }

    // Disambiguate with lookahead when multiple candidates exist
    let chosen = candidates[0]!;
    if (candidates.length > 1) {
      let bestScore = -1;
      let bestPriority = -999;
      for (const cand of candidates) {
        const laScore = countLookaheadMoves(cand.firstPlay.nextPos, displayText, tokens, tokenIdx + 1, 3);
        const effPriority = cand.isStaleBranch ? Math.min(cand.priority, 30) : cand.priority;
        if (
          laScore > bestScore ||
          (laScore === bestScore && effPriority > bestPriority)
        ) {
          bestScore = laScore;
          bestPriority = effPriority;
          chosen = cand;
        }
      }
    }

    // Flush plain text before this line segment
    if (tok.start > cursor) {
      segments.push({ type: 'text', text: displayText.slice(cursor, tok.start) });
    }

    // Resolve branch (continue existing, fork prefix, or start new)
    let branch: ActiveBranch;
    if (chosen.kind === 'branch-end' || chosen.kind === 'branch-null') {
      branch = chosen.branch!;
    } else if (chosen.kind === 'branch-fork') {
      const parentBr = chosen.branch!;
      const keepLen = chosen.forkIdx + 1;
      branch = {
        id: `${ctx.anchorNodeId}:cl:${branchSeq++}`,
        anchorKind: parentBr.anchorKind,
        anchorNodeId: parentBr.anchorNodeId,
        anchorFen: parentBr.anchorFen,
        steps: parentBr.steps.slice(0, keepLen),
        positions: parentBr.positions.slice(0, keepLen),
        endPos: parentBr.positions[chosen.forkIdx]!,
        lastEndOffset: tok.start,
        startOffsets: [],
        scopeId: currentScopeId,
        closed: false,
      };
    } else {
      branch = {
        id: `${ctx.anchorNodeId}:cl:${branchSeq++}`,
        anchorKind: chosen.anchorKind,
        anchorNodeId: chosen.anchorNodeId,
        anchorFen: chosen.anchorFen,
        steps: [],
        positions: [],
        endPos: chosen.startPos,
        lastEndOffset: tok.start,
        startOffsets: [],
        scopeId: currentScopeId,
        closed: false,
      };
    }

    const chips: CommentLineMoveChip[] = [];

    if (chosen.nullStep) {
      branch.steps.push(chosen.nullStep.step);
      branch.positions.push(chosen.nullStep.nextPos);
    }

    const firstStepIdx = branch.steps.length;
    const moveNumOffset =
      chosen.relaxMoveNumOnStart && tok.explicitMoveNum !== undefined
        ? tok.explicitMoveNum - chosen.firstPlay.step.fullmove
        : 0;

    branch.steps.push(chosen.firstPlay.step);
    branch.positions.push(chosen.firstPlay.nextPos);
    chips.push({
      stepIndex: firstStepIdx,
      label: formatChipLabel(
        moveNumOffset
          ? { ...chosen.firstPlay.step, fullmove: chosen.firstPlay.step.fullmove + moveNumOffset }
          : chosen.firstPlay.step,
        tok.explicitMoveNum !== undefined ||
          tok.hasLeadingEllipsis ||
          chosen.firstPlay.step.isWhite ||
          firstStepIdx === 0,
        tok.nagStr,
      ),
      fen: chosen.firstPlay.step.fen,
      san: chosen.firstPlay.step.san,
      uci: chosen.firstPlay.step.uci,
      isNullMove: chosen.firstPlay.step.isNullMove,
      nags: chosen.firstPlay.step.nags,
    });

    // Greedy contiguous legal continuation
    let runPos = chosen.firstPlay.nextPos;
    let runEnd = tok.end;
    let nextIdx = tokenIdx + 1;

    while (nextIdx < tokens.length) {
      const nTok = tokens[nextIdx]!;
      const gap = displayText.slice(runEnd, nTok.start);
      const isGluedNext = gap === '' && (nTok.explicitMoveNum !== undefined || /^[KQRBN]/.test(nTok.sanBody));
      if (!/^\s+$/.test(gap) && !isGluedNext) break;

      if (nTok.explicitMoveNum !== undefined) {
        const expectedFullmove = runPos.fullmoves + moveNumOffset;
        if (nTok.explicitMoveNum !== expectedFullmove || nTok.explicitTurn !== posTurnChar(runPos)) {
          break;
        }
      } else if (nTok.hasLeadingEllipsis && posTurnChar(runPos) !== 'b') {
        break;
      }

      const played = tryPlayTokenOnPos(runPos, nTok);
      if (!played) break;

      const stepIndex = branch.steps.length;
      branch.steps.push(played.step);
      branch.positions.push(played.nextPos);
      chips.push({
        stepIndex,
        label: formatChipLabel(
          moveNumOffset
            ? { ...played.step, fullmove: played.step.fullmove + moveNumOffset }
            : played.step,
          nTok.explicitMoveNum !== undefined || nTok.hasLeadingEllipsis || played.step.isWhite,
          nTok.nagStr,
        ),
        fen: played.step.fen,
        san: played.step.san,
        uci: played.step.uci,
        isNullMove: played.step.isNullMove,
        nags: played.step.nags,
      });

      runPos = played.nextPos;
      runEnd = nTok.end;
      nextIdx++;
    }

    branch.endPos = runPos;
    branch.lastEndOffset = runEnd;
    if (chosen.kind !== 'branch-end' && chosen.kind !== 'branch-null') {
      branches.push(branch);
    }

    const segIndex = segments.length;
    branch.startOffsets.push({ segIndex, start: tok.start, end: runEnd });
    segments.push({
      type: 'line',
      id: `${branch.id}:${segIndex}`,
      anchorKind: branch.anchorKind,
      anchorNodeId: branch.anchorNodeId,
      anchorFen: branch.anchorFen,
      steps: branch.steps,
      chips,
    });

    // Clear failed barrier once we successfully matched past it
    if (failedNumberedMoveOffset >= 0 && tok.start >= failedNumberedMoveOffset) {
      failedNumberedMoveOffset = -1;
    }

    cursor = runEnd;
    tokenIdx = nextIdx;
  }

  if (cursor < displayText.length) {
    segments.push({ type: 'text', text: displayText.slice(cursor) });
  }

  // Post-pass: revert null-only branches and single-move self-references back to plain text
  const ancestorPlayedSanById = new Map<string, string>();
  if (ctx.parentNodeId && ctx.anchorSan) {
    ancestorPlayedSanById.set(ctx.parentNodeId, ctx.anchorSan);
  }
  if (ctx.ancestors) {
    for (let i = 0; i < ctx.ancestors.length; i++) {
      const anc = ctx.ancestors[i]!;
      const childSan = i === 0 ? ctx.anchorSan : ctx.ancestors[i - 1]!.san;
      if (childSan && !ancestorPlayedSanById.has(anc.nodeId)) {
        ancestorPlayedSanById.set(anc.nodeId, childSan);
      }
    }
  }

  for (const br of branches) {
    const hasRealMove = br.steps.some((s) => !s.isNullMove);
    const isParentSelfRef =
      br.anchorKind === 'parent' &&
      br.steps.length === 1 &&
      Boolean(ctx.anchorSan) &&
      br.steps[0]!.san === ctx.anchorSan;
    const isAncestorSelfRef =
      br.anchorKind === 'ancestor' &&
      br.steps.length === 1 &&
      ancestorPlayedSanById.get(br.anchorNodeId) === br.steps[0]!.san;

    if (!hasRealMove || isParentSelfRef || isAncestorSelfRef) {
      for (const ref of br.startOffsets) {
        segments[ref.segIndex] = {
          type: 'text',
          text: displayText.slice(ref.start, ref.end),
        };
      }
    }
  }

  const result = coalesceTextSegments(segments);
  cacheSet(cacheKey, result);
  return result;
}
