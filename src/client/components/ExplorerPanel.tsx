import { memo, useEffect, useState } from 'react';
import { Globe, Loader2 } from 'lucide-react';
import { normalizeFenKey } from '@shared/hash';
import type { ExplorerResponse } from '@shared/types';
import { api } from '../api/client';

interface ExplorerPanelProps {
  fen: string;
  repertoireChildUcis: Set<string>;
  onSelectUci?: (uci: string) => void;
}

const MAX_EXPLORER_CACHE = 200;
const explorerResponseCache = new Map<string, ExplorerResponse>();

export const ExplorerPanel = memo(function ExplorerPanel({
  fen,
  repertoireChildUcis,
  onSelectUci,
}: ExplorerPanelProps) {
  const [db, setDb] = useState<'masters' | 'lichess'>('masters');
  const [data, setData] = useState<ExplorerResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const cacheKey = `${db}:${normalizeFenKey(fen)}`;
    const cached = explorerResponseCache.get(cacheKey);
    if (cached) {
      explorerResponseCache.delete(cacheKey);
      explorerResponseCache.set(cacheKey, cached);
      setData(cached);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setData(null);
    setLoading(true);
    setError(null);

    const timer = setTimeout(() => {
      api
        .getExplorer(db, fen, controller.signal)
        .then((res) => {
          if (!explorerResponseCache.has(cacheKey) && explorerResponseCache.size >= MAX_EXPLORER_CACHE) {
            const oldestKey = explorerResponseCache.keys().next().value;
            if (oldestKey !== undefined) {
              explorerResponseCache.delete(oldestKey);
            }
          }
          explorerResponseCache.set(cacheKey, res);
          if (!controller.signal.aborted) {
            setData(res);
          }
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if ((err as { name?: string } | null)?.name === 'AbortError') return;
          setData(null);
          setError(err instanceof Error ? err.message : 'Explorer unavailable');
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, 150);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [db, fen]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setDb('masters')}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              db === 'masters' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Masters
          </button>
          <button
            type="button"
            onClick={() => setDb('lichess')}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              db === 'lichess' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Lichess
          </button>
        </div>

        {loading && <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />}
      </div>

      {error && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300 space-y-2">
          <div className="flex items-start gap-2">
            <Globe className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          {db === 'lichess' && (
            <button
              type="button"
              onClick={() => setDb('masters')}
              className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              Switch to Masters
            </button>
          )}
        </div>
      )}

      {data && data.moves.length === 0 && !loading && !error && (
        <p className="text-xs text-slate-400">No games found in {db} database for this position.</p>
      )}

      {data && data.moves.length > 0 && (
        <div className="space-y-1.5">
          {data.moves.map((m) => {
            const total = m.white + m.draws + m.black;
            const wPct = total > 0 ? Math.round((m.white / total) * 100) : 0;
            const dPct = total > 0 ? Math.round((m.draws / total) * 100) : 0;
            const bPct = Math.max(0, 100 - wPct - dPct);
            const inRep = repertoireChildUcis.has(m.uci);

            return (
              <button
                key={m.uci}
                type="button"
                onClick={() => onSelectUci?.(m.uci)}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                  inRep
                    ? 'border-emerald-500/30 bg-emerald-500/5 hover:bg-emerald-500/15'
                    : 'border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-semibold text-slate-100">
                    {m.san}{' '}
                    {inRep && (
                      <span className="ml-1 rounded bg-emerald-500/20 px-1 py-0.5 text-[10px] text-emerald-400">
                        In course
                      </span>
                    )}
                  </span>
                  <span className="text-slate-400">{total.toLocaleString()} games</span>
                </div>
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div className="bg-slate-100" style={{ width: `${wPct}%` }} title={`White: ${wPct}%`} />
                  <div className="bg-slate-400" style={{ width: `${dPct}%` }} title={`Draws: ${dPct}%`} />
                  <div className="bg-slate-700" style={{ width: `${bPct}%` }} title={`Black: ${bPct}%`} />
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                  <span>W {wPct}%</span>
                  <span>D {dPct}%</span>
                  <span>B {bPct}%</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
