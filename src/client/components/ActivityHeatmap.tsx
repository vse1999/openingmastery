import type { HeatmapDay } from '@shared/types';

interface ActivityHeatmapProps {
  days: HeatmapDay[];
}

export function ActivityHeatmap({ days }: ActivityHeatmapProps) {
  const maxCount = Math.max(1, ...days.map((d) => d.count));

  const getColor = (count: number) => {
    if (count === 0) return 'bg-slate-800/80 border-slate-700/50';
    const ratio = count / maxCount;
    if (ratio < 0.25) return 'bg-emerald-900 border-emerald-700';
    if (ratio < 0.5) return 'bg-emerald-700 border-emerald-500';
    if (ratio < 0.75) return 'bg-emerald-500 border-emerald-400';
    return 'bg-emerald-400 border-emerald-300';
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>30-Day Activity</span>
        <span>
          {days.reduce((acc, d) => acc + d.count, 0)} reviews in last 30 days
        </span>
      </div>
      <div className="grid grid-cols-15 sm:grid-cols-30 gap-1">
        {days.map((day) => {
          const label = `${day.date}: ${day.count} review(s)${day.accuracy !== null ? ` (${day.accuracy}% acc)` : ''}`;
          return (
            <div
              key={day.date}
              title={label}
              aria-label={label}
              className={`aspect-square rounded-sm border ${getColor(day.count)} transition hover:scale-110`}
            />
          );
        })}
      </div>
    </div>
  );
}
