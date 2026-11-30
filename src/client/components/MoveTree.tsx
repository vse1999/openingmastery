import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { isScratchNodeId } from '@shared/analysis';
import { formatNags } from '@shared/nags';
import type { CourseNode } from '@shared/types';

interface MoveTreeProps {
  root: CourseNode;
  activeNodeId: string;
  nodeEdits: Record<string, string>;
  startFen?: string;
  onSelectNode: (nodeId: string) => void;
}

interface TreeIndexData {
  allVariationIds: string[];
  ancestorVariationsById: Map<string, string[]>;
  parentById: Map<string, string | null>;
}

function buildTreeIndexData(root: CourseNode): TreeIndexData {
  const allVariationIds: string[] = [];
  const ancestorVariationsById = new Map<string, string[]>();
  const parentById = new Map<string, string | null>();

  const dfs = (node: CourseNode, parentId: string | null, activeVarIds: string[]) => {
    parentById.set(node.id, parentId);
    ancestorVariationsById.set(node.id, activeVarIds);
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]!;
      if (i > 0) {
        allVariationIds.push(child.id);
        dfs(child, node.id, [...activeVarIds, child.id]);
      } else {
        dfs(child, node.id, activeVarIds);
      }
    }
  };

  dfs(root, null, []);
  return { allVariationIds, ancestorVariationsById, parentById };
}

function getEffectiveComment(node: CourseNode, nodeEdits: Record<string, string>): string {
  const edited = nodeEdits[node.id];
  if (edited !== undefined) return edited.trim();
  return node.comments.join(' ').trim();
}

interface MoveButtonProps {
  nodeId: string;
  san: string;
  ply: number;
  startTurnOffset: number;
  nags: number[];
  showNumber: boolean;
  isActive: boolean;
  onSelectNode: (nodeId: string) => void;
}

const MoveButton = memo(function MoveButton({
  nodeId,
  san,
  ply,
  startTurnOffset,
  nags,
  showNumber,
  isActive,
  onSelectNode,
}: MoveButtonProps) {
  const moveNum = Math.floor((startTurnOffset + ply - 1) / 2) + 1;
  const isWhite = (startTurnOffset + ply - 1) % 2 === 0;
  const numPrefix = isWhite ? `${moveNum}. ` : showNumber ? `${moveNum}... ` : '';
  const nagStr = formatNags(nags);
  const isScratch = isScratchNodeId(nodeId);

  return (
    <button
      type="button"
      data-node-id={nodeId}
      onClick={() => onSelectNode(nodeId)}
      className={`inline-flex items-baseline rounded px-1.5 py-0.5 text-sm font-medium transition ${
        isActive
          ? isScratch
            ? 'bg-sky-400 text-slate-950 font-semibold shadow-xs italic'
            : 'bg-emerald-500 text-slate-950 font-semibold shadow-xs'
          : isScratch
            ? 'hover:bg-slate-700/60 text-sky-300 italic'
            : 'hover:bg-slate-700/60 text-inherit'
      }`}
    >
      <span className={isActive ? 'text-slate-900 mr-0.5' : 'text-slate-400 mr-0.5'}>
        {numPrefix}
      </span>
      <span>{san}</span>
      {nagStr && (
        <span className={`ml-0.5 text-xs ${isActive ? 'text-slate-900' : 'text-amber-400'}`}>
          {nagStr}
        </span>
      )}
    </button>
  );
});

interface LineMovesProps {
  node: CourseNode;
  forceNum: boolean;
  startTurnOffset: number;
  activeNodeId: string | null;
  activePathIds: Set<string> | null;
  nodeEdits: Record<string, string>;
  collapsedIds: Set<string>;
  onSelectNode: (nodeId: string) => void;
  onToggleCollapse: (id: string) => void;
}

interface VariationItemProps {
  variation: CourseNode;
  collapsed: boolean;
  startTurnOffset: number;
  activeNodeId: string | null;
  activePathIds: Set<string> | null;
  nodeEdits: Record<string, string>;
  collapsedIds: Set<string>;
  onSelectNode: (nodeId: string) => void;
  onToggleCollapse: (id: string) => void;
}

const VariationItem = memo(function VariationItem({
  variation,
  collapsed,
  startTurnOffset,
  activeNodeId,
  activePathIds,
  nodeEdits,
  collapsedIds,
  onSelectNode,
  onToggleCollapse,
}: VariationItemProps) {
  const vComment = getEffectiveComment(variation, nodeEdits);
  const vIsEdited = nodeEdits[variation.id] !== undefined;

  return (
    <div className="text-xs leading-relaxed">
      <button
        type="button"
        onClick={() => onToggleCollapse(variation.id)}
        aria-label={collapsed ? 'Expand variation' : 'Collapse variation'}
        className="mr-1 inline-flex items-center rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 align-middle"
      >
        {collapsed ? (
          <ChevronRight className="h-3 w-3" />
        ) : (
          <ChevronDown className="h-3 w-3" />
        )}
      </button>
      {variation.preComments.length > 0 && (
        <span className="mx-1 text-xs italic text-slate-400">
          {variation.preComments.join(' ')}
        </span>
      )}
      <MoveButton
        nodeId={variation.id}
        san={variation.san}
        ply={variation.ply}
        startTurnOffset={startTurnOffset}
        nags={variation.nags}
        showNumber={true}
        isActive={variation.id === activeNodeId}
        onSelectNode={onSelectNode}
      />{' '}
      {!collapsed && vComment && (
        <span
          className={`mx-1 inline rounded px-1.5 py-0.5 text-xs ${
            vIsEdited
              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
              : 'text-slate-400'
          }`}
        >
          {vComment}
        </span>
      )}
      {!collapsed && (
        <LineMoves
          node={variation}
          forceNum={Boolean(vComment)}
          startTurnOffset={startTurnOffset}
          activeNodeId={activeNodeId}
          activePathIds={activePathIds}
          nodeEdits={nodeEdits}
          collapsedIds={collapsedIds}
          onSelectNode={onSelectNode}
          onToggleCollapse={onToggleCollapse}
        />
      )}
    </div>
  );
});

const LineMoves = memo(function LineMoves({
  node,
  forceNum,
  startTurnOffset,
  activeNodeId,
  activePathIds,
  nodeEdits,
  collapsedIds,
  onSelectNode,
  onToggleCollapse,
}: LineMovesProps) {
  if (node.children.length === 0) return null;

  const elements: React.ReactNode[] = [];
  let current: CourseNode | undefined = node;
  let showNum = forceNum;

  while (current && current.children.length > 0) {
    const main: CourseNode = current.children[0]!;
    const variations = current.children.slice(1);
    const comment = getEffectiveComment(main, nodeEdits);
    const isEdited = nodeEdits[main.id] !== undefined;

    elements.push(
      <span key={main.id} className="inline">
        {main.preComments.length > 0 && (
          <span className="mx-1 text-xs italic text-slate-400">
            {main.preComments.join(' ')}
          </span>
        )}
        <MoveButton
          nodeId={main.id}
          san={main.san}
          ply={main.ply}
          startTurnOffset={startTurnOffset}
          nags={main.nags}
          showNumber={showNum}
          isActive={main.id === activeNodeId}
          onSelectNode={onSelectNode}
        />{' '}
        {comment && (
          <span
            className={`mx-1 inline rounded px-1.5 py-0.5 text-xs ${
              isEdited
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'text-slate-400'
            }`}
          >
            {comment}
          </span>
        )}
      </span>,
    );

    if (variations.length > 0) {
      const hasScratchVar = variations.some((v) => isScratchNodeId(v.id));
      elements.push(
        <div
          key={`${main.id}-vars`}
          style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 28px' }}
          className={`my-1 ml-3 border-l-2 pl-2.5 space-y-1 ${
            hasScratchVar ? 'border-sky-500/50' : 'border-slate-700/70'
          }`}
        >
          {variations.map((v) => {
            const inActiveBranch = activePathIds?.has(v.id) ?? false;
            return (
              <VariationItem
                key={v.id}
                variation={v}
                collapsed={collapsedIds.has(v.id)}
                startTurnOffset={startTurnOffset}
                activeNodeId={inActiveBranch ? activeNodeId : null}
                activePathIds={inActiveBranch ? activePathIds : null}
                nodeEdits={nodeEdits}
                collapsedIds={collapsedIds}
                onSelectNode={onSelectNode}
                onToggleCollapse={onToggleCollapse}
              />
            );
          })}
        </div>,
      );
    }

    showNum = variations.length > 0 || comment.length > 0;
    current = main;
  }

  return <>{elements}</>;
});

export const MoveTree = memo(function MoveTree({
  root,
  activeNodeId,
  nodeEdits,
  startFen,
  onSelectNode,
}: MoveTreeProps) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const containerRef = useRef<HTMLDivElement | null>(null);

  const startTurnOffset = useMemo(() => {
    const fen = startFen ?? root.fen;
    const parts = fen.split(' ');
    const turn = parts[1] === 'b' ? 1 : 0;
    const fullmove = Number(parts[5]);
    const moveBase = Number.isFinite(fullmove) && fullmove >= 1 ? Math.floor(fullmove) - 1 : 0;
    return moveBase * 2 + turn;
  }, [startFen, root.fen]);

  useEffect(() => {
    setCollapsedIds(new Set());
  }, [root.id]);

  const { allVariationIds, ancestorVariationsById, parentById } = useMemo(
    () => buildTreeIndexData(root),
    [root],
  );

  const activePathIds = useMemo(() => {
    const set = new Set<string>();
    let curr: string | null | undefined = activeNodeId;
    while (curr) {
      set.add(curr);
      curr = parentById.get(curr);
    }
    return set;
  }, [parentById, activeNodeId]);

  useEffect(() => {
    const ancestors = ancestorVariationsById.get(activeNodeId);
    if (ancestors && ancestors.length > 0) {
      setCollapsedIds((prev) => {
        let hasCollapsed = false;
        for (const id of ancestors) {
          if (prev.has(id)) {
            hasCollapsed = true;
            break;
          }
        }
        if (!hasCollapsed) return prev;
        const next = new Set(prev);
        for (const id of ancestors) next.delete(id);
        return next;
      });
    }
  }, [ancestorVariationsById, activeNodeId]);

  useEffect(() => {
    const container = containerRef.current;
    const scrollParent = container?.parentElement;
    if (!container || !scrollParent) return;
    const el = container.querySelector(`[data-node-id="${activeNodeId}"]`);
    if (!(el instanceof HTMLElement)) return;

    const parentRect = scrollParent.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (elRect.top < parentRect.top) {
      scrollParent.scrollTop -= parentRect.top - elRect.top + 8;
    } else if (elRect.bottom > parentRect.bottom) {
      scrollParent.scrollTop += elRect.bottom - parentRect.bottom + 8;
    }
  }, [activeNodeId, collapsedIds]);

  const toggleCollapse = useCallback((id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allCollapsed =
    allVariationIds.length > 0 && allVariationIds.every((id) => collapsedIds.has(id));

  const toggleAllVariations = () => {
    if (allCollapsed) {
      setCollapsedIds(new Set());
    } else {
      setCollapsedIds(new Set(allVariationIds));
    }
  };

  const rootComment = getEffectiveComment(root, nodeEdits);

  return (
    <div ref={containerRef} className="space-y-2 leading-relaxed">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          data-node-id={root.id}
          onClick={() => onSelectNode(root.id)}
          className={`rounded px-2 py-0.5 text-xs font-medium ${
            activeNodeId === root.id
              ? 'bg-emerald-500 text-slate-950'
              : 'bg-slate-800/70 text-slate-400 hover:text-slate-200'
          }`}
        >
          Start Position
        </button>

        {allVariationIds.length > 0 && (
          <button
            type="button"
            onClick={toggleAllVariations}
            className="rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            {allCollapsed ? 'Expand all' : 'Collapse all'}
          </button>
        )}
      </div>

      {rootComment && (
        <p className="rounded-lg bg-slate-800/40 px-2.5 py-1.5 text-xs text-slate-300">
          {rootComment}
        </p>
      )}

      {root.children.length === 0 ? (
        <p className="text-xs italic text-slate-400">Text-only chapter (no moves).</p>
      ) : (
        <div className="text-sm leading-7">
          <LineMoves
            node={root}
            forceNum={true}
            startTurnOffset={startTurnOffset}
            activeNodeId={activeNodeId}
            activePathIds={activePathIds}
            nodeEdits={nodeEdits}
            collapsedIds={collapsedIds}
            onSelectNode={onSelectNode}
            onToggleCollapse={toggleCollapse}
          />
        </div>
      )}
    </div>
  );
});
