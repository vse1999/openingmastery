import { useCallback, useEffect, useMemo, useState } from 'react';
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
  Save,
  Swords,
  X,
} from 'lucide-react';
import { exportChapterToPgn, exportCourseToPgn } from '@shared/pgn';
import type { BoardArrow, ChapterData, CourseColor, CourseIndex, CourseNode } from '@shared/types';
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

export function ViewerPage() {
  const { courseId } = useParams<{ courseId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { play } = useSound();

  const [courseIndex, setCourseIndex] = useState<CourseIndex | null>(null);
  const [chapterIdx, setChapterIdx] = useState<number>(() => {
    const q = Number(searchParams.get('chapterIdx'));
    return Number.isInteger(q) && q >= 0 ? q : 0;
  });
  const [chapter, setChapter] = useState<ChapterData | null>(null);
  const [nodeEdits, setNodeEdits] = useState<Record<string, string>>({});
  const [activeNodeId, setActiveNodeId] = useState<string>('');
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'moves' | 'engine' | 'explorer'>('moves');

  // Comment editing state
  const [commentDraft, setCommentDraft] = useState('');
  const [editingComment, setEditingComment] = useState(false);
  const [savingComment, setSavingComment] = useState(false);

  // Chapter rename state
  const [editingChapterIdx, setEditingChapterIdx] = useState<number | null>(null);
  const [chapterTitleDraft, setChapterTitleDraft] = useState('');

  // Stockfish state
  const [engineEnabled, setEngineEnabled] = useState(false);
  const [engineDepth, setEngineDepth] = useState(16);
  const [multiPv, setMultiPv] = useState(2);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!courseId) return;
    setLoading(true);
    api
      .getCourseIndex(courseId)
      .then((idx) => {
        setCourseIndex(idx);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load course');
      })
      .finally(() => setLoading(false));
  }, [courseId]);

  useEffect(() => {
    if (!courseId || !courseIndex) return;
    const validIdx = courseIndex.chapters[chapterIdx] ? chapterIdx : 0;
    api
      .loadSingleChapter(courseIndex, validIdx)
      .then((res) => {
        setChapter(res.chapter);
        setNodeEdits(res.nodeEdits);

        const targetNodeId = searchParams.get('nodeId');
        const map = indexTree(res.chapter.root);
        if (targetNodeId && map.has(targetNodeId)) {
          setActiveNodeId(targetNodeId);
        } else {
          setActiveNodeId(res.chapter.root.id);
        }

        const meta = courseIndex.chapters[validIdx];
        const effectiveColor = meta?.colorOverride ?? courseIndex.color;
        setOrientation(effectiveColor === 'black' ? 'black' : 'white');
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load chapter');
      });
  }, [courseId, courseIndex, chapterIdx, searchParams]);

  const nodeMap = useMemo(() => {
    if (!chapter) return new Map<string, NodeIndexEntry>();
    return indexTree(chapter.root);
  }, [chapter]);

  const activeEntry = useMemo(
    () =>
      nodeMap.get(activeNodeId) ??
      (chapter ? { node: chapter.root, parent: null } : null),
    [nodeMap, activeNodeId, chapter],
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
    if (chapter) selectNode(chapter.root.id, false);
  }, [chapter, selectNode]);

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

  const handleBoardMove = (uci: string) => {
    if (!activeNode) return;
    const match = activeNode.children.find((c) => c.uci === uci);
    if (match) {
      selectNode(match.id, true);
    }
  };

  const handleSaveComment = async () => {
    if (!courseId || !activeNode || !chapter) return;
    setSavingComment(true);
    try {
      await api.saveNodeEdit(courseId, activeNode.id, chapter.idx, commentDraft);
      setNodeEdits((prev) => ({ ...prev, [activeNode.id]: commentDraft }));
      setEditingComment(false);
    } finally {
      setSavingComment(false);
    }
  };

  const handleChapterRename = async (idx: number) => {
    if (!courseId || !chapterTitleDraft.trim()) return;
    const title = chapterTitleDraft.trim();
    await api.updateChapter(courseId, idx, { title });
    setCourseIndex((prev) =>
      prev
        ? {
            ...prev,
            chapters: prev.chapters.map((c) => (c.idx === idx ? { ...c, title } : c)),
          }
        : prev,
    );
    setEditingChapterIdx(null);
  };

  const handleChapterColorOverride = async (idx: number, val: string) => {
    if (!courseId) return;
    const colorOverride = val === 'inherit' ? null : (val as CourseColor);
    await api.updateChapter(courseId, idx, { colorOverride });
    setCourseIndex((prev) =>
      prev
        ? {
            ...prev,
            chapters: prev.chapters.map((c) => (c.idx === idx ? { ...c, colorOverride } : c)),
          }
        : prev,
    );
  };

  const handleExportChapter = () => {
    if (!chapter || !courseIndex) return;
    const title = courseIndex.chapters[chapter.idx]?.title ?? chapter.title;
    const pgn = exportChapterToPgn(chapter, nodeEdits, title);
    const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.replace(/[^a-z0-9_-]+/gi, '_')}.pgn`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportFullCourse = async () => {
    if (!courseId || !courseIndex) return;
    const [chapters, editsRes] = await Promise.all([
      api.loadAllCourseChapters(courseIndex),
      api.getNodeEdits(courseId),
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
  };

  const arrows: BoardArrow[] = useMemo(() => {
    const list: BoardArrow[] = [...(activeNode?.arrows ?? [])];
    const engineMove = engineEnabled ? stockfish.lines[0]?.pvUci[0] : undefined;
    if (engineMove && engineMove.length >= 4) {
      list.push({
        orig: engineMove.slice(0, 2),
        dest: engineMove.slice(2, 4),
        brush: 'blue',
      });
    }
    return list;
  }, [activeNode, engineEnabled, stockfish.lines]);

  const lastMove: [string, string] | null =
    activeNode && activeNode.uci.length >= 4 && !activeNode.isNullMove
      ? [activeNode.uci.slice(0, 2), activeNode.uci.slice(2, 4)]
      : null;

  const repertoireChildUcis = useMemo(
    () => new Set(activeNode?.children.map((c) => c.uci) ?? []),
    [activeNode],
  );

  if (loading) {
    return <div className="py-16 text-center text-sm text-slate-400">Loading study viewer...</div>;
  }

  if (error || !courseIndex || !chapter) {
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

  const chaptersListContent = (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Chapters ({courseIndex.chapters.length})
        </h2>
        <button
          type="button"
          onClick={() => void handleExportFullCourse()}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
          title="Export entire course PGN"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Course PGN</span>
        </button>
      </div>

      <div className="space-y-1 max-h-[68vh] overflow-y-auto pr-1">
        {courseIndex.chapters.map((ch) => {
          const active = ch.idx === chapter.idx;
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
                      if (e.key === 'Enter') void handleChapterRename(ch.idx);
                      if (e.key === 'Escape') setEditingChapterIdx(null);
                    }}
                    className="w-full rounded border border-emerald-500 bg-slate-800 px-2 py-0.5 text-xs text-slate-100"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => void handleChapterRename(ch.idx)}
                    className="rounded bg-emerald-500 px-2 py-0.5 text-xs font-semibold text-slate-950"
                  >
                    Save
                  </button>
                </div>
              ) : (
                <div className="flex items-start justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setChapterIdx(ch.idx);
                      setSearchParams({ chapterIdx: String(ch.idx) });
                      setDrawerOpen(false);
                    }}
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
                  onChange={(e) => void handleChapterColorOverride(ch.idx, e.target.value)}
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

  return (
    <div className="space-y-3">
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
            onClick={handleExportChapter}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Chapter</span>
          </button>
          <button
            type="button"
            onClick={() =>
              navigate(
                `/learn?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(activeNodeId)}`,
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
                `/review?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(activeNodeId)}&drill=1`,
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
          {chaptersListContent}
        </aside>

        {/* Center Board + EvalBar + Thumb Controls */}
        <section className="lg:col-span-5 space-y-2.5">
          <div className="flex items-stretch gap-2 justify-center" {...swipeHandlers}>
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
                highlights={activeNode?.highlights ?? []}
                onMove={handleBoardMove}
              />
            </div>
          </div>

          {/* Thumb-friendly Navigation Controls */}
          <div className="grid grid-cols-5 gap-1.5 max-w-[640px] mx-auto">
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
              <div className="max-h-[42vh] overflow-y-auto pr-1">
                <MoveTree
                  root={chapter.root}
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
                    {!editingComment && (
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

                  {editingComment ? (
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
                          onClick={() => setEditingComment(false)}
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
            {chaptersListContent}
          </div>
        </div>
      )}
    </div>
  );
}
