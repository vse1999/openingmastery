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

  const submitRename = async (idx: number) => {
    const trimmed = chapterTitleDraft.trim();
    if (!trimmed) return;
    await onRenameChapter(idx, trimmed);
    setEditingChapterIdx(null);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Chapters ({courseIndex.chapters.length})
        </h2>
        <button
          type="button"
          disabled={exportingCourse}
          onClick={() => void onExportFullCourse()}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          title="Export entire course PGN"
        >
          <Download className="h-3.5 w-3.5" />
          <span>{exportingCourse ? 'Exporting...' : 'Course PGN'}</span>
        </button>
      </div>

      <div className="space-y-1 max-h-[68vh] overflow-y-auto pr-1">
        {courseIndex.chapters.map((ch) => {
          const active = ch.idx === activeChapterIdx;
          const isEditingTitle = editingChapterIdx === ch.idx;
          return (
            <div
              key={ch.id}
              className={`rounded-xl border p-2.5 transition ${
                active
                  ? 'border-emerald-500/60 bg-emerald-500/10'
                  : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
              }`}
            >
              {isEditingTitle ? (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={chapterTitleDraft}
                    onChange={(e) => setChapterTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void submitRename(ch.idx);
                      if (e.key === 'Escape') setEditingChapterIdx(null);
                    }}
                    className="w-full rounded border border-emerald-500 bg-slate-800 px-2 py-0.5 text-xs text-slate-100"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => void submitRename(ch.idx)}
                    className="rounded bg-emerald-500 px-2 py-0.5 text-xs font-semibold text-slate-950"
                  >
                    Save
                  </button>
                </div>
              ) : (
                <div className="flex items-start justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectChapter(ch.idx)}
                    className="flex-1 text-left text-xs font-medium leading-snug"
                  >
                    <span className="text-slate-400 mr-1">{ch.idx + 1}.</span>
                    <span>{ch.title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingChapterIdx(ch.idx);
                      setChapterTitleDraft(ch.title);
                    }}
                    aria-label={`Rename chapter ${ch.idx + 1}`}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                </div>
              )}

              <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {ch.lineCount} lines {ch.isExercise ? '• Exercise' : ''}
                </span>
                <select
                  aria-label={`Color override for chapter ${ch.idx + 1}`}
                  value={ch.colorOverride ?? 'inherit'}
                  onChange={(e) => void onColorOverride(ch.idx, e.target.value)}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300"
                >
                  <option value="inherit">Course ({courseIndex.color})</option>
                  <option value="white">White</option>
                  <option value="black">Black</option>
                  <option value="both">Both</option>
                </select>
              </div>
            </div>
          );
        })}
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
  }, [goPrev, goNext, goSibling, goStart, goEnd]);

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
    return <div className="py-16 text-center text-sm text-slate-400">Loading study viewer...</div>;
  }

  if (error !== null || !courseIndex || !chapter) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-red-400">{error ?? 'Course not found'}</p>
        <Link to="/" className="inline-block text-sm text-emerald-400 hover:underline">
          ← Back to Library
        </Link>
      </div>
    );
  }

  const currentMeta = courseIndex.chapters[chapter.idx];

  return (
    <div className="space-y-3">
      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="rounded p-0.5 text-red-300 hover:bg-red-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {/* Top breadcrumb & actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Link
            to="/"
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Library</span>
          </Link>
          <h1 className="truncate text-base sm:text-lg font-bold">
            {courseIndex.name} — {currentMeta?.title}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="lg:hidden inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200"
          >
            <List className="h-3.5 w-3.5" />
            <span>Chapters</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportChapter()}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Chapter</span>
          </button>
          <button
            type="button"
            onClick={() =>
              navigate(
                `/learn?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}`,
              )
            }
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
          >
            <GraduationCap className="h-3.5 w-3.5" />
            <span>Start learning from here</span>
          </button>
          <button
            type="button"
            onClick={() =>
              navigate(
                `/review?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}&drill=1`,
              )
            }
            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Swords className="h-3.5 w-3.5" />
            <span>Drill this line</span>
          </button>
        </div>
      </div>

      {/* 3-column Desktop / Stacked Mobile layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Sidebar (Desktop) */}
        <aside className="hidden lg:block lg:col-span-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-3">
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
        <section className="lg:col-span-5 space-y-2.5">
          <div className="flex items-stretch gap-2 justify-center">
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
          <div className="grid grid-cols-5 gap-1.5 max-w-[640px] mx-auto" {...swipeHandlers}>
            <button
              type="button"
              onClick={goStart}
              aria-label="Start of chapter"
              className="flex h-11 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 active:scale-95"
            >
              <ChevronsLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous move"
              className="flex h-11 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 active:scale-95"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
              aria-label="Flip board"
              className="flex h-11 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 active:scale-95"
            >
              <Repeat className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={goNext}
              aria-label="Next move"
              className="flex h-11 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 active:scale-95"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={goEnd}
              aria-label="End of mainline"
              className="flex h-11 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 active:scale-95"
            >
              <ChevronsRight className="h-5 w-5" />
            </button>
          </div>
        </section>

        {/* Right Panel: Tabs (Moves | Engine | Explorer) + Comment Editor */}
        <section className="lg:col-span-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-3 space-y-3">
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-950 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setRightTab('moves')}
              className={`rounded-lg py-1.5 transition ${
                rightTab === 'moves'
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Moves
            </button>
            <button
              type="button"
              onClick={() => setRightTab('engine')}
              className={`rounded-lg py-1.5 transition ${
                rightTab === 'engine'
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Engine {engineEnabled ? '●' : ''}
            </button>
            <button
              type="button"
              onClick={() => setRightTab('explorer')}
              className={`rounded-lg py-1.5 transition ${
                rightTab === 'explorer'
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Explorer
            </button>
          </div>

          {rightTab === 'moves' && (
            <div className="space-y-3">
              {(hasScratchMoves || isScratchNodeId(activeNodeId)) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-xs">
                  <span className="font-medium text-sky-300">Analysis mode</span>
                  <div className="flex items-center gap-1.5">
                    {isScratchNodeId(activeNodeId) && (
                      <button
                        type="button"
                        onClick={handleBackToCourse}
                        className="rounded-lg bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                      >
                        Back to course
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleClearAnalysis}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Clear analysis</span>
                    </button>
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
                <div className="border-t border-slate-800 pt-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-300">
                      {activeNode.ply === 0 ? 'Chapter Note' : `Note on ${activeNode.san}`}
                    </span>
                    {!editingComment && !isScratchNodeId(activeNode.id) && (
                      <button
                        type="button"
                        onClick={() => setEditingComment(true)}
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-emerald-400 hover:bg-emerald-500/10"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>Edit comment</span>
                      </button>
                    )}
                  </div>

                  {isScratchNodeId(activeNode.id) ? (
                    <p className="text-xs italic text-slate-400">
                      Exploratory move (not saved to course)
                    </p>
                  ) : editingComment ? (
                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={commentDraft}
                        onChange={(e) => setCommentDraft(e.target.value)}
                        placeholder="Add your personal study note..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-800 p-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingComment(false);
                            setCommentDraft(nodeEdits[activeNode.id] ?? activeNode.comments.join(' '));
                          }}
                          className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs text-slate-300"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={savingComment}
                          onClick={() => void handleSaveComment()}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 disabled:opacity-50"
                        >
                          <Save className="h-3 w-3" />
                          <span>{savingComment ? 'Saving...' : 'Save'}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400 min-h-[1.5rem]">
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

      {/* Mobile Chapters Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-black/70 backdrop-blur-xs lg:hidden"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            className="w-80 max-w-[85vw] bg-slate-900 border-r border-slate-800 p-4 h-full overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="font-semibold text-sm">{courseIndex.name}</span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close chapters drawer"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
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
