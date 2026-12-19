import { useEffect, useRef, useState } from 'react';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { parseUci } from 'chessops/util';

export interface EngineLine {
  multipv: number;
  depth: number;
  scoreCp: number | null; // White perspective in centipawns
  scoreMate: number | null; // White perspective in moves (+ = white mates)
  pvUci: string[];
  pvSan: string[];
}

export function uciLinesToSan(
  fen: string,
  items: Array<{ pvUci: string[] }>,
  previousSanByMpv: Map<number, { pvUci: string[]; pvSan: string[] }>,
  mpvs: number[],
): string[][] {
  let basePos: Chess | null = null;
  return items.map((item, idx) => {
    const mpv = mpvs[idx]!;
    const prev = previousSanByMpv.get(mpv);
    const prefixLen = Math.min(8, item.pvUci.length);
    if (
      prev &&
      Math.min(8, prev.pvUci.length) === prefixLen &&
      item.pvUci.slice(0, prefixLen).every((u, i) => u === prev.pvUci[i])
    ) {
      return prev.pvSan;
    }

    if (!basePos) {
      const setup = parseFen(fen);
      if (setup.isErr) return item.pvUci;
      const chessRes = Chess.fromSetup(setup.value);
      if (chessRes.isErr) return item.pvUci;
      basePos = chessRes.value;
    }

    const pos = basePos.clone();
    const sans: string[] = [];
    for (const uci of item.pvUci.slice(0, 8)) {
      const move = parseUci(uci);
      if (!move || !pos.isLegal(move)) break;
      sans.push(makeSan(pos, move));
      pos.play(move);
    }
    return sans;
  });
}

interface RawInfo {
  multipv: number;
  depth: number;
  scoreCp: number | null;
  scoreMate: number | null;
  pvUci: string[];
}

export function useStockfish(
  enabled: boolean,
  fen: string,
  depth: number = 16,
  multiPv: number = 2,
) {
  const workerRef = useRef<Worker | null>(null);
  const fenRef = useRef(fen);
  fenRef.current = fen;
  const isBlackTurnRef = useRef(fen.split(' ')[1] === 'b');
  isBlackTurnRef.current = fen.split(' ')[1] === 'b';
  const multiPvRef = useRef(multiPv);
  multiPvRef.current = multiPv;
  const appliedMultiPvRef = useRef<number | null>(null);
  const pendingReadyCountRef = useRef(0);
  const pendingRawRef = useRef<Map<number, RawInfo>>(new Map());
  const rafIdRef = useRef<number>(0);
  const searchingActiveRef = useRef(false);
  const onReadyOkRef = useRef<(() => void) | null>(null);

  const [ready, setReady] = useState(false);
  const [searching, setSearching] = useState(false);
  const [lines, setLines] = useState<EngineLine[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const cancelFlush = () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      pendingRawRef.current.clear();
    };

    if (!enabled) {
      cancelFlush();
      if (workerRef.current) {
        workerRef.current.postMessage('stop');
        workerRef.current.terminate();
        workerRef.current = null;
      }
      setReady(false);
      setSearching(false);
      setLines([]);
      setError(null);
      return;
    }

    let cancelled = false;
    try {
      const worker = new Worker('/stockfish/stockfish.js');
      workerRef.current = worker;

      const scheduleFlush = () => {
        if (rafIdRef.current) return;
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = 0;
          if (cancelled || pendingRawRef.current.size === 0) return;

          const activeFen = fenRef.current;
          const activeMultiPv = multiPvRef.current;
          const batch = Array.from(pendingRawRef.current.values());
          pendingRawRef.current.clear();

          setLines((prev) => {
            const byMpv = new Map<number, EngineLine>();
            const prevSanMap = new Map<number, { pvUci: string[]; pvSan: string[] }>();
            for (const existing of prev) {
              if (existing.multipv <= activeMultiPv) {
                byMpv.set(existing.multipv, existing);
                prevSanMap.set(existing.multipv, { pvUci: existing.pvUci, pvSan: existing.pvSan });
              }
            }
            const validBatch = batch.filter((item) => item.multipv <= activeMultiPv);
            const sansList = uciLinesToSan(
              activeFen,
              validBatch,
              prevSanMap,
              validBatch.map((b) => b.multipv),
            );
            for (let i = 0; i < validBatch.length; i++) {
              const item = validBatch[i]!;
              byMpv.set(item.multipv, {
                multipv: item.multipv,
                depth: item.depth,
                scoreCp: item.scoreCp,
                scoreMate: item.scoreMate,
                pvUci: item.pvUci,
                pvSan: sansList[i]!,
              });
            }
            return Array.from(byMpv.values()).sort((a, b) => a.multipv - b.multipv);
          });
        });
      };

      worker.onmessage = (ev: MessageEvent<string>) => {
        if (cancelled) return;
        const msg = typeof ev.data === 'string' ? ev.data : '';
        if (msg === 'uciok') {
          const initialMultiPv = multiPvRef.current;
          appliedMultiPvRef.current = initialMultiPv;
          worker.postMessage(`setoption name MultiPV value ${initialMultiPv}`);
          pendingReadyCountRef.current++;
          worker.postMessage('isready');
        } else if (msg === 'readyok') {
          pendingReadyCountRef.current = Math.max(0, pendingReadyCountRef.current - 1);
          setReady(true);
          if (pendingReadyCountRef.current === 0) {
            const cb = onReadyOkRef.current;
            if (cb) {
              onReadyOkRef.current = null;
              cb();
            }
          }
        } else if (msg.startsWith('info ') && msg.includes(' pv ')) {
          if (!searchingActiveRef.current) return;
          if (msg.includes(' upperbound ') || msg.includes(' lowerbound ')) return;
          const depthMatch = /\bdepth (\d+)/.exec(msg);
          const multipvMatch = /\bmultipv (\d+)/.exec(msg);
          const cpMatch = /\bscore cp (-?\d+)/.exec(msg);
          const mateMatch = /\bscore mate (-?\d+)/.exec(msg);
          const pvMatch = /\bpv (.+)$/.exec(msg);

          if (!pvMatch) return;
          const d = depthMatch ? Number(depthMatch[1]) : 0;
          const mpv = multipvMatch ? Number(multipvMatch[1]) : 1;
          const pvUci = pvMatch[1]!.trim().split(/\s+/);

          const sign = isBlackTurnRef.current ? -1 : 1;

          pendingRawRef.current.set(mpv, {
            multipv: mpv,
            depth: d,
            scoreCp: cpMatch ? Number(cpMatch[1]) * sign : null,
            scoreMate: mateMatch ? Number(mateMatch[1]) * sign : null,
            pvUci,
          });
          scheduleFlush();
        } else if (msg.startsWith('bestmove')) {
          if (searchingActiveRef.current) {
            setSearching(false);
          }
        }
      };

      worker.onerror = (err) => {
        if (!cancelled) {
          setSearching(false);
          setError(err.message || 'Stockfish worker error');
        }
      };

      pendingReadyCountRef.current = 0;
      appliedMultiPvRef.current = null;
      worker.postMessage('uci');

      return () => {
        cancelled = true;
        cancelFlush();
        worker.postMessage('stop');
        worker.terminate();
        workerRef.current = null;
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start Stockfish');
    }
  }, [enabled]);

  useEffect(() => {
    const worker = workerRef.current;
    if (!enabled || !ready || !worker) return;

    let effectCancelled = false;
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
    }
    searchingActiveRef.current = false;
    onReadyOkRef.current = null;
    pendingRawRef.current.clear();
    setLines([]);
    setSearching(true);
    worker.postMessage('stop');

    const timer = setTimeout(() => {
      if (effectCancelled) return;
      onReadyOkRef.current = () => {
        if (effectCancelled) return;
        searchingActiveRef.current = true;
        if (appliedMultiPvRef.current !== multiPv) {
          appliedMultiPvRef.current = multiPv;
          worker.postMessage(`setoption name MultiPV value ${multiPv}`);
        }
        worker.postMessage(`position fen ${fen}`);
        worker.postMessage(`go depth ${depth}`);
      };
      pendingReadyCountRef.current++;
      worker.postMessage('isready');
    }, 60);

    return () => {
      effectCancelled = true;
      clearTimeout(timer);
      onReadyOkRef.current = null;
      searchingActiveRef.current = false;
    };
  }, [enabled, ready, fen, depth, multiPv]);

  return { ready, searching, lines, error };
}
