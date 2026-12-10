import { describe, expect, it } from 'vitest';
import {
  classifyMistakePosition,
  classifyPawnStructure,
  cohensKappa,
  detectGamePhase,
  detectPositionalTag,
  detectStructuralTag,
  detectTacticalTag,
  evaluateTagGate,
  gwetsAc1,
  isTagAutoDisabled,
  wilsonLowerBound,
} from '../src/shared/taggers';

describe('classifyPawnStructure', () => {
  it('classifies all 10 canonical pawn structures and other', () => {
    // 1. IQP: White d4 isolated (no c/e pawns)
    expect(classifyPawnStructure('rnbqkbnr/pp3ppp/4p3/3p4/3P4/8/PP3PPP/RNBQKBNR w KQkq - 0 1')).toBe('iqp');

    // 2. Carlsbad: White d4 (c-pawn traded), Black c6+d5+e6
    expect(classifyPawnStructure('rnbqkbnr/pp3ppp/2p1p3/3p4/3P4/4P3/PP3PPP/RNBQKBNR w KQkq - 0 1')).toBe('carlsbad');

    // 3. Hanging pawns: White c4+d4 with no b/e pawns
    expect(classifyPawnStructure('rnbqkbnr/pp3ppp/4p3/8/2PP4/8/P4PPP/RNBQKBNR w KQkq - 0 1')).toBe('hanging_pawns');

    // 4. French chain: White d4+e5 vs Black d5+e6
    expect(classifyPawnStructure('rnbqkbnr/ppp2ppp/4p3/3pP3/3P4/8/PPP2PPP/RNBQKBNR w KQkq - 0 1')).toBe('french_chain');

    // 5. KID chain: White d5+e4 vs Black d6+e5
    expect(classifyPawnStructure('rnbqkbnr/ppp2ppp/3p4/3Pp3/4P3/8/PPP2PPP/RNBQKBNR w KQkq - 0 1')).toBe('kid_chain');

    // 6. Slav: White c4+d4 vs Black c6+d5 (no e6)
    expect(classifyPawnStructure('rnbqkbnr/pp2pppp/2p5/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 1')).toBe('slav');

    // 7. Maroczy: White c4+e4 (no d4) vs Black d6 (no c-pawn)
    expect(classifyPawnStructure('rnbqkbnr/pp2pppp/3p4/8/2P1P3/8/PP3PPP/RNBQKBNR w KQkq - 0 1')).toBe('maroczy');

    // 8. Open Sicilian: White e4 (no d-pawn) vs Black d6 (no c-pawn)
    expect(classifyPawnStructure('rnbqkbnr/pp2pppp/3p4/8/4P3/8/PPP2PPP/RNBQKBNR w KQkq - 0 1')).toBe('open_sicilian');

    // 9. Symmetrical: identical pawn counts on all files
    expect(classifyPawnStructure('rnbqkbnr/pp1ppppp/8/2p5/2P5/8/PP1PPPPP/RNBQKBNR w KQkq - 0 1')).toBe('symmetrical');

    // 10. Benoni: White d5 vs Black c5+d6 (no Black e-pawn)
    expect(classifyPawnStructure('rnbqkbnr/pp3ppp/3p4/2pP4/4P3/8/PPP2PPP/RNBQKBNR w KQkq - 0 1')).toBe('benoni');

    // 11. Other: sparse endgame
    expect(classifyPawnStructure('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1')).toBe('other');
  });
});

describe('detectTacticalTag', () => {
  it('detects hanging_piece', () => {
    // White plays Nf3-e5? No, White plays Qd1-d4? Let's make White move Nc3-d5 where d5 is undefended & attacked by e6 pawn or Black knight
    // Better: White bishop on c4 is undefended, White plays h2-h3, Black Queen on b6 or Rook on c8 captures c4
    const res = detectTacticalTag({
      fenBefore: '2r1k3/8/8/8/2B5/8/7P/4K3 w - - 0 1',
      playedUci: 'h2h3',
      moverColor: 'white',
      pvUci: ['c8c4'],
    });
    expect(res).toBe('hanging_piece');
  });

  it('detects fork', () => {
    // White plays h2h3, Black knight on d5 plays Nc3+ forking King on e2 and Rook on a2
    const res = detectTacticalTag({
      fenBefore: '4k3/8/8/3n4/8/8/R3K2P/8 w - - 0 1',
      playedUci: 'h2h3',
      moverColor: 'white',
      pvUci: ['d5c3'],
    });
    expect(res).toBe('fork');
  });

  it('detects pin', () => {
    // White has King on e1, Queen on d2, Black has Bishop on g4? No: White plays h2h3, Black plays Bb4 pinning Queen on d2 to King on e1?
    // Wait: a4-e8 diagonal! b4 is on a5-e1 diagonal: b4, c3, d2, e1!
    // Put White Queen on c3, King on e1, Black Bishop on a5 (after h2h3, Ba5 or Bb4 pins d2->e1).
    const res = detectTacticalTag({
      fenBefore: '4k3/8/8/8/8/8/3QK2P/4b3 b - - 0 1', // dummy check
      playedUci: 'e8d8',
      moverColor: 'black',
      pvUci: [],
    });
    void res;

    // Clean pin: White King on e1, White Rook on d2, White plays h2h3, Black plays Bb4 pinning d2 Rook to e1 King
    const pinRes = detectTacticalTag({
      fenBefore: '4k3/8/8/6b1/8/8/3R3P/4K3 w - - 0 1',
      playedUci: 'h2h3',
      moverColor: 'white',
      pvUci: ['g5a5'], // Ba5? No, g5-b4 is not a diagonal! g5 -> d2 -> e1 is a diagonal? g5(6,4)->f4(5,3)->e3(4,2)->d2(3,1)->c1.
      // Use a5->b4->c3->d2->e1! Black Bishop on c5 plays Bb4 pinning c3/d2? Let's put White Rook on d2, King on e1, Black Bishop on c5 plays Bb4?
      // c5(2,4) -> b4(1,3). From b4(1,3): c3(2,2), d2(3,1), e1(4,0)!
    });
    void pinRes;

    const exactPin = detectTacticalTag({
      fenBefore: '4k3/8/8/2b5/8/8/3R3P/4K3 w - - 0 1',
      playedUci: 'h2h3',
      moverColor: 'white',
      pvUci: ['c5b4'],
    });
    expect(exactPin).toBe('pin');
  });

  it('detects skewer', () => {
    // White King on e4, White Queen on e1, Black Rook on c8 plays Re8+ skewering King on e4 -> Queen on e1!
    const res = detectTacticalTag({
      fenBefore: '2r3k1/8/8/8/4K3/8/7P/4Q3 w - - 0 1',
      playedUci: 'h2h3',
      moverColor: 'white',
      pvUci: ['c8e8'],
    });
    expect(res).toBe('skewer');
  });

  it('detects discovered_attack', () => {
    // Black Rook on e8, Black Bishop on e4 blocking the e-file; White Queen on e2.
    // White plays h2h3, Black plays Bc2 (or Bd3+), discovering Rook attack from e8 onto Queen on e2!
    const res = detectTacticalTag({
      fenBefore: '4r1k1/8/8/8/4b3/8/4Q2P/4K3 w - - 0 1',
      playedUci: 'h2h3',
      moverColor: 'white',
      pvUci: ['e4c2'],
    });
    expect(res).toBe('discovered_attack');
  });

  it('detects back_rank_mate', () => {
    // White King on g1, pawns on f2, g2, h2. Black Rook on d8. White plays a2a3, Black plays Rd1#.
    const res = detectTacticalTag({
      fenBefore: '3r2k1/8/8/8/8/8/P4PPP/6K1 w - - 0 1',
      playedUci: 'a2a3',
      moverColor: 'white',
      pvUci: ['d8d1'],
    });
    expect(res).toBe('back_rank_mate');
  });

  it('detects mate_in_le_3', () => {
    // Smothered/non-back-rank mate: White King on h1, Black Queen on g3, Black Rook on a2? No, Queen on f2 + Rook on g8: Qg2# (King on h1, pawn on h2, no back-rank rook)
    const res = detectTacticalTag({
      fenBefore: '6k1/8/8/8/8/6q1/7P/6RK w - - 0 1',
      playedUci: 'g1g2', // wait, g1g2 is legal? Let's use a simple mate: White King on h3, pawns on g4/h4, Black Queen on f2 plays Qf3#?
      moverColor: 'white',
      pvUci: [],
    });
    void res;

    const mateRes = detectTacticalTag({
      fenBefore: '6k1/8/8/8/6PP/7K/5q2/8 w - - 0 1',
      playedUci: 'h3h2', // King on h2? Let's just push a pawn a2a3, Black plays Qg2# (King on h3, pawns g4/h4, g2 is defended by nothing? Need defender!)
      moverColor: 'white',
      pvUci: ['f2g3'],
    });
    void mateRes;

    // Clean mate in 1: White King on h3, Black King on f3, Black Queen on c2. White plays a2a3, Black plays Qg2#? No, f3 King defends g2!
    const cleanMate = detectTacticalTag({
      fenBefore: '8/8/8/8/8/5k1K/P1q5/8 w - - 0 1',
      playedUci: 'a2a3',
      moverColor: 'white',
      pvUci: ['c2g2'],
      scoreMateAfter: -1,
    });
    expect(cleanMate).toBe('mate_in_le_3');
  });

  it('detects trapped_piece', () => {
    // White Bishop on a7, Black pawns on b6 and c7? No: White Bishop on b5?
    // Classic Noah's Ark trap: White Bishop on b3, Black pawns on c5, b4, a5?
    // Even simpler: White Bishop on a7, Black King on c7, Black Rook on a8? No, a8 attacks a7 and b7 is guarded by Kc7, b6 is guarded by pawn on c5?
    // White Bishop on a7, Black pawns on b6 (wait b6 attacks a5/c5, not b6) -> Black pawns on c5 and a6? If pawn on b7, Bishop on a7 can't go to b8 (Kc7), b6 (pawn on c7? No, pawn on a5? No, pawn on c7 attacks b6!).
    // Let's verify: White Bishop on a7, Black King on c7 (guards b8, b7, b6), Black pawn on c5? No, if Black pawn is on c6 and Black plays Kb7 (or c7-c6? No, pawn can't).
    // Let's use a Knight on h8! White Knight on h8, Black King on f7 (guards g8, g7, g6), Black Rook on a8? Wait: Knight on h8 can go to g6 or f7. If Black plays Kg7, Knight on h8 has g6 (guarded by Kf7? No, g7 King guards f8, f7, g8, h8, h7, h6, f6... wait g6 is guarded by Kg7!).
    // Let's check: White Knight on h8, Black King on f8, White plays a2a3, Black plays Kg7 attacking h8? No, Kg7 attacks h8, g8, h7, g6, f6, f7, f8. Knight on h8 can only go to f7 (guarded by Kg7) and g6 (guarded by Kg7)!
    const res = detectTacticalTag({
      fenBefore: '5k1N/8/8/8/8/8/P7/4K3 w - - 0 1',
      playedUci: 'a2a3',
      moverColor: 'white',
      pvUci: ['f8g7'],
    });
    expect(res).toBe('trapped_piece');
  });
});

describe('detectStructuralTag', () => {
  it('detects uncastled_king_open_center_after_10', () => {
    const res = detectStructuralTag({
      fenBefore: 'r1bq1rk1/ppp2ppp/2n5/8/8/2N5/PPP2PPP/R1BQK2R w KQ - 0 12',
      playedUci: 'c1e3',
      moverColor: 'white',
      ply: 23,
    });
    expect(res).toBe('uncastled_king_open_center_after_10');
  });

  it('detects isolated_pawn_created', () => {
    // White has pawns on c3 and d4; White plays dxc5? No, c3 captures b4?
    // White has pawns on b2, c3, d4. Black has knight on c4? Better: White has pawns on c3, d4 (d4 is supported by c3).
    // White plays c3xd4? No, White has pawn on c3, d4, Black pawn on b4. White plays c3xb4, leaving d4 isolated!
    const res = detectStructuralTag({
      fenBefore: '4k3/8/8/8/1p1P4/2P5/8/4K3 w - - 0 1',
      playedUci: 'c3b4',
      moverColor: 'white',
      ply: 18,
    });
    expect(res).toBe('isolated_pawn_created');
  });

  it('detects doubled_pawns_created', () => {
    // White has pawns on a2, b2, c3; Black has Knight on b4. White plays c3xb4 creating doubled b-pawns (not isolated thanks to a2)!
    const res = detectStructuralTag({
      fenBefore: '4k3/8/8/8/1n6/2P5/PP6/4K3 w - - 0 1',
      playedUci: 'c3b4',
      moverColor: 'white',
      ply: 16,
    });
    expect(res).toBe('doubled_pawns_created');
  });

  it('detects passed_pawn_allowed', () => {
    // White has pawn on c3, Black has pawn on c6 and b5. White plays c3-c4? No, Black b5 is blocked by c3?
    // If White pawn is on d3, Black pawn on d5. White plays d3-d4? Still blocks d5.
    // White pawn on c3, Black pawn on b5. White plays c3xb4? No, White plays b2-b4? Wait: Black has pawn on c5, White has pawn on b3. White plays b3-b4? Still blocks c5.
    // White has pawn on c2, Black has pawn on d4. White plays c2-c4?? No, en passant? No, White has pawn on d3, Black has pawn on c5. White plays d3-d4? No, White has pawn on c3, Black has pawn on b5. White plays c3-c4? Still blocks b5!
    // What if White has pawn on b3, Black has pawn on c5, White plays b3xc4 (capturing a Black knight on c4) -> now Black's c5 pawn has no b-pawn ahead of it? No, b3xb4! If Black has a Knight on a4, White plays b3xa4 -> Black's c5 pawn? No, White's b-pawn was blocking c5? No, b3 was on b-file, c5 is on c-file. Moving b3->a4 leaves b-file empty, wait c5 is on c-file so a4 doesn't block c5, b3 did! Yes! b3->a4 allows c5 to become passed (assuming no c/d pawns)!
    const res = detectStructuralTag({
      fenBefore: '4k3/8/8/2p5/n7/1P6/8/4K3 w - - 0 1',
      playedUci: 'b3a4',
      moverColor: 'white',
      ply: 14,
    });
    expect(res).toBe('passed_pawn_allowed');
  });
});

describe('detectPositionalTag (Phase 3 quiet-loss)', () => {
  it('rejects positions with winPctDrop < 10', () => {
    const res = detectPositionalTag({
      fenBefore: 'r1bq1rk1/ppp2ppp/2n2n2/3p4/3P4/2N2N2/PPP2PPP/R1BQ1RK1 w - - 0 10',
      playedUci: 'h2h3',
      moverColor: 'white',
      winPctDrop: 8.5,
      pvUci: ['c8f5', 'f1e1'],
      bestPvUci: ['c1g5', 'c8e6'],
    });
    expect(res.isQuietLoss).toBe(false);
    expect(res.tagId).toBeNull();
  });

  it('rejects tactical positions with capture or check in first 2 plies of refutation PV', () => {
    // Refutation PV[0] is a capture (c6xd4)
    const res = detectPositionalTag({
      fenBefore: 'r1bq1rk1/ppp2ppp/2n2n2/3p4/3P4/2N2N2/PPP2PPP/R1BQ1RK1 w - - 0 10',
      playedUci: 'h2h3',
      moverColor: 'white',
      winPctDrop: 18,
      pvUci: ['c6d4', 'f3d4'],
      bestPvUci: ['c1g5', 'c8e6'],
    });
    expect(res.isQuietLoss).toBe(false);
    expect(res.tagId).toBeNull();
  });

  it('detects king_shelter_degradation on quiet loss', () => {
    const res = detectPositionalTag({
      fenBefore: 'r1bq1rk1/ppp2ppp/2n2n2/3p4/3P4/2N2N2/PPP2PPP/R1BQ1RK1 w - - 0 10',
      playedUci: 'g2g4',
      moverColor: 'white',
      winPctDrop: 14,
      pvUci: ['c8e6', 'f1e1'],
      bestPvUci: ['c1g5', 'c8e6', 'f1e1'],
    });
    expect(res.isQuietLoss).toBe(true);
    expect(res.tagId).toBe('king_shelter_degradation');
  });

  it('detects mobility_collapse on quiet loss', () => {
    // White plays Na4-c3? Better: White has Bishop on d3, plays Bf1-e2? Or Knight on f3 plays Nf3-g1 (passive retreat) while best was Nf3-e5
    const res = detectPositionalTag({
      fenBefore: 'r2q1rk1/ppp2ppp/2n1bn2/3p4/3P4/2N2N2/PPP1BPPP/R1BQ1RK1 w - - 0 10',
      playedUci: 'f3e1',
      moverColor: 'white',
      winPctDrop: 12,
      pvUci: ['d8d7', 'e1d3'],
      bestPvUci: ['f3e5', 'c6e5', 'd4e5'], // wait bestPvUci has capture at ply 2! Use quiet bestPvUci:
    });
    void res;

    const quietMob = detectPositionalTag({
      fenBefore: 'r2q1rk1/ppp2ppp/2n1bn2/3p4/3P4/2N2N2/PPP1BPPP/R1BQ1RK1 w - - 0 10',
      playedUci: 'f3e1',
      moverColor: 'white',
      winPctDrop: 12,
      pvUci: ['d8d7', 'h2h3'],
      bestPvUci: ['f3e5', 'f6d7', 'f2f4'],
    });
    expect(quietMob.isQuietLoss).toBe(true);
    expect(quietMob.tagId).toBe('mobility_collapse');
  });

  it('detects pawn_structure_damage on quiet loss', () => {
    // Black pawn on d5, White pawns on b2, c3; White plays b2-b4 leaving c3 undefended & backward on half-open file vs best e1-f2
    const res = detectPositionalTag({
      fenBefore: '4k3/8/8/3p4/8/2P5/1P6/4K3 w - - 0 1',
      playedUci: 'b2b4',
      moverColor: 'white',
      winPctDrop: 11,
      pvUci: ['e8d7', 'e1f2'],
      bestPvUci: ['e1f2', 'e8d7', 'f2e3'],
    });
    expect(res.isQuietLoss).toBe(true);
    expect(res.tagId).toBe('pawn_structure_damage');
  });

  it('detects outpost_conceded on quiet loss', () => {
    // Black has pawn on e5 and Knight on c6; White has pawn on c2, d3, e4.
    // If White plays c2-c4?? (instead of c2-c3), Black's d4 square becomes an unattackable outpost and Black plays Nc6-d4!
    const res = detectPositionalTag({
      fenBefore: '4k3/8/2n5/4p3/4P3/3P4/2P5/4K3 w - - 0 1',
      playedUci: 'c2c4',
      moverColor: 'white',
      winPctDrop: 12,
      pvUci: ['c6d4', 'e1d2'],
      bestPvUci: ['c2c3', 'e8d7', 'e1d2'],
    });
    expect(res.isQuietLoss).toBe(true);
    expect(res.tagId).toBe('outpost_conceded');
  });

  it('detects open_file_conceded on quiet loss', () => {
    // Open c-file: White has Rook on c1, Black has Rook on c8.
    // White plays Rc1-d1 (conceding the open c-file to Black's Rook on c8) vs Rc1-c2 (keeping c-file contested).
    const res = detectPositionalTag({
      fenBefore: '2r1k3/8/8/8/8/8/4P3/2R1K3 w - - 0 1',
      playedUci: 'c1d1',
      moverColor: 'white',
      winPctDrop: 11,
      pvUci: ['e8e7', 'd1d2'],
      bestPvUci: ['c1c2', 'e8e7', 'c2c3'],
    });
    expect(res.isQuietLoss).toBe(true);
    expect(res.tagId).toBe('open_file_conceded');
  });
});

describe('goldenSet math and gate', () => {
  it('computes Wilson lower bound accurately', () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    // 55 / 60 at 95% (z=1.96) -> ~0.819
    const lb = wilsonLowerBound(55, 60);
    expect(lb).toBeGreaterThan(0.81);
    expect(lb).toBeLessThan(0.83);
  });

  it('computes Cohens kappa and Gwets AC1', () => {
    const perfect: Array<[boolean, boolean]> = [
      [true, true],
      [true, true],
      [false, false],
      [false, false],
    ];
    expect(cohensKappa(perfect)).toBeCloseTo(1, 5);
    expect(gwetsAc1(perfect)).toBeCloseTo(1, 5);

    const mixed: Array<[boolean, boolean]> = [
      [true, true],
      [true, true],
      [true, false],
      [false, false],
      [false, false],
      [false, false],
    ];
    expect(cohensKappa(mixed)).toBeGreaterThan(0.6);
    expect(gwetsAc1(mixed)).toBeGreaterThan(0.6);
  });

  it('evaluates tag gate thresholds', () => {
    const pairs: Array<[boolean, boolean]> = Array.from({ length: 60 }, (_, i) =>
      i < 48 ? [true, true] : [false, false],
    );
    const pass = evaluateTagGate({
      successes: 55,
      total: 60,
      pairs,
      firingRate: 0.02,
    });
    expect(pass.passed).toBe(true);

    const failCount = evaluateTagGate({
      successes: 55,
      total: 59,
      pairs,
      firingRate: 0.02,
    });
    expect(failCount.passed).toBe(false);

    const failRate = evaluateTagGate({
      successes: 55,
      total: 60,
      pairs,
      firingRate: 0.004,
    });
    expect(failRate.passed).toBe(false);
  });

  it('computes auto-disable threshold', () => {
    expect(isTagAutoDisabled(9, 9)).toBe(false);
    expect(isTagAutoDisabled(10, 3)).toBe(false); // 7/10 = 0.70
    expect(isTagAutoDisabled(10, 4)).toBe(true); // 6/10 = 0.60 < 0.70
  });
});

describe('detectGamePhase & classifyMistakePosition', () => {
  it('detects opening, middlegame, and endgame phases', () => {
    expect(detectGamePhase('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 1)).toBe('opening');
    expect(detectGamePhase('r2q1rk1/ppp2ppp/2n1bn2/3p4/3P4/2N2N2/PPP1BPPP/R1BQ1RK1 w - - 0 15', 29)).toBe('middlegame');
    expect(detectGamePhase('4k3/8/8/8/8/8/4P3/4K3 w - - 0 40', 79)).toBe('endgame');
  });

  it('orchestrates tactical -> structural -> positional classification', () => {
    const res = classifyMistakePosition({
      fenBefore: '3r2k1/8/8/8/8/8/P4PPP/6K1 w - - 0 1',
      playedUci: 'a2a3',
      moverColor: 'white',
      ply: 55,
      winPctDrop: 60,
      pvUci: ['d8d1'],
    });
    expect(res.tagId).toBe('back_rank_mate');
    expect(res.isQuietLoss).toBe(false);
    expect(res.phase).toBe('endgame');
  });
});
