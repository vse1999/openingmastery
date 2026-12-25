import { INITIAL_FEN } from 'chessops/fen';
import { normalizeCastlingUci } from './analysis';
import { normalizeFenKey, stableHash } from './hash';
import {
  cleanCommentPreservingLineMarkup,
  exportChapterToPgn,
  fixMojibake,
  isChapterEffectivelyExercise,
} from './pgn';
import type {
  BoardArrow,
  BoardHighlight,
  ChapterData,
  CourseNode,
} from './types';

export interface MergedNodeSource {
  chapterIdx: number;
  chapterTitle: string;
  originalNodeId: string;
  comment: string;
  preComment: string;
}

export interface MergedNodeMeta {
  sources: MergedNodeSource[];
  lineCount: number;
  chapterCount: number;
}

export interface PositionMoveOption {
  uci: string;
  san: string;
  targetNodeId: string;
  isDirectChild: boolean;
  isTransposition: boolean;
  lineCount: number;
  chapters: Array<{
    chapterIdx: number;
    chapterTitle: string;
    originalNodeId: string;
  }>;
  nags: number[];
  commentPreview: string;
}

export interface MergedCourseTree {
  root: CourseNode;
  metaByNodeId: Map<string, MergedNodeMeta>;
  nodeById: Map<string, { node: CourseNode; parent: CourseNode | null }>;
  movesByFenKey: Map<string, PositionMoveOption[]>;
  includedChapterCount: number;
  skippedExerciseCount: number;
  skippedCustomFenCount: number;
  totalLines: number;
}

const INITIAL_FEN_KEY = normalizeFenKey(INITIAL_FEN);

function getEffectiveText(
  rawList: readonly string[],
  editedText: string | undefined,
): string {
  if (editedText !== undefined) return editedText.trim();
  return cleanCommentPreservingLineMarkup(rawList.join(' '));
}

function addUniqueArrow(target: BoardArrow[], arrow: BoardArrow): void {
  const exists = target.some(
    (a) => a.orig === arrow.orig && a.dest === arrow.dest && a.brush === arrow.brush,
  );
  if (!exists) target.push({ ...arrow });
}

function addUniqueHighlight(target: BoardHighlight[], highlight: BoardHighlight): void {
  const exists = target.some(
    (h) => h.square === highlight.square && h.brush === highlight.brush,
  );
  if (!exists) target.push({ ...highlight });
}

function mergeNodeComments(
  sources: readonly MergedNodeSource[],
  field: 'comment' | 'preComment',
): string[] {
  const seenText = new Set<string>();
  const distinct: Array<{ chapterTitle: string; text: string }> = [];

  for (const src of sources) {
    const text = src[field].trim();
    if (!text || seenText.has(text)) continue;
    seenText.add(text);
    distinct.push({ chapterTitle: src.chapterTitle, text });
  }

  if (distinct.length === 0) return [];
  if (distinct.length === 1) return [distinct[0]!.text];
  return distinct.map((d) => `[${d.chapterTitle}] ${d.text}`);
}

export function buildMergedCourseTree(
  courseId: string,
  chapters: ChapterData[],
  nodeEdits: Record<string, string> = {},
  chapterTitles?: Record<number, string>,
): MergedCourseTree {
  const rootId = `merged:${courseId}:root`;
  const root: CourseNode = {
    id: rootId,
    san: '',
    uci: '',
    fen: INITIAL_FEN,
    ply: 0,
    turn: 'w',
    nags: [],
    preComments: [],
    comments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children: [],
  };

  const metaByNodeId = new Map<string, MergedNodeMeta>();
  metaByNodeId.set(rootId, {
    sources: [],
    lineCount: 0,
    chapterCount: 0,
  });

  const childByUciMap = new WeakMap<CourseNode, Map<string, CourseNode>>();
  const getChildMap = (parent: CourseNode): Map<string, CourseNode> => {
    let map = childByUciMap.get(parent);
    if (!map) {
      map = new Map<string, CourseNode>();
      for (const c of parent.children) {
        map.set(normalizeCastlingUci(parent.fen, c.uci), c);
      }
      childByUciMap.set(parent, map);
    }
    return map;
  };

  let includedChapterCount = 0;
  let skippedExerciseCount = 0;
  let skippedCustomFenCount = 0;

  for (const ch of chapters) {
    if (isChapterEffectivelyExercise(ch)) {
      skippedExerciseCount++;
      continue;
    }
    if (normalizeFenKey(ch.startFen) !== INITIAL_FEN_KEY) {
      skippedCustomFenCount++;
      continue;
    }

    includedChapterCount++;
    const chapterTitle = fixMojibake(chapterTitles?.[ch.idx] ?? ch.title);

    const rootMeta = metaByNodeId.get(rootId)!;
    const rootComment = getEffectiveText(ch.root.comments, nodeEdits[ch.root.id]);
    const rootPreComment =
      nodeEdits[ch.root.id] === undefined ? cleanCommentPreservingLineMarkup(ch.root.preComments.join(' ')) : '';

    if (
      !rootMeta.sources.some(
        (s) => s.chapterIdx === ch.idx && s.originalNodeId === ch.root.id,
      )
    ) {
      rootMeta.sources.push({
        chapterIdx: ch.idx,
        chapterTitle,
        originalNodeId: ch.root.id,
        comment: rootComment,
        preComment: rootPreComment,
      });
    }
    for (const arrow of ch.root.arrows) addUniqueArrow(root.arrows, arrow);
    for (const hl of ch.root.highlights) addUniqueHighlight(root.highlights, hl);

    const mergeChildren = (
      srcParent: CourseNode,
      dstParent: CourseNode,
      uciPath: string[],
    ) => {
      for (const srcChild of srcParent.children) {
        if (srcChild.isNullMove) continue;
        const normUci = normalizeCastlingUci(dstParent.fen, srcChild.uci);
        const nextPath = [...uciPath, normUci];
        const comment = getEffectiveText(srcChild.comments, nodeEdits[srcChild.id]);
        const preComment =
          nodeEdits[srcChild.id] === undefined ? cleanCommentPreservingLineMarkup(srcChild.preComments.join(' ')) : '';

        const childMap = getChildMap(dstParent);
        let dstChild = childMap.get(normUci);

        if (!dstChild) {
          const id = stableHash(`merged:${courseId}:${nextPath.join(' ')}`);
          dstChild = {
            id,
            san: srcChild.san,
            uci: normUci,
            fen: srcChild.fen,
            ply: dstParent.ply + 1,
            turn: srcChild.turn,
            nags: [...srcChild.nags],
            preComments: [],
            comments: [],
            arrows: srcChild.arrows.map((a) => ({ ...a })),
            highlights: srcChild.highlights.map((h) => ({ ...h })),
            tquTags: [...srcChild.tquTags],
            isNullMove: false,
            children: [],
          };
          dstParent.children.push(dstChild);
          childMap.set(normUci, dstChild);
          metaByNodeId.set(id, {
            sources: [
              {
                chapterIdx: ch.idx,
                chapterTitle,
                originalNodeId: srcChild.id,
                comment,
                preComment,
              },
            ],
            lineCount: 0,
            chapterCount: 0,
          });
        } else {
          const meta = metaByNodeId.get(dstChild.id)!;
          if (
            !meta.sources.some(
              (s) => s.chapterIdx === ch.idx && s.originalNodeId === srcChild.id,
            )
          ) {
            meta.sources.push({
              chapterIdx: ch.idx,
              chapterTitle,
              originalNodeId: srcChild.id,
              comment,
              preComment,
            });
          }
          for (const nag of srcChild.nags) {
            if (!dstChild.nags.includes(nag)) dstChild.nags.push(nag);
          }
          for (const arrow of srcChild.arrows) addUniqueArrow(dstChild.arrows, arrow);
          for (const hl of srcChild.highlights) addUniqueHighlight(dstChild.highlights, hl);
          for (const tag of srcChild.tquTags) {
            if (!dstChild.tquTags.includes(tag)) dstChild.tquTags.push(tag);
          }
        }

        mergeChildren(srcChild, dstChild, nextPath);
      }
    };

    mergeChildren(ch.root, root, []);
  }

  const nodeById = new Map<string, { node: CourseNode; parent: CourseNode | null }>();

  const finalizePostPass = (node: CourseNode, parent: CourseNode | null): number => {
    nodeById.set(node.id, { node, parent });
    const meta = metaByNodeId.get(node.id);
    if (meta) {
      node.comments = mergeNodeComments(meta.sources, 'comment');
      node.preComments = mergeNodeComments(meta.sources, 'preComment');
    }

    let lines = 0;
    if (node.children.length === 0) {
      lines = node.ply > 0 ? 1 : 0;
    } else {
      for (const child of node.children) {
        lines += finalizePostPass(child, node);
      }
    }

    if (meta) {
      meta.lineCount = lines;
      meta.chapterCount = new Set(meta.sources.map((s) => s.chapterIdx)).size;
    }
    return lines;
  };

  const totalLines = finalizePostPass(root, null);

  // Build transposition-aware position index by 4-field FEN
  interface FenMoveAcc {
    uci: string;
    san: string;
    targetNodeId: string;
    bestLineCount: number;
    totalLineCount: number;
    chapters: Array<{ chapterIdx: number; chapterTitle: string; originalNodeId: string }>;
    chapterKeySet: Set<string>;
    nags: number[];
    commentPreview: string;
  }

  const fenAccMap = new Map<string, Map<string, FenMoveAcc>>();

  const indexFenMoves = (node: CourseNode) => {
    const fenKey = normalizeFenKey(node.fen);
    for (const child of node.children) {
      const normUci = normalizeCastlingUci(node.fen, child.uci);
      let moveMap = fenAccMap.get(fenKey);
      if (!moveMap) {
        moveMap = new Map<string, FenMoveAcc>();
        fenAccMap.set(fenKey, moveMap);
      }

      const childMeta = metaByNodeId.get(child.id);
      const childLines = childMeta?.lineCount ?? 1;
      const childComment = child.comments.join(' ').trim();

      let acc = moveMap.get(normUci);
      if (!acc) {
        acc = {
          uci: normUci,
          san: child.san,
          targetNodeId: child.id,
          bestLineCount: childLines,
          totalLineCount: childLines,
          chapters: [],
          chapterKeySet: new Set<string>(),
          nags: [...child.nags],
          commentPreview: childComment,
        };
        moveMap.set(normUci, acc);
      } else {
        acc.totalLineCount += childLines;
        if (childLines > acc.bestLineCount) {
          acc.bestLineCount = childLines;
          acc.targetNodeId = child.id;
        }
        for (const nag of child.nags) {
          if (!acc.nags.includes(nag)) acc.nags.push(nag);
        }
        if (!acc.commentPreview && childComment) {
          acc.commentPreview = childComment;
        }
      }

      if (childMeta) {
        for (const src of childMeta.sources) {
          const key = `${src.chapterIdx}:${src.originalNodeId}`;
          if (!acc.chapterKeySet.has(key)) {
            acc.chapterKeySet.add(key);
            acc.chapters.push({
              chapterIdx: src.chapterIdx,
              chapterTitle: src.chapterTitle,
              originalNodeId: src.originalNodeId,
            });
          }
        }
      }

      indexFenMoves(child);
    }
  };

  indexFenMoves(root);

  const movesByFenKey = new Map<string, PositionMoveOption[]>();
  for (const [fenKey, moveMap] of fenAccMap.entries()) {
    const list: PositionMoveOption[] = [];
    for (const acc of moveMap.values()) {
      list.push({
        uci: acc.uci,
        san: acc.san,
        targetNodeId: acc.targetNodeId,
        isDirectChild: false,
        isTransposition: false,
        lineCount: acc.totalLineCount,
        chapters: acc.chapters,
        nags: acc.nags,
        commentPreview: acc.commentPreview,
      });
    }
    list.sort((a, b) => b.lineCount - a.lineCount);
    movesByFenKey.set(fenKey, list);
  }

  return {
    root,
    metaByNodeId,
    nodeById,
    movesByFenKey,
    includedChapterCount,
    skippedExerciseCount,
    skippedCustomFenCount,
    totalLines,
  };
}

export function getNextMovesForNode(
  tree: MergedCourseTree,
  activeNodeId: string,
  fallbackFen?: string,
): PositionMoveOption[] {
  const entry = tree.nodeById.get(activeNodeId);
  if (!entry) {
    if (!fallbackFen) return [];
    const fenMoves = tree.movesByFenKey.get(normalizeFenKey(fallbackFen)) ?? [];
    return fenMoves.map((m) => ({
      ...m,
      isDirectChild: false,
      isTransposition: true,
    }));
  }

  const activeNode = entry.node;
  const directUcis = new Set<string>();
  const results: PositionMoveOption[] = [];

  for (const child of activeNode.children) {
    const normUci = normalizeCastlingUci(activeNode.fen, child.uci);
    directUcis.add(normUci);
    const meta = tree.metaByNodeId.get(child.id);
    const chapters: PositionMoveOption['chapters'] = [];
    const seenCh = new Set<string>();
    if (meta) {
      for (const src of meta.sources) {
        const key = `${src.chapterIdx}:${src.originalNodeId}`;
        if (!seenCh.has(key)) {
          seenCh.add(key);
          chapters.push({
            chapterIdx: src.chapterIdx,
            chapterTitle: src.chapterTitle,
            originalNodeId: src.originalNodeId,
          });
        }
      }
    }

    results.push({
      uci: normUci,
      san: child.san,
      targetNodeId: child.id,
      isDirectChild: true,
      isTransposition: false,
      lineCount: meta?.lineCount ?? 1,
      chapters,
      nags: child.nags,
      commentPreview: child.comments.join(' ').trim(),
    });
  }

  const fenMoves = tree.movesByFenKey.get(normalizeFenKey(activeNode.fen)) ?? [];
  for (const fm of fenMoves) {
    if (directUcis.has(fm.uci)) continue;
    results.push({
      ...fm,
      isDirectChild: false,
      isTransposition: true,
    });
  }

  return results;
}

export function getPathToNode(tree: MergedCourseTree, nodeId: string): CourseNode[] {
  const path: CourseNode[] = [];
  let currId: string | null = nodeId;
  while (currId) {
    const entry = tree.nodeById.get(currId);
    if (!entry) break;
    path.push(entry.node);
    currId = entry.parent?.id ?? null;
  }
  path.reverse();
  return path;
}

export function exportMergedCourseToPgn(
  courseName: string,
  tree: MergedCourseTree,
): string {
  const title = `${courseName} (Merged)`;
  const syntheticChapter: ChapterData = {
    idx: 0,
    id: tree.root.id,
    title,
    headers: { Event: title },
    detectedColor: 'both',
    lineCount: tree.totalLines,
    isExercise: false,
    startFen: INITIAL_FEN,
    root: tree.root,
  };
  return exportChapterToPgn(syntheticChapter, {}, title);
}
