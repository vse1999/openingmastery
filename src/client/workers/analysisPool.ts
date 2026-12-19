import { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { parseUci } from 'chessops/util';
import { normalizeCastlingUci } from '@shared/analysis';
import {
  MISTAKE_ALT_TOLERANCE_WIN_PCT,
  MISTAKE_UNIQUENESS_GAP_WIN_PCT,
  TIER0_MIN_DEPTH,
  TIER1_DEFAULT_NODES,
  TIER2_DEFAULT_NODES,
  TIER2_MAX_PLIES_PER_GAME,
  TIER2_TRIGGER_WIN_PCT_DROP,
  computeWinPctDrop,
  evalToClampedCp,
  evalToWinPct,
  getNodeBudgetForPosition,
  selectTier2CandidatePlies,
  type Tier1PlyCandidate,
} from '@shared/eval';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import { classifyMistakePosition } from '@shared/taggers';
import {
  SYSTEM_MISTAKES_COURSE_ID,
  type ParsedPlatformGame,
  type PlyEvalRecord,
  type Tier0EvalEntry,
} from '@shared/types';
import { api, runPool, type MistakeEventPayload } from '../api/client';
import {
  createScannerCheckpointer,
  type FlushBatchResult,
  type GameAnalysisCheckpoint,
  type ScannerCheckpointer,
} from '../api/scannerCheckpoints';

export interface EngineSearchInput {
  fen: string;
  nodes: number;
  multiPv?: number;
  hashMb?: number;
  signal?: AbortSignal;
}

export interface EnginePvLine {
  multipv: number;
  scoreCp: number | null;
  scoreMate: number | null;
  pvUci: string[];
}

export interface EngineSearchResult {
  lines: EnginePvLine[];
}

export type EngineRunner = (input: EngineSearchInput) => Promise<EngineSearchResult>;

export type FetchBookEvalsFn = (fens: string[]) => Promise<Record<string, Tier0EvalEntry>>;

export interface GameAnalysisProgress {
  gameId: string;
  completedPlies: number;
  totalPlies: number;
  phase: 'tier0' | 'tier1' | 'tier2' | 'done';
}

export interface RunGameAnalysisPoolOptions {
  games: readonly ParsedPlatformGame[];
  alreadyAnalyzedIds?: ReadonlySet<string>;
  tier1Nodes?: number;
  tier2Nodes?: number;
  tier2TriggerWinPctDrop?: number;
  workerCount?: number;
  checkpointer?: ScannerCheckpointer;
  onGameProgress?: (progress: GameAnalysisProgress) => void;
  onGameComplete?: (checkpoint: Omit<GameAnalysisCheckpoint, 'completedAt' | 'flushed'>) => void;
  onBatchFlushed?: (batch: FlushBatchResult) => void;
  signal?: AbortSignal;
  fetchBookEvals?: FetchBookEvalsFn;
  engineRunner?: EngineRunner;
}

export interface RunGameAnalysisPoolResult {
  analyzedCount: number;
  skippedCount: number;
  mistakesCount: number;
  aborted: boolean;
}

/**
 * Computes optimal Web Worker concurrency for client-side Stockfish analysis:
 * `min(max(1, hardwareConcurrency - 1), 4)`, capped at `2` on devices with `<= 4 GB` RAM.
 */
export function getOptimalWorkerCount(): number {
  if (typeof navigator === 'undefined') {
    return 1;
  }
  const hc = navigator.hardwareConcurrency || 2;
  let count = Math.min(Math.max(1, hc - 1), 4);
  const deviceMemory = (navigator as { deviceMemory?: number }).deviceMemory;
  if (deviceMemory !== undefined && deviceMemory <= 4) {
    count = Math.min(count, 2);
  }
  return count;
}

interface ParsedUciInfo {
  multipv: number;
  scoreCp: number | null;
  scoreMate: number | null;
  pvUci: string[];
}

function parseUciInfoLine(line: string, isBlackTurn: boolean): ParsedUciInfo | null {
  if (!line.startsWith('info ')) return null;
  const pvMatch = /\bpv\s+(.+)$/.exec(line);
  if (!pvMatch?.[1]) return null;

  const mpvMatch = /\bmultipv\s+(\d+)/.exec(line);
  const multipv = mpvMatch?.[1] ? Number.parseInt(mpvMatch[1], 10) : 1;

  let scoreCp: number | null = null;
  let scoreMate: number | null = null;
  const cpMatch = /\bscore cp\s+(-?\d+)/.exec(line);
  const mateMatch = /\bscore mate\s+(-?\d+)/.exec(line);
  if (cpMatch?.[1]) {
    const raw = Number.parseInt(cpMatch[1], 10);
    scoreCp = isBlackTurn ? -raw : raw;
  } else if (mateMatch?.[1]) {
    const raw = Number.parseInt(mateMatch[1], 10);
    scoreMate = isBlackTurn ? -raw : raw;
  } else {
    return null;
  }

  return {
    multipv,
    scoreCp,
    scoreMate,
    pvUci: pvMatch[1].trim().split(/\s+/),
  };
}

class StockfishWorkerSlot {
  private readonly worker: Worker;
  private readyPromise: Promise<void>;
  private currentHashMb: number | null = null;
  private currentMultiPv: number | null = null;

  constructor() {
    this.worker = new Worker('/stockfish/stockfish.js');
    this.readyPromise = new Promise<void>((resolve, reject) => {
      const onMsg = (e: MessageEvent<string>) => {
        if (typeof e.data === 'string' && e.data.trim() === 'uciok') {
          this.worker.removeEventListener('message', onMsg);
          resolve();
        }
      };
      this.worker.addEventListener('message', onMsg);
      this.worker.addEventListener('error', (err) => {
        reject(new Error(err.message || 'Stockfish worker error'));
      });
      this.worker.postMessage('uci');
    });
  }

  private waitForReadyOk(): Promise<void> {
    return new Promise<void>((resolve) => {
      const onMsg = (e: MessageEvent<string>) => {
        if (typeof e.data === 'string' && e.data.trim() === 'readyok') {
          this.worker.removeEventListener('message', onMsg);
          resolve();
        }
      };
      this.worker.addEventListener('message', onMsg);
      this.worker.postMessage('isready');
    });
  }

  async search(input: EngineSearchInput): Promise<EngineSearchResult> {
    if (input.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    await this.readyPromise;

    const hashMb = input.hashMb ?? 16;
    const multiPv = input.multiPv ?? 1;
    let optionsChanged = false;

    if (this.currentHashMb !== hashMb) {
      this.worker.postMessage(`setoption name Hash value ${hashMb}`);
      this.currentHashMb = hashMb;
      optionsChanged = true;
    }
    if (this.currentMultiPv !== multiPv) {
      this.worker.postMessage(`setoption name MultiPV value ${multiPv}`);
      this.currentMultiPv = multiPv;
      optionsChanged = true;
    }
    if (optionsChanged) {
      await this.waitForReadyOk();
    }

    const isBlackTurn = input.fen.split(' ')[1] === 'b';
    const byMpv = new Map<number, EnginePvLine>();

    return new Promise<EngineSearchResult>((resolve, reject) => {
      const cleanup = () => {
        this.worker.removeEventListener('message', onMsg);
        input.signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        this.worker.postMessage('stop');
        cleanup();
        reject(new DOMException('Aborted', 'AbortError'));
      };

      const onMsg = (e: MessageEvent<string>) => {
        if (typeof e.data !== 'string') return;
        const line = e.data.trim();
        if (line.startsWith('info ')) {
          const parsed = parseUciInfoLine(line, isBlackTurn);
          if (parsed) {
            byMpv.set(parsed.multipv, parsed);
          }
        } else if (line.startsWith('bestmove ')) {
          cleanup();
          const lines = Array.from(byMpv.values()).sort((a, b) => a.multipv - b.multipv);
          resolve({ lines });
        }
      };

      input.signal?.addEventListener('abort', onAbort, { once: true });
      this.worker.addEventListener('message', onMsg);
      this.worker.postMessage(`position fen ${input.fen}`);
      this.worker.postMessage(`go nodes ${input.nodes}`);
    });
  }

  terminate(): void {
    this.worker.terminate();
  }
}

function createBrowserStockfishRunner(workerCount: number): {
  run: EngineRunner;
  dispose: () => void;
} {
  const slots = Array.from({ length: Math.max(1, workerCount) }, () => new StockfishWorkerSlot());
  const idle: StockfishWorkerSlot[] = [...slots];
  const waiters: Array<(slot: StockfishWorkerSlot) => void> = [];

  const acquire = (): Promise<StockfishWorkerSlot> => {
    const next = idle.shift();
    if (next) return Promise.resolve(next);
    return new Promise<StockfishWorkerSlot>((resolve) => {
      waiters.push(resolve);
    });
  };

  const release = (slot: StockfishWorkerSlot) => {
    const waiter = waiters.shift();
    if (waiter) {
      waiter(slot);
    } else {
      idle.push(slot);
    }
  };

  return {
    async run(input: EngineSearchInput): Promise<EngineSearchResult> {
      const slot = await acquire();
      try {
        return await slot.search(input);
      } finally {
        release(slot);
      }
    },
    dispose() {
      for (const slot of slots) {
        slot.terminate();
      }
    },
  };
}

interface PositionEvalState {
  ply: number;
  fen: string;
  fenKey: string;
  tier: 0 | 1 | 2;
  scoreCp: number | null;
  scoreMate: number | null;
  bestUci?: string;
  pvUci?: string[];
  multiPv?: PlyEvalRecord['multiPv'];
}

const BOOK_EVAL_BATCH_SIZE = 50;

async function defaultFetchBookEvals(fens: string[]): Promise<Record<string, Tier0EvalEntry>> {
  const merged: Record<string, Tier0EvalEntry> = {};
  for (let i = 0; i < fens.length; i += BOOK_EVAL_BATCH_SIZE) {
    const slice = fens.slice(i, i + BOOK_EVAL_BATCH_SIZE);
    const res = await api.getBookEvals(slice);
    Object.assign(merged, res.evals);
  }
  return merged;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function buildPositionsForGame(movesUci: readonly string[]): Array<{
  ply: number;
  fen: string;
  fenKey: string;
  playedUciFromHere?: string;
}> {
  const pos = Chess.default();
  const positions: Array<{
    ply: number;
    fen: string;
    fenKey: string;
    playedUciFromHere?: string;
  }> = [];

  const startFen = makeFen(pos.toSetup());
  positions.push({
    ply: 0,
    fen: startFen,
    fenKey: normalizeFenKey(startFen),
  });

  for (let i = 0; i < movesUci.length; i++) {
    const rawUci = movesUci[i]!;
    const currentFen = positions[positions.length - 1]!.fen;
    const normUci = normalizeCastlingUci(currentFen, rawUci);
    const move = parseUci(normUci);
    if (!move || !pos.isLegal(move)) break;
    positions[positions.length - 1]!.playedUciFromHere = normUci;
    pos.play(move);
    const nextFen = makeFen(pos.toSetup());
    positions.push({
      ply: i + 1,
      fen: nextFen,
      fenKey: normalizeFenKey(nextFen),
    });
  }

  return positions;
}

export async function runGameAnalysisPool(
  options: RunGameAnalysisPoolOptions,
): Promise<RunGameAnalysisPoolResult> {
  const {
    games,
    tier1Nodes = TIER1_DEFAULT_NODES,
    tier2Nodes = TIER2_DEFAULT_NODES,
    tier2TriggerWinPctDrop = TIER2_TRIGGER_WIN_PCT_DROP,
    onGameProgress,
    onGameComplete,
    onBatchFlushed,
    signal,
    fetchBookEvals = defaultFetchBookEvals,
  } = options;

  const workerCount = options.workerCount ?? getOptimalWorkerCount();
  const checkpointer =
    options.checkpointer ??
    createScannerCheckpointer({
      flushBatchSize: 10,
      onFlush: onBatchFlushed,
    });

  const sortedGames = [...games].sort((a, b) => b.endTime - a.endTime);
  const completedIds = await checkpointer.getCompletedGameIds();
  const pendingGames = sortedGames.filter(
    (g) => !completedIds.has(g.id) && !options.alreadyAnalyzedIds?.has(g.id),
  );

  if (pendingGames.length === 0) {
    return {
      analyzedCount: 0,
      skippedCount: games.length,
      mistakesCount: 0,
      aborted: Boolean(signal?.aborted),
    };
  }

  const effectiveWorkers = Math.min(Math.max(1, workerCount), pendingGames.length);

  let ownRunner: ReturnType<typeof createBrowserStockfishRunner> | null = null;
  const runEngine: EngineRunner =
    options.engineRunner ??
    (() => {
      ownRunner = createBrowserStockfishRunner(effectiveWorkers);
      return ownRunner.run;
    })();

  let analyzedCount = 0;
  let mistakesCount = 0;
  let aborted = false;
  const bookEvalCache = new Map<string, Tier0EvalEntry | null>();
  const inFlightBookFens = new Map<string, Promise<void>>();

  try {
    await runPool(pendingGames, effectiveWorkers, async (game) => {
      if (signal?.aborted) {
        aborted = true;
        return;
      }

      const positions = buildPositionsForGame(game.movesUci);
      if (positions.length <= 1) {
        const emptyCheckpoint: Omit<GameAnalysisCheckpoint, 'completedAt' | 'flushed'> = {
          gameId: game.id,
          analysisVersion: 1,
          maxAdvantageCp: null,
          minAdvantageCp: null,
          plies: [],
          mistakes: [],
        };
        await checkpointer.recordGame(emptyCheckpoint);
        onGameComplete?.(emptyCheckpoint);
        analyzedCount++;
        return;
      }

      const totalPlies = positions.length - 1;
      onGameProgress?.({
        gameId: game.id,
        completedPlies: 0,
        totalPlies,
        phase: 'tier0',
      });

      let bookEvals: Record<string, Tier0EvalEntry> = {};
      try {
        const openingFens = Array.from(
          new Set(positions.filter((p) => p.ply <= 24).map((p) => p.fenKey)),
        );
        if (openingFens.length > 0) {
          const pendingPromises: Promise<void>[] = [];
          const missingFens: string[] = [];
          for (const fk of openingFens) {
            if (bookEvalCache.has(fk)) continue;
            const inflight = inFlightBookFens.get(fk);
            if (inflight) {
              pendingPromises.push(inflight);
            } else {
              missingFens.push(fk);
            }
          }

          if (missingFens.length > 0) {
            const batchPromise = (async () => {
              try {
                const fetched = await fetchBookEvals(missingFens);
                for (const fk of missingFens) {
                  bookEvalCache.set(fk, fetched[fk] ?? null);
                }
              } finally {
                for (const fk of missingFens) {
                  inFlightBookFens.delete(fk);
                }
              }
            })();
            for (const fk of missingFens) {
              inFlightBookFens.set(fk, batchPromise);
            }
            pendingPromises.push(batchPromise);
          }

          if (pendingPromises.length > 0) {
            await Promise.all(pendingPromises);
          }

          for (const fk of openingFens) {
            const entry = bookEvalCache.get(fk);
            if (entry) bookEvals[fk] = entry;
          }
        }
      } catch {
        bookEvals = {};
      }

      const posEvals: PositionEvalState[] = [];
      let prevClampedCp: number | null = null;
      let maxAdvantageCp: number | null = null;
      let minAdvantageCp: number | null = null;

      for (let idx = 0; idx < positions.length; idx++) {
        if (signal?.aborted) {
          aborted = true;
          return;
        }
        const pos = positions[idx]!;
        const book = bookEvals[pos.fenKey];
        if (book && book.depth >= TIER0_MIN_DEPTH) {
          const clampedCp = evalToClampedCp(book.cp, book.mate);
          prevClampedCp = clampedCp;
          const userCp = game.playerColor === 'white' ? clampedCp : -clampedCp;
          maxAdvantageCp = maxAdvantageCp === null ? userCp : Math.max(maxAdvantageCp, userCp);
          minAdvantageCp = minAdvantageCp === null ? userCp : Math.min(minAdvantageCp, userCp);
          posEvals.push({
            ply: pos.ply,
            fen: pos.fen,
            fenKey: pos.fenKey,
            tier: 0,
            scoreCp: clampedCp,
            scoreMate: book.mate,
          });
        } else {
          const budget = getNodeBudgetForPosition(tier1Nodes, prevClampedCp);
          let searchRes: EngineSearchResult;
          try {
            searchRes = await runEngine({
              fen: pos.fen,
              nodes: budget,
              multiPv: 1,
              hashMb: 16,
              signal,
            });
          } catch (err) {
            if (isAbortError(err)) {
              aborted = true;
              return;
            }
            throw err;
          }
          const top = searchRes.lines[0];
          const clampedCp = evalToClampedCp(top?.scoreCp ?? 0, top?.scoreMate ?? null);
          prevClampedCp = clampedCp;
          const userCp = game.playerColor === 'white' ? clampedCp : -clampedCp;
          maxAdvantageCp = maxAdvantageCp === null ? userCp : Math.max(maxAdvantageCp, userCp);
          minAdvantageCp = minAdvantageCp === null ? userCp : Math.min(minAdvantageCp, userCp);
          posEvals.push({
            ply: pos.ply,
            fen: pos.fen,
            fenKey: pos.fenKey,
            tier: 1,
            scoreCp: clampedCp,
            scoreMate: top?.scoreMate ?? null,
            bestUci: top?.pvUci[0],
            pvUci: top?.pvUci,
          });
        }

        if (idx > 0) {
          onGameProgress?.({
            gameId: game.id,
            completedPlies: idx,
            totalPlies,
            phase: 'tier1',
          });
        }
      }

      // Build Tier 1 ply candidates
      const plyRecords: PlyEvalRecord[] = [];
      const tier1Candidates: Tier1PlyCandidate[] = [];

      for (let ply = 1; ply < positions.length; ply++) {
        const beforePos = positions[ply - 1]!;
        const beforeEval = posEvals[ply - 1]!;
        const afterEval = posEvals[ply]!;
        const playedUci = beforePos.playedUciFromHere ?? '';
        const moverColor: 'white' | 'black' = (ply - 1) % 2 === 0 ? 'white' : 'black';

        const winPctBefore = evalToWinPct(beforeEval.scoreCp, beforeEval.scoreMate, moverColor);
        const winPctAfter = evalToWinPct(afterEval.scoreCp, afterEval.scoreMate, moverColor);
        const winPctDrop = computeWinPctDrop(beforeEval, afterEval, moverColor);

        plyRecords.push({
          ply,
          fen: beforePos.fen,
          fenKey: beforePos.fenKey,
          playedUci,
          moverColor,
          tier: Math.max(beforeEval.tier, afterEval.tier) as 0 | 1 | 2,
          scoreCp: afterEval.scoreCp,
          scoreMate: afterEval.scoreMate,
          winPctBefore,
          winPctAfter,
          winPctDrop,
          bestUci: beforeEval.bestUci,
          pvUci: beforeEval.pvUci,
        });

        tier1Candidates.push({
          ply,
          moverColor,
          playedUci,
          winPctDrop,
          top3PvUcis: beforeEval.pvUci ? [beforeEval.pvUci[0] ?? ''].filter(Boolean) : undefined,
        });
      }

      // Tier 2 selective deep analysis (user plies only, <= 5 plies/game)
      const selectedTier2 = selectTier2CandidatePlies(tier1Candidates, game.playerColor, {
        triggerThreshold: tier2TriggerWinPctDrop,
        maxPliesPerGame: TIER2_MAX_PLIES_PER_GAME,
      });

      if (selectedTier2.length > 0) {
        onGameProgress?.({
          gameId: game.id,
          completedPlies: totalPlies,
          totalPlies,
          phase: 'tier2',
        });
      }

      for (const candidate of selectedTier2) {
        if (signal?.aborted) {
          aborted = true;
          return;
        }
        const ply = candidate.ply.ply;
        const record = plyRecords[ply - 1]!;
        const beforeEval = posEvals[ply - 1]!;
        const afterEval = posEvals[ply]!;

        const beforeBudget = getNodeBudgetForPosition(
          tier2Nodes,
          ply >= 2 ? (posEvals[ply - 2]?.scoreCp ?? null) : null,
        );

        let beforeRes: EngineSearchResult;
        try {
          beforeRes = await runEngine({
            fen: record.fen,
            nodes: beforeBudget,
            multiPv: 3,
            hashMb: 16,
            signal,
          });
        } catch (err) {
          if (isAbortError(err)) {
            aborted = true;
            return;
          }
          throw err;
        }

        const multiPvLines = beforeRes.lines.slice(0, 3);
        const topLine = multiPvLines[0];
        if (!topLine) continue;

        const mappedMultiPv = multiPvLines.map((l) => {
          const moveUci = normalizeCastlingUci(record.fen, l.pvUci[0] ?? '');
          const clamped = evalToClampedCp(l.scoreCp, l.scoreMate);
          return {
            uci: moveUci,
            scoreCp: clamped,
            scoreMate: l.scoreMate,
            winPct: evalToWinPct(clamped, l.scoreMate, record.moverColor),
            pvUci: l.pvUci,
          };
        });

        const bestMove = mappedMultiPv[0]!;
        const secondMove = mappedMultiPv[1];
        const pvGapWinPct = secondMove ? Math.max(0, bestMove.winPct - secondMove.winPct) : null;

        const top3Ucis = mappedMultiPv.map((m) => m.uci).filter(Boolean);
        const playedNorm = normalizeCastlingUci(record.fen, record.playedUci);
        const matchedInTop3 = mappedMultiPv.find((m) => m.uci === playedNorm);

        let afterCp = afterEval.scoreCp;
        let afterMate = afterEval.scoreMate;
        let afterPvUci = afterEval.pvUci;

        if (matchedInTop3) {
          afterCp = matchedInTop3.scoreCp;
          afterMate = matchedInTop3.scoreMate;
          afterPvUci = matchedInTop3.pvUci.slice(1);
        } else {
          // Only run PV=1 on ply k when played move was not in top-3
          const afterBudget = getNodeBudgetForPosition(tier2Nodes, bestMove.scoreCp);
          let afterRes: EngineSearchResult;
          try {
            afterRes = await runEngine({
              fen: afterEval.fen,
              nodes: afterBudget,
              multiPv: 1,
              hashMb: 16,
              signal,
            });
          } catch (err) {
            if (isAbortError(err)) {
              aborted = true;
              return;
            }
            throw err;
          }
          const afterTop = afterRes.lines[0];
          if (afterTop) {
            afterCp = evalToClampedCp(afterTop.scoreCp, afterTop.scoreMate);
            afterMate = afterTop.scoreMate;
            afterPvUci = afterTop.pvUci;
          }
        }

        const winPctBefore = bestMove.winPct;
        const winPctAfter = evalToWinPct(afterCp, afterMate, record.moverColor);
        const winPctDrop = Math.max(0, winPctBefore - winPctAfter);

        record.tier = 2;
        record.scoreCp = afterCp;
        record.scoreMate = afterMate;
        record.winPctBefore = winPctBefore;
        record.winPctAfter = winPctAfter;
        record.winPctDrop = winPctDrop;
        record.bestUci = bestMove.uci;
        record.pvUci = bestMove.pvUci;
        record.pvGapWinPct = pvGapWinPct;
        record.multiPv = mappedMultiPv;
        afterEval.pvUci = afterPvUci;
        void top3Ucis;
        void beforeEval;
      }

      // Classify user mistakes (winPctDrop >= 6)
      const mistakes: MistakeEventPayload[] = [];
      for (const rec of plyRecords) {
        if (rec.moverColor !== game.playerColor) continue;
        if (rec.winPctDrop < TIER2_TRIGGER_WIN_PCT_DROP) continue;

        if (!rec.bestUci) {
          try {
            const fallbackRes = await runEngine({
              fen: rec.fen,
              nodes: getNodeBudgetForPosition(tier1Nodes, null),
              multiPv: 1,
              hashMb: 16,
              signal,
            });
            const topFallback = fallbackRes.lines[0];
            if (topFallback?.pvUci[0]) {
              rec.bestUci = normalizeCastlingUci(rec.fen, topFallback.pvUci[0]);
              rec.pvUci = topFallback.pvUci;
            }
          } catch (err) {
            if (isAbortError(err)) {
              aborted = true;
              return;
            }
          }
        }

        const bestUci = rec.bestUci ?? rec.playedUci;
        const afterEval = posEvals[rec.ply];
        const classification = classifyMistakePosition({
          fenBefore: rec.fen,
          playedUci: rec.playedUci,
          moverColor: game.playerColor,
          ply: rec.ply,
          winPctDrop: rec.winPctDrop,
          pvUci: afterEval?.pvUci,
          bestPvUci: rec.pvUci,
          scoreMateAfter: rec.scoreMate,
        });

        const pvGapWinPct = rec.pvGapWinPct ?? null;
        const isPuzzleEligible =
          pvGapWinPct !== null &&
          pvGapWinPct >= MISTAKE_UNIQUENESS_GAP_WIN_PCT &&
          Boolean(rec.bestUci);

        const alternativeUcis = (rec.multiPv ?? [])
          .slice(1)
          .filter((alt) => {
            const topWin = rec.multiPv?.[0]?.winPct ?? rec.winPctBefore;
            return Math.abs(topWin - alt.winPct) <= MISTAKE_ALT_TOLERANCE_WIN_PCT;
          })
          .map((alt) => alt.uci)
          .filter((uci) => uci && uci !== bestUci);

        mistakes.push({
          id: `${game.id}:${rec.ply}`,
          gameId: game.id,
          ply: rec.ply,
          fenKey: rec.fenKey,
          fen: rec.fen,
          playedUci: rec.playedUci,
          bestUci,
          winPctBefore: rec.winPctBefore,
          winPctAfter: rec.winPctAfter,
          winPctDrop: rec.winPctDrop,
          pvGapWinPct,
          phase: classification.phase,
          pawnStructure: classification.pawnStructure,
          tagId: classification.tagId,
          isQuietLoss: classification.isQuietLoss,
          isPuzzleEligible,
          mistakeCardId: isPuzzleEligible
            ? makeCardId(SYSTEM_MISTAKES_COURSE_ID, rec.fenKey, bestUci)
            : null,
          userFlaggedWrong: false,
          gameEndTime: game.endTime,
          pvUci: rec.pvUci,
          alternativeUcis: alternativeUcis.length > 0 ? alternativeUcis : undefined,
        });
      }

      const checkpoint: Omit<GameAnalysisCheckpoint, 'completedAt' | 'flushed'> = {
        gameId: game.id,
        analysisVersion: 1,
        maxAdvantageCp,
        minAdvantageCp,
        plies: plyRecords,
        mistakes,
      };

      await checkpointer.recordGame(checkpoint);
      onGameComplete?.(checkpoint);
      onGameProgress?.({
        gameId: game.id,
        completedPlies: totalPlies,
        totalPlies,
        phase: 'done',
      });

      analyzedCount++;
      mistakesCount += mistakes.length;
    });

    await checkpointer.flush();
  } finally {
    ownRunner?.dispose();
  }

  return {
    analyzedCount,
    skippedCount: games.length - pendingGames.length,
    mistakesCount,
    aborted,
  };
}
