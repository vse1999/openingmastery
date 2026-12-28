import { describe, it, expect } from 'vitest';
import { buildMergedCourseTree } from '../src/shared/mergedTree';
import { parsePgnCourse } from '../src/shared/pgn';
import {
  applyPendingRewind,
  canSkipTreePracticeBranch,
  createTreePracticeState,
  estimateRemainingCoverageBranches,
  replayCompletedBranch,
  requestTreePracticeHint,
  skipToNextTreePracticeBranch,
  stepOpponentOrComplete,
  submitTreePracticeMove,
} from '../src/shared/treePractice';

describe('treePractice branching state machine', () => {
  it('covers all opponent forks via rewind-to-fork for a White course', () => {
    const pgn = `
[Event "Branch A"]
1. e4 e5 2. Nf3 Nc6 *

[Event "Branch B"]
1. e4 e5 2. Nf3 d6 3. d4 *

[Event "Branch C"]
1. e4 c5 2. c3 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'w1' });
    const tree = buildMergedCourseTree('w1', parsed.chapters);

    let state = createTreePracticeState(tree, tree.root.id, 'white', 'coverage');
    expect(estimateRemainingCoverageBranches(tree, state)).toBe(3);

    // 1. e4 (White)
    let res = submitTreePracticeMove(tree, state, 'e2e4');
    expect(res.outcome).toBe('correct');
    state = res.state;

    // Opponent plays 1... e5 (fork with 1... c5)
    let opp = stepOpponentOrComplete(tree, state);
    expect(opp.playedNode?.san).toBe('e5');
    state = opp.state;
    expect(state.forkStack.length).toBe(1);

    // 2. Nf3 (White)
    res = submitTreePracticeMove(tree, state, 'g1f3');
    expect(res.outcome).toBe('correct');
    state = res.state;

    // Opponent plays 2... Nc6 (leaf of Branch A; fork with 2... d6)
    opp = stepOpponentOrComplete(tree, state);
    expect(opp.playedNode?.san).toBe('Nc6');
    expect(opp.reachedLeaf).toBe(true);
    state = opp.state;
    expect(state.branchesCompleted).toBe(1);
    expect(state.phase).toBe('rewinding');

    // Rewind jumps back to 2. Nf3 and opponent plays 2... d6
    const rew1 = applyPendingRewind(tree, state);
    expect(rew1.playedNode?.san).toBe('d6');
    state = rew1.state;
    expect(state.phase).toBe('playing');

    // 3. d4 (White) -> leaf of Branch B -> rewind back to 1. e4 for 1... c5
    res = submitTreePracticeMove(tree, state, 'd2d4');
    expect(res.outcome).toBe('correct');
    state = res.state;
    expect(state.branchesCompleted).toBe(2);
    expect(state.phase).toBe('rewinding');

    const rew2 = applyPendingRewind(tree, state);
    expect(rew2.playedNode?.san).toBe('c5');
    state = rew2.state;
    expect(state.phase).toBe('playing');

    // 2. c3 (White) -> leaf of Branch C -> done!
    res = submitTreePracticeMove(tree, state, 'c2c3');
    expect(res.outcome).toBe('correct');
    state = res.state;
    expect(state.branchesCompleted).toBe(3);
    expect(state.phase).toBe('done');
    expect(estimateRemainingCoverageBranches(tree, state)).toBe(0);
  });

  it('plays only Black moves when practicing a Black course', () => {
    const pgn = `
[Event "Black Line 1"]
1. e4 c5 2. Nf3 d6 *

[Event "Black Line 2"]
1. e4 c5 2. c3 d5 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'b1' });
    const tree = buildMergedCourseTree('b1', parsed.chapters);

    let state = createTreePracticeState(tree, tree.root.id, 'black', 'coverage');
    // Opponent plays 1. e4
    const opp1 = stepOpponentOrComplete(tree, state);
    expect(opp1.playedNode?.san).toBe('e4');
    state = opp1.state;

    // User plays 1... c5
    const u1 = submitTreePracticeMove(tree, state, 'c7c5');
    expect(u1.outcome).toBe('correct');
    state = u1.state;

    // Opponent plays 2. Nf3 (fork with 2. c3)
    const opp2 = stepOpponentOrComplete(tree, state);
    expect(opp2.playedNode?.san).toBe('Nf3');
    state = opp2.state;

    // User plays 2... d6 -> leaf -> rewinds to 2. c3
    const u2 = submitTreePracticeMove(tree, state, 'd7d6');
    expect(u2.state.phase).toBe('rewinding');
    const rew = applyPendingRewind(tree, u2.state);
    expect(rew.playedNode?.san).toBe('c3');

    // User plays 2... d5 -> done
    const u3 = submitTreePracticeMove(tree, rew.state, 'd7d5');
    expect(u3.state.phase).toBe('done');
    expect(u3.state.branchesCompleted).toBe(2);
  });

  it('accepts any valid user choice and records skipped alternatives without forcing rewind', () => {
    const pgn = `
[Event "Choice 1"]
1. e4 e5 2. Nf3 Nc6 *

[Event "Choice 2"]
1. e4 e5 2. Nc3 Nf6 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'choice1' });
    const tree = buildMergedCourseTree('choice1', parsed.chapters);

    let state = createTreePracticeState(tree, tree.root.id, 'white', 'coverage');
    state = submitTreePracticeMove(tree, state, 'e2e4').state;
    state = stepOpponentOrComplete(tree, state).state; // 1... e5

    // User chooses 2. Nc3 instead of 2. Nf3
    const res = submitTreePracticeMove(tree, state, 'b1c3');
    expect(res.outcome).toBe('correct');
    expect(res.matchedNode?.san).toBe('Nc3');
    expect(res.state.lastFeedback?.text).toContain('Also in course: 2. Nf3');
    expect(res.state.skippedUserChoices.length).toBe(1);
    expect(res.state.skippedUserChoices[0]!.unplayedMoves[0]!.san).toBe('Nf3');

    // Opponent replies 2... Nf6 -> done (does not force user to replay 2. Nf3)
    const oppEnd = stepOpponentOrComplete(tree, res.state);
    expect(oppEnd.state.phase).toBe('done');
  });

  it('prompts retry on 1st mistake and reveals green arrow(s) on 2nd mistake', () => {
    const pgn = `
[Event "Line"]
1. e4 e5 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'err1' });
    const tree = buildMergedCourseTree('err1', parsed.chapters);

    const state0 = createTreePracticeState(tree, tree.root.id, 'white', 'coverage');
    const wrong1 = submitTreePracticeMove(tree, state0, 'a2a3');
    expect(wrong1.outcome).toBe('wrong');
    expect(wrong1.state.revealArrows).toEqual([]);
    expect(wrong1.state.missedMoves.length).toBe(1);

    const wrong2 = submitTreePracticeMove(tree, wrong1.state, 'h2h3');
    expect(wrong2.outcome).toBe('wrong');
    expect(wrong2.state.revealArrows).toEqual([{ orig: 'e2', dest: 'e4', brush: 'green' }]);

    const hinted = requestTreePracticeHint(tree, state0);
    expect(hinted.hintSquare).toBe('e2');
  });

  it('follows transposition continuations at leaves without infinite loops and supports sparring', () => {
    const pgn = `
[Event "Order A"]
1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 *

[Event "Order B"]
1. c4 e6 2. d4 Nf6 3. g3 d5 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'tr1' });
    const tree = buildMergedCourseTree('tr1', parsed.chapters);

    // Sparring mode picks opponent moves and reaches branch_complete
    let state = createTreePracticeState(tree, tree.root.id, 'white', 'sparring');
    state = submitTreePracticeMove(tree, state, 'd2d4').state;
    state = stepOpponentOrComplete(tree, state, () => 0).state; // 1... Nf6
    state = submitTreePracticeMove(tree, state, 'c2c4').state;
    state = stepOpponentOrComplete(tree, state, () => 0).state; // 2... e6
    state = submitTreePracticeMove(tree, state, 'b1c3').state;
    const end = stepOpponentOrComplete(tree, state, () => 0);
    expect(end.playedNode?.san).toBe('Bb4');
    expect(end.state.phase).toBe('branch_complete');
  });

  it('replays a completed coverage branch with exact opponent moves without popping forkStack', () => {
    const pgn = `
[Event "Line 1"]
1. e4 e5 2. Nf3 Nc6 *

[Event "Line 2"]
1. e4 c5 2. c3 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'rep1' });
    const tree = buildMergedCourseTree('rep1', parsed.chapters);

    let state = createTreePracticeState(tree, tree.root.id, 'white', 'coverage');
    state = submitTreePracticeMove(tree, state, 'e2e4').state;
    state = stepOpponentOrComplete(tree, state).state; // 1... e5 (forks with 1... c5)
    state = submitTreePracticeMove(tree, state, 'g1f3').state;
    state = stepOpponentOrComplete(tree, state).state; // 2... Nc6 (leaf -> rewinding)

    expect(state.phase).toBe('rewinding');
    expect(state.branchRepCount).toBe(1);
    expect(state.pendingRewindTarget).not.toBeNull();

    // Replay the exact same branch instead of advancing
    state = replayCompletedBranch(tree, state);
    expect(state.phase).toBe('playing');
    expect(state.currentNodeId).toBe(tree.root.id);
    expect(state.pendingRewindTarget).toBeNull();
    expect(state.savedPendingRewind).not.toBeNull();

    state = submitTreePracticeMove(tree, state, 'e2e4').state;
    const oppReplay = stepOpponentOrComplete(tree, state);
    expect(oppReplay.playedNode?.san).toBe('e5');
    state = oppReplay.state;

    state = submitTreePracticeMove(tree, state, 'g1f3').state;
    const oppReplayEnd = stepOpponentOrComplete(tree, state);
    expect(oppReplayEnd.playedNode?.san).toBe('Nc6');
    state = oppReplayEnd.state;

    // Should be back in rewinding with rep count 2 and preserved next variation
    expect(state.phase).toBe('rewinding');
    expect(state.branchRepCount).toBe(2);
    expect(state.branchesCompleted).toBe(1);
    expect(state.pendingRewindTarget).not.toBeNull();

    // Now advance to next variation (1... c5)
    const rew = applyPendingRewind(tree, state);
    expect(rew.playedNode?.san).toBe('c5');
    expect(rew.state.branchRepCount).toBe(0);
    expect(rew.state.phase).toBe('playing');
  });

  it('supports skipping mid-branch in coverage and sparring without incrementing branchesCompleted', () => {
    const pgn = `
[Event "Line 1"]
1. e4 e5 2. Nf3 Nc6 *

[Event "Line 2"]
1. e4 c5 2. c3 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'skip1' });
    const tree = buildMergedCourseTree('skip1', parsed.chapters);

    let state = createTreePracticeState(tree, tree.root.id, 'white', 'coverage');
    expect(canSkipTreePracticeBranch(state)).toBe(false);

    state = submitTreePracticeMove(tree, state, 'e2e4').state;
    state = stepOpponentOrComplete(tree, state).state; // 1... e5 (fork with 1... c5)
    expect(canSkipTreePracticeBranch(state)).toBe(true);

    const skipped = skipToNextTreePracticeBranch(tree, state);
    expect(skipped.playedNode?.san).toBe('c5');
    expect(skipped.state.branchesCompleted).toBe(0);
    expect(skipped.state.phase).toBe('playing');
    expect(canSkipTreePracticeBranch(skipped.state)).toBe(false);

    // No remaining forks -> skip is a no-op
    const noop = skipToNextTreePracticeBranch(tree, skipped.state);
    expect(noop.playedNode).toBeNull();
    expect(noop.state).toBe(skipped.state);

    // Skip during replay with savedPendingRewind
    let replayState = createTreePracticeState(tree, tree.root.id, 'white', 'coverage');
    replayState = submitTreePracticeMove(tree, replayState, 'e2e4').state;
    replayState = stepOpponentOrComplete(tree, replayState).state;
    replayState = submitTreePracticeMove(tree, replayState, 'g1f3').state;
    replayState = stepOpponentOrComplete(tree, replayState).state; // leaf -> rewinding
    expect(canSkipTreePracticeBranch(replayState)).toBe(true);
    replayState = replayCompletedBranch(tree, replayState);
    expect(canSkipTreePracticeBranch(replayState)).toBe(true);
    const skippedFromReplay = skipToNextTreePracticeBranch(tree, replayState);
    expect(skippedFromReplay.playedNode?.san).toBe('c5');
    expect(skippedFromReplay.state.phase).toBe('playing');

    // Sparring mode always allows skipping while not done
    const sparringState = createTreePracticeState(tree, tree.root.id, 'white', 'sparring');
    expect(canSkipTreePracticeBranch(sparringState)).toBe(true);
  });
});
