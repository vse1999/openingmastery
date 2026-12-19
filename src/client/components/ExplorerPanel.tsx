import { memo, useEffect, useState } from 'react';
import { Globe, Loader2 } from 'lucide-react';
import { normalizeFenKey } from '@shared/hash';
import type { ExplorerResponse } from '@shared/types';
import { api } from '../api/client';
import { Badge, Button, FeedbackBanner, SegmentedControl, segmentedItemClasses } from './ui';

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
  const [ratings, setRatings] = useState<string>('all');
  const [speeds, setSpeeds] = useState<string>('all');
  const [data, setData] = useState<ExplorerResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const filterKey =
      db === 'lichess' ? `:r=${ratings}:s=${speeds}` : '';
    const cacheKey = `${db}:${normalizeFenKey(fen)}${filterKey}`;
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
        .getExplorer(db, fen, controller.signal, {
          ratings: db === 'lichess' && ratings !== 'all' ? ratings : undefined,
          speeds: db === 'lichess' && speeds !== 'all' ? speeds : undefined,
          topGames: 4,
        })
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
  }, [db, fen, ratings, speeds]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <SegmentedControl role="group" aria-label="Explorer database">
          <button
            type="button"
            aria-pressed={db === 'masters'}
            onClick={() => setDb('masters')}
            className={segmentedItemClasses(db === 'masters')}
          >
            Masters
          </button>
          <button
            type="button"
            aria-pressed={db === 'lichess'}
            onClick={() => setDb('lichess')}
            className={segmentedItemClasses(db === 'lichess')}
          >
            Lichess
          </button>
        </SegmentedControl>

        {loading && (
          <Loader2
            aria-label="Loading explorer moves"
            className="h-4 w-4 animate-spin text-accent-text"
          />
        )}
      </div>

      {db === 'lichess' && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Explorer rating filter"
            value={ratings}
            onChange={(e) => setRatings(e.target.value)}
            className="rounded-control border border-border-strong bg-surface-control px-2 py-1 text-[11px] text-fg"
          >
            <option value="all">All ratings</option>
            <option value="1200,1400,1600">1200–1600</option>
            <option value="1600,1800,2000">1600–2000</option>
            <option value="2000,2200,2500">2000+</option>
          </select>
          <select
            aria-label="Explorer speed filter"
            value={speeds}
            onChange={(e) => setSpeeds(e.target.value)}
            className="rounded-control border border-border-strong bg-surface-control px-2 py-1 text-[11px] text-fg"
          >
            <option value="all">All speeds</option>
            <option value="bullet,blitz">Bullet &amp; Blitz</option>
            <option value="rapid,classical">Rapid &amp; Classical</option>
          </select>
        </div>
      )}

      {error && (
        <FeedbackBanner
          kind="warn"
          compact
          hideIcon
          action={
            db === 'lichess' ? (
              <Button variant="warn" size="xs" onClick={() => setDb('masters')}>
                Switch to Masters
              </Button>
            ) : undefined
          }
        >
          <div className="flex items-start gap-2">
            <Globe className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        </FeedbackBanner>
      )}

      {data && data.moves.length === 0 && !loading && !error && (
        <p className="text-xs text-fg-muted">No games found in {db} database for this position.</p>
      )}

      {data && data.moves.length > 0 && (
        <div className="divide-y divide-border border-y border-border">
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
                className={`w-full px-2 py-2 text-left text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 ${
                  inRep
                    ? 'border-l-2 border-l-accent bg-accent/8 hover:bg-accent/14'
                    : 'hover:bg-surface-subtle'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-fg flex items-center gap-1.5 min-w-0 om-mono">
                    <span>{m.san}</span>
                    {inRep && (
                      <Badge tone="accent" size="xs">
                        In course
                      </Badge>
                    )}
                  </span>
                  <span className="text-fg-muted tabular-nums style-console:om-mono shrink-0">
                    {total.toLocaleString()} games
                  </span>
                </div>
                <div className="flex h-1.5 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none border border-border-strong bg-surface-control">
                  <div className="bg-white" style={{ width: `${wPct}%` }} title={`White: ${wPct}%`} />
                  <div className="bg-fg-muted/70" style={{ width: `${dPct}%` }} title={`Draws: ${dPct}%`} />
                  <div className="bg-black/85" style={{ width: `${bPct}%` }} title={`Black: ${bPct}%`} />
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-fg-muted tabular-nums style-console:om-mono">
                  <span>W {wPct}%</span>
                  <span>D {dPct}%</span>
                  <span>B {bPct}%</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {data?.topGames && data.topGames.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
            Top Games
          </div>
          <div className="space-y-1">
            {data.topGames.map((g) => (
              <a
                key={g.id}
                href={`https://lichess.org/${g.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 rounded-control border border-border bg-surface-subtle/60 px-2 py-1 text-[11px] text-fg-secondary hover:border-accent/50 hover:text-fg transition-colors"
              >
                <span className="truncate">
                  {g.white.name} ({g.white.rating}) vs {g.black.name} ({g.black.rating})
                </span>
                <span className="shrink-0 text-fg-muted tabular-nums">
                  {g.year ?? ''} {g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '½-½'}
                </span>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
