import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, FolderOpen, GitBranch, Pencil, X } from 'lucide-react';
import { fixMojibake } from '@shared/text';
import {
  computeVariationLabels,
  getChapterDisplayTitle,
  groupChaptersIntoSections,
  type ChapterSectionGroup,
} from '@shared/sections';
import type { EnumeratedLine } from '@shared/training';
import type { ChapterMeta, CourseIndex } from '@shared/types';
import { Badge, Button } from './ui';

export interface ChapterNavigatorProgress {
  total: number;
  learned?: number;
  due?: number;
  avgDepth?: number | null;
  lines?: EnumeratedLine[];
}

export interface ChapterNavigatorProps {
  courseIndex: CourseIndex;
  activeChapterIdx: number | 'all';
  activeLineId?: string | 'auto';
  chapterProgressMap?: ReadonlyMap<number, ChapterNavigatorProgress>;
  depthByChapterIdx?: ReadonlyMap<number, number>;
  learnedLineIds?: ReadonlySet<string>;
  allowAllChapters?: boolean;
  allowExpandVariations?: boolean;
  showColorOverride?: boolean;
  showRename?: boolean;
  fillHeight?: boolean;
  onSelectChapter: (idx: number | 'all') => void;
  onSelectLine?: (chapterIdx: number, lineId: string) => void;
  onRenameChapter?: (idx: number, title: string) => Promise<void>;
  onColorOverride?: (idx: number, val: string) => Promise<void>;
  headerRight?: ReactNode;
  maxHeightClassName?: string;
  className?: string;
}

function formatVariationCount(count: number): string {
  return count === 1 ? '1 variation' : `${count} variations`;
}

function computeDefaultCollapsedSections(
  sections: readonly ChapterSectionGroup[],
  totalChapters: number,
  activeChapterIdx: number | 'all',
): Set<string> {
  const collapsible = sections.filter((s) => s.isCollapsible);
  if (collapsible.length <= 2 && totalChapters <= 25) {
    return new Set();
  }
  const collapsed = new Set<string>();
  for (const sec of collapsible) {
    const containsActive =
      typeof activeChapterIdx === 'number' &&
      sec.chapters.some((c) => c.idx === activeChapterIdx);
    if (!containsActive) {
      collapsed.add(sec.id);
    }
  }
  return collapsed;
}

export const ChapterNavigator = memo(function ChapterNavigator({
  courseIndex,
  activeChapterIdx,
  activeLineId = 'auto',
  chapterProgressMap,
  depthByChapterIdx: externalDepthMap,
  learnedLineIds,
  allowAllChapters = false,
  allowExpandVariations = false,
  showColorOverride = false,
  showRename = false,
  fillHeight = false,
  onSelectChapter,
  onSelectLine,
  onRenameChapter,
  onColorOverride,
  headerRight,
  maxHeightClassName = 'max-h-[65vh]',
  className = '',
}: ChapterNavigatorProps) {
  const [filter, setFilter] = useState('');
  const [expandedChapters, setExpandedChapters] = useState<Set<number>>(() =>
    typeof activeChapterIdx === 'number' ? new Set([activeChapterIdx]) : new Set(),
  );
  const [editingChapterIdx, setEditingChapterIdx] = useState<number | null>(null);
  const [chapterTitleDraft, setChapterTitleDraft] = useState('');
  const [visibleChapterCap, setVisibleChapterCap] = useState(80);
  const listRef = useRef<HTMLDivElement | null>(null);

  const depthByChapterIdx = useMemo(() => {
    const map = new Map<number, number>();
    if (externalDepthMap) {
      for (const [idx, depth] of externalDepthMap.entries()) {
        if (typeof depth === 'number' && depth > 0) map.set(idx, depth);
      }
    }
    if (chapterProgressMap) {
      for (const [idx, prog] of chapterProgressMap.entries()) {
        if (typeof prog.avgDepth === 'number' && prog.avgDepth > 0) {
          map.set(idx, prog.avgDepth);
        }
      }
    }
    return map;
  }, [chapterProgressMap, externalDepthMap]);

  const sections = useMemo(
    () => groupChaptersIntoSections(courseIndex.chapters, depthByChapterIdx),
    [courseIndex.chapters, depthByChapterIdx],
  );

  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() =>
    computeDefaultCollapsedSections(sections, courseIndex.chapters.length, activeChapterIdx),
  );

  const lastCourseIdRef = useRef(courseIndex.id);
  useEffect(() => {
    if (lastCourseIdRef.current !== courseIndex.id) {
      lastCourseIdRef.current = courseIndex.id;
      setCollapsedSections(
        computeDefaultCollapsedSections(sections, courseIndex.chapters.length, activeChapterIdx),
      );
    }
  }, [courseIndex.id, courseIndex.chapters.length, sections, activeChapterIdx]);

  // Auto-expand the section containing activeChapterIdx when it changes
  useEffect(() => {
    if (typeof activeChapterIdx !== 'number') return;
    const owner = sections.find((s) =>
      s.chapters.some((ch) => ch.idx === activeChapterIdx),
    );
    if (owner && owner.isCollapsible) {
      setCollapsedSections((prev) => {
        if (!prev.has(owner.id)) return prev;
        const next = new Set(prev);
        next.delete(owner.id);
        return next;
      });
    }
  }, [activeChapterIdx, sections]);

  // Scroll active chapter into view within the navigator list only (never scrolling outer window)
  useEffect(() => {
    const container = listRef.current;
    if (!container || typeof activeChapterIdx !== 'number') return;
    const activeEl = container.querySelector(`[data-chapter-idx="${activeChapterIdx}"]`);
    if (!(activeEl instanceof HTMLElement)) return;
    const cRect = container.getBoundingClientRect();
    const elRect = activeEl.getBoundingClientRect();
    if (elRect.top < cRect.top) {
      container.scrollTop -= cRect.top - elRect.top + 8;
    } else if (elRect.bottom > cRect.bottom) {
      container.scrollTop += elRect.bottom - cRect.bottom + 8;
    }
  }, [activeChapterIdx]);

  const normalizedFilter = filter.trim().toLowerCase();

  const filteredSections = useMemo(() => {
    if (!normalizedFilter) return sections;
    const out: ChapterSectionGroup[] = [];
    for (const sec of sections) {
      const sectionMatches = sec.title.toLowerCase().includes(normalizedFilter);
      if (sectionMatches) {
        out.push(sec);
        continue;
      }
      const matchingChapters = sec.chapters.filter(
        (ch) =>
          ch.title.toLowerCase().includes(normalizedFilter) ||
          String(ch.idx + 1).includes(normalizedFilter),
      );
      if (matchingChapters.length > 0) {
        const totalLines = matchingChapters.reduce((sum, ch) => sum + ch.lineCount, 0);
        out.push({
          ...sec,
          chapters: matchingChapters,
          totalLines,
        });
      }
    }
    return out;
  }, [sections, normalizedFilter]);

  const courseTotals = useMemo(() => {
    if (!chapterProgressMap) return null;
    let total = 0;
    let learned = 0;
    let hasLearned = false;
    for (const prog of chapterProgressMap.values()) {
      total += prog.total;
      if (typeof prog.learned === 'number') {
        learned += prog.learned;
        hasLearned = true;
      }
    }
    return hasLearned ? { total, learned } : null;
  }, [chapterProgressMap]);

  const toggleSection = (sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  const toggleChapterLines = (idx: number) => {
    setExpandedChapters((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const submitRename = async (idx: number) => {
    if (!onRenameChapter) return;
    const trimmed = chapterTitleDraft.trim();
    if (!trimmed) return;
    await onRenameChapter(idx, trimmed);
    setEditingChapterIdx(null);
  };

  const capColor = courseIndex.color.charAt(0).toUpperCase() + courseIndex.color.slice(1);

  const renderChapterRow = (
    ch: ChapterMeta,
    insideSection: boolean,
    sectionTitle: string | null,
    duplicateSuffix?: string,
  ) => {
    const active = activeChapterIdx === ch.idx;
    const isEditingTitle = editingChapterIdx === ch.idx;
    const prog = chapterProgressMap?.get(ch.idx);
    const totalLines = prog?.total ?? ch.lineCount;
    const hasLearnedProgress = prog !== undefined && typeof prog.learned === 'number';
    const learnedCount = hasLearnedProgress ? prog!.learned! : 0;
    const avgDepth =
      prog?.avgDepth ?? depthByChapterIdx.get(ch.idx) ?? ch.avgDepth ?? null;
    const lines = prog?.lines ?? [];
    const linesExpanded = allowExpandVariations && expandedChapters.has(ch.idx) && lines.length > 0;
    const pct = totalLines > 0 ? Math.min(100, Math.round((learnedCount / totalLines) * 100)) : 0;
    const baseDisplayTitle = fixMojibake(
      insideSection ? getChapterDisplayTitle(ch, sectionTitle) : ch.title,
    );
    const displayTitle = duplicateSuffix ? `${baseDisplayTitle} ${duplicateSuffix}` : baseDisplayTitle;
    const fixedRawTitle = fixMojibake(ch.title);

    return (
      <div
        key={ch.id}
        data-chapter-idx={ch.idx}
        aria-current={active ? 'true' : undefined}
        style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 42px' }}
        className={`rounded-control border-l-2 transition-colors ${
          insideSection ? 'ml-2' : ''
        } ${
          active
            ? 'border-l-accent bg-accent/12'
            : 'border-l-transparent hover:bg-surface-subtle'
        }`}
      >
        <div
          onClick={() => {
            if (!isEditingTitle) onSelectChapter(ch.idx);
          }}
          className={`p-2 ${isEditingTitle ? '' : 'cursor-pointer'}`}
        >
          {isEditingTitle ? (
            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <input
                type="text"
                value={chapterTitleDraft}
                onChange={(e) => setChapterTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitRename(ch.idx);
                  if (e.key === 'Escape') setEditingChapterIdx(null);
                }}
                aria-label={`Chapter ${ch.idx + 1} title`}
                className="w-full rounded border border-accent bg-surface-control px-2 py-0.5 text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                autoFocus
              />
              <Button
                variant="primary"
                size="xs"
                onClick={() => void submitRename(ch.idx)}
                className="min-h-0 px-2 py-0.5"
              >
                Save
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setEditingChapterIdx(null)}
                aria-label="Cancel rename"
                title="Cancel"
                className="min-h-0 p-1 text-fg-muted"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <div className="flex items-start justify-between gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectChapter(ch.idx);
                }}
                title={fixedRawTitle}
                className="flex-1 rounded text-left text-xs font-medium leading-snug text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                {displayTitle}
              </button>

              <div className="flex items-center gap-0.5 shrink-0">
                {allowExpandVariations && lines.length > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleChapterLines(ch.idx);
                    }}
                    aria-expanded={linesExpanded}
                    aria-label={linesExpanded ? 'Hide variations' : 'Show variations'}
                    title={linesExpanded ? 'Hide variations' : 'Browse variations'}
                    className="inline-flex items-center gap-0.5 rounded-chip px-1.5 py-0.5 text-[11px] font-medium text-fg-muted hover:bg-surface-control hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    <GitBranch className="h-3 w-3" aria-hidden="true" />
                    {linesExpanded ? (
                      <ChevronDown className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                )}

                {showRename && onRenameChapter && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingChapterIdx(ch.idx);
                      setChapterTitleDraft(fixedRawTitle);
                    }}
                    title="Rename chapter"
                    aria-label={`Rename chapter ${ch.idx + 1}`}
                    className="min-h-0 p-1 text-fg-muted"
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Variation Details Metadata Row */}
          <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-fg-muted">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span>
                {formatVariationCount(totalLines)}
                {typeof avgDepth === 'number' && avgDepth > 0
                  ? ` · ${avgDepth.toFixed(1)} avg. depth`
                  : ''}
              </span>
              {ch.isExercise && (
                <Badge tone="info" size="xs">
                  Exercise
                </Badge>
              )}
              {prog && typeof prog.due === 'number' && prog.due > 0 && (
                <Badge tone="warn" size="xs">
                  {prog.due} due
                </Badge>
              )}
            </div>

            {hasLearnedProgress && totalLines > 0 && (
              <span className="font-medium tabular-nums text-fg-secondary">
                {learnedCount}/{totalLines}
              </span>
            )}
          </div>

          {/* Progress Bar (only when tracking learning progress) */}
          {hasLearnedProgress && totalLines > 0 && (
            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-control">
              <div
                className="h-full bg-accent transition-all"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}

          {/* Optional Color Override */}
          {showColorOverride && onColorOverride && (
            <div className="mt-1.5 flex items-center justify-end">
              <label
                className="flex items-center gap-1 text-[11px] text-fg-muted"
                title="Side to study and train in this chapter"
                onClick={(e) => e.stopPropagation()}
              >
                <span>Side:</span>
                <select
                  aria-label={`Color override for chapter ${ch.idx + 1}`}
                  value={ch.colorOverride ?? 'inherit'}
                  onChange={(e) => void onColorOverride(ch.idx, e.target.value)}
                  className="rounded border border-border-strong bg-surface-control px-1.5 py-0.5 text-[11px] text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                >
                  <option value="inherit">Auto ({capColor})</option>
                  <option value="white">White</option>
                  <option value="black">Black</option>
                  <option value="both">Both</option>
                </select>
              </label>
            </div>
          )}
        </div>

        {/* Expanded Variations List */}
        {linesExpanded && (
          <ExpandedVariationsList
            chapterIdx={ch.idx}
            lines={lines}
            activeLineId={active ? activeLineId : undefined}
            learnedLineIds={learnedLineIds}
            onSelectLine={(lineId) => onSelectLine?.(ch.idx, lineId)}
          />
        )}
      </div>
    );
  };

  return (
    <div
      className={[
        fillHeight ? 'flex flex-col min-h-0 h-full gap-2.5' : 'space-y-2.5',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="flex items-center justify-between gap-2 px-0.5 shrink-0">
        <h2 className="om-eyebrow whitespace-nowrap truncate min-w-0">
          Chapters ({courseIndex.chapters.length})
        </h2>
        <div className="shrink-0">{headerRight}</div>
      </div>

      {courseIndex.chapters.length > 4 && (
        <div className="relative shrink-0">
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter sections or chapters..."
            aria-label="Filter sections or chapters"
            className="w-full rounded-control border border-border-strong bg-surface-subtle px-2.5 py-1.5 pr-7 text-xs text-fg placeholder:text-fg-muted focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          />
          {filter && (
            <button
              type="button"
              onClick={() => setFilter('')}
              aria-label="Clear filter"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <div
        ref={listRef}
        className={`space-y-1.5 overflow-y-auto pr-1 ${
          fillHeight ? 'flex-1 min-h-0' : maxHeightClassName
        }`}
      >
        {allowAllChapters && !normalizedFilter && (
          <button
            type="button"
            onClick={() => onSelectChapter('all')}
            aria-current={activeChapterIdx === 'all' ? 'true' : undefined}
            className={`w-full rounded-control border-l-2 p-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
              activeChapterIdx === 'all'
                ? 'border-l-accent bg-accent/12'
                : 'border-l-transparent bg-surface-subtle/50 hover:bg-surface-subtle'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-fg">All Chapters</span>
              {courseTotals && (
                <span className="text-[11px] font-medium tabular-nums text-fg-secondary">
                  {courseTotals.learned}/{courseTotals.total} learned
                </span>
              )}
            </div>
            {courseTotals && courseTotals.total > 0 && (
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-control">
                <div
                  className="h-full bg-accent transition-all"
                  style={{
                    width: `${Math.min(100, Math.round((courseTotals.learned / courseTotals.total) * 100))}%`,
                  }}
                />
              </div>
            )}
          </button>
        )}

        {filteredSections.length === 0 ? (
          <p className="py-4 text-center text-xs text-fg-muted">
            No sections or chapters match &ldquo;{filter}&rdquo;.
          </p>
        ) : (
          filteredSections.map((group) => {
            if (!group.isCollapsible) {
              return renderChapterRow(group.chapters[0]!, false, null);
            }

            const isCollapsed = !normalizedFilter && collapsedSections.has(group.id);
            const hasActiveChild =
              typeof activeChapterIdx === 'number' &&
              group.chapters.some((c) => c.idx === activeChapterIdx);

            let secLearned = 0;
            let secTotal = 0;
            let secHasLearned = false;
            if (chapterProgressMap) {
              for (const ch of group.chapters) {
                const p = chapterProgressMap.get(ch.idx);
                if (p) {
                  secTotal += p.total;
                  if (typeof p.learned === 'number') {
                    secLearned += p.learned;
                    secHasLearned = true;
                  }
                }
              }
            }

            return (
              <div key={group.id} className="space-y-1">
                <button
                  type="button"
                  onClick={() => toggleSection(group.id)}
                  aria-expanded={!isCollapsed}
                  className={`w-full rounded-control border-b border-border p-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                    hasActiveChild
                      ? 'bg-accent/6 text-fg'
                      : 'hover:bg-surface-subtle'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-1.5 min-w-0">
                      <span className="mt-0.5 text-fg-muted shrink-0">
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                          <span className="text-xs font-semibold text-fg leading-snug">
                            {group.title}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-fg-muted">
                          {group.chapters.length} chapters · {formatVariationCount(group.totalLines)}
                          {typeof group.avgDepth === 'number' && group.avgDepth > 0
                            ? ` · ${group.avgDepth.toFixed(1)} avg. depth`
                            : ''}
                        </div>
                      </div>
                    </div>

                    {secHasLearned && secTotal > 0 && (
                      <span className="shrink-0 rounded-chip bg-surface-control px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-fg-secondary">
                        {secLearned}/{secTotal}
                      </span>
                    )}
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="space-y-1 border-l border-border-strong ml-2.5 pl-1">
                    {(() => {
                      const shown = normalizedFilter
                        ? group.chapters
                        : group.chapters.slice(0, visibleChapterCap);
                      const counts = new Map<string, number>();
                      for (const c of group.chapters) {
                        const t = fixMojibake(getChapterDisplayTitle(c, group.title));
                        counts.set(t, (counts.get(t) ?? 0) + 1);
                      }
                      const seen = new Map<string, number>();
                      return shown.map((ch) => {
                        const t = fixMojibake(getChapterDisplayTitle(ch, group.title));
                        const totalDup = counts.get(t) ?? 0;
                        let suffix: string | undefined;
                        if (totalDup > 1) {
                          const ord = (seen.get(t) ?? 0) + 1;
                          seen.set(t, ord);
                          suffix = `(#${ord})`;
                        }
                        return renderChapterRow(ch, true, group.title, suffix);
                      });
                    })()}
                    {!normalizedFilter && group.chapters.length > visibleChapterCap && (
                      <button
                        type="button"
                        onClick={() => setVisibleChapterCap((c) => c + 80)}
                        className="w-full py-1.5 text-center text-xs font-medium text-accent-text hover:underline cursor-pointer"
                      >
                        Show more chapters ({group.chapters.length - visibleChapterCap} remaining)
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});

interface ExpandedVariationsListProps {
  chapterIdx: number;
  lines: EnumeratedLine[];
  activeLineId?: string;
  learnedLineIds?: ReadonlySet<string>;
  onSelectLine: (lineId: string) => void;
}

function ExpandedVariationsList({
  lines,
  activeLineId,
  learnedLineIds,
  onSelectLine,
}: ExpandedVariationsListProps) {
  const labels = useMemo(() => computeVariationLabels(lines), [lines]);

  return (
    <div className="border-t border-border bg-surface/60 px-2 py-1.5 space-y-1 rounded-b-panel">
      {labels.map((v) => {
        const isSelected = activeLineId === v.lineId;
        const isLearned = learnedLineIds?.has(v.lineId) ?? false;
        return (
          <button
            key={v.lineId}
            type="button"
            onClick={() => onSelectLine(v.lineId)}
            className={`w-full rounded-control px-2 py-1.5 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
              isSelected
                ? 'bg-accent/15 text-accent-text'
                : 'hover:bg-surface-control text-fg-secondary'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-mono font-medium truncate">
                {v.index}. {v.branchLabel}
              </span>
              <span className="flex items-center gap-1 shrink-0 text-fg-muted">
                <span>{v.plyCount}p</span>
                {isLearned && <Check className="h-3 w-3 text-accent-text" aria-label="Learned" />}
              </span>
            </div>
            {v.commentHint && (
              <p className="mt-0.5 text-[11px] text-fg-muted truncate">{v.commentHint}</p>
            )}
          </button>
        );
      })}
    </div>
  );
}
