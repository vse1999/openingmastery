import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

export type FeedbackKind = 'info' | 'warn' | 'error' | 'success';

export interface FeedbackBannerProps {
  kind: FeedbackKind;
  children: ReactNode;
  compact?: boolean;
  hideIcon?: boolean;
  action?: ReactNode;
  className?: string;
}

const KIND_STYLES: Record<FeedbackKind, string> = {
  info: 'border-sky-500/35 bg-sky-500/10 text-info-text',
  warn: 'border-amber-500/35 bg-amber-500/10 text-warn-text',
  error: 'border-red-500/35 bg-red-500/10 text-danger-text',
  success: 'border-emerald-500/35 bg-emerald-500/10 text-success-text',
};

const KIND_ICONS: Record<FeedbackKind, typeof Info> = {
  info: Info,
  warn: AlertTriangle,
  error: AlertCircle,
  success: CheckCircle2,
};

export function FeedbackBanner({
  kind,
  children,
  compact = false,
  hideIcon = false,
  action,
  className = '',
}: FeedbackBannerProps) {
  const Icon = KIND_ICONS[kind];
  const isError = kind === 'error';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={[
        'flex items-center justify-between gap-2.5 border',
        compact ? 'rounded-xl px-3 py-2 text-xs' : 'rounded-2xl px-4 py-3 text-sm',
        KIND_STYLES[kind],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="flex min-w-0 items-center gap-2">
        {!hideIcon ? (
          <Icon
            aria-hidden="true"
            className={compact ? 'h-4 w-4 shrink-0' : 'h-4 w-4 shrink-0'}
          />
        ) : null}
        <div className="min-w-0 leading-snug">{children}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
