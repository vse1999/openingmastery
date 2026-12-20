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
  info: 'border-[color-mix(in_srgb,var(--om-info-text)_36%,transparent)] bg-[color-mix(in_srgb,var(--om-info-text)_11%,transparent)] text-info-text style-arena:border-l-3 style-arena:border-l-info-text',
  warn: 'border-[color-mix(in_srgb,var(--om-warn-text)_36%,transparent)] bg-[color-mix(in_srgb,var(--om-warn-text)_11%,transparent)] text-warn-text style-arena:border-l-3 style-arena:border-l-warn-text',
  error:
    'border-[color-mix(in_srgb,var(--om-danger-text)_36%,transparent)] bg-[color-mix(in_srgb,var(--om-danger-text)_11%,transparent)] text-danger-text style-arena:border-l-3 style-arena:border-l-danger-text',
  success:
    'border-[color-mix(in_srgb,var(--om-success-text)_36%,transparent)] bg-[color-mix(in_srgb,var(--om-success-text)_11%,transparent)] text-success-text style-arena:border-l-3 style-arena:border-l-success-text',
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
      data-slot="feedback-banner"
      data-kind={kind}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={[
        'flex flex-wrap items-center justify-between gap-2 border',
        compact
          ? 'rounded-control px-3 py-2 text-xs'
          : 'rounded-inset px-4 py-3 text-sm style-console:text-xs style-console:py-2',
        KIND_STYLES[kind],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="flex min-w-0 items-center gap-2">
        {!hideIcon ? <Icon aria-hidden="true" className="h-4 w-4 shrink-0" /> : null}
        <div className="min-w-0 leading-snug">{children}</div>
      </div>
      {action ? (
        <div className="min-w-0 max-w-full flex flex-wrap items-center gap-1.5">{action}</div>
      ) : null}
    </div>
  );
}
