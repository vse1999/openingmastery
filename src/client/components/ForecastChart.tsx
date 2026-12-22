import { Link } from 'react-router-dom';
import { AlertTriangle, Calendar } from 'lucide-react';
import type { ForecastDay } from '@shared/types';

interface ForecastChartProps {
  forecast?: ForecastDay[];
  leechCount?: number;
}

function formatDayLabel(dateStr: string, index: number): string {
  if (index === 0) return 'Today';
  if (index === 1) return 'Tmrw';
  const dt = new Date(`${dateStr}T12:00:00Z`);
  return dt.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
}

/**
 * 7-day upcoming spaced-repetition review forecast bar chart with a direct Leech Drill link.
 */
export function ForecastChart({ forecast = [], leechCount = 0 }: ForecastChartProps) {
  const maxCount = Math.max(1, ...forecast.map((d) => d.dueCount));
  const totalNextWeek = forecast.reduce((sum, d) => sum + d.dueCount, 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar className="h-4 w-4 text-accent-text" aria-hidden="true" />
          <span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            7-Day Review Forecast
          </span>
          <span className="text-xs text-fg-muted tabular-nums style-console:om-mono">
            ({totalNextWeek} scheduled)
          </span>
        </div>

        {leechCount > 0 && (
          <Link
            to="/review?leeches=1"
            className="inline-flex items-center gap-1.5 rounded-chip border border-warn-text/30 bg-warn-bg px-2.5 py-1 text-[11px] font-medium text-warn-text hover:opacity-90 transition-opacity"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {leechCount} {leechCount === 1 ? 'leech' : 'leeches'} — Drill now →
            </span>
          </Link>
        )}
      </div>

      {forecast.length === 0 || totalNextWeek === 0 ? (
        <div className="text-xs text-fg-muted py-4 text-center">
          No reviews due in the next 7 days.
        </div>
      ) : (
        <div className="grid grid-cols-7 gap-2 items-end h-24 pt-4">
          {forecast.map((day, idx) => {
            const pct =
              day.dueCount > 0 ? Math.max(10, Math.round((day.dueCount / maxCount) * 100)) : 4;
            return (
              <div
                key={day.date}
                className="flex flex-col items-center justify-end gap-1 h-full min-w-0"
                title={`${day.date}: ${day.dueCount} cards due`}
              >
                <span className="text-[10px] text-fg-muted tabular-nums style-console:om-mono">
                  {day.dueCount > 0 ? day.dueCount : ''}
                </span>
                <div className="w-full flex-1 flex items-end justify-center">
                  <div
                    className={`w-full max-w-[28px] rounded-t-sm transition-all ${
                      day.dueCount > 0
                        ? idx === 0
                          ? 'bg-warn-text/80'
                          : 'bg-accent/75'
                        : 'bg-surface-control'
                    }`}
                    style={{ height: `${pct}%` }}
                  />
                </div>
                <span className="text-[10px] text-fg-muted truncate max-w-full">
                  {formatDayLabel(day.date, idx)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
