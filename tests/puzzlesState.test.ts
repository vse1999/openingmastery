import { describe, expect, it } from 'vitest';
import type { FindTheMovePuzzle } from '@shared/puzzles';
import {
  initialPuzzleSessionState,
  puzzleSessionReducer,
  RUSH_DURATION_SECONDS,
} from '../src/client/pages/puzzlesState';

function makePuzzle(id: string): FindTheMovePuzzle {
  return {
    id,
    courseId: 'c1',
    courseName: 'Course',
    chapterIdx: 0,
    chapterTitle: 'Ch 1',
    nodeId: id,
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    expectedUci: 'e2e4',
    expectedSan: 'e4',
    orientation: 'white',
    moveNumber: 1,
    sideToMove: 'w',
    comment: '',
    nags: [],
    prevMoveUci: undefined,
    prevMoveSan: undefined,
    difficulty: 'easy',
    source: 'repertoire',
  } as unknown as FindTheMovePuzzle;
}

describe('puzzleSessionReducer', () => {
  it('transitions solving -> failed -> solved and resets cleanly', () => {
    let state = initialPuzzleSessionState('exercises');
    expect(state).toEqual({ kind: 'solving', failedAttempt: false });

    state = puzzleSessionReducer(state, { type: 'MARK_FAILED' });
    expect(state).toEqual({ kind: 'solving', failedAttempt: true });

    state = puzzleSessionReducer(state, { type: 'MARK_SOLVED' });
    expect(state).toEqual({ kind: 'solved', failedAttempt: true });

    state = puzzleSessionReducer(state, { type: 'RESET_SOLVING' });
    expect(state).toEqual({ kind: 'solving', failedAttempt: false });
  });

  it('handles Rush lifecycle: start, correct, wrong strikes, tick timeout, and tab reset', () => {
    const queue = [makePuzzle('p1'), makePuzzle('p2'), makePuzzle('p3'), makePuzzle('p4')];
    let state = initialPuzzleSessionState('rush');
    expect(state.kind).toBe('rush_idle');

    state = puzzleSessionReducer(state, { type: 'START_RUSH', queue });
    expect(state).toMatchObject({
      kind: 'rush_playing',
      idx: 0,
      score: 0,
      strikes: 0,
      timeLeft: RUSH_DURATION_SECONDS,
    });

    state = puzzleSessionReducer(state, { type: 'RUSH_CORRECT' });
    expect(state).toMatchObject({ kind: 'rush_playing', idx: 1, score: 1, strikes: 0 });

    state = puzzleSessionReducer(state, { type: 'RUSH_WRONG' });
    expect(state).toMatchObject({ kind: 'rush_playing', idx: 2, score: 1, strikes: 1 });

    state = puzzleSessionReducer(state, { type: 'RUSH_TICK' });
    expect(state).toMatchObject({
      kind: 'rush_playing',
      timeLeft: RUSH_DURATION_SECONDS - 1,
    });

    state = puzzleSessionReducer(state, { type: 'END_RUSH' });
    expect(state).toEqual({
      kind: 'rush_over',
      score: 1,
      strikes: 1,
      timeLeft: RUSH_DURATION_SECONDS - 1,
      queueLength: 4,
    });

    // Switching tabs resets cleanly to solving
    state = puzzleSessionReducer(state, { type: 'RESET_SOLVING' });
    expect(state).toEqual({ kind: 'solving', failedAttempt: false });
  });
});
