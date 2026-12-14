import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, MessageSquareText, Pencil, Save, Sparkles } from 'lucide-react';
import { describeNag, formatNags } from '@shared/nags';
import { formatMoveAtPly } from '@shared/sections';
import type { CourseNode } from '@shared/types';
import { Button } from './ui';

export interface MoveNoteCardProps {
  node: CourseNode | null;
  startFen?: string;
  editedComment?: string;
  isScratch?: boolean;
  variant?: 'study' | 'show' | 'recall';
  emptyMessage?: string;
  editable?: boolean;
  onSaveNote?: (nextComment: string) => Promise<void>;
  bodyMaxHeightClassName?: string;
  className?: string;
}

const LONG_NOTE_THRESHOLD = 320;

export function MoveNoteCard({
  node,
  startFen,
  editedComment,
  isScratch = false,
  variant = 'study',
  emptyMessage = 'No note on this move yet.',
  editable = false,
  onSaveNote,
  bodyMaxHeightClassName = 'max-h-56 md:max-h-[34dvh]',
  className = '',
}: MoveNoteCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const hasPersonalEdit = editedComment !== undefined && editedComment.trim().length > 0;
  const effectiveComment =
    editedComment !== undefined
      ? editedComment.trim()
      : (node?.comments.join(' ').trim() ?? '');
  const preCommentsText =
    editedComment === undefined ? (node?.preComments.join(' ').trim() ?? '') : '';

  useEffect(() => {
    setEditing(false);
    setSaveError(null);
    setExpanded(false);
    setDraft(editedComment !== undefined ? editedComment : (node?.comments.join(' ') ?? ''));
  }, [node?.id, editedComment, node?.comments]);

  if (!node) return null;

  // In recall/review mode, stay completely hidden unless there is an actual note to reinforce
  if (variant === 'recall' && !effectiveComment && !preCommentsText && !editing) {
    return null;
  }

  const moveLabel =
    node.ply === 0 ? 'Chapter Overview' : formatMoveAtPly(node.san, node.ply, startFen);
  const nagGlyphs = node.ply > 0 ? formatNags(node.nags) : '';
  const nagBadges =
    node.ply > 0
      ? node.nags
          .slice(0, 2)
          .map((nag) => describeNag(nag))
          .filter((label) => !label.startsWith('NAG '))
      : [];

  const isLong = effectiveComment.length > LONG_NOTE_THRESHOLD;

  const accentBorderClass = hasPersonalEdit
    ? 'border-l-emerald-500'
    : variant === 'show'
      ? 'border-l-sky-500'
      : 'border-l-border-strong';

  const handleSave = async () => {
    if (!onSaveNote || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSaveNote(draft);
      setEditing(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save note');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={[
        'rounded-xl border border-border border-l-2 bg-surface px-3.5 py-2.5 text-fg shadow-xs',
        accentBorderClass,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 rounded-md bg-surface-control px-2 py-0.5 text-xs font-semibold text-fg">
            <MessageSquareText className="h-3 w-3 text-accent-text" aria-hidden="true" />
            <span>{moveLabel}</span>
            {nagGlyphs && <span className="text-warn-text">{nagGlyphs}</span>}
          </span>

          {nagBadges.map((label) => (
            <span
              key={label}
              className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-warn-text"
            >
              {label}
            </span>
          ))}

          {hasPersonalEdit && (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-accent-text">
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
              <span>Personal note</span>
            </span>
          )}
        </div>

        {editable && !isScratch && !editing && onSaveNote && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              setSaveError(null);
              setEditing(true);
            }}
            className="min-h-0 px-2 py-0.5 text-xs text-accent-text hover:bg-emerald-500/10"
          >
            <Pencil className="h-3 w-3" aria-hidden="true" />
            <span>{effectiveComment ? 'Edit note' : 'Add note'}</span>
          </Button>
        )}
      </div>

      {/* Body or Editor */}
      {isScratch ? (
        <p className="mt-1.5 text-xs italic text-fg-muted">
          Exploratory move (not saved to course)
        </p>
      ) : editing ? (
        <div className="mt-2 space-y-2">
          <textarea
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSave();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
                setDraft(
                  editedComment !== undefined ? editedComment : node.comments.join(' '),
                );
              }
            }}
            placeholder="Add your personal study note or memory cue..."
            aria-label="Study note"
            className="w-full rounded-lg border border-border-strong bg-surface-control p-2.5 text-sm leading-relaxed text-fg placeholder:text-fg-muted focus-visible:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
            autoFocus
          />
          {saveError && (
            <p role="alert" className="text-xs text-danger-text">
              {saveError}
            </p>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="hidden sm:inline text-[11px] text-fg-muted">
              Ctrl/Cmd+Enter to save
            </span>
            <div className="flex items-center gap-1.5 ml-auto">
              <Button
                variant="secondary"
                size="xs"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setSaveError(null);
                  setDraft(
                    editedComment !== undefined ? editedComment : node.comments.join(' '),
                  );
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="xs"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                <Save className="h-3 w-3" aria-hidden="true" />
                <span>{saving ? 'Saving...' : 'Save'}</span>
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          {preCommentsText && (
            <div className="rounded-lg border border-border bg-surface-subtle px-2.5 py-1.5 text-xs italic leading-relaxed text-fg-muted">
              <span className="font-medium not-italic text-fg-secondary">Idea before move: </span>
              {preCommentsText}
            </div>
          )}

          {effectiveComment ? (
            <div>
              <div
                className={`text-sm leading-relaxed text-fg-secondary overflow-y-auto ${
                  !expanded && isLong
                    ? `line-clamp-4 sm:line-clamp-none ${bodyMaxHeightClassName}`
                    : 'max-h-64'
                }`}
              >
                {effectiveComment}
              </div>
              {isLong && (
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-accent-text hover:underline sm:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 rounded"
                >
                  {expanded ? (
                    <>
                      <span>Show less</span>
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </>
                  ) : (
                    <>
                      <span>Read full note</span>
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </>
                  )}
                </button>
              )}
            </div>
          ) : (
            !preCommentsText && (
              <p className="text-xs text-fg-muted">{emptyMessage}</p>
            )
          )}
        </div>
      )}
    </div>
  );
}
