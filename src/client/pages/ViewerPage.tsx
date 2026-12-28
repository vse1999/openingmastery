import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  GitBranch,
  GraduationCap,
  List,
  Loader2,
  MoreHorizontal,
  Repeat,
  RotateCcw,
  Swords,
  Trash2,
  X,
} from 'lucide-react';
import type { CommentLineStep } from '@shared/commentLines';
import {
  findNearestCourseNodeId,
  findNextVariationNodeId,
  injectCommentVariation,
  isScratchNodeId,
  normalizeCastlingUci,
  playAnalysisMove,
} from '@shared/analysis';
import { resolveChapterColor } from '@shared/colorDetect';
import { normalizeFenKey } from '@shared/hash';
import { fixMojibake } from '@shared/text';
import {
  exportMergedCourseToPgn,
  getNextMovesForNode,
  type PositionMoveOption,
} from '@shared/mergedTree';
import {
  deleteSubtree,
  promoteScratchToRepertoire,
  promoteVariation,
  recomputeChapterMetrics,
  updateNodeAnnotations,
} from '@shared/repertoireEdit';
import { computeChapterAvgDepth, getChapterDisplayTitle, groupChaptersIntoSections } from '@shared/sections';
import { enumerateChapterLines, isUserTurn } from '@shared/training';
import type {
  BoardArrow,
  BoardHighlight,
  ChapterData,
  CourseColor,
  CourseIndex,
  CourseNode,
} from '@shared/types';
import { api } from '../api/client';
import { ChapterNavigator } from '../components/ChapterNavigator';
import { ChessBoard } from '../components/ChessBoard';
import { EnginePanel } from '../components/EnginePanel';
import { EvalBar } from '../components/EvalBar';
import { ExplorerPanel } from '../components/ExplorerPanel';
import { MergedMovesPanel } from '../components/MergedMovesPanel';
import { MoveNoteCard } from '../components/MoveNoteCard';
import { MoveTree } from '../components/MoveTree';
import type { CommentLineSelectPayload } from '../components/CommentText';
import { TreePracticePanel } from '../components/TreePracticePanel';
import {
  BoardFrame,
  BottomSheet,
  Button,
  buttonClasses,
  FeedbackBanner,
  Kbd,
  Panel,
  SegmentedControl,
  segmentedItemClasses,
  ViewerSkeleton,
} from '../components/ui';
import { useBoardSwipe } from '../hooks/useBoardSwipe';
import { useFocusMode } from '../components/Layout';
import { useMergedCourse } from '../hooks/useMergedCourse';
import { isModalOpen, useModalDialog } from '../hooks/useModalDialog';
import { useSound } from '../hooks/useSound';
import { useStockfish } from '../hooks/useStockfish';
import { useTreePractice } from '../hooks/useTreePractice';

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
  activeChapterAvgDepth?: number | null;
  exportingCourse: boolean;
  fillHeight?: boolean;
  onSelectChapter: (idx: number) => void;
  onRenameChapter: (idx: number, title: string) => Promise<void>;
  onExportFullCourse: () => Promise<void>;
}

const ChapterSidebar = memo(function ChapterSidebar({
  courseIndex,
  activeChapterIdx,
  activeChapterAvgDepth,
  exportingCourse,
  fillHeight = false,
  onSelectChapter,
  onRenameChapter,
  onExportFullCourse,
}: ChapterSidebarProps) {
  const depthMap = useMemo(() => {
    const map = new Map<number, number>();
    if (typeof activeChapterAvgDepth === 'number' && activeChapterAvgDepth > 0) {
      map.set(activeChapterIdx, activeChapterAvgDepth);
    }
    return map;
  }, [activeChapterIdx, activeChapterAvgDepth]);

  return (
    <ChapterNavigator
      courseIndex={courseIndex}
      activeChapterIdx={activeChapterIdx}
      depthByChapterIdx={depthMap.size > 0 ? depthMap : undefined}
      showColorOverride={false}
      showRename={true}
      fillHeight={fillHeight}
      onSelectChapter={(idx) => {
        if (typeof idx === 'number') onSelectChapter(idx);
      }}
      onRenameChapter={onRenameChapter}
      headerRight={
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
      }
      maxHeightClassName="max-h-[68vh]"
    />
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
  const isMergedMode = searchParams.get('mode') === 'merged';
  const wantPracticeParam = searchParams.get('practice') === '1';

  const [courseIndex, setCourseIndex] = useState<CourseIndex | null>(null);
  const [chapter, setChapter] = useState<ChapterData | null>(null);
  const [workingRoot, setWorkingRoot] = useState<CourseNode | null>(null);
  const [hasScratchMoves, setHasScratchMoves] = useState(false);
  const [commentOriginNodeId, setCommentOriginNodeId] = useState<string | null>(null);
  const [commentPreview, setCommentPreview] = useState<{
    steps: CommentLineStep[];
    stepIndex: number;
  } | null>(null);
  const [nodeEdits, setNodeEdits] = useState<Record<string, string>>({});
  const [activeNodeId, setActiveNodeId] = useState<string>('');
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'next' | 'moves' | 'engine' | 'explorer'>('moves');
  const [showRepertoireArrows, setShowRepertoireArrows] = useState(true);

  const [mergedWorkingRoot, setMergedWorkingRoot] = useState<CourseNode | null>(null);
  const [mergedActiveNodeId, setMergedActiveNodeId] = useState<string>('');
  const autoStartedPracticeRef = useRef(false);

  // Stockfish state
  const [engineEnabled, setEngineEnabled] = useState(false);
  const [engineDepth, setEngineDepth] = useState(16);
  const [multiPv, setMultiPv] = useState(2);

  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exportingCourse, setExportingCourse] = useState(false);
  const [savingTree, setSavingTree] = useState(false);
  const [deleteConfirmNodeId, setDeleteConfirmNodeId] = useState<string | null>(null);
  const [drawnShapes, setDrawnShapes] = useState<{
    arrows: BoardArrow[];
    highlights: BoardHighlight[];
  } | null>(null);
  const loadedCourseIdRef = useRef<string | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);

  useModalDialog({
    open: drawerOpen,
    onClose: () => setDrawerOpen(false),
    containerRef: drawerRef,
  });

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
        setCommentOriginNodeId(null);
        setCommentPreview(null);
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

  const merged = useMergedCourse(courseId, courseIndex, isMergedMode);
  const practice = useTreePractice({
    courseId: courseId ?? '',
    courseColor: courseIndex?.color ?? 'white',
    tree: merged.mergedTree,
    onOrientationChange: setOrientation,
  });

  const chapterRef = useRef(chapter);
  chapterRef.current = chapter;
  const activeNodeIdRef = useRef(activeNodeId);
  activeNodeIdRef.current = activeNodeId;
  const prevMergedModeRef = useRef(isMergedMode);

  // Sync merged working root & active node when mergedTree loads or updates
  useEffect(() => {
    const tree = merged.mergedTree;
    if (!isMergedMode || !tree) return;
    setMergedWorkingRoot(tree.root);
    setHasScratchMoves(false);
    setMergedActiveNodeId((prev) => {
      if (prev && tree.nodeById.has(prev)) return prev;
      // Try to match current single-chapter node FEN in mergedTree
      const currentChapter = chapterRef.current;
      const currentActiveId = activeNodeIdRef.current;
      if (currentChapter) {
        const chNode = indexTree(currentChapter.root).get(currentActiveId)?.node;
        if (chNode) {
          const targetKey = normalizeFenKey(chNode.fen);
          for (const entry of tree.nodeById.values()) {
            if (normalizeFenKey(entry.node.fen) === targetKey) {
              return entry.node.id;
            }
          }
        }
      }
      return tree.root.id;
    });
  }, [isMergedMode, merged.mergedTree]);

  const { active: practiceActive, start: startPractice, stop: stopPractice } = practice;
  useFocusMode(practiceActive);

  // Auto-start practice when ?mode=merged&practice=1 is provided
  useEffect(() => {
    if (!isMergedMode || !wantPracticeParam || !merged.mergedTree || autoStartedPracticeRef.current) {
      return;
    }
    if (merged.mergedTree.totalLines > 0) {
      autoStartedPracticeRef.current = true;
      startPractice(merged.mergedTree.root.id);
    }
  }, [isMergedMode, wantPracticeParam, merged.mergedTree, startPractice]);

  // Stop practice and normalize rightTab when switching between chapter & merged modes
  useEffect(() => {
    const wasMerged = prevMergedModeRef.current;
    prevMergedModeRef.current = isMergedMode;
    if (!isMergedMode) {
      if (practiceActive) stopPractice();
      setRightTab((t) => (t === 'next' ? 'moves' : t));
    } else if (!wasMerged && typeof window !== 'undefined' && !window.matchMedia('(min-width: 1024px)').matches) {
      setRightTab('next');
    }
  }, [isMergedMode, practiceActive, stopPractice]);

  const effectiveRoot = isMergedMode
    ? practice.active
      ? (merged.mergedTree?.root ?? null)
      : (mergedWorkingRoot ?? merged.mergedTree?.root ?? null)
    : (workingRoot ?? chapter?.root ?? null);

  const nodeMap = useMemo(() => {
    if (!effectiveRoot) return new Map<string, NodeIndexEntry>();
    return indexTree(effectiveRoot);
  }, [effectiveRoot]);

  const currentTreeActiveId = isMergedMode
    ? practice.active
      ? (practice.state?.currentNodeId ?? '')
      : mergedActiveNodeId
    : activeNodeId;

  const activeEntry = useMemo(
    () =>
      nodeMap.get(currentTreeActiveId) ??
      (effectiveRoot ? { node: effectiveRoot, parent: null } : null),
    [nodeMap, currentTreeActiveId, effectiveRoot],
  );
  const activeNode =
    isMergedMode && practice.active && practice.currentNode
      ? practice.currentNode
      : (activeEntry?.node ?? null);
  const activeFen =
    activeNode?.fen ??
    chapter?.startFen ??
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  const stockfish = useStockfish(engineEnabled && !practice.active, activeFen, engineDepth, multiPv);

  const nextMoves: PositionMoveOption[] = useMemo(() => {
    if (!isMergedMode || practice.active || !merged.mergedTree || !activeNode) return [];
    return getNextMovesForNode(merged.mergedTree, activeNode.id, activeNode.fen);
  }, [isMergedMode, practice.active, merged.mergedTree, activeNode]);

  const selectNode = useCallback(
    (nodeId: string, sound = true) => {
      const entry = nodeMap.get(nodeId);
      if (!entry) return;
      setCommentPreview(null);
      if (!isScratchNodeId(nodeId)) {
        setCommentOriginNodeId(null);
      }
      if (isMergedMode) {
        setMergedActiveNodeId(nodeId);
      } else {
        setActiveNodeId(nodeId);
      }
      if (sound && entry.node.ply > 0) {
        if (entry.node.san.includes('+') || entry.node.san.includes('#')) play('check');
        else if (entry.node.san.includes('x')) play('capture');
        else play('move');
      }
    },
    [nodeMap, play, isMergedMode],
  );

  const handlePlayCommentLine = useCallback(
    (payload: CommentLineSelectPayload) => {
      if (payload.anchorKind === 'fen') {
        setCommentPreview({ steps: payload.steps, stepIndex: payload.stepIndex });
        const targetStep = payload.steps[payload.stepIndex];
        if (targetStep && !targetStep.isNullMove) {
          if (targetStep.san.includes('+') || targetStep.san.includes('#')) play('check');
          else if (targetStep.san.includes('x')) play('capture');
          else play('move');
        }
        return;
      }
      if (!effectiveRoot) return;
      setCommentPreview(null);
      const result = injectCommentVariation(
        effectiveRoot,
        payload.anchorNodeId,
        payload.steps,
        payload.stepIndex,
      );
      if (!result) return;
      if (isMergedMode) {
        if (result.created) {
          setMergedWorkingRoot(result.root);
          setHasScratchMoves(true);
        } else if (isScratchNodeId(result.targetNodeId)) {
          setHasScratchMoves(true);
        }
        setMergedActiveNodeId(result.targetNodeId);
      } else {
        if (result.created) {
          setWorkingRoot(result.root);
          setHasScratchMoves(true);
        } else if (isScratchNodeId(result.targetNodeId)) {
          setHasScratchMoves(true);
        }
        setActiveNodeId(result.targetNodeId);
      }
      setCommentOriginNodeId(
        isScratchNodeId(result.targetNodeId) ? payload.originNodeId : null,
      );
      if (result.san.includes('+') || result.san.includes('#')) play('check');
      else if (result.san.includes('x')) play('capture');
      else play('move');
    },
    [effectiveRoot, isMergedMode, play],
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

  const nextVariationNodeId = useMemo(
    () => (effectiveRoot ? findNextVariationNodeId(effectiveRoot, currentTreeActiveId) : null),
    [effectiveRoot, currentTreeActiveId],
  );

  const canGoNextChapter =
    !isMergedMode && Boolean(courseIndex && chapter && chapter.idx < courseIndex.chapters.length - 1);

  const goNextVariationOrChapter = useCallback(() => {
    if (nextVariationNodeId) {
      selectNode(nextVariationNodeId, true);
      return;
    }
    if (canGoNextChapter && chapter) {
      setCommentPreview(null);
      setSearchParams({ chapterIdx: String(chapter.idx + 1) });
      setDrawerOpen(false);
    }
  }, [nextVariationNodeId, selectNode, canGoNextChapter, chapter, setSearchParams]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isModalOpen()) return;
      if (e.key === 'Escape') {
        if (commentPreview) {
          e.preventDefault();
          setCommentPreview(null);
          return;
        }
        if (drawerOpen) {
          setDrawerOpen(false);
          return;
        }
        if (practice.active) {
          practice.stop();
          return;
        }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (commentPreview) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setCommentPreview((p) => (p && p.stepIndex > 0 ? { ...p, stepIndex: p.stepIndex - 1 } : p));
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          setCommentPreview((p) =>
            p && p.stepIndex < p.steps.length - 1 ? { ...p, stepIndex: p.stepIndex + 1 } : p,
          );
          return;
        }
      }

      if (practice.active) {
        const phase = practice.state?.phase;
        if (e.key === 'h' || e.key === 'H') {
          e.preventDefault();
          practice.handleHint();
        } else if (e.key === 'f' || e.key === 'F') {
          setOrientation((o) => (o === 'white' ? 'black' : 'white'));
        } else if (
          (e.key === 'r' || e.key === 'R') &&
          (phase === 'rewinding' || phase === 'branch_complete' || phase === 'done')
        ) {
          e.preventDefault();
          practice.replayBranch();
        } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
          if (phase === 'rewinding') {
            e.preventDefault();
            practice.nextBranch();
          } else if (phase === 'branch_complete') {
            e.preventDefault();
            practice.nextSparringLine();
          }
        } else if (e.key === 'n' || e.key === 'N') {
          if (phase === 'rewinding') {
            e.preventDefault();
            practice.nextBranch();
          } else if (phase === 'branch_complete') {
            e.preventDefault();
            practice.nextSparringLine();
          } else if (practice.canSkip) {
            e.preventDefault();
            practice.skipBranch();
          }
        }
        return;
      }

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
      } else if (e.key === 'n' || e.key === 'N') {
        if (nextVariationNodeId || canGoNextChapter) {
          e.preventDefault();
          goNextVariationOrChapter();
        }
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
  }, [
    drawerOpen,
    practice,
    commentPreview,
    goPrev,
    goNext,
    goSibling,
    goStart,
    goEnd,
    nextVariationNodeId,
    canGoNextChapter,
    goNextVariationOrChapter,
  ]);

  const handleSelectMoveNode = useCallback(
    (id: string) => {
      selectNode(id, true);
    },
    [selectNode],
  );

  const swipeHandlers = useBoardSwipe(
    practice.active ? () => {} : goNext,
    practice.active ? () => {} : goPrev,
    { ignoreInteractiveBoard: true },
  );

  const handleBoardMove = useCallback(
    (uci: string) => {
      if (isMergedMode && practice.active) {
        practice.handleMove(uci);
        return;
      }
      if (!effectiveRoot || !activeNode) return;

      if (isMergedMode) {
        const normUci = normalizeCastlingUci(activeNode.fen, uci);
        const direct = activeNode.children.find(
          (c) => normalizeCastlingUci(activeNode.fen, c.uci) === normUci,
        );
        if (direct) {
          selectNode(direct.id, true);
          return;
        }
        const trans = nextMoves.find((m) => m.uci === normUci);
        if (trans) {
          selectNode(trans.targetNodeId, true);
          return;
        }
      }

      const result = playAnalysisMove(effectiveRoot, activeNode.id, uci);
      if (!result) return;
      if (isMergedMode) {
        if (result.created) {
          setMergedWorkingRoot(result.root);
          setHasScratchMoves(true);
        }
        setMergedActiveNodeId(result.nextNodeId);
      } else {
        if (result.created) {
          setWorkingRoot(result.root);
          setHasScratchMoves(true);
        }
        setActiveNodeId(result.nextNodeId);
      }
      if (result.san.includes('+') || result.san.includes('#')) play('check');
      else if (result.san.includes('x')) play('capture');
      else play('move');
    },
    [isMergedMode, practice, effectiveRoot, activeNode, nextMoves, selectNode, play],
  );

  const handleBackToCourse = useCallback(() => {
    if (!effectiveRoot) return;
    setCommentOriginNodeId(null);
    setCommentPreview(null);
    const targetId = findNearestCourseNodeId(effectiveRoot, currentTreeActiveId);
    selectNode(targetId, false);
  }, [effectiveRoot, currentTreeActiveId, selectNode]);

  const handleClearAnalysis = useCallback(() => {
    if (!effectiveRoot) return;
    setCommentOriginNodeId(null);
    setCommentPreview(null);
    const targetId = findNearestCourseNodeId(effectiveRoot, currentTreeActiveId);
    if (isMergedMode) {
      if (!merged.mergedTree) return;
      setMergedWorkingRoot(merged.mergedTree.root);
      setHasScratchMoves(false);
      setMergedActiveNodeId(targetId);
    } else {
      if (!chapter) return;
      setWorkingRoot(chapter.root);
      setHasScratchMoves(false);
      setActiveNodeId(targetId);
    }
  }, [chapter, effectiveRoot, currentTreeActiveId, isMergedMode, merged.mergedTree]);

  useEffect(() => {
    setDrawnShapes(null);
    setDeleteConfirmNodeId(null);
  }, [currentTreeActiveId, isMergedMode]);

  const chapterFenNodesMap = useMemo(() => {
    const map = new Map<string, CourseNode[]>();
    if (isMergedMode || !chapter) return map;
    const walk = (n: CourseNode) => {
      const fk = normalizeFenKey(n.fen);
      const list = map.get(fk);
      if (list) list.push(n);
      else map.set(fk, [n]);
      for (const c of n.children) walk(c);
    };
    walk(chapter.root);
    return map;
  }, [isMergedMode, chapter]);

  const transpositionMatches = useMemo(() => {
    if (isMergedMode || !activeNode) return [];
    return chapterFenNodesMap.get(normalizeFenKey(activeNode.fen)) ?? [];
  }, [isMergedMode, activeNode, chapterFenNodesMap]);

  const commitChapterTree = useCallback(
    async (nextRoot: CourseNode, nextActiveId: string) => {
      if (!courseId || !chapter || savingTree) return;
      setSavingTree(true);
      setActionError(null);
      try {
        const metrics = recomputeChapterMetrics(nextRoot);
        const updatedChapter: ChapterData = {
          ...chapter,
          lineCount: metrics.lineCount,
          root: nextRoot,
        };
        const res = await api.saveChapterTree(courseId, chapter.idx, updatedChapter);
        setChapter(updatedChapter);
        setWorkingRoot(nextRoot);
        setHasScratchMoves(false);
        setActiveNodeId(nextActiveId);
        setDrawnShapes(null);
        setDeleteConfirmNodeId(null);
        setCourseIndex((prev) =>
          prev
            ? {
                ...prev,
                contentVersion: res.contentVersion,
                chapters: prev.chapters.map((ch) =>
                  ch.idx === chapter.idx
                    ? {
                        ...ch,
                        lineCount: metrics.lineCount,
                        moveCount: metrics.moveCount,
                        avgDepth: metrics.avgDepth,
                      }
                    : ch,
                ),
              }
            : prev,
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to save repertoire changes');
      } finally {
        setSavingTree(false);
      }
    },
    [courseId, chapter, savingTree],
  );

  const handleSaveScratchToRepertoire = useCallback(async () => {
    if (isMergedMode || !workingRoot || !activeNode || !isScratchNodeId(activeNode.id)) return;
    const promoted = promoteScratchToRepertoire(workingRoot, activeNode.id);
    if (!promoted) return;
    await commitChapterTree(promoted.root, promoted.newNodeId);
  }, [isMergedMode, workingRoot, activeNode, commitChapterTree]);

  const handlePromoteVariation = useCallback(async () => {
    if (isMergedMode || !chapter || !activeNode || isScratchNodeId(activeNode.id)) return;
    const nextRoot = promoteVariation(chapter.root, activeNode.id);
    if (!nextRoot) return;
    await commitChapterTree(nextRoot, activeNode.id);
  }, [isMergedMode, chapter, activeNode, commitChapterTree]);

  const handleDeleteSubtree = useCallback(async () => {
    if (isMergedMode || !chapter || !activeNode || isScratchNodeId(activeNode.id)) return;
    const deleted = deleteSubtree(chapter.root, activeNode.id);
    if (!deleted) return;
    await commitChapterTree(deleted.root, deleted.fallbackNodeId);
  }, [isMergedMode, chapter, activeNode, commitChapterTree]);

  const handleToggleNag = useCallback(
    async (nag: number) => {
      if (isMergedMode || !chapter || !activeNode || isScratchNodeId(activeNode.id)) return;
      const exists = activeNode.nags.includes(nag);
      const nextNags = exists
        ? activeNode.nags.filter((n) => n !== nag)
        : [nag];
      const nextRoot = updateNodeAnnotations(chapter.root, activeNode.id, { nags: nextNags });
      if (!nextRoot) return;
      await commitChapterTree(nextRoot, activeNode.id);
    },
    [isMergedMode, chapter, activeNode, commitChapterTree],
  );

  const handleSaveDrawnShapes = useCallback(async () => {
    if (isMergedMode || !chapter || !activeNode || !drawnShapes || isScratchNodeId(activeNode.id)) return;
    const nextRoot = updateNodeAnnotations(chapter.root, activeNode.id, {
      arrows: drawnShapes.arrows,
      highlights: drawnShapes.highlights,
    });
    if (!nextRoot) return;
    await commitChapterTree(nextRoot, activeNode.id);
  }, [isMergedMode, chapter, activeNode, drawnShapes, commitChapterTree]);

  const handleSaveNote = useCallback(
    async (nextComment: string) => {
      if (!courseId || !activeNode || isScratchNodeId(activeNode.id)) return;
      setActionError(null);
      if (isMergedMode) {
        const src = merged.mergedTree?.metaByNodeId.get(activeNode.id)?.sources[0];
        if (!src) return;
        await api.saveNodeEdit(courseId, src.originalNodeId, src.chapterIdx, nextComment);
        merged.updateNodeEditLocal(src.originalNodeId, nextComment);
      } else {
        if (!chapter) return;
        await api.saveNodeEdit(courseId, activeNode.id, chapter.idx, nextComment);
        setNodeEdits((prev) => ({ ...prev, [activeNode.id]: nextComment }));
      }
    },
    [courseId, activeNode, chapter, isMergedMode, merged],
  );

  const handleModeSwitch = useCallback(
    (nextMode: 'chapter' | 'merged') => {
      setCommentPreview(null);
      if (nextMode === 'merged') {
        setSearchParams({ mode: 'merged', chapterIdx: String(chapterIdx) });
      } else {
        practice.stop();
        setSearchParams({ chapterIdx: String(chapterIdx) });
      }
    },
    [setSearchParams, practice, chapterIdx],
  );

  const handleOpenChapterFromMerged = useCallback(
    (targetChIdx: number, originalNodeId: string) => {
      practice.stop();
      setSearchParams({
        chapterIdx: String(targetChIdx),
        nodeId: originalNodeId,
      });
    },
    [setSearchParams, practice],
  );

  const handleSelectMergedMoveOption = useCallback(
    (opt: PositionMoveOption) => {
      selectNode(opt.targetNodeId, true);
    },
    [selectNode],
  );

  const handleExportMergedPgn = useCallback(() => {
    if (!courseIndex || !merged.mergedTree) return;
    setActionError(null);
    try {
      const pgn = exportMergedCourseToPgn(courseIndex.name, merged.mergedTree);
      const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${courseIndex.name.replace(/[^a-z0-9_-]+/gi, '_')}_merged.pgn`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to export merged PGN');
    }
  }, [courseIndex, merged.mergedTree]);

  const handleSelectChapter = useCallback(
    (idx: number) => {
      setCommentPreview(null);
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

  const handleChapterExerciseOverride = useCallback(
    async (idx: number, val: string) => {
      if (!courseId) return;
      const exerciseOverride = val === 'inherit' ? null : val === 'true';
      setActionError(null);
      try {
        await api.updateChapter(courseId, idx, { exerciseOverride });
        setCourseIndex((prev) =>
          prev
            ? {
                ...prev,
                chapters: prev.chapters.map((c) =>
                  c.idx === idx ? { ...c, exerciseOverride } : c,
                ),
              }
            : prev,
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to update exercise override');
      }
    },
    [courseId],
  );

  const handleChapterFirstMoveAutoOverride = useCallback(
    async (idx: number, val: string) => {
      if (!courseId) return;
      const firstMoveAutoOverride = val === 'inherit' ? null : val === 'true';
      setActionError(null);
      try {
        await api.updateChapter(courseId, idx, { firstMoveAutoOverride });
        setCourseIndex((prev) =>
          prev
            ? {
                ...prev,
                chapters: prev.chapters.map((c) =>
                  c.idx === idx ? { ...c, firstMoveAutoOverride } : c,
                ),
              }
            : prev,
        );
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : 'Failed to update first-move override',
        );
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

  const engineBestMove =
    engineEnabled && !practice.active ? (stockfish.lines[0]?.pvUci[0] ?? '') : '';
  const arrows: BoardArrow[] = useMemo(() => {
    if (isMergedMode && practice.active) {
      return practice.state?.revealArrows ?? [];
    }
    const list: BoardArrow[] = [...(activeNode?.arrows ?? [])];
    const seenKeys = new Set(list.map((a) => `${a.orig}${a.dest}`));
    if (isMergedMode && showRepertoireArrows && activeNode && courseIndex) {
      const userTurn = isUserTurn(activeNode.turn, courseIndex.color);
      const brush: BoardArrow['brush'] = userTurn ? 'green' : 'yellow';
      for (const opt of nextMoves.slice(0, 6)) {
        if (opt.uci.length < 4) continue;
        const orig = opt.uci.slice(0, 2);
        const dest = opt.uci.slice(2, 4);
        const key = `${orig}${dest}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        list.push({ orig, dest, brush });
      }
    }
    if (engineBestMove.length >= 4) {
      list.push({
        orig: engineBestMove.slice(0, 2),
        dest: engineBestMove.slice(2, 4),
        brush: 'blue',
      });
    }
    return list;
  }, [
    isMergedMode,
    practice.active,
    practice.state?.revealArrows,
    activeNode,
    showRepertoireArrows,
    courseIndex,
    nextMoves,
    engineBestMove,
  ]);

  const lastMove = useMemo<[string, string] | null>(() => {
    if (isMergedMode && practice.active) {
      return practice.lastMove;
    }
    return activeNode && activeNode.uci.length >= 4 && !activeNode.isNullMove
      ? [activeNode.uci.slice(0, 2), activeNode.uci.slice(2, 4)]
      : null;
  }, [isMergedMode, practice.active, practice.lastMove, activeNode]);

  const highlights = useMemo(
    () =>
      isMergedMode && practice.active
        ? EMPTY_HIGHLIGHTS
        : activeNode?.highlights.length
          ? activeNode.highlights
          : EMPTY_HIGHLIGHTS,
    [isMergedMode, practice.active, activeNode],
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
    () =>
      effectiveRoot ? findNearestCourseNodeId(effectiveRoot, currentTreeActiveId) : currentTreeActiveId,
    [effectiveRoot, currentTreeActiveId],
  );

  const activeMergedEdit = useMemo(() => {
    if (!isMergedMode || !activeNode || !merged.mergedTree) return undefined;
    const src = merged.mergedTree.metaByNodeId.get(activeNode.id)?.sources[0];
    if (!src) return undefined;
    return merged.allNodeEdits[src.originalNodeId];
  }, [isMergedMode, activeNode, merged.mergedTree, merged.allNodeEdits]);

  const commentOriginEntry = useMemo(
    () => (commentOriginNodeId ? (nodeMap.get(commentOriginNodeId) ?? null) : null),
    [commentOriginNodeId, nodeMap],
  );

  const activeAncestors = useMemo(() => {
    if (!activeEntry?.parent) return undefined;
    const list: Array<{ nodeId: string; fen: string; san?: string }> = [];
    let curr: CourseNode | null = activeEntry.parent;
    while (curr) {
      list.push({ nodeId: curr.id, fen: curr.fen, san: curr.san });
      curr = nodeMap.get(curr.id)?.parent ?? null;
    }
    return list;
  }, [activeEntry, nodeMap]);

  const commentOriginAncestors = useMemo(() => {
    if (!commentOriginEntry?.parent) return undefined;
    const list: Array<{ nodeId: string; fen: string; san?: string }> = [];
    let curr: CourseNode | null = commentOriginEntry.parent;
    while (curr) {
      list.push({ nodeId: curr.id, fen: curr.fen, san: curr.san });
      curr = nodeMap.get(curr.id)?.parent ?? null;
    }
    return list;
  }, [commentOriginEntry, nodeMap]);

  const previewStep = commentPreview
    ? (commentPreview.steps[commentPreview.stepIndex] ?? null)
    : null;
  const previewLastMove: [string, string] | null =
    previewStep && previewStep.uci.length >= 4 && !previewStep.isNullMove
      ? [previewStep.uci.slice(0, 2), previewStep.uci.slice(2, 4)]
      : null;
  const displayedBoardFen = previewStep ? previewStep.fen : activeFen;
  const displayedBoardLastMove = previewStep ? previewLastMove : lastMove;
  const previewBanner =
    commentPreview && previewStep ? (
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-control border border-info-text/35 bg-info-text/10 px-2 py-1 text-[11px] text-info-text">
        <span className="font-medium truncate">
          Previewing {previewStep.isWhite ? `${previewStep.fullmove}.` : `${previewStep.fullmove}...`}
          {previewStep.san} ({commentPreview.stepIndex + 1}/{commentPreview.steps.length})
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={commentPreview.stepIndex <= 0}
            onClick={() =>
              setCommentPreview((p) =>
                p && p.stepIndex > 0 ? { ...p, stepIndex: p.stepIndex - 1 } : p,
              )
            }
            aria-label="Previous preview move"
            className="rounded px-1.5 py-0.5 hover:bg-info-text/20 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            &lt;
          </button>
          <button
            type="button"
            disabled={commentPreview.stepIndex >= commentPreview.steps.length - 1}
            onClick={() =>
              setCommentPreview((p) =>
                p && p.stepIndex < p.steps.length - 1 ? { ...p, stepIndex: p.stepIndex + 1 } : p,
              )
            }
            aria-label="Next preview move"
            className="rounded px-1.5 py-0.5 hover:bg-info-text/20 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            &gt;
          </button>
          <button
            type="button"
            onClick={() => setCommentPreview(null)}
            className="rounded bg-surface/70 px-1.5 py-0.5 font-medium hover:bg-surface cursor-pointer"
          >
            Back to move
          </button>
        </div>
      </div>
    ) : undefined;

  const commentOriginEditedComment = useMemo(() => {
    if (!commentOriginEntry) return undefined;
    if (!isMergedMode) return nodeEdits[commentOriginEntry.node.id];
    const src = merged.mergedTree?.metaByNodeId.get(commentOriginEntry.node.id)?.sources[0];
    return src ? merged.allNodeEdits[src.originalNodeId] : undefined;
  }, [commentOriginEntry, isMergedMode, nodeEdits, merged.mergedTree, merged.allNodeEdits]);

  const handleReturnToCommentOrigin = useCallback(() => {
    if (!commentOriginNodeId) return;
    selectNode(commentOriginNodeId, false);
  }, [commentOriginNodeId, selectNode]);

  const activeChapterAvgDepth = useMemo(() => {
    if (!chapter) return null;
    return computeChapterAvgDepth(enumerateChapterLines(chapter));
  }, [chapter]);

  const activeSectionTitle = useMemo(() => {
    if (!courseIndex || !chapter) return null;
    const groups = groupChaptersIntoSections(courseIndex.chapters);
    const owner = groups.find(
      (g) => g.isCollapsible && g.chapters.some((c) => c.idx === chapter.idx),
    );
    return owner?.title ?? null;
  }, [courseIndex, chapter]);

  if (loading || (chapterLoading && !chapter)) {
    return <ViewerSkeleton />;
  }

  if (error !== null || !courseIndex || !chapter) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-danger-text">{error ?? 'Course not found'}</p>
        <Link
          to="/"
          className="inline-block rounded text-sm text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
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
  const mergedHasMoves = (merged.mergedTree?.totalLines ?? 0) > 0;
  const capColor = courseIndex.color.charAt(0).toUpperCase() + courseIndex.color.slice(1);
  const displayChapterTitle = fixMojibake(
    currentMeta
      ? getChapterDisplayTitle(currentMeta, activeSectionTitle)
      : chapter.title,
  );
  const fullBreadcrumbTitle = isMergedMode
    ? `${courseIndex.name} — All Chapters (Merged)`
    : activeSectionTitle
      ? `${courseIndex.name} · ${activeSectionTitle} › ${displayChapterTitle}`
      : `${courseIndex.name} — ${displayChapterTitle}`;

  const boardInteractive = isMergedMode && practice.active
    ? practice.isUserNext && practice.state?.phase === 'playing'
    : true;

  return (
    <div className="flex flex-col gap-2.5 lg:h-[calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-var(--om-main-pad-y,3.25rem)-2px)]">
      {actionError && (
        <FeedbackBanner
          kind="error"
          compact
          className="shrink-0"
          action={
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setActionError(null)}
              aria-label="Dismiss error"
              className="min-h-0 p-0.5 text-danger-text"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          }
        >
          {actionError}
        </FeedbackBanner>
      )}
      {/* Compact Single-Row Workspace Toolbar */}
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2 shrink-0 style-arena:border-l-3 style-arena:border-l-accent style-arena:pl-2.5">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Link
            to="/"
            className={buttonClasses({
              variant: 'secondary',
              size: 'xs',
              className: 'shrink-0',
            })}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Library</span>
          </Link>

          {!isMergedMode && courseIndex.chapters.length > 1 && (
            <div className="hidden lg:flex items-center gap-1 shrink-0">
              <Button
                variant="secondary"
                size="xs"
                disabled={chapter.idx <= 0}
                onClick={() => handleSelectChapter(chapter.idx - 1)}
                aria-label="Previous chapter"
                title="Previous chapter"
                className="px-1.5"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="secondary"
                size="xs"
                disabled={chapter.idx >= courseIndex.chapters.length - 1}
                onClick={() => handleSelectChapter(chapter.idx + 1)}
                aria-label="Next chapter"
                title="Next chapter"
                className="px-1.5"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          )}

          <div className="min-w-0 flex-1 overflow-hidden" title={fullBreadcrumbTitle}>
            <h1 className="flex items-center gap-1.5 text-sm sm:text-base font-bold text-fg min-w-0 overflow-hidden">
              {chapterLoading && (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-text" aria-label="Loading chapter" />
              )}
              {isMergedMode ? (
                <>
                  <span className="truncate">{courseIndex.name}</span>
                  <span className="hidden md:inline shrink-0 text-fg-muted font-medium">
                    · All Chapters
                  </span>
                </>
              ) : activeSectionTitle ? (
                <>
                  <span className="hidden md:inline shrink-0 text-fg-muted font-medium">
                    {activeSectionTitle} ›
                  </span>
                  <span className="hidden lg:inline truncate">{displayChapterTitle}</span>
                  <span className="lg:hidden truncate">{courseIndex.name}</span>
                </>
              ) : (
                <>
                  <span className="hidden lg:inline shrink-0 text-fg-muted font-medium">
                    {courseIndex.name} —
                  </span>
                  <span className="hidden lg:inline truncate">{displayChapterTitle}</span>
                  <span className="lg:hidden truncate">{courseIndex.name}</span>
                </>
              )}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Chapter vs All Chapters (Merged) Toggle */}
          <SegmentedControl
            role="group"
            aria-label="Study view mode"
            className="grid grid-cols-2 shrink-0"
          >
            <button
              type="button"
              onClick={() => handleModeSwitch('chapter')}
              className={segmentedItemClasses(!isMergedMode, 'px-2 py-1')}
            >
              Chapter
            </button>
            <button
              type="button"
              onClick={() => handleModeSwitch('merged')}
              className={segmentedItemClasses(isMergedMode, 'px-2 py-1')}
            >
              <GitBranch className="h-3 w-3 hidden sm:inline" aria-hidden="true" />
              <span className="hidden sm:inline">All Chapters</span>
              <span className="sm:hidden">Tree</span>
            </button>
          </SegmentedControl>

          {!isMergedMode && (
            <div className="hidden sm:flex items-center gap-2">
              <label
                className="flex items-center gap-1 text-xs text-fg-muted"
                title="Side to study and train in this chapter"
              >
                <span>Side:</span>
                <select
                  aria-label={`Color override for chapter ${chapter.idx + 1}`}
                  value={currentMeta?.colorOverride ?? 'inherit'}
                  onChange={(e) => void handleChapterColorOverride(chapter.idx, e.target.value)}
                  className="rounded-control border border-border-strong bg-surface-control px-2 py-1 text-xs text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                >
                  <option value="inherit">Auto ({capColor})</option>
                  <option value="white">White</option>
                  <option value="black">Black</option>
                  <option value="both">Both</option>
                </select>
              </label>
            </div>
          )}

          {/* Chapter / Merged Actions Sheet Trigger (mobile & desktop for overrides) */}
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setActionsOpen(true)}
            aria-label="Chapter actions"
            title="Chapter settings & overrides"
            aria-haspopup="dialog"
            aria-expanded={actionsOpen}
            className="px-2"
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>

          {/* Desktop/tablet inline secondary actions */}
          {isMergedMode ? (
            <div className="hidden sm:flex sm:items-center sm:gap-1.5">
              <Button
                variant="secondary"
                size="xs"
                disabled={!merged.mergedTree}
                onClick={handleExportMergedPgn}
                title="Export merged course PGN"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden xl:inline">Merged PGN</span>
              </Button>
              {!practice.active && (
                <Button
                  variant="warn"
                  size="xs"
                  disabled={!mergedHasMoves}
                  title={!mergedHasMoves ? 'No moves to practice' : 'Practice variations from here'}
                  onClick={() => {
                    if (merged.mergedTree) {
                      practice.start(
                        nearestCourseNodeId || merged.mergedTree.root.id,
                        courseIndex.color === 'both' ? orientation : undefined,
                      );
                    }
                  }}
                >
                  <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Practice</span>
                </Button>
              )}
            </div>
          ) : (
            <div className="hidden sm:flex sm:items-center sm:gap-1.5">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => void handleExportChapter()}
                title="Export current chapter PGN"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden xl:inline">Export</span>
              </Button>
              <Button
                variant="primary"
                size="xs"
                disabled={!hasMoves}
                title={!hasMoves ? 'No moves in this chapter' : 'Start learning from here'}
                onClick={() =>
                  navigate(
                    `/learn?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}`,
                  )
                }
              >
                <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Learn</span>
              </Button>
              <Button
                variant="warn"
                size="xs"
                disabled={!hasMoves}
                title={!hasMoves ? 'No moves in this chapter' : 'Drill this line'}
                onClick={() =>
                  navigate(
                    `/drill?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}`,
                  )
                }
              >
                <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Drill</span>
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Mobile / Tablet Chapter Selector Row */}
      {!isMergedMode && (
        <div className="flex lg:hidden items-center gap-1.5 shrink-0">
          {courseIndex.chapters.length > 1 && (
            <Button
              variant="secondary"
              size="xs"
              disabled={chapter.idx <= 0}
              onClick={() => handleSelectChapter(chapter.idx - 1)}
              aria-label="Previous chapter"
              className="px-2 shrink-0"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          )}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="flex flex-1 min-w-0 items-center justify-between gap-2 rounded-control border border-border bg-surface px-3 py-1.5 text-left text-xs transition-colors hover:bg-surface-control cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <List className="h-3.5 w-3.5 shrink-0 text-accent-text" aria-hidden="true" />
              <span className="font-semibold text-fg truncate">{displayChapterTitle}</span>
            </span>
            <span className="shrink-0 text-[11px] font-medium text-fg-muted tabular-nums">
              {chapter.idx + 1}/{courseIndex.chapters.length}
            </span>
          </button>
          {courseIndex.chapters.length > 1 && (
            <Button
              variant="secondary"
              size="xs"
              disabled={chapter.idx >= courseIndex.chapters.length - 1}
              onClick={() => handleSelectChapter(chapter.idx + 1)}
              aria-label="Next chapter"
              className="px-2 shrink-0"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
      )}

      {/* Zero-Scroll 3-Pane Workspace: Navigator | Board | Analysis */}
      <div
        className={`grid grid-cols-1 gap-3 lg:gap-4 lg:flex-1 lg:min-h-0 items-stretch ${
          isMergedMode && practice.active
            ? 'md:grid-cols-[minmax(0,1fr)_360px] lg:grid-cols-[minmax(0,1fr)_410px] xl:grid-cols-[minmax(0,1fr)_440px] md:grid-rows-[minmax(0,1fr)]'
            : 'md:grid-cols-[minmax(0,1fr)_350px] lg:grid-cols-[280px_minmax(0,1fr)_390px] xl:grid-cols-[310px_minmax(0,1fr)_430px] md:grid-rows-[minmax(0,1fr)]'
        }`}
      >
        {/* Left Navigator Pane (Desktop, hidden during Tree Practice) */}
        {!(isMergedMode && practice.active) && (
          <Panel
            as="aside"
            emphasis="default"
            padding="none"
            className="hidden lg:flex lg:flex-col lg:col-start-1 lg:row-start-1 min-h-0 p-3 style-editorial:px-0 style-editorial:py-2 style-console:p-2.5 overflow-hidden"
          >
            {isMergedMode ? (
              merged.loading ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-xs text-fg-muted">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Merging all chapters...</span>
                </div>
              ) : merged.error ? (
                <FeedbackBanner kind="error" compact>
                  {merged.error}
                </FeedbackBanner>
              ) : merged.mergedTree && activeNode ? (
                <MergedMovesPanel
                  moves={nextMoves}
                  activeNode={activeNode}
                  courseColor={courseIndex.color}
                  showArrows={showRepertoireArrows}
                  onToggleArrows={() => setShowRepertoireArrows((v) => !v)}
                  onSelectMove={handleSelectMergedMoveOption}
                  onOpenChapter={handleOpenChapterFromMerged}
                  onStartPractice={() => {
                    if (merged.mergedTree) {
                      practice.start(
                        nearestCourseNodeId || merged.mergedTree.root.id,
                        courseIndex.color === 'both' ? orientation : undefined,
                      );
                    }
                  }}
                  canPractice={mergedHasMoves}
                  summaryStats={{
                    includedChapters: merged.mergedTree.includedChapterCount,
                    skippedExercises: merged.mergedTree.skippedExerciseCount,
                    totalLines: merged.mergedTree.totalLines,
                  }}
                  fillHeight={true}
                />
              ) : null
            ) : (
              <ChapterSidebar
                courseIndex={courseIndex}
                activeChapterIdx={chapter.idx}
                activeChapterAvgDepth={activeChapterAvgDepth}
                exportingCourse={exportingCourse}
                fillHeight={true}
                onSelectChapter={handleSelectChapter}
                onRenameChapter={handleChapterRename}
                onExportFullCourse={handleExportFullCourse}
              />
            )}
          </Panel>
        )}

        {/* Center Board + EvalBar + Unified Transport Bar */}
        <section
          className={`flex flex-col items-center justify-center gap-2.5 min-w-0 min-h-0 ${
            isMergedMode && practice.active
              ? 'md:col-start-1 md:row-start-1'
              : 'md:col-start-1 md:row-start-1 lg:col-start-2'
          }`}
        >
          <div className="w-full max-w-[min(100%,460px)] sm:max-w-[min(100%,480px)] md:max-w-[min(100%,calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-var(--om-main-pad-y,3.25rem)-6rem),580px)] mx-auto">
            <BoardFrame
              evalBar={
                <EvalBar
                  enabled={engineEnabled && !practice.active}
                  topLine={stockfish.lines[0]}
                  orientation={orientation}
                />
              }
            >
              <ChessBoard
                fen={displayedBoardFen}
                orientation={orientation}
                interactive={previewStep ? false : boardInteractive}
                lastMove={displayedBoardLastMove}
                arrows={previewStep ? [] : arrows}
                highlights={previewStep ? EMPTY_HIGHLIGHTS : highlights}
                hintSquare={isMergedMode && practice.active ? practice.state?.hintSquare : null}
                wrongFlashKey={isMergedMode && practice.active ? practice.wrongFlashKey : 0}
                snapbackKey={isMergedMode && practice.active ? practice.snapbackKey : 0}
                maxSizeClassName="max-w-none"
                onMove={handleBoardMove}
                onUserShapesChange={
                  !isMergedMode && !practice.active
                    ? (nextArrows, nextHighlights) =>
                        setDrawnShapes({ arrows: nextArrows, highlights: nextHighlights })
                    : undefined
                }
              />
            </BoardFrame>
          </div>

          {/* Unified Transport Control Bar (hidden during practice) */}
          {!practice.active && (
            <>
              <div className="flex items-center gap-1.5 sm:gap-2 w-full max-w-[min(100%,460px)] sm:max-w-[min(100%,480px)] md:max-w-[min(100%,calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-var(--om-main-pad-y,3.25rem)-6rem),580px)] mx-auto">
                <div
                  className="grid flex-1 grid-cols-5 divide-x divide-border rounded-control border border-border bg-surface overflow-hidden shadow-1 style-editorial:rounded-none style-console:shadow-none style-arena:rounded-none style-arena:border-border-strong"
                  {...swipeHandlers}
                >
                  <button
                    type="button"
                    disabled={atStart}
                    onClick={goStart}
                    aria-label="Start of chapter"
                    title="Start of chapter (Home)"
                    className="flex h-11 sm:h-10 style-console:sm:h-8 items-center justify-center text-fg hover:bg-surface-control active:bg-surface-control-hover disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                  >
                    <ChevronsLeft className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={atStart}
                    onClick={goPrev}
                    aria-label="Previous move"
                    title="Previous move (←)"
                    className="flex h-11 sm:h-10 style-console:sm:h-8 items-center justify-center text-fg hover:bg-surface-control active:bg-surface-control-hover disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                  >
                    <ChevronLeft className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
                    aria-label="Flip board"
                    title="Flip board (F)"
                    className="flex h-11 sm:h-10 style-console:sm:h-8 items-center justify-center text-fg hover:bg-surface-control active:bg-surface-control-hover transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                  >
                    <Repeat className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={atEnd}
                    onClick={goNext}
                    aria-label="Next move"
                    title="Next move (→)"
                    className="flex h-11 sm:h-10 style-console:sm:h-8 items-center justify-center text-fg hover:bg-surface-control active:bg-surface-control-hover disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                  >
                    <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={atEnd}
                    onClick={goEnd}
                    aria-label="End of mainline"
                    title="End of mainline (End)"
                    className="flex h-11 sm:h-10 style-console:sm:h-8 items-center justify-center text-fg hover:bg-surface-control active:bg-surface-control-hover disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                  >
                    <ChevronsRight className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  </button>
                </div>
                {(() => {
                  const hasNextTarget = Boolean(nextVariationNodeId || canGoNextChapter);
                  const mobileLabel = nextVariationNodeId
                    ? 'Next'
                    : canGoNextChapter
                      ? 'Next Ch.'
                      : 'Next';
                  const desktopLabel = nextVariationNodeId
                    ? 'Next Variation'
                    : canGoNextChapter
                      ? 'Next Chapter'
                      : 'Next Variation';
                  return (
                    <Button
                      variant={atEnd && hasNextTarget ? 'primary' : 'secondary'}
                      size="sm"
                      disabled={!hasNextTarget}
                      onClick={goNextVariationOrChapter}
                      aria-label={desktopLabel}
                      title={
                        hasNextTarget
                          ? `${desktopLabel} (N)`
                          : 'No more variations in this chapter'
                      }
                      className="h-11 sm:h-10 style-console:sm:h-8 shrink-0 px-2.5 sm:px-3 whitespace-nowrap"
                    >
                      <span className="sm:hidden">{mobileLabel}</span>
                      <span className="hidden sm:inline">{desktopLabel}</span>
                      <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <Kbd>N</Kbd>
                    </Button>
                  );
                })()}
              </div>
              <p className="hidden lg:block text-center text-[11px] text-fg-muted style-console:om-mono">
                Shortcuts: ←/→ moves · ↑/↓ variations · N next · F flip
              </p>
            </>
          )}
          {practice.active && (
            <p className="hidden lg:block text-center text-[11px] text-fg-muted style-console:om-mono">
              Shortcuts: H hint · R replay · Enter/N next · F flip · Esc exit
            </p>
          )}
        </section>

        {/* Tree Practice Cockpit Column (unified panel) */}
        {isMergedMode && practice.active && merged.mergedTree && practice.state && (
          <Panel
            emphasis="default"
            padding="none"
            className="md:col-start-2 md:row-start-1 min-w-0 min-h-0 flex flex-col divide-y divide-border overflow-hidden"
          >
            {activeNode && (
              <div className="p-3 style-editorial:px-0 style-console:p-2.5 shrink-0">
                <MoveNoteCard
                  node={activeNode}
                  parentNode={activeEntry?.parent ?? null}
                  startFen={merged.mergedTree.root.fen}
                  editedComment={activeMergedEdit}
                  activeFen={activeFen}
                  isScratch={false}
                  variant="recall"
                  editable={false}
                  embedded={true}
                  bodyMaxHeightClassName="md:max-h-[22svh]"
                />
              </div>
            )}
            <div className="flex-1 min-h-0 p-3 style-editorial:px-0 style-console:p-2.5 flex flex-col">
              <TreePracticePanel
                tree={merged.mergedTree}
                state={practice.state}
                isUserNext={practice.isUserNext}
                remainingBranches={practice.remainingBranches}
                canSkip={practice.canSkip}
                canChangeSide={practice.canChangeSide}
                updateFsrs={practice.updateFsrs}
                fsrsLoading={practice.fsrsLoading}
                humanEloBucket={practice.humanEloBucket}
                onHumanEloChange={practice.setHumanEloBucket}
                onHint={practice.handleHint}
                onNextBranch={practice.nextBranch}
                onSkipBranch={practice.skipBranch}
                onReplayBranch={practice.replayBranch}
                onNextSparring={practice.nextSparringLine}
                onRestart={practice.restart}
                onExit={practice.stop}
                onStrategyChange={practice.setStrategy}
                onSideChange={practice.setSide}
                onToggleFsrs={practice.setUpdateFsrs}
                onInspectNode={(nodeId) => {
                  practice.stop();
                  setMergedActiveNodeId(nodeId);
                }}
                onPracticeAlternative={practice.practiceAlternative}
              />
            </div>
          </Panel>
        )}

        {/* Unified Right Analysis Pane: Note Strip + Study Tools (Moves | Engine | Explorer) */}
        {!practice.active && (
          <Panel
            as="section"
            emphasis="default"
            padding="none"
            className="md:col-start-2 md:row-start-1 lg:col-start-3 min-w-0 min-h-0 flex flex-col divide-y divide-border overflow-hidden"
          >
            {activeNode && (
              <div className="p-3 style-editorial:px-0 style-console:p-2.5 shrink-0">
                <MoveNoteCard
                  node={activeNode}
                  parentNode={activeEntry?.parent ?? null}
                  ancestors={activeAncestors}
                  startFen={isMergedMode ? merged.mergedTree?.root.fen : chapter.startFen}
                  editedComment={isMergedMode ? activeMergedEdit : nodeEdits[activeNode.id]}
                  activeFen={displayedBoardFen}
                  isScratch={isScratchNodeId(activeNode.id)}
                  variant="study"
                  embedded={true}
                  editable={
                    !isMergedMode ||
                    Boolean(merged.mergedTree?.metaByNodeId.get(activeNode.id)?.sources.length)
                  }
                  bodyMaxHeightClassName="md:max-h-[24svh]"
                  previewBanner={previewBanner}
                  onSaveNote={handleSaveNote}
                  onSelectCommentLine={handlePlayCommentLine}
                  commentOriginNode={commentOriginEntry?.node ?? null}
                  commentOriginParentNode={commentOriginEntry?.parent ?? null}
                  commentOriginAncestors={commentOriginAncestors}
                  commentOriginEditedComment={commentOriginEditedComment}
                  onReturnToOrigin={handleReturnToCommentOrigin}
                />
              </div>
            )}

            <div className="flex-1 min-w-0 min-h-0 flex flex-col p-3 style-editorial:px-0 style-console:p-2.5 gap-2.5">
              <SegmentedControl
                role="tablist"
                aria-label="Study tools"
                fullWidth
                className={`grid shrink-0 ${
                  isMergedMode ? 'grid-cols-4 lg:grid-cols-3' : 'grid-cols-3'
                }`}
              >
                {isMergedMode && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === 'next'}
                    onClick={() => setRightTab('next')}
                    className={segmentedItemClasses(rightTab === 'next', 'lg:hidden py-1.5')}
                  >
                    Next
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'moves'}
                  onClick={() => setRightTab('moves')}
                  className={segmentedItemClasses(rightTab === 'moves', 'py-1.5')}
                >
                  {isMergedMode ? 'Tree' : 'Moves'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'engine'}
                  onClick={() => setRightTab('engine')}
                  className={segmentedItemClasses(rightTab === 'engine', 'py-1.5')}
                >
                  Engine {engineEnabled ? '●' : ''}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'explorer'}
                  onClick={() => setRightTab('explorer')}
                  className={segmentedItemClasses(rightTab === 'explorer', 'py-1.5')}
                >
                  Explorer
                </button>
              </SegmentedControl>

              <div className="min-w-0 overflow-x-clip pb-16 md:pb-0 md:max-h-[65svh] md:overflow-y-auto md:overflow-x-hidden md:pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
                {isMergedMode && rightTab === 'next' && merged.mergedTree && activeNode && (
                  <div className="lg:hidden">
                    <MergedMovesPanel
                      moves={nextMoves}
                      activeNode={activeNode}
                      courseColor={courseIndex.color}
                      showArrows={showRepertoireArrows}
                      onToggleArrows={() => setShowRepertoireArrows((v) => !v)}
                      onSelectMove={handleSelectMergedMoveOption}
                      onOpenChapter={handleOpenChapterFromMerged}
                      onStartPractice={() => {
                        if (merged.mergedTree) {
                          practice.start(
                            nearestCourseNodeId || merged.mergedTree.root.id,
                            courseIndex.color === 'both' ? orientation : undefined,
                          );
                        }
                      }}
                      canPractice={mergedHasMoves}
                      summaryStats={{
                        includedChapters: merged.mergedTree.includedChapterCount,
                        skippedExercises: merged.mergedTree.skippedExerciseCount,
                        totalLines: merged.mergedTree.totalLines,
                      }}
                    />
                  </div>
                )}

                {(rightTab === 'moves' || (isMergedMode && rightTab === 'next')) && (
                  <div
                    className={
                      rightTab === 'next'
                        ? 'hidden lg:block min-w-0 space-y-2.5'
                        : 'min-w-0 space-y-2.5'
                    }
                  >
                    {(hasScratchMoves || isScratchNodeId(currentTreeActiveId)) && (
                      <FeedbackBanner
                        kind="info"
                        compact
                        hideIcon
                        action={
                          <div className="flex flex-wrap items-center gap-1.5">
                            {!isMergedMode && isScratchNodeId(currentTreeActiveId) && (
                              <Button
                                variant="primary"
                                size="xs"
                                disabled={savingTree}
                                onClick={() => void handleSaveScratchToRepertoire()}
                                className="min-h-0 px-2 py-1"
                              >
                                <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                                <span>{savingTree ? 'Saving…' : 'Save to Repertoire'}</span>
                              </Button>
                            )}
                            {isScratchNodeId(currentTreeActiveId) && (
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
                        }
                      >
                        <span className="font-medium">Analysis mode</span>
                      </FeedbackBanner>
                    )}

                    {!isMergedMode &&
                      activeNode &&
                      !isScratchNodeId(activeNode.id) &&
                      (activeNode.ply > 0 ||
                        Boolean(drawnShapes) ||
                        transpositionMatches.length > 1) && (
                      <div className="flex flex-wrap items-center justify-between gap-1.5 overflow-x-auto overflow-y-hidden rounded-control border border-border bg-surface-subtle/60 px-2 py-1.5 text-xs">
                        <div className="flex flex-wrap items-center gap-1">
                          {activeNode.ply > 0 && activeEntry?.parent && activeEntry.parent.children[0]?.id !== activeNode.id && (
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={savingTree}
                              onClick={() => void handlePromoteVariation()}
                              title="Promote this variation to mainline"
                              className="min-h-0 px-1.5 py-0.5 text-[11px]"
                            >
                              <ArrowUp className="h-3 w-3" aria-hidden="true" />
                              <span>Promote</span>
                            </Button>
                          )}
                          {activeNode.ply > 0 &&
                            (deleteConfirmNodeId === activeNode.id ? (
                              <Button
                                variant="danger"
                                size="xs"
                                disabled={savingTree}
                                onClick={() => void handleDeleteSubtree()}
                                className="min-h-0 px-1.5 py-0.5 text-[11px]"
                              >
                                <Check className="h-3 w-3" aria-hidden="true" />
                                <span>Confirm Delete</span>
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={savingTree}
                                onClick={() => setDeleteConfirmNodeId(activeNode.id)}
                                title="Delete move and its continuations"
                                className="min-h-0 px-1.5 py-0.5 text-[11px] text-danger-text"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>Delete</span>
                              </Button>
                            ))}
                          {drawnShapes && (
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={savingTree}
                              onClick={() => void handleSaveDrawnShapes()}
                              className="min-h-0 px-1.5 py-0.5 text-[11px]"
                            >
                              <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                              <span>Save Shapes</span>
                            </Button>
                          )}
                          {transpositionMatches.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                const curIdx = transpositionMatches.findIndex(
                                  (m) => m.id === activeNode.id,
                                );
                                const next =
                                  transpositionMatches[(curIdx + 1) % transpositionMatches.length]!;
                                selectNode(next.id, false);
                              }}
                              className="inline-flex items-center gap-1 rounded-chip border border-info-text/40 bg-info-text/10 px-1.5 py-0.5 text-[11px] font-medium text-info-text hover:bg-info-text/20 cursor-pointer"
                              title="Jump to next transposed occurrence in this chapter"
                            >
                              <GitBranch className="h-3 w-3" aria-hidden="true" />
                              <span>Transposition ({transpositionMatches.length})</span>
                            </button>
                          )}
                        </div>

                        {activeNode.ply > 0 && (
                          <div className="flex items-center gap-0.5">
                            {[
                              { nag: 1, label: '!' },
                              { nag: 2, label: '?' },
                              { nag: 3, label: '!!' },
                              { nag: 5, label: '!?' },
                              { nag: 6, label: '?!' },
                              { nag: 4, label: '??' },
                            ].map((item) => {
                              const active = activeNode.nags.includes(item.nag);
                              return (
                                <button
                                  key={item.nag}
                                  type="button"
                                  disabled={savingTree}
                                  onClick={() => void handleToggleNag(item.nag)}
                                  className={`rounded px-1.5 py-0.5 text-[11px] om-mono font-semibold transition-colors cursor-pointer ${
                                    active
                                      ? 'bg-accent text-accent-fg'
                                      : 'text-fg-muted hover:bg-surface-control hover:text-fg'
                                  }`}
                                >
                                  {item.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {isMergedMode && merged.loading ? (
                      <div className="flex items-center justify-center gap-2 py-6 text-xs text-fg-muted">
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        <span>Loading merged move tree...</span>
                      </div>
                    ) : effectiveRoot ? (
                      <MoveTree
                        key={isMergedMode ? `merged-${courseIndex.id}` : chapter.id}
                        root={effectiveRoot}
                        startFen={isMergedMode ? merged.mergedTree?.root.fen : chapter.startFen}
                        activeNodeId={currentTreeActiveId}
                        activeFen={activeFen}
                        nodeEdits={isMergedMode ? {} : nodeEdits}
                        defaultCollapsed={isMergedMode}
                        onSelectNode={handleSelectMoveNode}
                        onSelectCommentLine={handlePlayCommentLine}
                      />
                    ) : null}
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
              </div>
            </div>
          </Panel>
        )}
      </div>

      {/* Mobile Chapter / Merged Actions Sheet */}
      <BottomSheet
        open={actionsOpen}
        onClose={() => setActionsOpen(false)}
        title={isMergedMode ? 'All Chapters Actions' : 'Chapter Actions'}
      >
        {isMergedMode ? (
          <div className="space-y-2">
            {!practice.active && (
              <Button
                variant="warn"
                size="md"
                fullWidth
                disabled={!mergedHasMoves}
                onClick={() => {
                  setActionsOpen(false);
                  if (merged.mergedTree) {
                    practice.start(
                      nearestCourseNodeId || merged.mergedTree.root.id,
                      courseIndex.color === 'both' ? orientation : undefined,
                    );
                  }
                }}
                className="justify-start"
              >
                <Swords className="h-4 w-4" aria-hidden="true" />
                <span>Practice variations from here</span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="md"
              fullWidth
              disabled={!merged.mergedTree}
              onClick={() => {
                setActionsOpen(false);
                handleExportMergedPgn();
              }}
              className="justify-start"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Export Merged PGN</span>
            </Button>
          </div>
        ) : (
        <div className="space-y-3">
          <label className="flex items-center justify-between gap-2 rounded-control border border-border bg-surface-subtle px-3 py-2 text-xs">
            <span className="font-medium text-fg-muted">Study side:</span>
            <select
              aria-label={`Color override for chapter ${chapter.idx + 1}`}
              value={currentMeta?.colorOverride ?? 'inherit'}
              onChange={(e) => void handleChapterColorOverride(chapter.idx, e.target.value)}
              className="rounded-control border border-border-strong bg-surface-control px-2 py-1 text-xs text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <option value="inherit">Auto ({capColor})</option>
              <option value="white">White</option>
              <option value="black">Black</option>
              <option value="both">Both</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 rounded-control border border-border bg-surface-subtle px-3 py-2 text-xs">
            <span className="font-medium text-fg-muted">Exercise:</span>
            <select
              aria-label={`Exercise override for chapter ${chapter.idx + 1}`}
              value={
                currentMeta?.exerciseOverride === true
                  ? 'true'
                  : currentMeta?.exerciseOverride === false
                    ? 'false'
                    : 'inherit'
              }
              onChange={(e) => void handleChapterExerciseOverride(chapter.idx, e.target.value)}
              className="rounded-control border border-border-strong bg-surface-control px-2 py-1 text-xs text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <option value="inherit">Auto ({chapter.isExercise ? 'Yes' : 'No'})</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 rounded-control border border-border bg-surface-subtle px-3 py-2 text-xs">
            <span className="font-medium text-fg-muted">1st move:</span>
            <select
              aria-label={`First move auto override for chapter ${chapter.idx + 1}`}
              value={
                currentMeta?.firstMoveAutoOverride === true
                  ? 'true'
                  : currentMeta?.firstMoveAutoOverride === false
                    ? 'false'
                    : 'inherit'
              }
              onChange={(e) =>
                void handleChapterFirstMoveAutoOverride(chapter.idx, e.target.value)
              }
              className="rounded-control border border-border-strong bg-surface-control px-2 py-1 text-xs text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <option value="inherit">Auto</option>
              <option value="true">Opponent plays</option>
              <option value="false">User plays</option>
            </select>
          </label>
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
                  `/drill?courseId=${courseId}&chapterIdx=${chapter.idx}&nodeId=${encodeURIComponent(nearestCourseNodeId)}`,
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
        </div>
        )}
      </BottomSheet>

      {/* Mobile Chapters Drawer */}
      {drawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Chapters"
          className="fixed inset-0 z-50 flex bg-canvas/75 backdrop-blur-xs lg:hidden"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            ref={drawerRef}
            className="flex flex-col w-80 max-w-[85vw] bg-surface border-r border-border text-fg p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))] h-full"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 shrink-0">
              <span className="font-semibold text-sm truncate">{courseIndex.name}</span>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close chapters drawer"
                className="text-fg-muted shrink-0"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </Button>
            </div>
            <div className="flex-1 min-h-0">
              <ChapterSidebar
                courseIndex={courseIndex}
                activeChapterIdx={chapter.idx}
                activeChapterAvgDepth={activeChapterAvgDepth}
                exportingCourse={exportingCourse}
                fillHeight={true}
                onSelectChapter={handleSelectChapter}
                onRenameChapter={handleChapterRename}
                onExportFullCourse={handleExportFullCourse}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
