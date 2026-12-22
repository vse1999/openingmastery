import { useState } from 'react';
import type { HeatmapDay } from '@shared/types';

interface ActivityHeatmapProps {
  days: HeatmapDay[];
}

function formatMonthLabel(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length < 3) return isoDate;
  const monthIdx = Number(parts[1]) - 1;
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const month = months[monthIdx];
  const day = Number(parts[2]);
  return month ? `${month} ${day}` : isoDate;
}

export function ActivityHeatmap({ days }: ActivityHeatmapProps) {
  const [selectedDay, setSelectedDay] = useState<HeatmapDay | null>(null);
  const maxCount = Math.max(1, ...days.map((d) => d.count));
  const totalReviews = days.reduce((acc, d) => acc + d.count, 0);
  const firstDay = days[0]?.date;
  const midDay = days[Math.floor(days.length / 2)]?.date;
  const lastDay = days[days.length - 1]?.date;

  const getColor = (count: number) => {
    if (count === 0) return 'bg-surface-control/80 border-border';
    const ratio = count / maxCount;
    if (ratio < 0.25) return 'bg-accent/25 border-accent/40';
    if (ratio < 0.5) return 'bg-accent/50 border-accent/60';
    if (ratio < 0.75) return 'bg-accent/75 border-accent/80';
    return 'bg-accent border-accent';
  };

  return (
    <div data-slot="activity-heatmap" className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="om-eyebrow">30-Day Activity</span>
        <div className="flex items-center gap-3">
          <span className="tabular-nums style-console:om-mono">
            {totalReviews} reviews in last 30 days
          </span>
          <div className="hidden sm:flex items-center gap-1" aria-hidden="true">
            <span className="text-[11px]">Less</span>
            <span className="h-2.5 w-2.5 rounded-[2px] style-editorial:rounded-none style-arena:rounded-none border bg-surface-control/80 border-border" />
            <span className="h-2.5 w-2.5 rounded-[2px] style-editorial:rounded-none style-arena:rounded-none border bg-accent/25 border-accent/40" />
            <span className="h-2.5 w-2.5 rounded-[2px] style-editorial:rounded-none style-arena:rounded-none border bg-accent/50 border-accent/60" />
            <span className="h-2.5 w-2.5 rounded-[2px] style-editorial:rounded-none style-arena:rounded-none border bg-accent/75 border-accent/80" />
            <span className="h-2.5 w-2.5 rounded-[2px] style-editorial:rounded-none style-arena:rounded-none border bg-accent border-accent" />
            <span className="text-[11px]">More</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-15 sm:grid-cols-30 gap-1 style-console:gap-0.5">
        {days.map((day) => {
          const label = `${day.date}: ${day.count} review(s)${day.accuracy !== null ? ` (${day.accuracy}% acc)` : ''}`;
          const isSelected = selectedDay?.date === day.date;
          return (
            <button
              key={day.date}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={isSelected}
              onClick={() => setSelectedDay((prev) => (prev?.date === day.date ? null : day))}
              onFocus={() => setSelectedDay(day)}
              className={`h-5 sm:h-6 rounded-[4px] style-editorial:rounded-none style-console:rounded-[1px] style-arena:rounded-none border cursor-pointer ${getColor(day.count)} ${
                isSelected ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''
              } transition-transform duration-150 hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`}
            />
          );
        })}
      </div>

      {selectedDay && (
        <div
          aria-live="polite"
          className="text-xs text-fg tabular-nums style-console:om-mono"
        >
          <span className="font-semibold">{formatMonthLabel(selectedDay.date)}:</span>{' '}
          {selectedDay.count} {selectedDay.count === 1 ? 'review' : 'reviews'}
          {selectedDay.accuracy !== null ? ` · ${selectedDay.accuracy}% acc` : ''}
        </div>
      )}

      {firstDay && lastDay && (
        <div
          aria-hidden="true"
          className="flex items-center justify-between text-[10px] text-fg-muted/80 tabular-nums style-console:om-mono"
        >
          <span>{formatMonthLabel(firstDay)}</span>
          {midDay ? <span className="hidden sm:inline">{formatMonthLabel(midDay)}</span> : null}
          <span>{formatMonthLabel(lastDay)}</span>
        </div>
      )}
    </div>
  );
}
