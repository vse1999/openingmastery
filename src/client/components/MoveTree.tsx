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
  showInlineComments?: boolean;
  defaultCollapsed?: boolean;
  onSelectNode: (nodeId: string) => void;
}

interface TreeIndexData {
  allVariationIds: string[];
  deepVariationIds: string[];
  ancestorVariationsById: Map<string, string[]>;
  parentById: Map<string, string | null>;
  subtreeMoveCountById: Map<string, number>;
}

function buildTreeIndexData(root: CourseNode): TreeIndexData {
  const allVariationIds: string[] = [];
  const deepVariationIds: string[] = [];
  const ancestorVariationsById = new Map<string, string[]>();
  const parentById = new Map<string, string | null>();
  const subtreeMoveCountById = new Map<string, number>();

  const dfs = (node: CourseNode, parentId: string | null, activeVarIds: string[], depth: number): number => {
    parentById.set(node.id, parentId);
    ancestorVariationsById.set(node.id, activeVarIds);
    let subtreeMoves = 0;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]!;
      if (i > 0) {
        allVariationIds.push(child.id);
        if (depth + 1 >= 2) {
          deepVariationIds.push(child.id);
        }
        subtreeMoves += 1 + dfs(child, node.id, [...activeVarIds, child.id], depth + 1);
      } else {
        subtreeMoves += 1 + dfs(child, node.id, activeVarIds, depth);
      }
    }
    subtreeMoveCountById.set(node.id, subtreeMoves);
    return subtreeMoves;
  };

  dfs(root, null, [], 0);
  return { allVariationIds, deepVariationIds, ancestorVariationsById, parentById, subtreeMoveCountById };
}

function getEffectiveComment(node: CourseNode, nodeEdits: Record<string, string>): string {
  const edited = nodeEdits[node.id];
  if (edited !== undefined) return edited.trim();
  return node.comments.join(' ').trim();
}

function treeHasAnyComment(root: CourseNode, nodeEdits: Record<string, string>): boolean {
  const stack: CourseNode[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (getEffectiveComment(n, nodeEdits).length > 0 || n.preComments.length > 0) {
      return true;
    }
    for (const child of n.children) {
      stack.push(child);
    }
  }
  return false;
}

interface MoveButtonProps {
  nodeId: string;
  san: string;
  ply: number;
  startTurnOffset: number;
  nags: number[];
  showNumber: boolean;
  isActive: boolean;
  hasComment?: boolean;
  hasPersonalEdit?: boolean;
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
  hasComment = false,
  hasPersonalEdit = false,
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
      className={`inline-flex items-baseline rounded-chip px-1.5 py-0.5 text-[13px] om-mono font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
        isActive
          ? isScratch
            ? 'bg-info-text text-canvas font-semibold italic ring-1 ring-info-text/60'
            : 'bg-accent text-accent-fg font-semibold'
          : isScratch
            ? 'hover:bg-surface-control text-info-text italic'
            : 'hover:bg-surface-control text-fg'
      }`}
    >
      <span className={isActive ? 'opacity-80 mr-0.5' : 'text-fg-muted mr-0.5'}>
        {numPrefix}
      </span>
      <span>{san}</span>
      {nagStr && (
        <span className={`ml-0.5 text-xs ${isActive ? 'opacity-90' : 'text-warn-text'}`}>
          {nagStr}
        </span>
      )}
      {hasComment && (
        <span
          aria-hidden="true"
          title={hasPersonalEdit ? 'Personal note' : 'Has note'}
          className={`ml-1 inline-block h-1.5 w-1.5 self-center rounded-full ${
            isActive
              ? 'bg-current opacity-85'
              : hasPersonalEdit
                ? 'bg-accent-text'
                : 'bg-info-text/80'
          }`}
        />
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
  subtreeMoveCountById: Map<string, number>;
  inlineComments: boolean;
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
  subtreeMoveCountById: Map<string, number>;
  inlineComments: boolean;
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
  subtreeMoveCountById,
  inlineComments,
  onSelectNode,
  onToggleCollapse,
}: VariationItemProps) {
  const vComment = getEffectiveComment(variation, nodeEdits);
  const vIsEdited = nodeEdits[variation.id] !== undefined && vComment.length > 0;
  const vHasComment = vComment.length > 0 || variation.preComments.length > 0;

  return (
    <div className="text-xs leading-relaxed">
      <button
        type="button"
        onClick={() => onToggleCollapse(variation.id)}
        aria-label={collapsed ? 'Expand variation' : 'Collapse variation'}
        className="mr-0.5 -ml-1 inline-flex items-center rounded p-1.5 text-fg-muted hover:bg-surface-control hover:text-fg align-middle cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
      >
        {collapsed ? (
          <ChevronRight className="h-3 w-3" />
        ) : (
          <ChevronDown className="h-3 w-3" />
        )}
      </button>
      {inlineComments && variation.preComments.length > 0 && (
        <span className="mx-1 text-xs italic text-fg-muted">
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
        hasComment={!inlineComments && vHasComment}
        hasPersonalEdit={vIsEdited}
        onSelectNode={onSelectNode}
      />{' '}
      {inlineComments && !collapsed && vComment && (
        <span
          className={`mx-1 inline rounded px-1.5 py-0.5 text-xs ${
            vIsEdited
              ? 'bg-accent/15 text-accent-text border border-accent/30'
              : 'text-fg-muted'
          }`}
        >
          {vComment}
        </span>
      )}
      {collapsed && variation.children.length > 0 && (
        <button
          type="button"
          onClick={() => onToggleCollapse(variation.id)}
          className="ml-1 inline-flex items-center rounded border border-border bg-surface-control px-1.5 py-0.5 text-[11px] text-fg-muted hover:text-fg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          +{subtreeMoveCountById.get(variation.id) ?? 0} moves
        </button>
      )}
      {!collapsed && (
        <LineMoves
          node={variation}
          forceNum={inlineComments && Boolean(vComment)}
          startTurnOffset={startTurnOffset}
          activeNodeId={activeNodeId}
          activePathIds={activePathIds}
          nodeEdits={nodeEdits}
          collapsedIds={collapsedIds}
          subtreeMoveCountById={subtreeMoveCountById}
          inlineComments={inlineComments}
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
  subtreeMoveCountById,
  inlineComments,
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
    const isEdited = nodeEdits[main.id] !== undefined && comment.length > 0;
    const hasComment = comment.length > 0 || main.preComments.length > 0;

    elements.push(
      <span key={main.id} className="inline">
        {inlineComments && main.preComments.length > 0 && (
          <span className="mx-1 text-xs italic text-fg-muted">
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
          hasComment={!inlineComments && hasComment}
          hasPersonalEdit={isEdited}
          onSelectNode={onSelectNode}
        />{' '}
        {inlineComments && comment && (
          <span
            className={`mx-1 inline rounded px-1.5 py-0.5 text-xs ${
              isEdited
                ? 'bg-accent/15 text-accent-text border border-accent/30'
                : 'text-fg-muted'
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
          style={{ contentVisibility: 'auto' }}
          className={`my-1.5 ml-3 border-l pl-2.5 space-y-1 ${
            hasScratchVar ? 'border-info-text/60' : 'border-border-strong'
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
                subtreeMoveCountById={subtreeMoveCountById}
                inlineComments={inlineComments}
                onSelectNode={onSelectNode}
                onToggleCollapse={onToggleCollapse}
              />
            );
          })}
        </div>,
      );
    }

    showNum = variations.length > 0 || (inlineComments && comment.length > 0);
    current = main;
  }

  return <>{elements}</>;
});

export const MoveTree = memo(function MoveTree({
  root,
  activeNodeId,
  nodeEdits,
  startFen,
  showInlineComments,
  defaultCollapsed = false,
  onSelectNode,
}: MoveTreeProps) {
  const { allVariationIds, deepVariationIds, ancestorVariationsById, parentById, subtreeMoveCountById } = useMemo(
    () => buildTreeIndexData(root),
    [root],
  );

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => {
    if (!defaultCollapsed && allVariationIds.length <= 40) return new Set();
    const initial = new Set(defaultCollapsed ? allVariationIds : deepVariationIds);
    for (const id of ancestorVariationsById.get(activeNodeId) ?? []) {
      initial.delete(id);
    }
    return initial;
  });
  const [internalInlineComments, setInternalInlineComments] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const inlineComments = showInlineComments ?? internalInlineComments;
  const hasAnyComments = useMemo(
    () => treeHasAnyComment(root, nodeEdits),
    [root, nodeEdits],
  );

  const startTurnOffset = useMemo(() => {
    const fen = startFen ?? root.fen;
    const parts = fen.split(' ');
    const turn = parts[1] === 'b' ? 1 : 0;
    const fullmove = Number(parts[5]);
    const moveBase = Number.isFinite(fullmove) && fullmove >= 1 ? Math.floor(fullmove) - 1 : 0;
    return moveBase * 2 + turn;
  }, [startFen, root.fen]);

  useEffect(() => {
    if (!defaultCollapsed && allVariationIds.length <= 40) {
      setCollapsedIds(new Set());
      return;
    }
    const next = new Set(defaultCollapsed ? allVariationIds : deepVariationIds);
    for (const id of ancestorVariationsById.get(activeNodeId) ?? []) {
      next.delete(id);
    }
    setCollapsedIds(next);
    // Only reset collapsed state when the tree root or defaultCollapsed mode changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root.id, defaultCollapsed]);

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
          className={`rounded-chip px-2 py-0.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
            activeNodeId === root.id
              ? 'bg-accent text-accent-fg'
              : 'bg-surface-control text-fg-muted hover:bg-surface-control-hover hover:text-fg'
          }`}
        >
          Start Position
        </button>

        <div className="flex items-center gap-1.5">
          {showInlineComments === undefined && hasAnyComments && (
            <button
              type="button"
              onClick={() => setInternalInlineComments((v) => !v)}
              className="rounded-md px-2 py-0.5 text-xs text-fg-muted hover:bg-surface-control hover:text-fg transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              {inlineComments ? 'Notes: Inline' : 'Notes: Compact'}
            </button>
          )}
          {allVariationIds.length > 0 && (
            <button
              type="button"
              onClick={toggleAllVariations}
              className="rounded-md px-2 py-0.5 text-xs text-fg-muted hover:bg-surface-control hover:text-fg transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          )}
        </div>
      </div>

      {inlineComments && rootComment && (
        <p className="rounded-lg border border-border bg-surface-subtle px-2.5 py-1.5 text-xs text-fg-secondary">
          {rootComment}
        </p>
      )}

      {root.children.length === 0 ? (
        <p className="text-xs italic text-fg-muted">Text-only chapter (no moves).</p>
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
            subtreeMoveCountById={subtreeMoveCountById}
            inlineComments={inlineComments}
            onSelectNode={onSelectNode}
            onToggleCollapse={toggleCollapse}
          />
        </div>
      )}
    </div>
  );
});
