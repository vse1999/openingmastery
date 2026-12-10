#!/usr/bin/env node
/**
 * Phase 0.5a — Engine Recall & Speed Benchmark
 *
 * Benchmarks Tier 1 Stockfish lite-single node budgets against a Stockfish 17.1
 * reference (Full NNUE, MultiPV=3) across club games.
 * Measures recall/volume curves across Tier 2 Win% drop thresholds
 * before and after the F4 <= 5 plies/game cap.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';

const CLAMP_CP = 1000;
const DECIDED_CP_THRESHOLD = 800;
const DEFAULT_REF_JS = 'node_modules/stockfish/src/stockfish-17.1-single-a496a04.js';
const DEFAULT_TARGET_JS = 'node_modules/stockfish/src/stockfish-17.1-lite-single-03e3232.js';

function printHelp() {
  console.log(`Usage: node scripts/benchmark-phase-0.5a.mjs [options]

Options:
  --games <path>        Path to PGN/NDJSON file of benchmark games (default: data/bench-50-games.pgn)
  --max-games <n>       Maximum number of games to evaluate (default: 50)
  --stockfish <bin>     Optional native Stockfish 17.1 binary (falls back to bundled WASM)
  --nodes <list>        Comma-separated Tier 1 node budgets (default: 25000,50000,80000,120000)
  --thresholds <list>   Comma-separated Win% drop thresholds (default: 4,5,6,7,8)
  --max-plies <n>       F4 max Tier 2 plies per game cap (default: 5)
  --ref-nodes <n>       Reference Stockfish node budget (default: 250000)
  --max-game-plies <n>  Max plies per game to evaluate (default: 80)
  --out <path>          Output JSON results path (default: docs/benchmarks/phase-0.5a-raw.json)
  --update-md           Update docs/benchmarks/phase-0.5a-results.md with measured tables
  -h, --help            Show this help message and exit
`);
}

function evalToClampedCp(scoreCp, scoreMate) {
  if (scoreMate !== null && scoreMate !== undefined) {
    if (scoreMate > 0) return CLAMP_CP;
    if (scoreMate < 0) return -CLAMP_CP;
    return 0;
  }
  if (scoreCp === null || scoreCp === undefined || !Number.isFinite(scoreCp)) {
    return 0;
  }
  return Math.max(-CLAMP_CP, Math.min(CLAMP_CP, scoreCp));
}

function cpToWinPct(clampedCp) {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clampedCp)) - 1);
}

function evalToWinPct(scoreCp, scoreMate, perspective = 'white') {
  const clamped = evalToClampedCp(scoreCp, scoreMate);
  const signed = perspective === 'white' ? clamped : -clamped;
  return cpToWinPct(signed);
}

function getNodeBudget(baseNodes, prevCp) {
  if (prevCp !== null && Math.abs(prevCp) > DECIDED_CP_THRESHOLD) {
    return Math.max(1000, Math.floor(baseNodes / 5));
  }
  return baseNodes;
}

function normalizeFenKey(fen) {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

function createUciEngine(cmd, args = [], hashMb = 16) {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  let lineListeners = [];

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      for (const fn of [...lineListeners]) {
        fn(trimmed);
      }
    }
  });

  function send(line) {
    child.stdin.write(`${line}\n`);
  }

  function waitFor(predicate, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        lineListeners = lineListeners.filter((f) => f !== onLine);
        reject(new Error('UCI engine timeout'));
      }, timeoutMs);
      const onLine = (line) => {
        if (predicate(line)) {
          clearTimeout(timer);
          lineListeners = lineListeners.filter((f) => f !== onLine);
          resolve(line);
        }
      };
      lineListeners.push(onLine);
    });
  }

  async function init() {
    send('uci');
    await waitFor((l) => l === 'uciok', 15_000);
    send(`setoption name Hash value ${hashMb}`);
    send('isready');
    await waitFor((l) => l === 'readyok', 15_000);
  }

  async function evaluate(fen, nodes, multiPv = 1) {
    const turn = fen.split(' ')[1] === 'b' ? 'b' : 'w';
    const sign = turn === 'b' ? -1 : 1;
    send(`setoption name MultiPV value ${multiPv}`);
    send('isready');
    await waitFor((l) => l === 'readyok', 10_000);

    const pvMap = new Map();
    const onInfo = (line) => {
      if (!line.startsWith('info ') || !line.includes(' pv ')) return;
      if (line.includes(' upperbound ') || line.includes(' lowerbound ')) return;
      const mpvMatch = /\bmultipv (\d+)/.exec(line);
      const cpMatch = /\bscore cp (-?\d+)/.exec(line);
      const mateMatch = /\bscore mate (-?\d+)/.exec(line);
      const pvMatch = /\bpv (.+)$/.exec(line);
      if (!pvMatch) return;
      const mpv = mpvMatch ? Number(mpvMatch[1]) : 1;
      const pvUci = pvMatch[1].trim().split(/\s+/);
      pvMap.set(mpv, {
        multipv: mpv,
        scoreCp: cpMatch ? Number(cpMatch[1]) * sign : null,
        scoreMate: mateMatch ? Number(mateMatch[1]) * sign : null,
        pvUci,
      });
    };

    lineListeners.push(onInfo);
    send(`position fen ${fen}`);
    send(`go nodes ${nodes}`);
    await waitFor((l) => l.startsWith('bestmove'), 30_000);
    lineListeners = lineListeners.filter((f) => f !== onInfo);

    const lines = Array.from(pvMap.values()).sort((a, b) => a.multipv - b.multipv);
    return lines;
  }

  function close() {
    try {
      send('quit');
    } catch {
      // ignore
    }
    child.kill();
  }

  return { init, evaluate, close };
}

async function createBestEngine(preferredBin, fallbackJsPath, hashMb = 16) {
  if (preferredBin && preferredBin !== 'stockfish') {
    const eng = createUciEngine(preferredBin, [], hashMb);
    await eng.init();
    return { engine: eng, label: preferredBin };
  }
  const absFallback = path.resolve(fallbackJsPath);
  const eng = createUciEngine(process.execPath, [absFallback], hashMb);
  await eng.init();
  return { engine: eng, label: path.basename(fallbackJsPath) };
}

function loadGames(gamesPath, maxGames, maxGamePlies) {
  const raw = fs.readFileSync(gamesPath, 'utf8');
  const parsed = parsePgn(raw);
  const games = [];

  for (let i = 0; i < parsed.length && games.length < maxGames; i++) {
    const g = parsed[i];
    const setupRes = startingPosition(g.headers);
    if (setupRes.isErr) continue;
    const pos = setupRes.value;
    const plies = [];
    let node = g.moves;
    let ply = 0;
    while (node.children.length > 0 && ply < maxGamePlies) {
      const child = node.children[0];
      const fenBefore = makeFen(pos.toSetup());
      const moverColor = pos.turn === 'white' ? 'white' : 'black';
      const move = parseSan(pos, child.data.san);
      if (!move) break;
      const uci = makeUci(move);
      pos.play(move);
      const fenAfter = makeFen(pos.toSetup());
      ply += 1;
      plies.push({
        ply,
        moverColor,
        fenBefore,
        fenKeyBefore: normalizeFenKey(fenBefore),
        fenAfter,
        playedUci: uci,
        playedSan: child.data.san,
      });
      node = child;
    }
    if (plies.length >= 10) {
      games.push({
        id: g.headers.get('Site')?.split('/').pop() || `game-${i + 1}`,
        userColor: i % 2 === 0 ? 'white' : 'black',
        plies,
      });
    }
  }
  return games;
}

async function main() {
  const { values } = parseArgs({
    options: {
      games: { type: 'string', default: 'data/bench-50-games.pgn' },
      'max-games': { type: 'string', default: '50' },
      stockfish: { type: 'string', default: 'stockfish' },
      nodes: { type: 'string', default: '25000,50000,80000,120000' },
      thresholds: { type: 'string', default: '4,5,6,7,8' },
      'max-plies': { type: 'string', default: '5' },
      'ref-nodes': { type: 'string', default: '250000' },
      'max-game-plies': { type: 'string', default: '80' },
      out: { type: 'string', default: 'docs/benchmarks/phase-0.5a-raw.json' },
      'update-md': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const gamesPath = path.resolve(values.games);
  if (!fs.existsSync(gamesPath)) {
    console.error(`[benchmark-phase-0.5a] Games file not found: ${gamesPath}`);
    process.exit(1);
  }

  const maxGames = Number(values['max-games']);
  const maxGamePlies = Number(values['max-game-plies']);
  const nodeBudgets = values.nodes.split(',').map((n) => Number(n.trim())).filter(Number.isFinite);
  const thresholds = values.thresholds.split(',').map((t) => Number(t.trim())).filter(Number.isFinite);
  const maxPliesCap = Number(values['max-plies']);
  const refNodes = Number(values['ref-nodes']);

  const games = loadGames(gamesPath, maxGames, maxGamePlies);
  console.log(`[benchmark-phase-0.5a] Loaded ${games.length} games from ${gamesPath}`);

  const refWrap = await createBestEngine(values.stockfish, DEFAULT_REF_JS, 16);
  const targetWrap = await createBestEngine(values.stockfish, DEFAULT_TARGET_JS, 16);
  console.log(`[benchmark-phase-0.5a] Reference=${refWrap.label} (${refNodes} nodes), Target=${targetWrap.label}`);

  // 1. Evaluate reference ground truth on all user plies
  const refTruth = new Map(); // `${gameId}:${ply}` -> { winPctDrop, isTrueMistake, bestUci, pvGapWinPct, pvUci, alternativeUcis, winPctBefore, winPctAfter }
  let totalUserPlies = 0;
  let totalTrueMistakes = 0;
  const trueMistakeSamples = [];

  const tRefStart = Date.now();
  for (const game of games) {
    for (const p of game.plies) {
      if (p.moverColor !== game.userColor) continue;
      totalUserPlies += 1;
      const beforeLines = await refWrap.engine.evaluate(p.fenBefore, refNodes, 3);
      const top1 = beforeLines[0];
      if (!top1) continue;
      const winPctBefore = evalToWinPct(top1.scoreCp, top1.scoreMate, p.moverColor);

      const matched = beforeLines.find((l) => l.pvUci[0] === p.playedUci);
      let winPctAfter;
      if (matched) {
        winPctAfter = evalToWinPct(matched.scoreCp, matched.scoreMate, p.moverColor);
      } else {
        const afterLines = await refWrap.engine.evaluate(p.fenAfter, refNodes, 1);
        const afterTop = afterLines[0];
        winPctAfter = afterTop
          ? evalToWinPct(afterTop.scoreCp, afterTop.scoreMate, p.moverColor)
          : winPctBefore;
      }

      const winPctDrop = Math.max(0, winPctBefore - winPctAfter);
      const second = beforeLines[1];
      const pvGapWinPct = second
        ? Math.max(0, winPctBefore - evalToWinPct(second.scoreCp, second.scoreMate, p.moverColor))
        : null;
      const alternativeUcis = beforeLines
        .slice(1)
        .filter((l) => {
          const w = evalToWinPct(l.scoreCp, l.scoreMate, p.moverColor);
          return winPctBefore - w <= 3;
        })
        .map((l) => l.pvUci[0])
        .filter(Boolean);

      const isTrueMistake = winPctDrop >= 10;
      if (isTrueMistake) {
        totalTrueMistakes += 1;
        trueMistakeSamples.push({
          id: `${game.id}:p${p.ply}`,
          gameId: game.id,
          ply: p.ply,
          fen: p.fenBefore,
          fenKey: p.fenKeyBefore,
          playedUci: p.playedUci,
          bestUci: top1.pvUci[0] ?? p.playedUci,
          winPctBefore: Number(winPctBefore.toFixed(2)),
          winPctAfter: Number(winPctAfter.toFixed(2)),
          winPctDrop: Number(winPctDrop.toFixed(2)),
          pvGapWinPct: pvGapWinPct !== null ? Number(pvGapWinPct.toFixed(2)) : null,
          pvUci: top1.pvUci.slice(0, 6),
          alternativeUcis,
          moverColor: p.moverColor,
        });
      }

      refTruth.set(`${game.id}:${p.ply}`, {
        winPctDrop,
        isTrueMistake,
      });
    }
  }
  const refElapsedSec = (Date.now() - tRefStart) / 1000;
  console.log(
    `[benchmark-phase-0.5a] Reference pass complete in ${refElapsedSec.toFixed(1)}s: ${totalUserPlies} user plies, ${totalTrueMistakes} true >=10% mistakes`,
  );

  // 2. Sweep Tier 1 node budgets
  const matrix = [];
  for (const budget of nodeBudgets) {
    const tStart = Date.now();
    let decidedPositions = 0;
    let skippedAfterEval = 0;
    const perGameDrops = new Map(); // gameId -> Array<{ ply, winPctDrop, isTrueMistake }>

    for (const game of games) {
      const gameCandidates = [];
      let prevCp = 0;

      for (const p of game.plies) {
        if (p.moverColor !== game.userColor) continue;
        const effectiveNodes = getNodeBudget(budget, prevCp);
        if (effectiveNodes < budget) decidedPositions += 1;

        const beforeLines = await targetWrap.engine.evaluate(p.fenBefore, effectiveNodes, 3);
        const top1 = beforeLines[0];
        if (!top1) continue;
        prevCp = evalToClampedCp(top1.scoreCp, top1.scoreMate);

        const winPctBefore = evalToWinPct(top1.scoreCp, top1.scoreMate, p.moverColor);
        const matched = beforeLines.find((l) => l.pvUci[0] === p.playedUci);
        let winPctAfter;
        if (matched) {
          skippedAfterEval += 1;
          winPctAfter = evalToWinPct(matched.scoreCp, matched.scoreMate, p.moverColor);
        } else {
          const afterLines = await targetWrap.engine.evaluate(p.fenAfter, effectiveNodes, 1);
          const afterTop = afterLines[0];
          winPctAfter = afterTop
            ? evalToWinPct(afterTop.scoreCp, afterTop.scoreMate, p.moverColor)
            : winPctBefore;
        }

        const winPctDrop = Math.max(0, winPctBefore - winPctAfter);
        const truth = refTruth.get(`${game.id}:${p.ply}`);
        gameCandidates.push({
          ply: p.ply,
          winPctDrop,
          isTrueMistake: truth?.isTrueMistake ?? false,
        });
      }
      perGameDrops.set(game.id, gameCandidates);
    }

    const elapsedSec = (Date.now() - tStart) / 1000;
    const secPerGame = games.length > 0 ? elapsedSec / games.length : 0;

    for (const thresh of thresholds) {
      let uncappedFound = 0;
      let uncappedTriggered = 0;
      let cappedFound = 0;
      let cappedTriggered = 0;

      for (const candidates of perGameDrops.values()) {
        const triggered = candidates
          .filter((c) => c.winPctDrop >= thresh)
          .sort((a, b) => b.winPctDrop - a.winPctDrop);
        uncappedTriggered += triggered.length;
        uncappedFound += triggered.filter((c) => c.isTrueMistake).length;

        const capped = triggered.slice(0, maxPliesCap);
        cappedTriggered += capped.length;
        cappedFound += capped.filter((c) => c.isTrueMistake).length;
      }

      const uncappedRecall = totalTrueMistakes > 0 ? uncappedFound / totalTrueMistakes : 1;
      const cappedRecall = totalTrueMistakes > 0 ? cappedFound / totalTrueMistakes : 1;

      matrix.push({
        tier1Nodes: budget,
        thresholdWinPct: thresh,
        uncappedRecall: Number(uncappedRecall.toFixed(4)),
        cappedRecall: Number(cappedRecall.toFixed(4)),
        avgTier2PliesPerGame: Number((cappedTriggered / Math.max(1, games.length)).toFixed(2)),
        uncappedAvgPliesPerGame: Number((uncappedTriggered / Math.max(1, games.length)).toFixed(2)),
        secPerGame: Number(secPerGame.toFixed(2)),
        skippedAfterEvalPct: Number(((skippedAfterEval / Math.max(1, totalUserPlies)) * 100).toFixed(1)),
        decidedPositionPct: Number(((decidedPositions / Math.max(1, totalUserPlies)) * 100).toFixed(1)),
      });
    }
  }

  refWrap.engine.close();
  targetWrap.engine.close();

  const summary = {
    generatedAt: new Date().toISOString(),
    gamesPath,
    gamesEvaluated: games.length,
    totalUserPlies,
    totalTrueMistakes,
    refEngine: refWrap.label,
    targetEngine: targetWrap.label,
    refNodes,
    maxPliesPerGame: maxPliesCap,
    matrix,
    mistakes: trueMistakeSamples,
  };

  fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  fs.writeFileSync(path.resolve(values.out), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`[benchmark-phase-0.5a] Wrote benchmark results to ${values.out}`);

  if (values['update-md']) {
    const rows = matrix
      .map(
        (m) =>
          `| \`${m.tier1Nodes.toLocaleString()}\` | \`${m.thresholdWinPct}\` | ${(m.uncappedRecall * 100).toFixed(1)}% | ${(m.cappedRecall * 100).toFixed(1)}% | ${m.avgTier2PliesPerGame} | ${m.skippedAfterEvalPct}% | ${m.secPerGame}s |`,
      )
      .join('\n');

    const mdPath = path.resolve('docs/benchmarks/phase-0.5a-results.md');
    const existing = fs.readFileSync(mdPath, 'utf8');
    const sectionHeader = '### 3.1 Recall / Volume Curve (`>= 10`-point True Mistakes)';
    const idx = existing.indexOf(sectionHeader);
    if (idx !== -1) {
      const nextSectionIdx = existing.indexOf('## 4. Exit Gate 0.5a', idx);
      const replacement = `${sectionHeader}

Measured on **${games.length} real Lichess club games** (${totalUserPlies} user plies, ${totalTrueMistakes} true \`>= 10\`-point mistakes; reference: \`${refWrap.label}\` at \`${refNodes.toLocaleString()}\` nodes; target: \`${targetWrap.label}\`, \`Hash=16\`, 1 worker):

| Tier 1 Nodes | Trigger (\`Win% Drop\`) | Uncapped Recall | Capped Recall (\`<=${maxPliesCap}/game\`) | Avg Tier 2 Plies / Game | Skipped After-Eval (\`top-3 PV\`) | Sec / Game (1 Worker) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
${rows}

`;
      const updated = existing.slice(0, idx) + replacement + existing.slice(nextSectionIdx);
      fs.writeFileSync(mdPath, updated.replace('`pending full hardware sweep`', '`measured on local WASM corpus`'), 'utf8');
      console.log(`[benchmark-phase-0.5a] Updated ${mdPath}`);
    }
  }
}

main().catch((err) => {
  console.error('[benchmark-phase-0.5a] Fatal error:', err);
  process.exit(1);
});
