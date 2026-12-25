import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { isScratchNodeId } from '@shared/analysis';
import type { CommentAncestorRef } from '@shared/commentLines';
import { formatNags } from '@shared/nags';
import { cleanCommentText } from '@shared/pgn';
import type { CourseNode } from '@shared/types';
import { CommentText, type CommentLineSelectPayload } from './CommentText';

interface MoveTreeProps {
  root: CourseNode;
  activeNodeId: string;
  activeFen?: string | null;
  nodeEdits: Record<string, string>;
  startFen?: string;
  showInlineComments?: boolean;
  defaultCollapsed?: boolean;
  onSelectNode: (nodeId: string) => void;
  onSelectCommentLine?: (payload: CommentLineSelectPayload) => void;
}

interface TreeIndexData {
  allVariationIds: string[];
  deepVariationIds: string[];
  ancestorVariationsById: Map<string, string[]>;
  parentById: Map<string, string | null>;
  nodeById: Map<string, CourseNode>;
  subtreeMoveCountById: Map<string, number>;
}

function buildTreeIndexData(root: CourseNode): TreeIndexData {
  const allVariationIds: string[] = [];
  const deepVariationIds: string[] = [];
  const ancestorVariationsById = new Map<string, string[]>();
  const parentById = new Map<string, string | null>();
  const nodeById = new Map<string, CourseNode>();
  const subtreeMoveCountById = new Map<string, number>();

  const dfs = (node: CourseNode, parentId: string | null, activeVarIds: string[], depth: number): number => {
    parentById.set(node.id, parentId);
    nodeById.set(node.id, node);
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
  return {
    allVariationIds,
    deepVariationIds,
    ancestorVariationsById,
    parentById,
    nodeById,
    subtreeMoveCountById,
  };
}

function getRawEffectiveComment(node: CourseNode, nodeEdits: Record<string, string>): string {
  const edited = nodeEdits[node.id];
  if (edited !== undefined) return edited.trim();
  return node.comments.join(' ').trim();
}

function getEffectiveComment(node: CourseNode, nodeEdits: Record<string, string>): string {
  const edited = nodeEdits[node.id];
  if (edited !== undefined) return edited.trim();
  return cleanCommentText(node.comments.join(' '));
}

function getRawPreCommentText(node: CourseNode): string {
  return node.preComments.join(' ').trim();
}

function getPreCommentText(node: CourseNode): string {
  return cleanCommentText(node.preComments.join(' '));
}

function getAncestorsForNode(
  nodeId: string,
  parentById: Map<string, string | null>,
  nodeById: Map<string, CourseNode>,
): CommentAncestorRef[] {
  const ancestors: CommentAncestorRef[] = [];
  let currId = parentById.get(nodeId) ?? null;
  while (currId) {
    const currNode = nodeById.get(currId);
    if (!currNode) break;
    ancestors.push({ nodeId: currNode.id, fen: currNode.fen, san: currNode.san });
    currId = parentById.get(currId) ?? null;
  }
  return ancestors;
}

function findScrollableAncestor(el: HTMLElement): HTMLElement | null {
  let curr = el.parentElement;
  while (curr && curr !== document.body && curr !== document.documentElement) {
    const style = window.getComputedStyle(curr);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      curr.scrollHeight > curr.clientHeight
    ) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return null;
}

function treeHasAnyComment(root: CourseNode, nodeEdits: Record<string, string>): boolean {
  const stack: CourseNode[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (getEffectiveComment(n, nodeEdits).length > 0 || getPreCommentText(n).length > 0) {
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
  depth: number;
  forceNum: boolean;
  startTurnOffset: number;
  activeNodeId: string | null;
  activeFen?: string | null;
  activePathIds: Set<string> | null;
  nodeEdits: Record<string, string>;
  collapsedIds: Set<string>;
  parentById: Map<string, string | null>;
  nodeById: Map<string, CourseNode>;
  subtreeMoveCountById: Map<string, number>;
  inlineComments: boolean;
  onSelectNode: (nodeId: string) => void;
  onSelectCommentLine?: (payload: CommentLineSelectPayload) => void;
  onToggleCollapse: (id: string) => void;
}

interface VariationItemProps {
  variation: CourseNode;
  depth: number;
  collapsed: boolean;
  startTurnOffset: number;
  activeNodeId: string | null;
  activeFen?: string | null;
  activePathIds: Set<string> | null;
  nodeEdits: Record<string, string>;
  collapsedIds: Set<string>;
  parentById: Map<string, string | null>;
  nodeById: Map<string, CourseNode>;
  subtreeMoveCountById: Map<string, number>;
  inlineComments: boolean;
  onSelectNode: (nodeId: string) => void;
  onSelectCommentLine?: (payload: CommentLineSelectPayload) => void;
  onToggleCollapse: (id: string) => void;
}

function getVariationIndentClass(depth: number): string {
  if (depth === 0) return 'my-1.5 ml-2 sm:ml-3 border-l pl-2 sm:pl-2.5 space-y-1 min-w-0';
  if (depth === 1) return 'my-1.5 ml-1.5 sm:ml-3 border-l pl-1.5 sm:pl-2.5 space-y-1 min-w-0';
  return 'my-1.5 ml-1 sm:ml-2.5 border-l pl-1.5 sm:pl-2 space-y-1 min-w-0';
}

const VariationItem = memo(function VariationItem({
  variation,
  depth,
  collapsed,
  startTurnOffset,
  activeNodeId,
  activeFen,
  activePathIds,
  nodeEdits,
  collapsedIds,
  parentById,
  nodeById,
  subtreeMoveCountById,
  inlineComments,
  onSelectNode,
  onSelectCommentLine,
  onToggleCollapse,
}: VariationItemProps) {
  const vComment = getEffectiveComment(variation, nodeEdits);
  const vRawComment = getRawEffectiveComment(variation, nodeEdits);
  const vPreComment = getPreCommentText(variation);
  const vRawPreComment = getRawPreCommentText(variation);
  const vIsEdited = nodeEdits[variation.id] !== undefined && vComment.length > 0;
  const vHasComment = vComment.length > 0 || vPreComment.length > 0;
  const vParentId = parentById.get(variation.id) ?? null;
  const vParentNode = vParentId ? nodeById.get(vParentId) ?? null : null;
  const vAncestors = useMemo(
    () => (inlineComments && vHasComment ? getAncestorsForNode(variation.id, parentById, nodeById) : undefined),
    [inlineComments, vHasComment, variation.id, parentById, nodeById],
  );

  return (
    <div className="min-w-0 max-w-full text-xs leading-relaxed text-left">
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
      {inlineComments && vPreComment && (
        <div className="my-1 min-w-0 max-w-full rounded-control border-l-2 border-border bg-surface-subtle/40 px-2.5 py-1 text-xs italic leading-relaxed text-fg-muted text-left break-words [overflow-wrap:anywhere]">
          <CommentText
            text={vRawPreComment}
            anchorNodeId={variation.id}
            anchorFen={variation.fen}
            anchorSan={variation.san}
            parentNodeId={vParentNode?.id ?? null}
            parentFen={vParentNode?.fen ?? null}
            ancestors={vAncestors}
            activeFen={activeFen}
            onSelectLine={onSelectCommentLine}
            compact
          />
        </div>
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
        <div
          className={`my-1.5 min-w-0 max-w-full rounded-control border-l-2 px-2.5 py-1.5 text-xs leading-relaxed text-left break-words [overflow-wrap:anywhere] ${
            vIsEdited
              ? 'border-l-accent bg-accent/12 text-accent-text'
              : 'border-l-border-strong bg-surface-subtle/60 text-fg-secondary'
          }`}
        >
          <CommentText
            text={vRawComment}
            anchorNodeId={variation.id}
            anchorFen={variation.fen}
            anchorSan={variation.san}
            parentNodeId={vParentNode?.id ?? null}
            parentFen={vParentNode?.fen ?? null}
            ancestors={vAncestors}
            activeFen={activeFen}
            onSelectLine={onSelectCommentLine}
            compact
          />
        </div>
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
          depth={depth}
          forceNum={inlineComments && Boolean(vComment)}
          startTurnOffset={startTurnOffset}
          activeNodeId={activeNodeId}
          activeFen={activeFen}
          activePathIds={activePathIds}
          nodeEdits={nodeEdits}
          collapsedIds={collapsedIds}
          parentById={parentById}
          nodeById={nodeById}
          subtreeMoveCountById={subtreeMoveCountById}
          inlineComments={inlineComments}
          onSelectNode={onSelectNode}
          onSelectCommentLine={onSelectCommentLine}
          onToggleCollapse={onToggleCollapse}
        />
      )}
    </div>
  );
});

const LineMoves = memo(function LineMoves({
  node,
  depth,
  forceNum,
  startTurnOffset,
  activeNodeId,
  activeFen,
  activePathIds,
  nodeEdits,
  collapsedIds,
  parentById,
  nodeById,
  subtreeMoveCountById,
  inlineComments,
  onSelectNode,
  onSelectCommentLine,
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
    const rawComment = getRawEffectiveComment(main, nodeEdits);
    const preComment = getPreCommentText(main);
    const rawPreComment = getRawPreCommentText(main);
    const isEdited = nodeEdits[main.id] !== undefined && comment.length > 0;
    const hasComment = comment.length > 0 || preComment.length > 0;
    const mainAncestors =
      inlineComments && hasComment ? getAncestorsForNode(main.id, parentById, nodeById) : undefined;

    elements.push(
      <span key={main.id} className="inline">
        {inlineComments && preComment && (
          <div className="my-1 min-w-0 max-w-full rounded-control border-l-2 border-border bg-surface-subtle/40 px-2.5 py-1 text-xs italic leading-relaxed text-fg-muted text-left break-words [overflow-wrap:anywhere]">
            <CommentText
              text={rawPreComment}
              anchorNodeId={main.id}
              anchorFen={main.fen}
              anchorSan={main.san}
              parentNodeId={current.id}
              parentFen={current.fen}
              ancestors={mainAncestors}
              activeFen={activeFen}
              onSelectLine={onSelectCommentLine}
              compact
            />
          </div>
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
          <div
            className={`my-1.5 min-w-0 max-w-full rounded-control border-l-2 px-2.5 py-1.5 text-xs leading-relaxed text-left break-words [overflow-wrap:anywhere] ${
              isEdited
                ? 'border-l-accent bg-accent/12 text-accent-text'
                : 'border-l-border-strong bg-surface-subtle/60 text-fg-secondary'
            }`}
          >
            <CommentText
              text={rawComment}
              anchorNodeId={main.id}
              anchorFen={main.fen}
              anchorSan={main.san}
              parentNodeId={current.id}
              parentFen={current.fen}
              ancestors={mainAncestors}
              activeFen={activeFen}
              onSelectLine={onSelectCommentLine}
              compact
            />
          </div>
        )}
      </span>,
    );

    if (variations.length > 0) {
      const hasScratchVar = variations.some((v) => isScratchNodeId(v.id));
      elements.push(
        <div
          key={`${main.id}-vars`}
          style={{ contentVisibility: 'auto' }}
          className={`${getVariationIndentClass(depth)} ${
            hasScratchVar ? 'border-info-text/60' : 'border-border-strong'
          }`}
        >
          {variations.map((v) => {
            const inActiveBranch = activePathIds?.has(v.id) ?? false;
            return (
              <VariationItem
                key={v.id}
                variation={v}
                depth={depth + 1}
                collapsed={collapsedIds.has(v.id)}
                startTurnOffset={startTurnOffset}
                activeNodeId={inActiveBranch ? activeNodeId : null}
                activeFen={activeFen}
                activePathIds={inActiveBranch ? activePathIds : null}
                nodeEdits={nodeEdits}
                collapsedIds={collapsedIds}
                parentById={parentById}
                nodeById={nodeById}
                subtreeMoveCountById={subtreeMoveCountById}
                inlineComments={inlineComments}
                onSelectNode={onSelectNode}
                onSelectCommentLine={onSelectCommentLine}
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
  activeFen,
  nodeEdits,
  startFen,
  showInlineComments,
  defaultCollapsed = false,
  onSelectNode,
  onSelectCommentLine,
}: MoveTreeProps) {
  const {
    allVariationIds,
    deepVariationIds,
    ancestorVariationsById,
    parentById,
    nodeById,
    subtreeMoveCountById,
  } = useMemo(() => buildTreeIndexData(root), [root]);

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
    if (!container) return;
    const scrollParent = findScrollableAncestor(container);
    if (!scrollParent) return;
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
  const rawRootComment = getRawEffectiveComment(root, nodeEdits);

  return (
    <div ref={containerRef} className="min-w-0 max-w-full overflow-x-clip space-y-2 leading-relaxed">
      <div className="flex flex-wrap items-center justify-between gap-2">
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
              className="rounded-chip px-2 py-0.5 text-xs text-fg-muted hover:bg-surface-control hover:text-fg transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              {inlineComments ? 'Notes: Inline' : 'Notes: Compact'}
            </button>
          )}
          {allVariationIds.length > 0 && (
            <button
              type="button"
              onClick={toggleAllVariations}
              className="rounded-chip px-2 py-0.5 text-xs text-fg-muted hover:bg-surface-control hover:text-fg transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          )}
        </div>
      </div>

      {inlineComments && rootComment && activeNodeId !== root.id && (
        <div className="min-w-0 max-w-full rounded-control border border-border bg-surface-subtle px-2.5 py-1.5 text-xs leading-relaxed text-fg-secondary text-left break-words [overflow-wrap:anywhere]">
          <CommentText
            text={rawRootComment}
            anchorNodeId={root.id}
            anchorFen={root.fen}
            activeFen={activeFen}
            onSelectLine={onSelectCommentLine}
            compact
          />
        </div>
      )}

      {root.children.length === 0 ? (
        <p className="text-xs italic text-fg-muted">Text-only chapter (no moves).</p>
      ) : (
        <div className="min-w-0 max-w-full text-sm leading-7 text-left">
          <LineMoves
            node={root}
            depth={0}
            forceNum={true}
            startTurnOffset={startTurnOffset}
            activeNodeId={activeNodeId}
            activeFen={activeFen}
            activePathIds={activePathIds}
            nodeEdits={nodeEdits}
            collapsedIds={collapsedIds}
            parentById={parentById}
            nodeById={nodeById}
            subtreeMoveCountById={subtreeMoveCountById}
            inlineComments={inlineComments}
            onSelectNode={onSelectNode}
            onSelectCommentLine={onSelectCommentLine}
            onToggleCollapse={toggleCollapse}
          />
        </div>
      )}
    </div>
  );
});
