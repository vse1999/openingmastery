import type { FindTheMovePuzzle } from '@shared/puzzles';

export const RUSH_DURATION_SECONDS = 180;
export const RUSH_MAX_STRIKES = 3;

export type PuzzleSessionState =
  | { kind: 'solving'; failedAttempt: boolean }
  | { kind: 'solved'; failedAttempt: boolean }
  | { kind: 'rush_idle' }
  | {
      kind: 'rush_playing';
      queue: FindTheMovePuzzle[];
      idx: number;
      score: number;
      strikes: number;
      timeLeft: number;
    }
  | {
      kind: 'rush_over';
      score: number;
      strikes: number;
      timeLeft: number;
      queueLength: number;
    };

export type PuzzleSessionAction =
  | { type: 'RESET_SOLVING' }
  | { type: 'MARK_FAILED' }
  | { type: 'MARK_SOLVED' }
  | { type: 'ENTER_RUSH' }
  | { type: 'START_RUSH'; queue: FindTheMovePuzzle[] }
  | { type: 'RUSH_TICK' }
  | { type: 'RUSH_CORRECT' }
  | { type: 'RUSH_WRONG' }
  | { type: 'END_RUSH' };

export function initialPuzzleSessionState(tab: 'exercises' | 'find' | 'rush'): PuzzleSessionState {
  return tab === 'rush' ? { kind: 'rush_idle' } : { kind: 'solving', failedAttempt: false };
}

export function puzzleSessionReducer(
  state: PuzzleSessionState,
  action: PuzzleSessionAction,
): PuzzleSessionState {
  switch (action.type) {
    case 'RESET_SOLVING':
      return { kind: 'solving', failedAttempt: false };

    case 'MARK_FAILED':
      if (state.kind === 'solving') return { kind: 'solving', failedAttempt: true };
      if (state.kind === 'solved') return { kind: 'solved', failedAttempt: true };
      return state;

    case 'MARK_SOLVED':
      if (state.kind === 'solving') return { kind: 'solved', failedAttempt: state.failedAttempt };
      return state;

    case 'ENTER_RUSH':
      return { kind: 'rush_idle' };

    case 'START_RUSH':
      return {
        kind: 'rush_playing',
        queue: action.queue,
        idx: 0,
        score: 0,
        strikes: 0,
        timeLeft: RUSH_DURATION_SECONDS,
      };

    case 'RUSH_TICK': {
      if (state.kind !== 'rush_playing') return state;
      if (state.timeLeft <= 1) {
        return {
          kind: 'rush_over',
          score: state.score,
          strikes: state.strikes,
          timeLeft: 0,
          queueLength: state.queue.length,
        };
      }
      return { ...state, timeLeft: state.timeLeft - 1 };
    }

    case 'RUSH_CORRECT': {
      if (state.kind !== 'rush_playing') return state;
      const nextScore = state.score + 1;
      const nextIdx = state.idx + 1;
      if (nextIdx >= state.queue.length) {
        return {
          kind: 'rush_over',
          score: nextScore,
          strikes: state.strikes,
          timeLeft: state.timeLeft,
          queueLength: state.queue.length,
        };
      }
      return { ...state, score: nextScore, idx: nextIdx };
    }

    case 'RUSH_WRONG': {
      if (state.kind !== 'rush_playing') return state;
      const nextStrikes = state.strikes + 1;
      const nextIdx = state.idx + 1;
      if (nextStrikes >= RUSH_MAX_STRIKES || nextIdx >= state.queue.length) {
        return {
          kind: 'rush_over',
          score: state.score,
          strikes: nextStrikes,
          timeLeft: state.timeLeft,
          queueLength: state.queue.length,
        };
      }
      return { ...state, strikes: nextStrikes, idx: nextIdx };
    }

    case 'END_RUSH': {
      if (state.kind !== 'rush_playing') return state;
      return {
        kind: 'rush_over',
        score: state.score,
        strikes: state.strikes,
        timeLeft: state.timeLeft,
        queueLength: state.queue.length,
      };
    }
  }
}
