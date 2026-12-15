import type { EngineLine } from '../hooks/useStockfish';

interface EvalBarProps {
  topLine?: EngineLine;
  orientation?: 'white' | 'black';
  enabled: boolean;
}

export function EvalBar({ topLine, orientation = 'white', enabled }: EvalBarProps) {
  if (!enabled) return null;

  let whitePct = 50;
  let label = '0.0';

  if (topLine) {
    if (topLine.scoreMate !== null) {
      whitePct = topLine.scoreMate > 0 ? 100 : 0;
      label = `M${Math.abs(topLine.scoreMate)}`;
    } else if (topLine.scoreCp !== null) {
      const pawns = topLine.scoreCp / 100;
      // Sigmoid mapping of centipawns to [5%, 95%]
      whitePct = Math.max(5, Math.min(95, 50 + 50 * (2 / (1 + Math.exp(-0.4 * pawns)) - 1)));
      label = `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
    }
  }

  const fillEdgeClass = orientation === 'white' ? 'bottom-0' : 'top-0';
  const labelPosClass =
    orientation === 'white'
      ? whitePct >= 50
        ? 'bottom-0 text-slate-900'
        : 'top-0 text-slate-100'
      : whitePct >= 50
        ? 'top-0 text-slate-900'
        : 'bottom-0 text-slate-100';

  return (
    <div
      role="meter"
      aria-label={`Position evaluation ${label}`}
      className="eval-bar-bg relative w-6 sm:w-7 shrink-0 self-stretch overflow-hidden rounded-chip style-editorial:rounded-none style-console:w-5 style-arena:rounded-none style-arena:border-accent/50 border border-border-strong bg-slate-900 select-none"
      title={`Evaluation: ${label}`}
    >
      <div
        className={`absolute inset-x-0 ${fillEdgeClass} bg-slate-100 transition-all duration-300`}
        style={{ height: `${whitePct}%` }}
      />
      <span
        className={`absolute inset-x-0 z-10 text-center text-[9px] font-bold tabular-nums tracking-tighter leading-none py-1 ${labelPosClass}`}
      >
        {label}
      </span>
    </div>
  );
}
