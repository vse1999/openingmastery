import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Chess } from 'chessops/chess';
import { chessgroundDests } from 'chessops/compat';
import { parseFen } from 'chessops/fen';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import '../styles/board-themes.css';
import '../styles/piece-themes.css';
import { normalizeCastlingUci } from '@shared/analysis';
import type { ArrowColor, BoardArrow, BoardHighlight } from '@shared/types';
import { useSettings } from '../hooks/useSettings';
import { PromotionModal } from './PromotionModal';

export interface ChessBoardProps {
  fen: string;
  orientation?: 'white' | 'black';
  interactive?: boolean;
  lastMove?: [string, string] | null;
  arrows?: BoardArrow[];
  highlights?: BoardHighlight[];
  hintSquare?: string | null;
  wrongFlashKey?: number;
  snapbackKey?: number;
  maxSizeClassName?: string;
  onMove?: (uci: string) => void;
  onTapBoard?: () => void;
  onUserShapesChange?: (arrows: BoardArrow[], highlights: BoardHighlight[]) => void;
}

const EMPTY_ARROWS: BoardArrow[] = [];
const EMPTY_HIGHLIGHTS: BoardHighlight[] = [];
const EMPTY_DESTS = new Map<Key, Key[]>();

export const ChessBoard = memo(function ChessBoard({
  fen,
  orientation = 'white',
  interactive = true,
  lastMove = null,
  arrows = EMPTY_ARROWS,
  highlights = EMPTY_HIGHLIGHTS,
  hintSquare = null,
  wrongFlashKey = 0,
  snapbackKey = 0,
  maxSizeClassName = 'max-w-[min(68svh,560px)]',
  onMove,
  onTapBoard,
  onUserShapesChange,
}: ChessBoardProps) {
  const { settings } = useSettings();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const onUserShapesChangeRef = useRef(onUserShapesChange);
  onUserShapesChangeRef.current = onUserShapesChange;

  const [pendingPromo, setPendingPromo] = useState<{
    orig: string;
    dest: string;
    color: 'white' | 'black';
  } | null>(null);
  const [flashActive, setFlashActive] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (ev: MediaQueryListEvent) => setPrefersReducedMotion(ev.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    setPendingPromo(null);
  }, [fen, interactive]);

  useEffect(() => {
    if (wrongFlashKey > 0) {
      setFlashActive(true);
      const t = setTimeout(() => setFlashActive(false), 450);
      return () => clearTimeout(t);
    }
  }, [wrongFlashKey]);

  const { dests, turnColor, isCheck, isPromotionMove } = useMemo(() => {
    const setupRes = parseFen(fen);
    if (setupRes.isErr) {
      return {
        dests: EMPTY_DESTS,
        turnColor: 'white' as const,
        isCheck: false,
        isPromotionMove: (_orig: string, _dest: string) => false,
      };
    }
    const posRes = Chess.fromSetup(setupRes.value);
    if (posRes.isErr) {
      return {
        dests: EMPTY_DESTS,
        turnColor: 'white' as const,
        isCheck: false,
        isPromotionMove: (_orig: string, _dest: string) => false,
      };
    }
    const pos = posRes.value;
    const legalDests = interactive ? chessgroundDests(pos) : EMPTY_DESTS;
    const turn = pos.turn;

    const checkPromo = (orig: string, dest: string) => {
      const destRank = dest[1];
      if (destRank !== '1' && destRank !== '8') return false;
      const file = orig.charCodeAt(0) - 97;
      const rank = Number(orig[1]) - 1;
      if (file < 0 || file > 7 || rank < 0 || rank > 7) return false;
      const sq = rank * 8 + file;
      const piece = pos.board.get(sq);
      return piece?.role === 'pawn';
    };

    return {
      dests: legalDests,
      turnColor: turn,
      isCheck: pos.isCheck(),
      isPromotionMove: checkPromo,
    };
  }, [fen, interactive]);

  const { shapes, shapesKey } = useMemo(() => {
    const out: DrawShape[] = [];
    const keyParts: string[] = [];
    for (const a of arrows) {
      out.push({ orig: a.orig as Key, dest: a.dest as Key, brush: a.brush });
      keyParts.push(`a:${a.orig}:${a.dest}:${a.brush}`);
    }
    for (const h of highlights) {
      out.push({ orig: h.square as Key, brush: h.brush });
      keyParts.push(`h:${h.square}:${h.brush}`);
    }
    if (hintSquare) {
      out.push({ orig: hintSquare as Key, brush: 'yellow' });
      keyParts.push(`hint:${hintSquare}`);
    }
    return { shapes: out, shapesKey: keyParts.join('|') };
  }, [arrows, highlights, hintSquare]);

  const lastMoveKey = lastMove ? `${lastMove[0]}:${lastMove[1]}` : '';

  useEffect(() => {
    if (!containerRef.current) return;
    const cg = Chessground(containerRef.current, {
      fen,
      orientation,
      coordinates: true,
      animation: { enabled: !prefersReducedMotion, duration: prefersReducedMotion ? 0 : 120 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: true, showGhost: true, distance: 3, autoDistance: true },
      selectable: { enabled: interactive },
      movable: {
        free: false,
        color: interactive ? turnColor : undefined,
        dests: interactive ? dests : EMPTY_DESTS,
        showDests: true,
      },
      drawable: {
        enabled: true,
        visible: true,
        autoShapes: shapes,
        onChange: (userShapes: DrawShape[]) => {
          if (!onUserShapesChangeRef.current) return;
          const nextArrows: BoardArrow[] = [];
          const nextHighlights: BoardHighlight[] = [];
          for (const s of userShapes) {
            const brush = (
              s.brush === 'red' || s.brush === 'yellow' || s.brush === 'blue' ? s.brush : 'green'
            ) as ArrowColor;
            if (s.dest) {
              nextArrows.push({ orig: s.orig, dest: s.dest, brush });
            } else {
              nextHighlights.push({ square: s.orig, brush });
            }
          }
          onUserShapesChangeRef.current(nextArrows, nextHighlights);
        },
      },
    });
    apiRef.current = cg;

    return () => {
      cg.destroy();
      apiRef.current = null;
    };
    // Initialize once; subsequent updates go through cg.set() and cg.setAutoShapes()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const cg = apiRef.current;
    if (!cg) return;

    const parsedLastMove = lastMoveKey
      ? (lastMoveKey.split(':') as [Key, Key])
      : undefined;

    const config: Config = {
      fen,
      orientation,
      turnColor,
      check: isCheck,
      lastMove: parsedLastMove,
      animation: { enabled: !prefersReducedMotion, duration: prefersReducedMotion ? 0 : 120 },
      draggable: { enabled: true, showGhost: true, distance: 3, autoDistance: true },
      selectable: { enabled: interactive },
      movable: {
        free: false,
        color: interactive ? turnColor : undefined,
        dests: interactive ? dests : EMPTY_DESTS,
        showDests: true,
        events: {
          after: (orig: Key, dest: Key) => {
            if (!onMoveRef.current) return;
            if (isPromotionMove(orig, dest)) {
              setPendingPromo({ orig, dest, color: turnColor });
            } else {
              const normalized = normalizeCastlingUci(fen, `${orig}${dest}`);
              onMoveRef.current(normalized);
            }
          },
        },
      },
    };

    cg.set(config);
  }, [
    fen,
    orientation,
    turnColor,
    isCheck,
    lastMoveKey,
    interactive,
    dests,
    isPromotionMove,
    wrongFlashKey,
    snapbackKey,
    prefersReducedMotion,
  ]);

  useEffect(() => {
    const cg = apiRef.current;
    if (!cg) return;
    cg.setAutoShapes(shapes);
    // Only re-sync drawable autoShapes when serialized shapesKey changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shapesKey]);

  const themeClass = `theme-${settings.boardTheme}`;
  const pieceClass = `piece-${settings.pieceTheme}`;
  const coordsClass = settings.showCoordinates ? '' : 'no-coords';

  return (
    <div
      className={`relative w-full aspect-square ${maxSizeClassName} mx-auto select-none ${
        interactive ? 'touch-none' : 'touch-pan-y'
      } ${themeClass} ${pieceClass} ${coordsClass}`}
      onClick={() => {
        if (!interactive && onTapBoard) {
          onTapBoard();
        }
      }}
    >
      <div
        ref={containerRef}
        className="cg-wrap w-full h-full rounded-control style-editorial:rounded-none style-console:rounded-chip style-arena:rounded-none overflow-hidden"
      />
      {flashActive && <div key={wrongFlashKey} className="board-wrong-flash" />}
      {pendingPromo && (
        <PromotionModal
          color={pendingPromo.color}
          onSelect={(role) => {
            const uci = `${pendingPromo.orig}${pendingPromo.dest}${role}`;
            setPendingPromo(null);
            onMoveRef.current?.(uci);
          }}
          onCancel={() => {
            setPendingPromo(null);
            const parsedLastMove = lastMoveKey
              ? (lastMoveKey.split(':') as [Key, Key])
              : undefined;
            apiRef.current?.set({
              fen,
              turnColor,
              check: isCheck,
              lastMove: parsedLastMove,
              movable: {
                free: false,
                color: interactive ? turnColor : undefined,
                dests: interactive ? dests : EMPTY_DESTS,
                showDests: true,
              },
            });
          }}
        />
      )}
    </div>
  );
});
