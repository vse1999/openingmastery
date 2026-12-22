import { Cpu, Loader2 } from 'lucide-react';
import type { EngineLine } from '../hooks/useStockfish';
import { Button, FeedbackBanner, Select } from './ui';

interface EnginePanelProps {
  enabled: boolean;
  onToggle: () => void;
  depth: number;
  onDepthChange: (d: number) => void;
  multiPv: number;
  onMultiPvChange: (m: number) => void;
  searching: boolean;
  lines: EngineLine[];
  error: string | null;
  onSelectUci?: (uci: string) => void;
}

function formatScore(line: EngineLine): string {
  if (line.scoreMate !== null) {
    return `${line.scoreMate > 0 ? '+' : '-'}M${Math.abs(line.scoreMate)}`;
  }
  if (line.scoreCp !== null) {
    const val = line.scoreCp / 100;
    return `${val > 0 ? '+' : ''}${val.toFixed(2)}`;
  }
  return '0.00';
}

export function EnginePanel({
  enabled,
  onToggle,
  depth,
  onDepthChange,
  multiPv,
  onMultiPvChange,
  searching,
  lines,
  error,
  onSelectUci,
}: EnginePanelProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant={enabled ? 'primary' : 'secondary'}
          size="sm"
          onClick={onToggle}
          aria-pressed={enabled}
        >
          <Cpu className="h-4 w-4" />
          <span>{enabled ? 'Stockfish ON' : 'Stockfish OFF'}</span>
        </Button>

        {enabled && searching && (
          <span aria-live="polite" className="flex items-center gap-1 text-xs text-fg-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Depth {lines[0]?.depth ?? 0}/{depth}
          </span>
        )}
      </div>

      {enabled && (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <label className="flex flex-col gap-1.5">
            <span className="font-medium text-fg-muted">Depth: {depth}</span>
            <input
              type="range"
              min={10}
              max={22}
              value={depth}
              onChange={(e) => onDepthChange(Number(e.target.value))}
              className="mt-1 accent-accent rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            />
          </label>

          <Select
            label="Lines (MultiPV)"
            value={multiPv}
            onChange={(e) => onMultiPvChange(Number(e.target.value))}
            className="min-h-[32px] py-1 text-xs rounded-control"
          >
            <option value={1}>1 line</option>
            <option value={2}>2 lines</option>
            <option value={3}>3 lines</option>
          </Select>
        </div>
      )}

      {error && (
        <FeedbackBanner kind="error" compact>
          {error}
        </FeedbackBanner>
      )}

      {enabled && lines.length > 0 && (
        <div className="space-y-1">
          {onSelectUci && (
            <p className="text-[11px] text-fg-muted">Click any line to play its move</p>
          )}
          <div className="divide-y divide-border border-y border-border">
            {lines.map((line) => {
              const isWhiteAdv =
                line.scoreMate !== null ? line.scoreMate > 0 : (line.scoreCp ?? 0) >= 0;
              const topUci = line.pvUci[0];
              return (
                <button
                  key={line.multipv}
                  type="button"
                  disabled={!onSelectUci || !topUci}
                  onClick={() => topUci && onSelectUci?.(topUci)}
                  title={onSelectUci && topUci ? 'Play top move on board' : undefined}
                  className="flex w-full items-start gap-2.5 px-2 py-2 text-left text-xs transition-colors cursor-pointer hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 disabled:cursor-default"
                >
                  <span
                    className={`min-w-[3.75rem] shrink-0 rounded-chip px-1.5 py-0.5 text-center om-mono font-bold tabular-nums ${
                      isWhiteAdv
                        ? 'bg-white text-black border border-border-strong'
                        : 'engine-pill-black bg-black text-white border border-border-strong'
                    }`}
                  >
                    {formatScore(line)}
                  </span>
                  <span className="min-w-0 flex-1 om-mono text-fg-secondary leading-relaxed break-words">
                    {line.pvSan.join(' ')}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!enabled && (
        <p className="text-xs text-fg-muted">
          Toggle Stockfish on to analyze the current position locally in a Web Worker.
        </p>
      )}
    </div>
  );
}
