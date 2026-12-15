import type { HeatmapDay } from '@shared/types';

interface ActivityHeatmapProps {
  days: HeatmapDay[];
}

export function ActivityHeatmap({ days }: ActivityHeatmapProps) {
  const maxCount = Math.max(1, ...days.map((d) => d.count));

  const getColor = (count: number) => {
    if (count === 0) return 'bg-surface-control border-border';
    const ratio = count / maxCount;
    if (ratio < 0.25) return 'bg-accent/25 border-accent/40';
    if (ratio < 0.5) return 'bg-accent/50 border-accent/60';
    if (ratio < 0.75) return 'bg-accent/75 border-accent/80';
    return 'bg-accent border-accent';
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
        <span>30-Day Activity</span>
        <div className="flex items-center gap-3">
          <span>
            {days.reduce((acc, d) => acc + d.count, 0)} reviews in last 30 days
          </span>
          <div className="hidden sm:flex items-center gap-1" aria-hidden="true">
            <span className="text-[11px]">Less</span>
            <span className="h-2.5 w-2.5 rounded-xs border bg-surface-control border-border" />
            <span className="h-2.5 w-2.5 rounded-xs border bg-accent/25 border-accent/40" />
            <span className="h-2.5 w-2.5 rounded-xs border bg-accent/50 border-accent/60" />
            <span className="h-2.5 w-2.5 rounded-xs border bg-accent/75 border-accent/80" />
            <span className="h-2.5 w-2.5 rounded-xs border bg-accent border-accent" />
            <span className="text-[11px]">More</span>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-15 sm:grid-cols-30 gap-1">
        {days.map((day) => {
          const label = `${day.date}: ${day.count} review(s)${day.accuracy !== null ? ` (${day.accuracy}% acc)` : ''}`;
          return (
            <div
              key={day.date}
              title={label}
              aria-label={label}
              className={`h-5 sm:h-6 rounded-md border ${getColor(day.count)} transition hover:scale-105`}
            />
          );
        })}
      </div>
    </div>
  );
}
