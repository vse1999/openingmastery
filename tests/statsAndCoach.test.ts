import { describe, expect, it } from 'vitest';
import {
  COACH_REMEDIATION_TEMPLATES,
  getRemediationTemplate,
} from '../src/shared/coach/templates';
import {
  buildTemplateOnlyCoachReport,
  validateCoachReport,
} from '../src/shared/coach/validator';
import { loadMaiaPriorStatus, mapRatingToMaiaBucket } from '../src/shared/maia';
import {
  computeTheoryCapacity,
  matchChoiceNodeRecommendations,
} from '../src/shared/recommender/choiceNodeMatcher';
import {
  computeConversionMetrics,
  computeFayHerriotProfile,
  computeTagRecurrenceMetrics,
  eloResidualThreshold,
  expectedEloScore,
} from '../src/shared/stats/empiricalBayes';
import type {
  MistakeEventRecord,
  MistakeTagId,
  OpeningFeatureGraph,
  PlayerProfile,
} from '../src/shared/types';

function makeMistake(overrides: Partial<MistakeEventRecord> = {}): MistakeEventRecord {
  return {
    id: 'm1',
    gameId: 'g1',
    ply: 18,
    fenKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
    playedUci: 'd7d5',
    bestUci: 'e7e5',
    winPctBefore: 52,
    winPctAfter: 35,
    winPctDrop: 17,
    pvGapWinPct: 16,
    phase: 'middlegame',
    pawnStructure: 'iqp',
    tagId: 'hanging_piece',
    isQuietLoss: false,
    isPuzzleEligible: true,
    mistakeCardId: null,
    userFlaggedWrong: false,
    gameEndTime: 1_700_000_000_000,
    pvUci: ['e7e5', 'g1f3'],
    ...overrides,
  };
}

describe('Empirical Bayes Statistical Engine (F3 + F6)', () => {
  it('computes expected Elo score and exact 30-Elo threshold at 0.5', () => {
    expect(expectedEloScore(1500, 1500)).toBeCloseTo(0.5, 6);
    expect(expectedEloScore(1900, 1500)).toBeCloseTo(10 / 11, 6);
    expect(expectedEloScore(1500, 1900)).toBeCloseTo(1 / 11, 6);
    expect(eloResidualThreshold(0.5, 30)).toBeCloseTo(0.043173, 5);
  });

  it('prevents rating-climb bias: uniform +50 Elo surfaces in overallTrend while categories stay neutral', () => {
    // +50 Elo at p=0.5 is ~0.07195 residual
    const plus50Residual = eloResidualThreshold(0.5, 50);
    const result = computeFayHerriotProfile([
      {
        category: 'iqp',
        family: 'pawn_structure',
        games: 80,
        meanExpected: 0.5,
        rawResidual: plus50Residual,
        samplingVariance: 0.25 / 80,
      },
      {
        category: 'carlsbad',
        family: 'pawn_structure',
        games: 80,
        meanExpected: 0.5,
        rawResidual: plus50Residual,
        samplingVariance: 0.25 / 80,
      },
      {
        category: 'open_sicilian',
        family: 'pawn_structure',
        games: 80,
        meanExpected: 0.5,
        rawResidual: plus50Residual,
        samplingVariance: 0.25 / 80,
      },
      {
        category: 'french_chain',
        family: 'pawn_structure',
        games: 80,
        meanExpected: 0.5,
        rawResidual: plus50Residual,
        samplingVariance: 0.25 / 80,
      },
    ]);

    expect(result.overallTrend.status).toBe('outperforming');
    expect(result.overallTrend.eloDelta).toBeCloseTo(50, 0);
    for (const cat of result.categories) {
      expect(cat.relativeDelta).toBeCloseTo(0, 6);
      expect(cat.status).toBe('neutral');
    }
  });

  it('applies Morris (1983) variance correction and surfaces true relative strength/weakness', () => {
    const s2 = 0.25 / 120;
    const tauSq = 0.004;
    const res = computeFayHerriotProfile(
      [
        {
          category: 'open_sicilian',
          family: 'pawn_structure',
          games: 120,
          meanExpected: 0.5,
          rawResidual: 0.14,
          samplingVariance: s2,
        },
        {
          category: 'carlsbad',
          family: 'pawn_structure',
          games: 120,
          meanExpected: 0.5,
          rawResidual: 0.0,
          samplingVariance: s2,
        },
        {
          category: 'french_chain',
          family: 'pawn_structure',
          games: 120,
          meanExpected: 0.5,
          rawResidual: -0.14,
          samplingVariance: s2,
        },
      ],
      { populationTauSqPrior: { pawn_structure: tauSq } },
    );

    const strong = res.categories.find((c) => c.category === 'open_sicilian');
    const neutral = res.categories.find((c) => c.category === 'carlsbad');
    const weak = res.categories.find((c) => c.category === 'french_chain');

    expect(strong?.status).toBe('strength');
    expect(neutral?.status).toBe('neutral');
    expect(weak?.status).toBe('weakness');

    // Verify Morris correction: v_i = (1 - B_i)*s^2 + B_i^2*varMuHat > (1 - B_i)*s^2
    const b = s2 / (s2 + tauSq);
    const naiveSd = Math.sqrt((1 - b) * s2);
    expect(strong?.posteriorSd ?? 0).toBeGreaterThan(naiveSd);
  });

  it('computes conversion metrics and F6 tag recurrence per 100 eligible positions', () => {
    const conv = computeConversionMetrics([
      { result: 1, maxAdvantageCp: 600, minAdvantageCp: -50 },
      { result: 0.5, maxAdvantageCp: 550, minAdvantageCp: -100 },
      { result: 0.5, maxAdvantageCp: 100, minAdvantageCp: -600 },
      { result: 0, maxAdvantageCp: 50, minAdvantageCp: -700 },
    ]);

    expect(conv.advantageCapitalization).toEqual({ games: 2, wins: 1, rate: 0.5 });
    expect(conv.resourcefulness).toEqual({ games: 2, saved: 1, rate: 0.5 });

    const recurrence = computeTagRecurrenceMetrics(
      [
        makeMistake({ id: 'm1', tagId: 'fork' }),
        makeMistake({ id: 'm2', tagId: 'fork' }),
        makeMistake({ id: 'm3', tagId: 'pin' }),
      ],
      ['fork'],
      { fork: 50, pin: 100 },
    );

    const forkStat = recurrence.find((r) => r.tagId === 'fork');
    const pinStat = recurrence.find((r) => r.tagId === 'pin');
    expect(forkStat?.trained).toBe(true);
    expect(forkStat?.mistakesPer100Eligible).toBeCloseTo(4, 6);
    expect(pinStat?.trained).toBe(false);
    expect(pinStat?.mistakesPer100Eligible).toBeCloseTo(1, 6);
  });
});

describe('Choice-Node Opening Recommender', () => {
  const graph: OpeningFeatureGraph = {
    version: '0.5b-baseline-v1',
    studyStatus: 'preregistered-baseline',
    validated: false,
    sampleSize: 0,
    populationTauSq: {
      color: 0.0004,
      pawn_structure: 0.0009,
      phase: 0.0006,
      choice_node: 0.0012,
    },
    nodes: [
      {
        id: 'w-e4-c5-open',
        name: 'Open Sicilian',
        eco: 'B30',
        color: 'white',
        branchKey: '1.e4 c5',
        movesSan: '1. e4 c5 2. Nf3 Nc6 3. d4',
        sharpness: 0.85,
        drawRate: 0.25,
        oppositeCastlingRate: 0.45,
        queenRetentionMove20: 0.7,
        theoryDepth: 12,
        primaryStructures: ['open_sicilian'],
        targetStyleVector: { tactical: 0.85, structural: 0.4, endgame: 0.35, attack: 0.85 },
      },
      {
        id: 'w-e4-c5-alap',
        name: 'Alapin Sicilian',
        eco: 'B22',
        color: 'white',
        branchKey: '1.e4 c5',
        movesSan: '1. e4 c5 2. c3',
        sharpness: 0.45,
        drawRate: 0.32,
        oppositeCastlingRate: 0.1,
        queenRetentionMove20: 0.65,
        theoryDepth: 6,
        primaryStructures: ['iqp'],
        targetStyleVector: { tactical: 0.45, structural: 0.75, endgame: 0.65, attack: 0.4 },
      },
      {
        id: 'b-e4-e5',
        name: 'Classical 1...e5',
        eco: 'C65',
        color: 'black',
        branchKey: 'vs 1.e4',
        movesSan: '1. e4 e5',
        sharpness: 0.55,
        drawRate: 0.35,
        oppositeCastlingRate: 0.12,
        queenRetentionMove20: 0.6,
        theoryDepth: 9,
        primaryStructures: ['symmetrical'],
        targetStyleVector: { tactical: 0.55, structural: 0.65, endgame: 0.6, attack: 0.5 },
      },
    ],
  };

  const baseProfile: PlayerProfile = {
    computedAt: 1_700_000_000_000,
    gamesCount: 100,
    analyzedGamesCount: 100,
    overallTrend: {
      pooledResidual: 0,
      ciLow: -0.02,
      ciHigh: 0.02,
      eloDelta: 0,
      status: 'on_rating',
    },
    categories: [
      {
        category: 'endgame',
        family: 'phase',
        games: 40,
        meanExpected: 0.5,
        rawResidual: 0.08,
        shrunkEstimate: 0.07,
        relativeDelta: 0.07,
        posteriorSd: 0.03,
        ciLow: 0.01,
        ciHigh: 0.13,
        probAboveBaseline: 0.99,
        eloEquivalent: 48,
        thresholdResidual30Elo: 0.0432,
        status: 'strength',
      },
    ],
    conversion: {
      advantageCapitalization: { games: 10, wins: 7, rate: 0.7 },
      resourcefulness: { games: 10, saved: 6, rate: 0.6 },
    },
    topWeaknesses: [],
    tagPrecision: [],
    tagRecurrence: [],
  };

  it('computes theory capacity monotonically and scopes recommendations by color + branch', () => {
    const lowCap = computeTheoryCapacity(5, 6);
    const highCap = computeTheoryCapacity(40, 4);
    expect(lowCap).toBeGreaterThan(0);
    expect(highCap).toBeGreaterThan(lowCap);
    expect(computeTheoryCapacity(0, 5)).toBe(0);

    const recs = matchChoiceNodeRecommendations(
      graph,
      baseProfile,
      [{ eco: 'B30', color: 'white', games: 15, residual: -0.08 }],
      lowCap,
    );

    // B30 is underperforming -> review_switch; never emitted as recommended
    const b30 = recs.find((r) => r.node.eco === 'B30');
    expect(b30?.status).toBe('review_switch');

    const b22 = recs.find((r) => r.node.eco === 'B22');
    expect(b22?.status).toBe('recommended');
    expect(b22?.node.color).toBe('white');
    expect(b22?.node.branchKey).toBe('1.e4 c5');
  });
});

describe('Coach Templates & 3-Layer Validator (A11 + F8)', () => {
  it('provides remediation templates for all 17 MistakeTagId values plus unclassified', () => {
    const allTags: MistakeTagId[] = [
      'hanging_piece',
      'fork',
      'pin',
      'skewer',
      'discovered_attack',
      'back_rank_mate',
      'mate_in_le_3',
      'trapped_piece',
      'uncastled_king_open_center_after_10',
      'isolated_pawn_created',
      'doubled_pawns_created',
      'passed_pawn_allowed',
      'king_shelter_degradation',
      'mobility_collapse',
      'pawn_structure_damage',
      'outpost_conceded',
      'open_file_conceded',
      'unclassified',
    ];

    expect(Object.keys(COACH_REMEDIATION_TEMPLATES)).toHaveLength(18);
    for (const tag of allTags) {
      const tpl = getRemediationTemplate(tag);
      expect(tpl.tagId).toBe(tag);
      expect(tpl.title.length).toBeGreaterThan(3);
      expect(tpl.lesson.length).toBeGreaterThan(10);
      expect(tpl.checklist.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('rejects hallucinated squares, SAN, piece-move phrases, and mismatched tagIds', () => {
    const ev = makeMistake({
      id: 'ev-1',
      tagId: 'fork',
      playedUci: 'd7d5',
      bestUci: 'e7e5',
      pvUci: ['e7e5', 'g1f3'],
    });
    const map = new Map([[ev.id, { ...ev, allowedTokens: ['e5', 'Nf3'] }]]);

    // Layer 1: invalid schema
    const l1 = validateCoachReport({ claims: [{ tagId: 'fork' }] }, map);
    expect(l1.ok).toBe(false);
    if (!l1.ok) expect(l1.layer).toBe(1);

    // Layer 2: mismatched tagId
    const l2Tag = validateCoachReport(
      {
        claims: [
          {
            tagId: 'pin',
            evidenceIds: ['ev-1'],
            severity: 'high',
            summary: 'Check for pins before moving.',
          },
        ],
      },
      map,
    );
    expect(l2Tag.ok).toBe(false);
    if (!l2Tag.ok) expect(l2Tag.layer).toBe(2);

    // Layer 3: hallucinated square
    const l3Sq = validateCoachReport(
      {
        claims: [
          {
            tagId: 'fork',
            evidenceIds: ['ev-1'],
            severity: 'high',
            summary: 'The knight fork on c7 won material.',
          },
        ],
      },
      map,
    );
    expect(l3Sq.ok).toBe(false);
    if (!l3Sq.ok) expect(l3Sq.layer).toBe(3);

    // Layer 3: hallucinated SAN
    const l3San = validateCoachReport(
      {
        claims: [
          {
            tagId: 'fork',
            evidenceIds: ['ev-1'],
            severity: 'high',
            summary: 'Playing O-O or Qh5 would have been safer.',
          },
        ],
      },
      map,
    );
    expect(l3San.ok).toBe(false);
    if (!l3San.ok) expect(l3San.layer).toBe(3);

    // Layer 3: hallucinated piece-move phrase
    const l3Phrase = validateCoachReport(
      {
        claims: [
          {
            tagId: 'fork',
            evidenceIds: ['ev-1'],
            severity: 'high',
            summary: 'Moving the knight to the center created a fork.',
          },
        ],
      },
      map,
    );
    expect(l3Phrase.ok).toBe(false);
    if (!l3Phrase.ok) expect(l3Phrase.layer).toBe(3);

    // Valid: uses only verbatim allowedTokens
    const okRes = validateCoachReport(
      {
        claims: [
          {
            tagId: 'fork',
            evidenceIds: ['ev-1'],
            severity: 'high',
            summary: 'Missing e5 allowed a tactical fork after Nf3.',
          },
        ],
      },
      map,
    );
    expect(okRes.ok).toBe(true);
  });

  it('builds a clean template-fallback CoachReport', () => {
    const ev = makeMistake({ id: 'ev-1', tagId: 'hanging_piece', winPctDrop: 22 });
    const profile: PlayerProfile = {
      computedAt: 1_700_000_000_000,
      gamesCount: 20,
      analyzedGamesCount: 20,
      overallTrend: {
        pooledResidual: 0,
        ciLow: -0.05,
        ciHigh: 0.05,
        eloDelta: 0,
        status: 'on_rating',
      },
      categories: [],
      conversion: {
        advantageCapitalization: { games: 0, wins: 0, rate: null },
        resourcefulness: { games: 0, saved: 0, rate: null },
      },
      topWeaknesses: [
        {
          tagId: 'hanging_piece',
          count: 4,
          avgWinPctDrop: 22,
          recentSampleIds: ['ev-1'],
          autoDisabled: false,
        },
      ],
      tagPrecision: [],
      tagRecurrence: [],
    };

    const report = buildTemplateOnlyCoachReport(profile, [ev], 'LLM timeout');
    expect(report.provider).toBe('template-fallback');
    expect(report.fallbackReason).toBe('LLM timeout');
    expect(report.claims).toHaveLength(1);
    expect(report.remediations[0]?.tagId).toBe('hanging_piece');

    const validation = validateCoachReport(
      { claims: report.claims },
      new Map([[ev.id, ev]]),
    );
    expect(validation.ok).toBe(true);
  });
});

describe('Maia-2 Bucket Mapping & Status Helper', () => {
  it('maps Chess.com and Lichess ratings to nearest Maia bucket', () => {
    expect(mapRatingToMaiaBucket(1500, 'lichess')).toBe(1500);
    expect(mapRatingToMaiaBucket(1250, 'chesscom')).toBe(1500);
    expect(mapRatingToMaiaBucket(800, 'lichess')).toBe(1100);
    expect(mapRatingToMaiaBucket(2400, 'chesscom')).toBe(1900);
  });

  it('reports unavailable gracefully when modelUrl is empty', async () => {
    const status = await loadMaiaPriorStatus('');
    expect(status.available).toBe(false);
  });
});
