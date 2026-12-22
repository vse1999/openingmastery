import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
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
import { parseKeyboardMove, stepBoardSquare } from '@shared/boardA11y';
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
  announcement?: string;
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
  announcement,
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
  const [cursorSquare, setCursorSquare] = useState<string | null>(null);
  const [selectedSquare, setSelectedSquare] = useState<string | null>(null);
  const [kbMoveDraft, setKbMoveDraft] = useState('');
  const [kbAnnouncement, setKbAnnouncement] = useState('');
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
    setSelectedSquare(null);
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

  const handleBoardKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!interactive || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return;
    if (
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown' ||
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight'
    ) {
      e.preventDefault();
      e.stopPropagation();
      const base = cursorSquare ?? selectedSquare ?? (orientation === 'white' ? 'e2' : 'e7');
      const nextSq = stepBoardSquare(base, e.key, orientation);
      setCursorSquare(nextSq);
      setKbAnnouncement(
        selectedSquare
          ? `Cursor on ${nextSq} (${selectedSquare} selected)`
          : `Cursor on ${nextSq}`,
      );
      return;
    }
    if (e.key === 'Escape' && selectedSquare) {
      e.preventDefault();
      e.stopPropagation();
      setSelectedSquare(null);
      setKbAnnouncement('Selection cleared');
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && cursorSquare) {
      e.preventDefault();
      e.stopPropagation();
      const curKey = cursorSquare as Key;
      if (selectedSquare) {
        const legal = dests.get(selectedSquare as Key) ?? [];
        if (legal.includes(curKey)) {
          if (isPromotionMove(selectedSquare, cursorSquare)) {
            setPendingPromo({ orig: selectedSquare, dest: cursorSquare, color: turnColor });
          } else {
            const normalized = normalizeCastlingUci(fen, `${selectedSquare}${cursorSquare}`);
            setSelectedSquare(null);
            onMoveRef.current?.(normalized);
          }
          return;
        }
      }
      const nextDests = dests.get(curKey) ?? [];
      if (nextDests.length > 0) {
        setSelectedSquare(cursorSquare);
        setKbAnnouncement(
          `${cursorSquare} selected — destinations: ${nextDests.slice(0, 6).join(', ')}${nextDests.length > 6 ? ', ...' : ''}`,
        );
      } else {
        setSelectedSquare(null);
        setKbAnnouncement(`No legal moves from ${cursorSquare}`);
      }
    }
  };

  const submitKeyboardMove = () => {
    if (!interactive) return;
    const uci = parseKeyboardMove(fen, kbMoveDraft);
    if (!uci) {
      setKbAnnouncement(`Illegal move: ${kbMoveDraft}`);
      return;
    }
    setKbMoveDraft('');
    setSelectedSquare(null);
    setKbAnnouncement(`Played ${uci}`);
    onMoveRef.current?.(uci);
  };

  const activeAnnouncement =
    kbAnnouncement ||
    announcement ||
    `Last move ${lastMove ? `${lastMove[0]} to ${lastMove[1]}` : 'none'}. ${
      turnColor === 'white' ? 'White' : 'Black'
    } to move${isCheck ? ', in check' : ''}.`;

  const themeClass = `theme-${settings.boardTheme}`;
  const pieceClass = `piece-${settings.pieceTheme}`;
  const coordsClass = settings.showCoordinates ? '' : 'no-coords';

  return (
    <div
      role="region"
      aria-label={`Chessboard, ${orientation} at bottom, ${
        turnColor === 'white' ? 'White' : 'Black'
      } to move${isCheck ? ', in check' : ''}`}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={handleBoardKeyDown}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setCursorSquare(null);
        }
      }}
      className={`relative w-full aspect-square ${maxSizeClassName} mx-auto select-none rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/80 ${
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
      {cursorSquare && interactive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-10 h-[12.5%] w-[12.5%] ring-2 ring-inset ring-accent"
          style={{
            left: `${((orientation === 'white' ? cursorSquare.charCodeAt(0) - 97 : 7 - (cursorSquare.charCodeAt(0) - 97)) * 12.5).toFixed(2)}%`,
            top: `${((orientation === 'white' ? 8 - Number(cursorSquare[1]) : Number(cursorSquare[1]) - 1) * 12.5).toFixed(2)}%`,
          }}
        />
      )}
      {interactive && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitKeyboardMove();
          }}
          className="sr-only focus-within:not-sr-only focus-within:absolute focus-within:bottom-2 focus-within:left-2 focus-within:z-30 focus-within:flex focus-within:items-center focus-within:gap-1 focus-within:rounded-control focus-within:border focus-within:border-accent focus-within:bg-surface focus-within:p-1 focus-within:shadow-2"
        >
          <input
            type="text"
            value={kbMoveDraft}
            onChange={(e) => setKbMoveDraft(e.target.value)}
            placeholder="Move (e.g. Nf3)"
            aria-label="Enter move in SAN or UCI, e.g. Nf3 or e2e4"
            className="w-28 rounded-chip bg-surface-control px-2 py-1 text-xs text-fg placeholder:text-fg-muted focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-chip bg-accent px-2 py-1 text-xs font-semibold text-accent-fg"
          >
            Play
          </button>
        </form>
      )}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {activeAnnouncement}
      </div>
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
