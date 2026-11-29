import { useEffect, useMemo, useRef, useState } from 'react';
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
import type { BoardArrow, BoardHighlight } from '@shared/types';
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
  onMove?: (uci: string) => void;
  onTapBoard?: () => void;
}

export function ChessBoard({
  fen,
  orientation = 'white',
  interactive = true,
  lastMove = null,
  arrows = [],
  highlights = [],
  hintSquare = null,
  wrongFlashKey = 0,
  onMove,
  onTapBoard,
}: ChessBoardProps) {
  const { settings } = useSettings();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  const [pendingPromo, setPendingPromo] = useState<{
    orig: string;
    dest: string;
    color: 'white' | 'black';
  } | null>(null);
  const [flashActive, setFlashActive] = useState(false);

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
        dests: new Map<Key, Key[]>(),
        turnColor: 'white' as const,
        isCheck: false,
        isPromotionMove: (_orig: string, _dest: string) => false,
      };
    }
    const posRes = Chess.fromSetup(setupRes.value);
    if (posRes.isErr) {
      return {
        dests: new Map<Key, Key[]>(),
        turnColor: 'white' as const,
        isCheck: false,
        isPromotionMove: (_orig: string, _dest: string) => false,
      };
    }
    const pos = posRes.value;
    const legalDests = chessgroundDests(pos);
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
  }, [fen]);

  const shapes: DrawShape[] = useMemo(() => {
    const out: DrawShape[] = [];
    for (const a of arrows) {
      out.push({ orig: a.orig as Key, dest: a.dest as Key, brush: a.brush });
    }
    for (const h of highlights) {
      out.push({ orig: h.square as Key, brush: h.brush });
    }
    if (hintSquare) {
      out.push({ orig: hintSquare as Key, brush: 'yellow' });
    }
    return out;
  }, [arrows, highlights, hintSquare]);

  useEffect(() => {
    if (!containerRef.current) return;
    const cg = Chessground(containerRef.current, {
      fen,
      orientation,
      coordinates: settings.showCoordinates,
      animation: { enabled: true, duration: 180 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: interactive, showGhost: true },
      selectable: { enabled: interactive },
      drawable: { enabled: true, visible: true, autoShapes: shapes },
    });
    apiRef.current = cg;

    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        cg.redrawAll();
      });
    });
    ro.observe(containerRef.current);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      cg.destroy();
      apiRef.current = null;
    };
    // Initialize once; subsequent updates go through cg.set()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const cg = apiRef.current;
    if (!cg) return;

    const config: Config = {
      fen,
      orientation,
      turnColor,
      check: isCheck,
      lastMove: lastMove ? [lastMove[0] as Key, lastMove[1] as Key] : undefined,
      coordinates: settings.showCoordinates,
      draggable: { enabled: interactive, showGhost: true },
      selectable: { enabled: interactive },
      movable: {
        free: false,
        color: interactive ? turnColor : undefined,
        dests: interactive ? dests : new Map(),
        showDests: true,
        events: {
          after: (orig: Key, dest: Key) => {
            if (!onMoveRef.current) return;
            if (isPromotionMove(orig, dest)) {
              setPendingPromo({ orig, dest, color: turnColor });
            } else {
              onMoveRef.current(`${orig}${dest}`);
            }
          },
        },
      },
      drawable: {
        enabled: true,
        visible: true,
        autoShapes: shapes,
      },
    };

    cg.set(config);
  }, [
    fen,
    orientation,
    turnColor,
    isCheck,
    lastMove,
    interactive,
    dests,
    shapes,
    settings.showCoordinates,
    isPromotionMove,
  ]);

  const themeClass = `theme-${settings.boardTheme}`;
  const pieceClass = `piece-${settings.pieceTheme}`;
  const coordsClass = settings.showCoordinates ? '' : 'no-coords';
  const flashClass = flashActive ? 'wrong-flash' : '';

  return (
    <div
      className="relative w-full aspect-square max-w-[min(82vh,640px)] mx-auto select-none touch-none"
      onClick={() => {
        if (!interactive && onTapBoard) {
          onTapBoard();
        }
      }}
    >
      <div
        ref={containerRef}
        className={`cg-wrap w-full h-full rounded-lg overflow-hidden shadow-xl ${themeClass} ${pieceClass} ${coordsClass} ${flashClass}`}
      />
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
            apiRef.current?.set({ fen });
          }}
        />
      )}
    </div>
  );
}
