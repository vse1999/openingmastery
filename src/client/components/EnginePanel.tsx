import { Cpu, Loader2 } from 'lucide-react';
import type { EngineLine } from '../hooks/useStockfish';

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
        <button
          type="button"
          onClick={onToggle}
          className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            enabled
              ? 'bg-emerald-500 text-slate-950'
              : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
          }`}
        >
          <Cpu className="h-4 w-4" />
          <span>{enabled ? 'Stockfish ON' : 'Stockfish OFF'}</span>
        </button>

        {enabled && searching && (
          <span className="flex items-center gap-1 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Depth {lines[0]?.depth ?? 0}/{depth}
          </span>
        )}
      </div>

      {enabled && (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Depth: {depth}</span>
            <input
              type="range"
              min={10}
              max={22}
              value={depth}
              onChange={(e) => onDepthChange(Number(e.target.value))}
              className="accent-emerald-500"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Lines (MultiPV)</span>
            <select
              value={multiPv}
              onChange={(e) => onMultiPvChange(Number(e.target.value))}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-100"
            >
              <option value={1}>1 line</option>
              <option value={2}>2 lines</option>
              <option value={3}>3 lines</option>
            </select>
          </label>
        </div>
      )}

      {error && (
        <p className="rounded bg-red-500/10 border border-red-500/30 p-2 text-xs text-red-300">
          {error}
        </p>
      )}

      {enabled && lines.length > 0 && (
        <div className="space-y-1.5">
          {onSelectUci && (
            <p className="text-[11px] text-slate-400">Click any line to play its move</p>
          )}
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
                className="flex w-full items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-2 text-left text-xs transition cursor-pointer hover:border-emerald-500/50 hover:bg-slate-800/70 disabled:cursor-default"
              >
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 font-mono font-bold ${
                    isWhiteAdv
                      ? 'bg-slate-100 text-slate-950'
                      : 'engine-pill-black bg-slate-700 text-slate-100'
                  }`}
                >
                  {formatScore(line)}
                </span>
                <span className="font-mono text-slate-300 leading-relaxed break-words">
                  {line.pvSan.join(' ')}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!enabled && (
        <p className="text-xs text-slate-400">
          Toggle Stockfish on to analyze the current position locally in a Web Worker.
        </p>
      )}
    </div>
  );
}
