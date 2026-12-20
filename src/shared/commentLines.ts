import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan, parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';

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
  anchorKind: 'current' | 'parent';
  anchorNodeId: string;
  steps: CommentLineStep[];
  chips: CommentLineMoveChip[];
}

export interface CommentTextSegment {
  type: 'text';
  text: string;
}

export type CommentSegment = CommentTextSegment | CommentLineSegment;

export interface ParseCommentLinesContext {
  anchorNodeId: string;
  anchorFen: string;
  anchorSan?: string;
  parentNodeId?: string | null;
  parentFen?: string | null;
}

interface ParsedMoveToken {
  start: number;
  end: number;
  raw: string;
  explicitMoveNum?: number;
  explicitTurn?: 'w' | 'b';
  sanBody: string;
  isNullMove: boolean;
  nagStr: string;
  nags: number[];
}

interface ActiveBranch {
  id: string;
  anchorKind: 'current' | 'parent';
  anchorNodeId: string;
  steps: CommentLineStep[];
  endPos: Chess;
  lastEndOffset: number;
  startOffsets: Array<{ segIndex: number; start: number; end: number }>;
}

const FAST_MOVE_HINT_RE =
  /\d+\s*\.|(?:O-O|0-0)|(?:[KQRBN][a-h1-8]?x?[a-h][1-8])|(?:[a-h]x[a-h][1-8])/;

const SQUARE_REF_BEFORE_RE =
  /\b(?:on|at|to|from|via|square|squares|pawn|pawns|diagonal|file|rank)\s*$/i;

const SENTENCE_BREAK_RE = /[;]|[.!?](?:\s|$)/;

const MOVE_TOKEN_RE =
  /(?:(\d{1,3})\s*(\.{2,3}|\.\s*\.{3}|\.(?!\.))\s*)?(O-O-O|O-O|0-0-0|0-0|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=[QRBN])?|--)(?:([+#])|)(?:(\s*)(!!|\?\?|!\?|\?!|!|\?))?/g;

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

function posTurnChar(pos: Chess): 'w' | 'b' {
  return pos.turn === 'white' ? 'w' : 'b';
}

function tryPlayTokenOnPos(
  pos: Chess,
  token: ParsedMoveToken,
): { step: CommentLineStep; nextPos: Chess } | null {
  const fullmove = pos.fullmoves;
  const isWhite = pos.turn === 'white';

  if (token.isNullMove) {
    if (token.explicitMoveNum === undefined) return null;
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

function isWordBoundaryBefore(text: string, idx: number, hasMoveNum: boolean): boolean {
  if (idx === 0) return true;
  const prev = text[idx - 1]!;
  if (hasMoveNum) {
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
    const coreSan = m[3]!;
    const checkChar = m[4] ?? '';
    const nagWs = m[5] ?? '';
    const rawNag = m[6] ?? '';

    const hasMoveNum = Boolean(numStr && dotsStr);
    const isNullMove = coreSan === '--';
    if (isNullMove && !hasMoveNum) {
      continue;
    }

    if (!isWordBoundaryBefore(text, start, hasMoveNum)) {
      continue;
    }

    // Check boundary right after SAN body (+ optional check symbol)
    const sanEnd =
      start +
      (numStr ? numStr.length : 0) +
      (dotsStr ? dotsStr.length : 0) +
      (m[0].indexOf(coreSan, (numStr?.length ?? 0) + (dotsStr?.length ?? 0)) -
        ((numStr?.length ?? 0) + (dotsStr?.length ?? 0))) +
      coreSan.length +
      checkChar.length;

    // Safer exact end calculation: match length minus optional nagWs + rawNag
    const sanOnlyEnd = start + m[0].length - nagWs.length - rawNag.length;
    const exactSanEnd = Math.max(sanEnd, sanOnlyEnd);

    if (!isWordBoundaryAfter(text, exactSanEnd)) {
      continue;
    }

    let end = exactSanEnd;
    let nagStr = '';
    const nags: number[] = [];

    if (rawNag) {
      const nagCode = NAG_MAP[rawNag];
      if (nagCode !== undefined) {
        // Attach NAG if immediately adjacent OR separated by spaces (e.g. `10...Bf6 !?`, `15...Qxd5 ?`)
        const nagEnd = exactSanEnd + nagWs.length + rawNag.length;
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
      ? dotsStr!.includes('..') || /\.\s+\./.test(dotsStr!)
        ? 'b'
        : 'w'
      : undefined;

    tokens.push({
      start,
      end,
      raw: text.slice(start, end),
      explicitMoveNum,
      explicitTurn,
      sanBody: `${coreSan}${checkChar}`,
      isNullMove,
      nagStr,
      nags,
    });

    // Advance regex index past the actually consumed token end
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
  if (token.explicitMoveNum === undefined) return true;
  return pos.fullmoves === token.explicitMoveNum && posTurnChar(pos) === token.explicitTurn;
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
      // Must be separated only by whitespace (or optional paren/comma? No, whitespace only)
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

export function parseCommentWithLines(
  rawText: string,
  ctx: ParseCommentLinesContext,
): CommentSegment[] {
  if (!rawText) return [];
  if (!FAST_MOVE_HINT_RE.test(rawText)) {
    return [{ type: 'text', text: rawText }];
  }

  const cacheKey = `${ctx.anchorNodeId}|${ctx.anchorFen}|${ctx.anchorSan ?? ''}|${ctx.parentNodeId ?? ''}|${ctx.parentFen ?? ''}|${rawText}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const anchorPos = parseChessFromFen(ctx.anchorFen);
  const parentPos = ctx.parentNodeId ? parseChessFromFen(ctx.parentFen) : null;

  if (!anchorPos && !parentPos) {
    const fallback: CommentSegment[] = [{ type: 'text', text: rawText }];
    cacheSet(cacheKey, fallback);
    return fallback;
  }

  const tokens = tokenizeMoveCandidates(rawText);
  if (tokens.length === 0) {
    const fallback: CommentSegment[] = [{ type: 'text', text: rawText }];
    cacheSet(cacheKey, fallback);
    return fallback;
  }

  const segments: CommentSegment[] = [];
  const branches: ActiveBranch[] = [];
  let cursor = 0;
  let tokenIdx = 0;
  let branchSeq = 0;

  while (tokenIdx < tokens.length) {
    const tok = tokens[tokenIdx]!;
    const beforeSlice = rawText.slice(Math.max(0, tok.start - 24), tok.start);

    let matchedBranch: ActiveBranch | null = null;
    let matchedAnchorKind: 'current' | 'parent' = 'current';
    let matchedAnchorNodeId = ctx.anchorNodeId;
    let matchedPos: Chess | null = null;
    let firstPlay: { step: CommentLineStep; nextPos: Chess } | null = null;
    let relaxMoveNumOnStart = false;

    // 1. Check recent active branches (most recent first, up to last 6)
    const recentStart = Math.max(0, branches.length - 6);
    for (let bi = branches.length - 1; bi >= recentStart; bi--) {
      const br = branches[bi]!;
      const between = rawText.slice(br.lastEndOffset, tok.start);
      if (tok.explicitMoveNum !== undefined) {
        if (moveNumMatchesPos(tok, br.endPos)) {
          const played = tryPlayTokenOnPos(br.endPos, tok);
          if (played) {
            matchedBranch = br;
            matchedAnchorKind = br.anchorKind;
            matchedAnchorNodeId = br.anchorNodeId;
            matchedPos = br.endPos;
            firstPlay = played;
            break;
          }
        }
      } else if (
        countInterveningWords(between) <= 4 &&
        !hasSentenceBreak(between) &&
        !SQUARE_REF_BEFORE_RE.test(beforeSlice)
      ) {
        const played = tryPlayTokenOnPos(br.endPos, tok);
        if (played) {
          matchedBranch = br;
          matchedAnchorKind = br.anchorKind;
          matchedAnchorNodeId = br.anchorNodeId;
          matchedPos = br.endPos;
          firstPlay = played;
          break;
        }
      }
    }

    // 2. Check current anchor
    if (!firstPlay && anchorPos) {
      if (tok.explicitMoveNum !== undefined) {
        if (moveNumMatchesPos(tok, anchorPos)) {
          const played = tryPlayTokenOnPos(anchorPos, tok);
          if (played) {
            matchedAnchorKind = 'current';
            matchedAnchorNodeId = ctx.anchorNodeId;
            matchedPos = anchorPos;
            firstPlay = played;
          }
        }
      } else if (!SQUARE_REF_BEFORE_RE.test(beforeSlice)) {
        const contiguous = countContiguousLegalFromPos(anchorPos, tokens, tokenIdx);
        // Only start unnumbered line at anchor if >= 2 contiguous legal moves
        if (contiguous >= 2 && isStrictlyWhitespaceSeparated(rawText, tokens, tokenIdx, tokenIdx + 1)) {
          const played = tryPlayTokenOnPos(anchorPos, tok);
          if (played) {
            matchedAnchorKind = 'current';
            matchedAnchorNodeId = ctx.anchorNodeId;
            matchedPos = anchorPos;
            firstPlay = played;
          }
        }
      }
    }

    // 3. Check parent anchor
    if (!firstPlay && parentPos && ctx.parentNodeId) {
      if (tok.explicitMoveNum !== undefined) {
        if (moveNumMatchesPos(tok, parentPos)) {
          const played = tryPlayTokenOnPos(parentPos, tok);
          if (played) {
            matchedAnchorKind = 'parent';
            matchedAnchorNodeId = ctx.parentNodeId;
            matchedPos = parentPos;
            firstPlay = played;
          }
        }
      } else if (!SQUARE_REF_BEFORE_RE.test(beforeSlice)) {
        const contiguous = countContiguousLegalFromPos(parentPos, tokens, tokenIdx);
        if (contiguous >= 2 && isStrictlyWhitespaceSeparated(rawText, tokens, tokenIdx, tokenIdx + 1)) {
          const played = tryPlayTokenOnPos(parentPos, tok);
          if (played) {
            matchedAnchorKind = 'parent';
            matchedAnchorNodeId = ctx.parentNodeId;
            matchedPos = parentPos;
            firstPlay = played;
          }
        }
      }
    }

    // 4. Relaxed custom-FEN fallback when starting position fullmove === 1
    if (!firstPlay && tok.explicitMoveNum !== undefined) {
      const candidates: Array<{
        kind: 'current' | 'parent';
        id: string;
        pos: Chess;
      }> = [];
      if (anchorPos && anchorPos.fullmoves === 1) {
        candidates.push({ kind: 'current', id: ctx.anchorNodeId, pos: anchorPos });
      }
      if (parentPos && ctx.parentNodeId && parentPos.fullmoves === 1) {
        candidates.push({ kind: 'parent', id: ctx.parentNodeId, pos: parentPos });
      }
      for (const cand of candidates) {
        if (posTurnChar(cand.pos) !== tok.explicitTurn) continue;
        const played = tryPlayTokenOnPos(cand.pos, tok);
        if (!played) continue;
        // Require at least 2 consecutive legal moves
        if (tokenIdx + 1 < tokens.length) {
          const nextTok = tokens[tokenIdx + 1]!;
          const gap = rawText.slice(tok.end, nextTok.start);
          if (/^\s+$/.test(gap)) {
            const nextPlayed = tryPlayTokenOnPos(played.nextPos, nextTok);
            if (nextPlayed) {
              matchedAnchorKind = cand.kind;
              matchedAnchorNodeId = cand.id;
              matchedPos = cand.pos;
              firstPlay = played;
              relaxMoveNumOnStart = true;
              break;
            }
          }
        }
      }
    }

    if (!firstPlay || !matchedPos) {
      tokenIdx++;
      continue;
    }

    // Flush plain text before this line segment
    if (tok.start > cursor) {
      segments.push({ type: 'text', text: rawText.slice(cursor, tok.start) });
    }

    const branch: ActiveBranch =
      matchedBranch ?? {
        id: `${ctx.anchorNodeId}:cl:${branchSeq++}`,
        anchorKind: matchedAnchorKind,
        anchorNodeId: matchedAnchorNodeId,
        steps: [],
        endPos: matchedPos,
        lastEndOffset: tok.start,
        startOffsets: [],
      };

    const startStepIdx = branch.steps.length;
    const chips: CommentLineMoveChip[] = [];

    // Consume first matched move + greedy contiguous legal continuation
    let runPos = firstPlay.nextPos;
    let runEnd = tok.end;
    const moveNumOffset =
      relaxMoveNumOnStart && tok.explicitMoveNum !== undefined
        ? tok.explicitMoveNum - firstPlay.step.fullmove
        : 0;

    branch.steps.push(firstPlay.step);
    chips.push({
      stepIndex: startStepIdx,
      label: formatChipLabel(
        moveNumOffset ? { ...firstPlay.step, fullmove: firstPlay.step.fullmove + moveNumOffset } : firstPlay.step,
        tok.explicitMoveNum !== undefined || firstPlay.step.isWhite || startStepIdx === 0,
        tok.nagStr,
      ),
      fen: firstPlay.step.fen,
      san: firstPlay.step.san,
      uci: firstPlay.step.uci,
      isNullMove: firstPlay.step.isNullMove,
      nags: firstPlay.step.nags,
    });

    let nextIdx = tokenIdx + 1;
    while (nextIdx < tokens.length) {
      const nTok = tokens[nextIdx]!;
      const gap = rawText.slice(runEnd, nTok.start);
      if (!/^\s+$/.test(gap)) break;

      if (nTok.explicitMoveNum !== undefined) {
        const expectedFullmove = runPos.fullmoves + moveNumOffset;
        if (nTok.explicitMoveNum !== expectedFullmove || nTok.explicitTurn !== posTurnChar(runPos)) {
          break;
        }
      }

      const played = tryPlayTokenOnPos(runPos, nTok);
      if (!played) break;

      const stepIndex = branch.steps.length;
      branch.steps.push(played.step);
      chips.push({
        stepIndex,
        label: formatChipLabel(
          moveNumOffset
            ? { ...played.step, fullmove: played.step.fullmove + moveNumOffset }
            : played.step,
          nTok.explicitMoveNum !== undefined || played.step.isWhite,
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
    if (!matchedBranch) {
      branches.push(branch);
    }

    const segIndex = segments.length;
    branch.startOffsets.push({ segIndex, start: tok.start, end: runEnd });
    segments.push({
      type: 'line',
      id: `${branch.id}:${segIndex}`,
      anchorKind: branch.anchorKind,
      anchorNodeId: branch.anchorNodeId,
      steps: branch.steps,
      chips,
    });

    cursor = runEnd;
    tokenIdx = nextIdx;
  }

  if (cursor < rawText.length) {
    segments.push({ type: 'text', text: rawText.slice(cursor) });
  }

  // Post-pass: revert null-only branches and single-move self-references back to plain text
  for (const br of branches) {
    const hasRealMove = br.steps.some((s) => !s.isNullMove);
    const isSelfRef =
      br.anchorKind === 'parent' &&
      br.steps.length === 1 &&
      Boolean(ctx.anchorSan) &&
      br.steps[0]!.san === ctx.anchorSan;

    if (!hasRealMove || isSelfRef) {
      for (const ref of br.startOffsets) {
        segments[ref.segIndex] = {
          type: 'text',
          text: rawText.slice(ref.start, ref.end),
        };
      }
    }
  }

  const result = coalesceTextSegments(segments);
  cacheSet(cacheKey, result);
  return result;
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
