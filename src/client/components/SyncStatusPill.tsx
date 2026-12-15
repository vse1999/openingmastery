import { CloudOff, RefreshCw } from 'lucide-react';
import { useOutboxStatus } from '../api/outbox';

export function SyncStatusPill() {
  const { pendingCount, syncing, lastError, flushNow } = useOutboxStatus();

  if (pendingCount === 0 && !syncing) {
    return null;
  }

  if (syncing) {
    const label = pendingCount > 1 ? `Syncing (${pendingCount})…` : 'Saving…';
    return (
      <span
        role="status"
        aria-live="polite"
        className="inline-flex items-center gap-1 rounded-full style-editorial:rounded-none style-console:rounded-chip style-arena:rounded-none border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-fg-muted tabular-nums style-console:om-mono"
      >
        <RefreshCw className="h-3 w-3 animate-spin text-accent-text" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={flushNow}
      title={lastError ? `${lastError} — click to retry` : 'Pending sync — click to retry'}
      className="inline-flex items-center gap-1 rounded-full style-editorial:rounded-none style-console:rounded-chip style-arena:rounded-none border border-[color-mix(in_srgb,var(--om-warn-text)_36%,transparent)] bg-[color-mix(in_srgb,var(--om-warn-text)_13%,transparent)] px-2 py-0.5 text-[11px] font-medium text-warn-text hover:bg-[color-mix(in_srgb,var(--om-warn-text)_22%,transparent)] transition-colors cursor-pointer tabular-nums style-console:om-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
    >
      <CloudOff className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="hidden sm:inline">{pendingCount} unsaved · Retry</span>
      <span className="sm:hidden">Retry ({pendingCount})</span>
    </button>
  );
}
