import { useCallback, useEffect, useMemo, useState } from 'react';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { parseUci } from 'chessops/util';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Cpu,
  Repeat,
  X,
} from 'lucide-react';
import {
  classifyPlyMove,
  summarizeGameClassifications,
  type MoveClassification,
} from '@shared/gameReview';
import type { BoardArrow, ImportedGameSummary, PlyEvalRecord } from '@shared/types';
import { useStockfish } from '../hooks/useStockfish';
import { ChessBoard } from './ChessBoard';
import { EnginePanel } from './EnginePanel';
import { EvalBar } from './EvalBar';
import { Badge, Button, Panel, PanelHeader } from './ui';

interface GameReviewPanelProps {
  game: ImportedGameSummary;
  plies: PlyEvalRecord[];
  onClose: () => void;
}

const CLASS_BADGE_STYLE: Record<MoveClassification, string> = {
  book: 'bg-surface-control text-fg-muted',
  best: 'bg-accent/15 text-accent-text',
  excellent: 'bg-accent/10 text-accent-text',
  good: 'bg-surface-control text-fg',
  inaccuracy: 'bg-warn-bg text-warn-text',
  mistake: 'bg-warn-bg text-warn-text font-semibold',
  blunder: 'bg-danger-bg text-danger-text font-semibold',
};

const CLASS_LABEL: Record<MoveClassification, string> = {
  book: 'Book',
  best: 'Best',
  excellent: 'Excellent',
  good: 'Good',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
};

function resolvePlySan(ply: PlyEvalRecord): string {
  if (ply.playedSan) return ply.playedSan;
  const setup = parseFen(ply.fen);
  if (setup.isErr) return ply.playedUci;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return ply.playedUci;
  const move = parseUci(ply.playedUci);
  if (!move || !pos.value.isLegal(move)) return ply.playedUci;
  return makeSan(pos.value, move);
}

/**
 * Interactive game review modal/panel with EvalBar, clickable Win% SVG graph, move classifications, and Stockfish.
 */
export function GameReviewPanel({ game, plies, onClose }: GameReviewPanelProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [engineEnabled, setEngineEnabled] = useState(false);
  const [engineDepth, setEngineDepth] = useState(16);
  const [engineMultiPv, setEngineMultiPv] = useState(2);

  const activePly = plies[selectedIdx] ?? null;
  const currentFen = activePly?.fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const orientation = flipped
    ? game.playerColor === 'white'
      ? 'black'
      : 'white'
    : game.playerColor;

  const { lines, searching, error } = useStockfish(
    engineEnabled,
    currentFen,
    engineDepth,
    engineMultiPv,
  );

  const whiteSummary = useMemo(() => summarizeGameClassifications(plies, 'white'), [plies]);
  const blackSummary = useMemo(() => summarizeGameClassifications(plies, 'black'), [plies]);
  const sanLabels = useMemo(() => plies.map((p) => resolvePlySan(p)), [plies]);

  const activeClassification = activePly ? classifyPlyMove(activePly) : null;

  const lastMove = useMemo<[string, string] | null>(() => {
    if (!activePly || activePly.playedUci.length < 4) return null;
    return [activePly.playedUci.slice(0, 2), activePly.playedUci.slice(2, 4)];
  }, [activePly]);

  const arrows = useMemo<BoardArrow[]>(() => {
    if (
      !activePly ||
      !activePly.bestUci ||
      activePly.bestUci.length < 4 ||
      (activeClassification !== 'inaccuracy' &&
        activeClassification !== 'mistake' &&
        activeClassification !== 'blunder')
    ) {
      return [];
    }
    return [
      {
        orig: activePly.bestUci.slice(0, 2),
        dest: activePly.bestUci.slice(2, 4),
        brush: 'green',
      },
    ];
  }, [activePly, activeClassification]);

  const jumpToNextMistake = useCallback(() => {
    if (plies.length === 0) return;
    for (let offset = 1; offset <= plies.length; offset++) {
      const idx = (selectedIdx + offset) % plies.length;
      const p = plies[idx]!;
      if (p.moverColor !== game.playerColor) continue;
      const cls = classifyPlyMove(p);
      if (cls === 'inaccuracy' || cls === 'mistake' || cls === 'blunder') {
        setSelectedIdx(idx);
        return;
      }
    }
  }, [plies, selectedIdx, game.playerColor]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') setSelectedIdx((i) => Math.max(0, i - 1));
      else if (e.key === 'ArrowRight') setSelectedIdx((i) => Math.min(plies.length - 1, i + 1));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, plies.length]);

  const graphPoints = useMemo(() => {
    if (plies.length === 0) return '';
    const w = 320;
    const h = 72;
    return plies
      .map((p, i) => {
        const x = plies.length === 1 ? w / 2 : (i / (plies.length - 1)) * w;
        const whiteWinPct =
          p.moverColor === 'white' ? p.winPctAfter : 100 - p.winPctAfter;
        const y = h - (Math.min(100, Math.max(0, whiteWinPct)) / 100) * h;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [plies]);

  const evalBarTopLine = engineEnabled
    ? lines[0]
    : activePly
      ? {
          multipv: 1,
          depth: 0,
          scoreCp: activePly.scoreCp,
          scoreMate: activePly.scoreMate,
          pvUci: [],
          pvSan: [],
        }
      : undefined;

  return (
    <Panel
      emphasis="hero"
      padding="md"
      className="space-y-4 border-2 border-accent/30"
      header={
        <PanelHeader
          eyebrow={`${game.platform} · ${game.timeClass} · ${game.playerColor === 'white' ? 'White' : 'Black'} (${game.playerElo ?? '—'} vs ${game.oppElo ?? '—'})`}
          title={`Game Review${game.eco ? ` · ${game.eco}` : ''}`}
          actions={
            <Button variant="ghost" size="xs" onClick={onClose} aria-label="Close game review">
              <X className="h-4 w-4" aria-hidden="true" />
              <span>Close</span>
            </Button>
          }
        />
      }
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-6 space-y-2.5">
          <div className="flex items-stretch gap-2 justify-center">
            <EvalBar topLine={evalBarTopLine} orientation={orientation} enabled={true} />
            <div className="flex-1 min-w-0 max-w-[440px]">
              <ChessBoard
                fen={currentFen}
                orientation={orientation}
                interactive={false}
                lastMove={lastMove}
                arrows={arrows}
                maxSizeClassName="max-w-full"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <Button variant="secondary" size="xs" onClick={() => setSelectedIdx(0)} disabled={selectedIdx === 0}>
              <ChevronsLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setSelectedIdx((i) => Math.max(0, i - 1))}
              disabled={selectedIdx === 0}
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setSelectedIdx((i) => Math.min(plies.length - 1, i + 1))}
              disabled={selectedIdx >= plies.length - 1}
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setSelectedIdx(Math.max(0, plies.length - 1))}
              disabled={selectedIdx >= plies.length - 1}
            >
              <ChevronsRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
            <Button variant="warn" size="xs" onClick={jumpToNextMistake}>
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Next Mistake</span>
            </Button>
            <Button variant="secondary" size="xs" onClick={() => setFlipped((f) => !f)}>
              <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant={engineEnabled ? 'primary' : 'secondary'}
              size="xs"
              onClick={() => setEngineEnabled((v) => !v)}
            >
              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Stockfish</span>
            </Button>
          </div>
        </div>

        <div className="lg:col-span-6 space-y-3">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-inset border border-border bg-surface-subtle p-2.5">
              <div className="text-fg-muted">White Accuracy</div>
              <div className="text-lg font-bold text-fg tabular-nums">{whiteSummary.accuracy}%</div>
              <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-fg-muted">
                <span>Inacc: {whiteSummary.counts.inaccuracy}</span>
                <span>·</span>
                <span>Mist: {whiteSummary.counts.mistake}</span>
                <span>·</span>
                <span>Blun: {whiteSummary.counts.blunder}</span>
              </div>
            </div>
            <div className="rounded-inset border border-border bg-surface-subtle p-2.5">
              <div className="text-fg-muted">Black Accuracy</div>
              <div className="text-lg font-bold text-fg tabular-nums">{blackSummary.accuracy}%</div>
              <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-fg-muted">
                <span>Inacc: {blackSummary.counts.inaccuracy}</span>
                <span>·</span>
                <span>Mist: {blackSummary.counts.mistake}</span>
                <span>·</span>
                <span>Blun: {blackSummary.counts.blunder}</span>
              </div>
            </div>
          </div>

          {plies.length > 0 && (
            <div className="rounded-inset border border-border bg-surface-subtle p-2">
              <div className="text-[10px] font-medium text-fg-muted mb-1">
                Evaluation Graph (click any ply to jump)
              </div>
              <svg
                viewBox="0 0 320 72"
                className="w-full h-18 cursor-pointer overflow-visible"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                  const idx = Math.round(ratio * (plies.length - 1));
                  setSelectedIdx(idx);
                }}
              >
                <line x1="0" y1="36" x2="320" y2="36" stroke="currentColor" strokeOpacity="0.2" strokeDasharray="3 3" />
                <polyline
                  fill="none"
                  stroke="var(--om-accent)"
                  strokeWidth="2"
                  points={graphPoints}
                />
                {plies.length > 1 && (
                  <line
                    x1={(selectedIdx / (plies.length - 1)) * 320}
                    y1="0"
                    x2={(selectedIdx / (plies.length - 1)) * 320}
                    y2="72"
                    stroke="var(--om-warn-text)"
                    strokeWidth="1.5"
                  />
                )}
              </svg>
            </div>
          )}

          {activePly && activeClassification && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-inset border border-border bg-surface-subtle px-2.5 py-1.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="om-mono font-semibold text-fg">
                  {Math.floor(activePly.ply / 2) + 1}
                  {activePly.moverColor === 'white' ? '.' : '...'} {sanLabels[selectedIdx]}
                </span>
                <Badge size="sm" tone={activeClassification === 'blunder' ? 'danger' : activeClassification === 'mistake' || activeClassification === 'inaccuracy' ? 'warn' : 'accent'}>
                  {CLASS_LABEL[activeClassification]}
                </Badge>
              </div>
              {activePly.bestSan && activePly.bestUci !== activePly.playedUci && (
                <span className="text-fg-muted">
                  Best: <strong className="om-mono text-accent-text">{activePly.bestSan}</strong>
                </span>
              )}
            </div>
          )}

          <div className="max-h-48 overflow-y-auto rounded-inset border border-border bg-surface-subtle p-2 flex flex-wrap gap-1">
            {plies.map((p, idx) => {
              const cls = classifyPlyMove(p);
              const moveNum = Math.floor(p.ply / 2) + 1;
              return (
                <button
                  key={`${p.ply}-${idx}`}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className={`inline-flex items-center gap-1 rounded-chip px-1.5 py-0.5 text-xs om-mono transition cursor-pointer ${
                    idx === selectedIdx
                      ? 'ring-2 ring-accent bg-accent/20 font-semibold text-fg'
                      : CLASS_BADGE_STYLE[cls]
                  }`}
                >
                  <span>
                    {p.moverColor === 'white' ? `${moveNum}.` : ''}
                    {sanLabels[idx]}
                  </span>
                </button>
              );
            })}
          </div>

          {engineEnabled && (
            <EnginePanel
              enabled={engineEnabled}
              onToggle={() => setEngineEnabled((v) => !v)}
              depth={engineDepth}
              onDepthChange={setEngineDepth}
              multiPv={engineMultiPv}
              onMultiPvChange={setEngineMultiPv}
              lines={lines}
              searching={searching}
              error={error}
            />
          )}
        </div>
      </div>
    </Panel>
  );
}
