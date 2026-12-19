import { useEffect, useState } from 'react';
import { MessageSquareText, Pencil, Save, Sparkles } from 'lucide-react';
import { describeNag, formatNags } from '@shared/nags';
import { cleanCommentText } from '@shared/pgn';
import { formatMoveAtPly } from '@shared/sections';
import type { CourseNode } from '@shared/types';
import { Badge, Button } from './ui';

export interface MoveNoteCardProps {
  node: CourseNode | null;
  startFen?: string;
  editedComment?: string;
  isScratch?: boolean;
  variant?: 'study' | 'show' | 'recall';
  emptyMessage?: string;
  editable?: boolean;
  /** When true, omits outer card box for flush placement inside a unified inspector */
  embedded?: boolean;
  onSaveNote?: (nextComment: string) => Promise<void>;
  bodyMaxHeightClassName?: string;
  className?: string;
}

export function MoveNoteCard({
  node,
  startFen,
  editedComment,
  isScratch = false,
  variant = 'study',
  emptyMessage = 'No note on this move yet.',
  editable = false,
  embedded = false,
  onSaveNote,
  bodyMaxHeightClassName = 'max-h-[144px] sm:max-h-[175px] md:max-h-[26svh]',
  className = '',
}: MoveNoteCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const hasPersonalEdit = editedComment !== undefined && editedComment.trim().length > 0;
  const effectiveComment =
    editedComment !== undefined
      ? editedComment.trim()
      : cleanCommentText(node?.comments.join(' ') ?? '');
  const preCommentsText =
    editedComment === undefined ? cleanCommentText(node?.preComments.join(' ') ?? '') : '';

  useEffect(() => {
    setEditing(false);
    setSaveError(null);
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

  const accentBorderClass = hasPersonalEdit
    ? 'border-l-accent'
    : variant === 'show'
      ? 'border-l-info-text'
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
      data-slot="move-note"
      className={[
        'flex flex-col overflow-hidden text-fg',
        embedded
          ? `border-l-2 pl-2.5 ${accentBorderClass}`
          : `rounded-inset border border-border border-l-[3px] bg-surface style-editorial:rounded-none style-editorial:border-0 style-editorial:border-l-2 style-editorial:bg-transparent ${accentBorderClass}`,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Header Row */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 shrink-0 ${
          embedded ? 'pb-1.5' : 'px-3.5 py-2 border-b border-border/60 style-editorial:px-2'
        }`}
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 rounded-chip bg-surface-control px-2 py-0.5 text-xs font-semibold text-fg tabular-nums style-console:om-mono">
            <MessageSquareText className="h-3 w-3 text-accent-text" aria-hidden="true" />
            <span>{moveLabel}</span>
            {nagGlyphs && <span className="text-warn-text">{nagGlyphs}</span>}
          </span>

          {nagBadges.map((label) => (
            <Badge key={label} tone="warn" size="xs">
              {label}
            </Badge>
          ))}

          {hasPersonalEdit && (
            <Badge tone="accent" size="xs">
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
              <span>Personal note</span>
            </Badge>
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
            className="min-h-0 px-2 py-0.5 text-xs text-accent-text hover:bg-accent/10"
          >
            <Pencil className="h-3 w-3" aria-hidden="true" />
            <span>{effectiveComment ? 'Edit note' : 'Add note'}</span>
          </Button>
        )}
      </div>

      {/* Body or Editor */}
      {isScratch ? (
        <div className={embedded ? 'py-1' : 'px-3.5 py-2.5'}>
          <p className="text-xs italic text-fg-muted">
            Exploratory move (not saved to course)
          </p>
        </div>
      ) : editing ? (
        <div className={`${embedded ? 'pt-1' : 'px-3.5 py-2.5'} space-y-2`}>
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
            className="w-full rounded-control border border-border-strong bg-surface-control p-2.5 text-sm leading-relaxed text-fg placeholder:text-fg-muted focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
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
        <div
          className={`${
            embedded ? 'pt-0.5' : 'px-3.5 py-2.5 style-editorial:px-2'
          } min-h-0 overflow-y-auto overscroll-contain space-y-2 ${bodyMaxHeightClassName}`}
        >
          {preCommentsText && (
            <div className="rounded-control border border-border bg-surface-subtle px-2.5 py-1.5 text-xs italic leading-relaxed text-fg-muted">
              <span className="font-medium not-italic text-fg-secondary">Idea before move: </span>
              {preCommentsText}
            </div>
          )}

          {effectiveComment ? (
            <p className="text-sm leading-relaxed text-fg-secondary whitespace-pre-line break-words pr-1 max-w-[68ch]">
              {effectiveComment}
            </p>
          ) : (
            !preCommentsText && <p className="text-xs text-fg-muted">{emptyMessage}</p>
          )}
        </div>
      )}
    </div>
  );
}
