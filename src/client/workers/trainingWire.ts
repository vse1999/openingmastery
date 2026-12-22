import type {
  MergedCourseTree,
  MergedNodeMeta,
  PositionMoveOption,
} from '@shared/mergedTree';
import type { CourseNode } from '@shared/types';

export type SerializedRepertoireMap = Array<[string, string[]]>;

export function serializeRepertoireMap(map: Map<string, Set<string>>): SerializedRepertoireMap {
  const entries: SerializedRepertoireMap = [];
  for (const [fenKey, moves] of map.entries()) {
    entries.push([fenKey, Array.from(moves)]);
  }
  return entries;
}

export function deserializeRepertoireMap(
  entries: SerializedRepertoireMap,
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const [fenKey, moves] of entries) {
    map.set(fenKey, new Set(moves));
  }
  return map;
}

export interface BuildMergedCourseWireResult {
  root: CourseNode;
  metaEntries: Array<[string, MergedNodeMeta]>;
  movesByFenEntries: Array<[string, PositionMoveOption[]]>;
  includedChapterCount: number;
  skippedExerciseCount: number;
  skippedCustomFenCount: number;
  totalLines: number;
}

export function deserializeMergedCourseTree(wire: BuildMergedCourseWireResult): MergedCourseTree {
  const nodeById = new Map<string, { node: CourseNode; parent: CourseNode | null }>();
  const walk = (node: CourseNode, parent: CourseNode | null) => {
    nodeById.set(node.id, { node, parent });
    for (const child of node.children) {
      walk(child, node);
    }
  };
  walk(wire.root, null);

  return {
    root: wire.root,
    metaByNodeId: new Map(wire.metaEntries),
    nodeById,
    movesByFenKey: new Map(wire.movesByFenEntries),
    includedChapterCount: wire.includedChapterCount,
    skippedExerciseCount: wire.skippedExerciseCount,
    skippedCustomFenCount: wire.skippedCustomFenCount,
    totalLines: wire.totalLines,
  };
}
