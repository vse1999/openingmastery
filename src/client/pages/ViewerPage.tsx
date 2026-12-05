import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  GraduationCap,
  List,
  MoreHorizontal,
  Pencil,
  Repeat,
  RotateCcw,
  Save,
  Swords,
  X,
} from 'lucide-react';
import { findNearestCourseNodeId, isScratchNodeId, playAnalysisMove } from '@shared/analysis';
import { resolveChapterColor } from '@shared/colorDetect';
import type {
  BoardArrow,
  BoardHighlight,
  ChapterData,
  CourseColor,
  CourseIndex,
  CourseNode,
} from '@shared/types';
import { api } from '../api/client';
import { ChessBoard } from '../components/ChessBoard';
import { EnginePanel } from '../components/EnginePanel';
import { EvalBar } from '../components/EvalBar';
import { ExplorerPanel } from '../components/ExplorerPanel';
import { MoveTree } from '../components/MoveTree';
import { BottomSheet, Button, buttonClasses, FeedbackBanner } from '../components/ui';
import { useBoardSwipe } from '../hooks/useBoardSwipe';
import { useSound } from '../hooks/useSound';
import { useStockfish } from '../hooks/useStockfish';

interface NodeIndexEntry {
  node: CourseNode;
  parent: CourseNode | null;
}

function indexTree(root: CourseNode): Map<string, NodeIndexEntry> {
  const map = new Map<string, NodeIndexEntry>();
  const walk = (node: CourseNode, parent: CourseNode | null) => {
    map.set(node.id, { node, parent });
    for (const child of node.children) {
      walk(child, node);
    }
  };
  walk(root, null);
  return map;
}

function treeContainsNode(root: CourseNode, targetId: string): boolean {
  if (root.id === targetId) return true;
  for (const child of root.children) {
    if (treeContainsNode(child, targetId)) return true;
  }
  return false;
}

const EMPTY_HIGHLIGHTS: BoardHighlight[] = [];

interface ChapterSidebarProps {
  courseIndex: CourseIndex;
  activeChapterIdx: number;
  exportingCourse: boolean;
  onSelectChapter: (idx: number) => void;
  onRenameChapter: (idx: number, title: string) => Promise<void>;
  onColorOverride: (idx: number, val: string) => Promise<void>;
  onExportFullCourse: () => Promise<void>;
}

const ChapterSidebar = memo(function ChapterSidebar({
  courseIndex,
  activeChapterIdx,
  exportingCourse,
  onSelectChapter,
  onRenameChapter,
  onColorOverride,
  onExportFullCourse,
}: ChapterSidebarProps) {
  const [editingChapterIdx, setEditingChapterIdx] = useState<number | null>(null);
  const [chapterTitleDraft, setChapterTitleDraft] = useState('');
  const [filter, setFilter] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector(`[data-chapter-idx="${activeChapterIdx}"]`);
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeChapterIdx]);

  const submitRename = async (idx: number) => {
    const trimmed = chapterTitleDraft.trim();
    if (!trimmed) return;
    await onRenameChapter(idx, trimmed);
    setEditingChapterIdx(null);
  };

  const normalizedFilter = filter.trim().toLowerCase();
  const visibleChapters = normalizedFilter
    ? courseIndex.chapters.filter(
        (ch) =>
          ch.title.toLowerCase().includes(normalizedFilter) ||
          String(ch.idx + 1).includes(normalizedFilter),
      )
    : courseIndex.chapters;

  const capColor = courseIndex.color.charAt(0).toUpperCase() + courseIndex.color.slice(1);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
          Chapters ({courseIndex.chapters.length})
        </h2>
        <Button
          variant="ghost"
          size="xs"
          disabled={exportingCourse}
          onClick={() => void onExportFullCourse()}
          title="Export entire course PGN"
          className="min-h-0 px-2 py-1"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{exportingCourse ? 'Exporting...' : 'Course PGN'}</span>
        </Button>
      </div>

      {courseIndex.chapters.length > 5 && (
        <div className="relative">
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter chapters..."
            aria-label="Filter chapters"
            className="w-full rounded-lg border border-border-strong bg-surface-subtle px-2.5 py-1.5 pr-7 text-xs text-fg placeholder:text-fg-muted focus-visible:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
          />
          {filter && (
            <button
              type="button"
              onClick={() => setFilter('')}
              aria-label="Clear chapter filter"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <div ref={listRef} className="space-y-1.5 max-h-[68vh] overflow-y-auto pr-1">
        {visibleChapters.length === 0 ? (
          <p className="py-4 text-center text-xs text-fg-muted">No chapters match &ldquo;{filter}&rdquo;.</p>
        ) : (
          visibleChapters.map((ch) => {
            const active = ch.idx === activeChapterIdx;
            const isEditingTitle = editingChapterIdx === ch.idx;
            return (
              <div
                key={ch.id}
                data-chapter-idx={ch.idx}
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  if (!isEditingTitle) onSelectChapter(ch.idx);
                }}
                className={`rounded-xl border p-2.5 transition-colors ${
                  isEditingTitle ? '' : 'cursor-pointer'
                } ${
                  active
                    ? 'border-emerald-500 bg-emerald-500/15 ring-1 ring-emerald-500/30'
                    : 'border-border bg-surface-subtle hover:border-border-strong hover:bg-surface-control/60'
                }`}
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
                      className="w-full rounded border border-emerald-500 bg-surface-control px-2 py-0.5 text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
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
                  <div className="flex items-start justify-between gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectChapter(ch.idx);
                      }}
                      className="flex-1 rounded text-left text-xs font-medium leading-snug text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
                    >
                      <span className="text-fg-muted mr-1">{ch.idx + 1}.</span>
                      <span>{ch.title}</span>
                    </button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingChapterIdx(ch.idx);
                        setChapterTitleDraft(ch.title);
                      }}
                      title="Rename chapter"
                      aria-label={`Rename chapter ${ch.idx + 1}`}
                      className="min-h-0 p-1 text-fg-muted"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />
                    </Button>
                  </div>
                )}

                <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-fg-muted">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span>
                      {ch.lineCount === 1 ? '1 line' : `${ch.lineCount} lines`}
                    </span>
                    {ch.isExercise && (
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs font-medium text-info-text">
                        Exercise
                      </span>
                    )}
                  </div>
                  <label
                    className="flex items-center gap-1 shrink-0"
                    title="Side to study and train in this chapter"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="text-xs text-fg-muted">Side:</span>
                    <select
                      aria-label={`Color override for chapter ${ch.idx + 1}`}
                      value={ch.colorOverride ?? 'inherit'}
                      onChange={(e) => void onColorOverride(ch.idx, e.target.value)}
                      className="rounded border border-border-strong bg-surface-control px-1.5 py-0.5 text-xs text-fg focus-visible:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
                    >
                      <option value="inherit">Auto ({capColor})</option>
                      <option value="white">White</option>
                      <option value="black">Black</option>
                      <option value="both">Both</option>
                    </select>
                  </label>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});

export function ViewerPage() {
  const { courseId } = useParams<{ courseId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { play } = useSound();

  const rawChapterIdx = Number(searchParams.get('chapterIdx'));
  const chapterIdx = Number.isInteger(rawChapterIdx) && rawChapterIdx >= 0 ? rawChapterIdx : 0;
  const targetNodeId = searchParams.get('nodeId');

  const [courseIndex, setCourseIndex] = useState<CourseIndex | null>(null);
  const [chapter, setChapter] = useState<ChapterData | null>(null);
  const [workingRoot, setWorkingRoot] = useState<CourseNode | null>(null);
  const [hasScratchMoves, setHasScratchMoves] = useState(false);
  const [nodeEdits, setNodeEdits] = useState<Record<string, string>>({});
  const [activeNodeId, setActiveNodeId] = useState<string>('');
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'moves' | 'engine' | 'explorer'>('moves');

  // Comment editing state
  const [commentDraft, setCommentDraft] = useState('');
  const [editingComment, setEditingComment] = useState(false);
  const [savingComment, setSavingComment] = useState(false);

  // Stockfish state
  const [engineEnabled, setEngineEnabled] = useState(false);
  const [engineDepth, setEngineDepth] = useState(16);
  const [multiPv, setMultiPv] = useState(2);

  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exportingCourse, setExportingCourse] = useState(false);
  const loadedCourseIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!courseId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setError(null);
    setActionError(null);
    if (loadedCourseIdRef.current !== courseId) {
      setLoading(true);
    } else {
      setChapterLoading(true);
    }

    api
      .getCourseBundle(courseId, chapterIdx)
      .then((res) => {
        if (cancelled) return;
        loadedCourseIdRef.current = res.index.id;
        setCourseIndex(res.index);
        setChapter(res.chapter);
        setWorkingRoot(res.chapter.root);
        setHasScratchMoves(false);
        setNodeEdits(res.nodeEdits);

        if (targetNodeId && treeContainsNode(res.chapter.root, targetNodeId)) {
          setActiveNodeId(targetNodeId);
        } else {
          setActiveNodeId(res.chapter.root.id);
        }

        const meta = res.index.chapters[res.chapter.idx];
        const effectiveColor = resolveChapterColor(
          res.index.color,
          meta?.colorOverride,
          meta?.detectedColor,
        );
        setOrientation(effectiveColor === 'black' ? 'black' : 'white');
        setLoading(false);
        setChapterLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load course');
        setLoading(false);
        setChapterLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [courseId, chapterIdx, targetNodeId]);

  const effectiveRoot = workingRoot ?? chapter?.root ?? null;

  const nodeMap = useMemo(() => {
    if (!effectiveRoot) return new Map<string, NodeIndexEntry>();
    return indexTree(effectiveRoot);
  }, [effectiveRoot]);

  const activeEntry = useMemo(
    () =>
      nodeMap.get(activeNodeId) ??
      (effectiveRoot ? { node: effectiveRoot, parent: null } : null),
    [nodeMap, activeNodeId, effectiveRoot],
  );
  const activeNode = activeEntry?.node ?? null;
  const activeFen = activeNode?.fen ?? chapter?.startFen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  useEffect(() => {
    if (!activeNode) return;
    const override = nodeEdits[activeNode.id];
    setCommentDraft(override !== undefined ? override : activeNode.comments.join(' '));
    setEditingComment(false);
  }, [activeNode, nodeEdits]);

  const stockfish = useStockfish(engineEnabled, activeFen, engineDepth, multiPv);

  const selectNode = useCallback(
    (nodeId: string, sound = true) => {
      const entry = nodeMap.get(nodeId);
      if (!entry) return;
      setActiveNodeId(nodeId);
      if (sound && entry.node.ply > 0) {
        if (entry.node.san.includes('+') || entry.node.san.includes('#')) play('check');
        else if (entry.node.san.includes('x')) play('capture');
        else play('move');
      }
    },
    [nodeMap, play],
  );

  const goStart = useCallback(() => {
    if (effectiveRoot) selectNode(effectiveRoot.id, false);
  }, [effectiveRoot, selectNode]);

  const goPrev = useCallback(() => {
    if (activeEntry?.parent) {
      selectNode(activeEntry.parent.id, false);
    }
  }, [activeEntry, selectNode]);

  const goNext = useCallback(() => {
    if (activeNode && activeNode.children.length > 0) {
      selectNode(activeNode.children[0]!.id, true);
    }
  }, [activeNode, selectNode]);

  const goEnd = useCallback(() => {
    let curr = activeNode;
    while (curr && curr.children.length > 0) {
      curr = curr.children[0]!;
    }
    if (curr) selectNode(curr.id, false);
  }, [activeNode, selectNode]);

  const goSibling = useCallback(
    (dir: -1 | 1) => {
      if (!activeEntry?.parent) return;
      const siblings = activeEntry.parent.children;
      const idx = siblings.findIndex((s) => s.id === activeEntry.node.id);
      if (idx === -1) return;
      const next = siblings[idx + dir];
      if (next) selectNode(next.id, true);
    },
    [activeEntry, selectNode],
  );

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drawerOpen) {
        setDrawerOpen(false);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        goSibling(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        goSibling(1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        goStart();
      } else if (e.key === 'End') {
        e.preventDefault();
        goEnd();
      } else if (e.key === 'f' || e.key === 'F') {
        setOrientation((o) => (o === 'white' ? 'black' : 'white'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, goPrev, goNext, goSibling, goStart, goEnd]);

  const handleSelectMoveNode = useCallback(
    (id: string) => {
      selectNode(id, true);
    },
    [selectNode],
  );

  const swipeHandlers = useBoardSwipe(goNext, goPrev, { ignoreInteractiveBoard: true });

  const handleBoardMove = useCallback(
    (uci: string) => {
      if (!effectiveRoot || !activeNode) return;
      const result = playAnalysisMove(effectiveRoot, activeNode.id, uci);
      if (!result) return;
      if (result.created) {
        setWorkingRoot(result.root);
        setHasScratchMoves(true);
      }
      setActiveNodeId(result.nextNodeId);
      if (result.san.includes('+') || result.san.includes('#')) play('check');
      else if (result.san.includes('x')) play('capture');
      else play('move');
    },
    [effectiveRoot, activeNode, play],
  );

  const handleBackToCourse = useCallback(() => {
    if (!effectiveRoot) return;
    const targetId = findNearestCourseNodeId(effectiveRoot, activeNodeId);
    selectNode(targetId, false);
  }, [effectiveRoot, activeNodeId, selectNode]);

  const handleClearAnalysis = useCallback(() => {
    if (!chapter || !effectiveRoot) return;
    const targetId = findNearestCourseNodeId(effectiveRoot, activeNodeId);
    setWorkingRoot(chapter.root);
    setHasScratchMoves(false);
    setActiveNodeId(targetId);
  }, [chapter, effectiveRoot, activeNodeId]);

  const handleSaveComment = async () => {
    if (!courseId || !activeNode || !chapter || isScratchNodeId(activeNode.id)) return;
    setSavingComment(true);
    setActionError(null);
    try {
      await api.saveNodeEdit(courseId, activeNode.id, chapter.idx, commentDraft);
      setNodeEdits((prev) => ({ ...prev, [activeNode.id]: commentDraft }));
      setEditingComment(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save comment');
    } finally {
      setSavingComment(false);
    }
  };

  const handleSelectChapter = useCallback(
    (idx: number) => {
      setSearchParams({ chapterIdx: String(idx) });
      setDrawerOpen(false);
    },
    [setSearchParams],
  );

  const handleChapterRename = useCallback(
    async (idx: number, title: string) => {
      if (!courseId) return;
      setActionError(null);
      try {
        await api.updateChapter(courseId, idx, { title });
        setCourseIndex((prev) =>
          prev
            ? {
                ...prev,
                chapters: prev.chapters.map((c) => (c.idx === idx ? { ...c, title } : c)),
              }
            : prev,
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to rename chapter');
      }
    },
    [courseId],
  );

  const handleChapterColorOverride = useCallback(
    async (idx: number, val: string) => {
      if (!courseId) return;
      const colorOverride = val === 'inherit' ? null : (val as CourseColor);
      setActionError(null);
      try {
        await api.updateChapter(courseId, idx, { colorOverride });
        setCourseIndex((prev) =>
          prev
            ? {
                ...prev,
                chapters: prev.chapters.map((c) => (c.idx === idx ? { ...c, colorOverride } : c)),
              }
            : prev,
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to update chapter color');
      }
    },
    [courseId],
  );

  const handleExportChapter = async () => {
    if (!chapter || !courseIndex) return;
    setActionError(null);
    try {
      const { exportChapterToPgn } = await import('@shared/pgn');
      const title = courseIndex.chapters[chapter.idx]?.title ?? chapter.title;
      const pgn = exportChapterToPgn(chapter, nodeEdits, title);
      const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${title.replace(/[^a-z0-9_-]+/gi, '_')}.pgn`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to export chapter');
    }
  };

  const handleExportFullCourse = useCallback(async () => {
    if (!courseId || !courseIndex || exportingCourse) return;
    setExportingCourse(true);
    setActionError(null);
    try {
      const [chapters, editsRes, { exportCourseToPgn }] = await Promise.all([
        api.loadAllCourseChapters(courseIndex),
        api.getNodeEdits(courseId),
        import('@shared/pgn'),
      ]);
      const titles: Record<number, string> = {};
      for (const meta of courseIndex.chapters) {
        titles[meta.idx] = meta.title;
      }
      const pgn = exportCourseToPgn(chapters, editsRes.nodeEdits, titles);
      const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${courseIndex.name.replace(/[^a-z0-9_-]+/gi, '_')}.pgn`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to export course');
    } finally {
      setExportingCourse(false);
    }
  }, [courseId, courseIndex, exportingCourse]);

  const engineBestMove = engineEnabled ? (stockfish.lines[0]?.pvUci[0] ?? '') : '';
  const arrows: BoardArrow[] = useMemo(() => {
    const list: BoardArrow[] = [...(activeNode?.arrows ?? [])];
    if (engineBestMove.length >= 4) {
      list.push({
        orig: engineBestMove.slice(0, 2),
        dest: engineBestMove.slice(2, 4),
        brush: 'blue',
      });
    }
    return list;
  }, [activeNode, engineBestMove]);

  const lastMove = useMemo<[string, string] | null>(
    () =>
      activeNode && activeNode.uci.length >= 4 && !activeNode.isNullMove
        ? [activeNode.uci.slice(0, 2), activeNode.uci.slice(2, 4)]
        : null,
    [activeNode],
  );

  const highlights = useMemo(
    () => (activeNode?.highlights.length ? activeNode.highlights : EMPTY_HIGHLIGHTS),
    [activeNode],
  );

  const repertoireChildUcis = useMemo(
    () =>
      new Set(
        (activeNode?.children ?? [])
          .filter((c) => !isScratchNodeId(c.id))
          .map((c) => c.uci),
      ),
    [activeNode],
  );

  const nearestCourseNodeId = useMemo(
    () => (effectiveRoot ? findNearestCourseNodeId(effectiveRoot, activeNodeId) : activeNodeId),
    [effectiveRoot, activeNodeId],
  );

  if (loading || (chapterLoading && !chapter)) {
    return <div className="py-16 text-center text-sm text-fg-muted">Loading study viewer...</div>;
  }

  if (error !== null || !courseIndex || !chapter) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-danger-text">{error ?? 'Course not found'}</p>
        <Link
          to="/"
          className="inline-block rounded text-sm text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
        >
          ← Back to Library
        </Link>
      </div>
    );
  }

  const currentMeta = courseIndex.chapters[chapter.idx];
  const atStart = !activeEntry?.parent;
  const atEnd = !activeNode || activeNode.children.length === 0;
  const hasMoves = chapter.root.children.length > 0;

  return (
    <div className="space-y-3">
      {actionError && (
        <FeedbackBanner
          kind="error"
          compact
          action={
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setActionError(null)}
              aria-label="Dismiss error"
              className="min-h-0 p-0.5 text-danger-text hover:bg-red-500/20"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          }
        >
          {actionError}
        </FeedbackBanner>
      )}
      {/* Top breadcrumb & actions */}
      <div className="flex items-center justify-between gap-2 sm:flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-1 sm:flex-initial">
          <Link
            to="/"
            className={buttonClasses({
              variant: 'secondary',
              size: 'xs',
              className: 'shrink-0',
            })}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Library</span>
          </Link>
          <h1 className="truncate text-sm sm:text-lg font-bold text-fg min-w-0">
            <span className="hidden sm:inline">{courseIndex.name} — </span>
            {currentMeta?.title}
          </h1>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setDrawerOpen(true)}
            className="lg:hidden"
          >
            <List className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              Chapters
              <span className="hidden sm:inline">
                {' '}
                ({chapter.idx + 1}/{courseIndex.chapters.length})
              </span>
            </span>
          </Button>

          {/* Mobile secondary actions trigger */}
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setActionsOpen(true)}
            aria-label="Chapter actions"
            aria-haspopup="dialog"
            aria-expanded={actionsOpen}
            className="sm:hidden px-2"
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>

          {/* Desktop/tablet inline secondary actions */}
          <div className="hidden sm:flex sm:flex-wrap sm:items-center sm:gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              onClick={() => void handleExportChapter()}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export Chapter</span>
            </Button>
            <Button
              variant="primary"
              size="xs"
              disabled={!hasMoves}
              title={!hasMoves ? 'No moves in this chapter' : undefined}
              onClick={() =>
                navigate(
                  `/learn?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}`,
                )
              }
            >
              <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Start learning from here</span>
            </Button>
            <Button
              variant="warn"
              size="xs"
              disabled={!hasMoves}
              title={!hasMoves ? 'No moves in this chapter' : undefined}
              onClick={() =>
                navigate(
                  `/review?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}&drill=1`,
                )
              }
            >
              <Swords className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Drill this line</span>
            </Button>
          </div>
        </div>
      </div>

      {/* 3-column Desktop / 2-column Tablet / Stacked Mobile layout */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
        {/* Left Sidebar (Desktop) */}
        <aside className="hidden lg:block lg:col-span-3 rounded-2xl border border-border bg-surface p-3">
          <ChapterSidebar
            courseIndex={courseIndex}
            activeChapterIdx={chapter.idx}
            exportingCourse={exportingCourse}
            onSelectChapter={handleSelectChapter}
            onRenameChapter={handleChapterRename}
            onColorOverride={handleChapterColorOverride}
            onExportFullCourse={handleExportFullCourse}
          />
        </aside>

        {/* Center Board + EvalBar + Thumb Controls */}
        <section className="md:col-span-7 lg:col-span-5 space-y-2.5">
          <div className="flex items-stretch gap-2 w-full max-w-[min(68vh,560px)] mx-auto">
            <EvalBar
              enabled={engineEnabled}
              topLine={stockfish.lines[0]}
              orientation={orientation}
            />
            <div className="flex-1 min-w-0">
              <ChessBoard
                fen={activeFen}
                orientation={orientation}
                interactive={true}
                lastMove={lastMove}
                arrows={arrows}
                highlights={highlights}
                onMove={handleBoardMove}
              />
            </div>
          </div>

          {/* Thumb-friendly Navigation Controls */}
          <div
            className="grid grid-cols-5 gap-1.5 w-full max-w-[min(68vh,560px)] mx-auto"
            {...swipeHandlers}
          >
            <button
              type="button"
              disabled={atStart}
              onClick={goStart}
              aria-label="Start of chapter"
              title="Start of chapter (Home)"
              className="flex h-11 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-surface-control active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <ChevronsLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={atStart}
              onClick={goPrev}
              aria-label="Previous move"
              title="Previous move (←)"
              className="flex h-11 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-surface-control active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
              aria-label="Flip board"
              title="Flip board (F)"
              className="flex h-11 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-surface-control active:scale-95 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <Repeat className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={atEnd}
              onClick={goNext}
              aria-label="Next move"
              title="Next move (→)"
              className="flex h-11 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-surface-control active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={atEnd}
              onClick={goEnd}
              aria-label="End of mainline"
              title="End of mainline (End)"
              className="flex h-11 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-surface-control active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <ChevronsRight className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <p className="hidden sm:block text-center text-xs text-fg-muted">
            Shortcuts: ←/→ moves · ↑/↓ variations · F flip
          </p>
        </section>

        {/* Right Panel: Tabs (Moves | Engine | Explorer) + Comment Editor */}
        <section className="md:col-span-5 lg:col-span-4 rounded-2xl border border-border bg-surface p-3 space-y-3">
          <div
            role="tablist"
            aria-label="Study tools"
            className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-surface-subtle p-1 text-xs font-medium"
          >
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'moves'}
              onClick={() => setRightTab('moves')}
              className={`rounded-lg py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                rightTab === 'moves'
                  ? 'bg-accent text-accent-fg font-semibold'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              Moves
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'engine'}
              onClick={() => setRightTab('engine')}
              className={`rounded-lg py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                rightTab === 'engine'
                  ? 'bg-accent text-accent-fg font-semibold'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              Engine {engineEnabled ? '●' : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'explorer'}
              onClick={() => setRightTab('explorer')}
              className={`rounded-lg py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                rightTab === 'explorer'
                  ? 'bg-accent text-accent-fg font-semibold'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              Explorer
            </button>
          </div>

          {rightTab === 'moves' && (
            <div className="space-y-3">
              {(hasScratchMoves || isScratchNodeId(activeNodeId)) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-500/10 px-2.5 py-1.5 text-xs">
                  <span className="font-medium text-info-text">Analysis mode</span>
                  <div className="flex items-center gap-1.5">
                    {isScratchNodeId(activeNodeId) && (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={handleBackToCourse}
                        className="min-h-0 px-2 py-1"
                      >
                        Back to course
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={handleClearAnalysis}
                      className="min-h-0 px-2 py-1"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>Clear analysis</span>
                    </Button>
                  </div>
                </div>
              )}

              <div className="max-h-[42vh] overflow-y-auto pr-1">
                <MoveTree
                  key={chapter.id}
                  root={effectiveRoot ?? chapter.root}
                  startFen={chapter.startFen}
                  activeNodeId={activeNodeId}
                  nodeEdits={nodeEdits}
                  onSelectNode={handleSelectMoveNode}
                />
              </div>

              {/* Comment Editor for active node */}
              {activeNode && (
                <div className="border-t border-border pt-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-fg-secondary">
                      {activeNode.ply === 0 ? 'Chapter Note' : `Note on ${activeNode.san}`}
                    </span>
                    {!editingComment && !isScratchNodeId(activeNode.id) && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingComment(true)}
                        className="min-h-0 px-2 py-0.5 text-accent-text hover:bg-emerald-500/10"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                        <span>Edit comment</span>
                      </Button>
                    )}
                  </div>

                  {isScratchNodeId(activeNode.id) ? (
                    <p className="text-xs italic text-fg-muted">
                      Exploratory move (not saved to course)
                    </p>
                  ) : editingComment ? (
                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={commentDraft}
                        onChange={(e) => setCommentDraft(e.target.value)}
                        placeholder="Add your personal study note..."
                        aria-label="Study note"
                        className="w-full rounded-lg border border-border-strong bg-surface-control p-2 text-xs text-fg placeholder:text-fg-muted focus-visible:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
                      />
                      <div className="flex justify-end gap-1.5">
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => {
                            setEditingComment(false);
                            setCommentDraft(nodeEdits[activeNode.id] ?? activeNode.comments.join(' '));
                          }}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="primary"
                          size="xs"
                          disabled={savingComment}
                          onClick={() => void handleSaveComment()}
                        >
                          <Save className="h-3 w-3" aria-hidden="true" />
                          <span>{savingComment ? 'Saving...' : 'Save'}</span>
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-fg-muted min-h-[1.5rem]">
                      {commentDraft.trim() || 'No comment on this move yet.'}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {rightTab === 'engine' && (
            <EnginePanel
              enabled={engineEnabled}
              onToggle={() => setEngineEnabled((v) => !v)}
              depth={engineDepth}
              onDepthChange={setEngineDepth}
              multiPv={multiPv}
              onMultiPvChange={setMultiPv}
              searching={stockfish.searching}
              lines={stockfish.lines}
              error={stockfish.error}
              onSelectUci={handleBoardMove}
            />
          )}

          {rightTab === 'explorer' && (
            <ExplorerPanel
              fen={activeFen}
              repertoireChildUcis={repertoireChildUcis}
              onSelectUci={handleBoardMove}
            />
          )}
        </section>
      </div>

      {/* Mobile Chapter Actions Sheet */}
      <BottomSheet
        open={actionsOpen}
        onClose={() => setActionsOpen(false)}
        title="Chapter Actions"
      >
        <div className="space-y-2">
          <Button
            variant="primary"
            size="md"
            fullWidth
            disabled={!hasMoves}
            title={!hasMoves ? 'No moves in this chapter' : undefined}
            onClick={() => {
              setActionsOpen(false);
              navigate(
                `/learn?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}`,
              );
            }}
            className="justify-start"
          >
            <GraduationCap className="h-4 w-4" aria-hidden="true" />
            <span>Start learning from here</span>
          </Button>
          <Button
            variant="warn"
            size="md"
            fullWidth
            disabled={!hasMoves}
            title={!hasMoves ? 'No moves in this chapter' : undefined}
            onClick={() => {
              setActionsOpen(false);
              navigate(
                `/review?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}&drill=1`,
              );
            }}
            className="justify-start"
          >
            <Swords className="h-4 w-4" aria-hidden="true" />
            <span>Drill this line</span>
          </Button>
          <Button
            variant="secondary"
            size="md"
            fullWidth
            onClick={() => {
              setActionsOpen(false);
              void handleExportChapter();
            }}
            className="justify-start"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Export Chapter</span>
          </Button>
        </div>
      </BottomSheet>

      {/* Mobile Chapters Drawer */}
      {drawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Chapters"
          className="fixed inset-0 z-50 flex bg-black/70 backdrop-blur-xs lg:hidden"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            className="w-80 max-w-[85vw] bg-surface border-r border-border text-fg p-4 h-full overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="font-semibold text-sm">{courseIndex.name}</span>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close chapters drawer"
                className="text-fg-muted"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </Button>
            </div>
            <ChapterSidebar
              courseIndex={courseIndex}
              activeChapterIdx={chapter.idx}
              exportingCourse={exportingCourse}
              onSelectChapter={handleSelectChapter}
              onRenameChapter={handleChapterRename}
              onColorOverride={handleChapterColorOverride}
              onExportFullCourse={handleExportFullCourse}
            />
          </div>
        </div>
      )}
    </div>
  );
}
