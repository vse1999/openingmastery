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
        className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-fg-muted"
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
      className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-warn-text hover:bg-amber-500/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
    >
      <CloudOff className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="hidden sm:inline">{pendingCount} unsaved · Retry</span>
      <span className="sm:hidden">Retry ({pendingCount})</span>
    </button>
  );
}
