import { Hono } from 'hono';
import type { Env } from '../env';
import {
  SYSTEM_MISTAKES_COURSE_ID,
  type CoachReport,
  type GamePhase,
  type MistakeEventRecord,
  type MistakeTagId,
  type PawnStructureId,
  type PlayerProfile,
  type TagPrecisionStat,
} from '@shared/types';
import { coachReportRequestSchema } from '@shared/validation';
import {
  computeConversionMetrics,
  computeFayHerriotProfile,
  computeTagRecurrenceMetrics,
  type RawCategoryInput,
} from '@shared/stats/empiricalBayes';
import { isTagAutoDisabled } from '@shared/taggers/index';
import { getRemediationTemplate } from '@shared/coach/templates';
import {
  buildTemplateOnlyCoachReport,
  validateCoachReport,
  type EvidenceWithAllowedTokens,
} from '@shared/coach/validator';

export const coachRoutes = new Hono<{ Bindings: Env }>();

interface ImportedGameDbRow {
  id: string;
  platform: string;
  source_verified: number;
  end_time: number;
  time_class: string;
  player_color: string;
  player_elo: number | null;
  opp_elo: number | null;
  result: number;
  expected_score: number | null;
  eco: string | null;
  analysis_status: string;
  max_advantage_cp: number | null;
  min_advantage_cp: number | null;
}

interface MistakeEventDbRow {
  id: string;
  game_id: string;
  ply: number;
  fen_key: string;
  played_uci: string;
  best_uci: string;
  win_pct_before: number;
  win_pct_after: number;
  win_pct_drop: number;
  pv_gap_win_pct: number | null;
  phase: string;
  pawn_structure: string;
  tag_id: string;
  is_quiet_loss: number;
  is_puzzle_eligible: number;
  mistake_card_id: string | null;
  user_flagged_wrong: number;
  game_end_time: number;
}

interface SnapshotDbRow {
  id: string;
  computed_at: number;
  games_count: number;
  profile_json: string;
  coach_report_json: string | null;
}

export function mapMistakeRow(row: MistakeEventDbRow): MistakeEventRecord {
  return {
    id: row.id,
    gameId: row.game_id,
    ply: row.ply,
    fenKey: row.fen_key,
    playedUci: row.played_uci,
    bestUci: row.best_uci,
    winPctBefore: row.win_pct_before,
    winPctAfter: row.win_pct_after,
    winPctDrop: row.win_pct_drop,
    pvGapWinPct: row.pv_gap_win_pct,
    phase: row.phase as GamePhase,
    pawnStructure: row.pawn_structure as PawnStructureId,
    tagId: row.tag_id as MistakeTagId,
    isQuietLoss: Boolean(row.is_quiet_loss),
    isPuzzleEligible: Boolean(row.is_puzzle_eligible),
    mistakeCardId: row.mistake_card_id,
    userFlaggedWrong: Boolean(row.user_flagged_wrong),
    gameEndTime: row.game_end_time,
  };
}

export async function loadMistakeEventsFromDb(
  db: D1Database,
  limit = 500,
): Promise<MistakeEventRecord[]> {
  const res = await db
    .prepare(
      `SELECT id, game_id, ply, fen_key, played_uci, best_uci, win_pct_before, win_pct_after,
              win_pct_drop, pv_gap_win_pct, phase, pawn_structure, tag_id, is_quiet_loss,
              is_puzzle_eligible, mistake_card_id, user_flagged_wrong, game_end_time
       FROM mistake_events
       ORDER BY game_end_time DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<MistakeEventDbRow>();

  return (res.results ?? []).map(mapMistakeRow);
}

function accumulateCategoryStats(
  games: ImportedGameDbRow[],
  mistakes: MistakeEventRecord[],
): RawCategoryInput[] {
  const buckets = new Map<
    string,
    {
      category: string;
      family: RawCategoryInput['family'];
      games: number;
      sumExpected: number;
      sumResidual: number;
      sumVariance: number;
    }
  >();

  const addGameToBucket = (
    family: RawCategoryInput['family'],
    category: string,
    game: ImportedGameDbRow,
  ) => {
    if (game.expected_score === null || !Number.isFinite(game.expected_score)) return;
    const key = `${family}:${category}`;
    const p = Math.max(0.02, Math.min(0.98, game.expected_score));
    const residual = game.result - game.expected_score;
    const variance = Math.max(0.05, p * (1 - p));
    const existing = buckets.get(key);
    if (existing) {
      existing.games += 1;
      existing.sumExpected += p;
      existing.sumResidual += residual;
      existing.sumVariance += variance;
    } else {
      buckets.set(key, {
        category,
        family,
        games: 1,
        sumExpected: p,
        sumResidual: residual,
        sumVariance: variance,
      });
    }
  };

  const gameById = new Map<string, ImportedGameDbRow>();
  for (const g of games) {
    gameById.set(g.id, g);
    if (g.player_color === 'white' || g.player_color === 'black') {
      addGameToBucket('color', g.player_color, g);
    }
    if (g.eco) {
      addGameToBucket('choice_node', g.eco.toUpperCase(), g);
    }
  }

  const seenGameStructure = new Set<string>();
  const seenGamePhase = new Set<string>();
  for (const m of mistakes) {
    const g = gameById.get(m.gameId);
    if (!g) continue;
    const structKey = `${g.id}:${m.pawnStructure}`;
    if (!seenGameStructure.has(structKey)) {
      seenGameStructure.add(structKey);
      addGameToBucket('pawn_structure', m.pawnStructure, g);
    }
    const phaseKey = `${g.id}:${m.phase}`;
    if (!seenGamePhase.has(phaseKey)) {
      seenGamePhase.add(phaseKey);
      addGameToBucket('phase', m.phase, g);
    }
  }

  const inputs: RawCategoryInput[] = [];
  for (const b of buckets.values()) {
    if (b.games <= 0) continue;
    inputs.push({
      category: b.category,
      family: b.family,
      games: b.games,
      meanExpected: b.sumExpected / b.games,
      rawResidual: b.sumResidual / b.games,
      samplingVariance: b.sumVariance / (b.games * b.games),
    });
  }
  return inputs;
}

export async function computePlayerProfileFromDb(db: D1Database): Promise<{
  profile: PlayerProfile;
  mistakes: MistakeEventRecord[];
}> {
  const gamesRes = await db
    .prepare(
      `SELECT id, platform, source_verified, end_time, time_class, player_color, player_elo, opp_elo,
              result, expected_score, eco, analysis_status, max_advantage_cp, min_advantage_cp
       FROM imported_games
       ORDER BY end_time DESC`,
    )
    .all<ImportedGameDbRow>();
  const games = gamesRes.results ?? [];

  const mistakes = await loadMistakeEventsFromDb(db, 1000);

  const reviewRes = await db
    .prepare(`SELECT DISTINCT card_id FROM review_log WHERE course_id = ?`)
    .bind(SYSTEM_MISTAKES_COURSE_ID)
    .all<{ card_id: string | null }>();
  const trainedCardIds = new Set<string>();
  for (const r of reviewRes.results ?? []) {
    if (r.card_id) trainedCardIds.add(r.card_id);
  }

  const rawCategories = accumulateCategoryStats(games, mistakes);
  const fh = computeFayHerriotProfile(rawCategories);

  const conversion = computeConversionMetrics(
    games.map((g) => ({
      result: g.result,
      maxAdvantageCp: g.max_advantage_cp,
      minAdvantageCp: g.min_advantage_cp,
    })),
  );

  const byTag = new Map<
    MistakeTagId,
    { total: number; flagged: number; dropSum: number; recentIds: string[] }
  >();
  const trainedTags = new Set<MistakeTagId>();

  for (const m of mistakes) {
    if (m.mistakeCardId && trainedCardIds.has(m.mistakeCardId)) {
      trainedTags.add(m.tagId);
    }
    const cur = byTag.get(m.tagId);
    if (cur) {
      cur.total += 1;
      if (m.userFlaggedWrong) cur.flagged += 1;
      cur.dropSum += m.winPctDrop;
      if (cur.recentIds.length < 5) cur.recentIds.push(m.id);
    } else {
      byTag.set(m.tagId, {
        total: 1,
        flagged: m.userFlaggedWrong ? 1 : 0,
        dropSum: m.winPctDrop,
        recentIds: [m.id],
      });
    }
  }

  const tagPrecision: TagPrecisionStat[] = [];
  const topWeaknesses: PlayerProfile['topWeaknesses'] = [];
  const analyzedGamesCount = games.filter((g) => g.analysis_status === 'analyzed').length;
  const eligiblePositionsByTag: Partial<Record<MistakeTagId, number>> = {};

  for (const [tagId, stat] of byTag.entries()) {
    const autoDisabled = isTagAutoDisabled(stat.total, stat.flagged);
    const livePrecision = stat.total > 0 ? (stat.total - stat.flagged) / stat.total : 1;
    tagPrecision.push({
      tagId,
      totalShown: stat.total,
      flaggedWrong: stat.flagged,
      livePrecision,
      autoDisabled,
    });
    eligiblePositionsByTag[tagId] = Math.max(analyzedGamesCount, stat.total);

    if (tagId !== 'unclassified') {
      topWeaknesses.push({
        tagId,
        count: stat.total,
        avgWinPctDrop: stat.total > 0 ? stat.dropSum / stat.total : 0,
        recentSampleIds: stat.recentIds,
        autoDisabled,
      });
    }
  }

  topWeaknesses.sort((a, b) => b.count * b.avgWinPctDrop - a.count * a.avgWinPctDrop);

  const tagRecurrence = computeTagRecurrenceMetrics(
    mistakes,
    trainedTags,
    eligiblePositionsByTag,
  );

  const profile: PlayerProfile = {
    computedAt: Date.now(),
    gamesCount: games.length,
    analyzedGamesCount,
    overallTrend: fh.overallTrend,
    categories: fh.categories,
    conversion,
    topWeaknesses: topWeaknesses.slice(0, 8),
    tagPrecision,
    tagRecurrence,
  };

  return { profile, mistakes };
}

function buildAnonymizedCoachPrompt(
  profile: PlayerProfile,
  mistakes: MistakeEventRecord[],
): string {
  const anonymizedWeaknesses = profile.topWeaknesses
    .filter((w) => !w.autoDisabled)
    .slice(0, 5)
    .map((w) => ({
      tagId: w.tagId,
      count: w.count,
      avgWinPctDrop: Number(w.avgWinPctDrop.toFixed(1)),
    }));

  const anonymizedEvidence = mistakes.slice(0, 25).map((m) => ({
    id: m.id,
    tagId: m.tagId,
    phase: m.phase,
    pawnStructure: m.pawnStructure,
    winPctDrop: Number(m.winPctDrop.toFixed(1)),
    playedUci: m.playedUci,
    bestUci: m.bestUci,
    fenKey: m.fenKey,
  }));

  return [
    'You are a chess coach generating a structured JSON coaching report.',
    'Return ONLY valid JSON matching {"claims":[{"tagId":string,"evidenceIds":string[],"severity":"high"|"medium"|"low","summary":string}]}.',
    'Rules:',
    '- Every evidenceId MUST come from the provided evidence list and MUST have matching tagId.',
    '- Do NOT invent chess moves, squares, or SAN notation not verbatim in the cited evidence.',
    '- Do NOT mention any usernames or personal information.',
    `Player summary: ${JSON.stringify({
      gamesCount: profile.gamesCount,
      analyzedGamesCount: profile.analyzedGamesCount,
      overallTrend: profile.overallTrend,
      conversion: profile.conversion,
      topWeaknesses: anonymizedWeaknesses,
    })}`,
    `Evidence records: ${JSON.stringify(anonymizedEvidence)}`,
  ].join('\n');
}

function extractJsonFromLlmText(text: string): unknown {
  const trimmed = text.trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenceMatch?.[1]?.trim() ?? trimmed;
  return JSON.parse(candidate);
}

async function callWorkersAi(
  ai: NonNullable<Env['AI']>,
  prompt: string,
): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  try {
    const raw = (await ai.run('@cf/meta/llama-3.1-8b-instruct', {
      messages: [
        { role: 'system', content: 'Respond with strict JSON only.' },
        { role: 'user', content: prompt },
      ],
      max_tokens: 1024,
    })) as { response?: unknown; result?: { response?: unknown } } | string | null;

    if (typeof raw === 'string') {
      return { ok: true, text: raw };
    }
    if (raw && typeof raw === 'object') {
      if (typeof raw.response === 'string') return { ok: true, text: raw.response };
      if (raw.result && typeof raw.result.response === 'string') {
        return { ok: true, text: raw.result.response };
      }
    }
    return { ok: false, reason: 'workers-ai-empty-response' };
  } catch (err) {
    return {
      ok: false,
      reason: `workers-ai-error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function callGeminiApi(
  apiKey: string,
  prompt: string,
): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
    });
    if (!res.ok) {
      return { ok: false, reason: `gemini-http-${res.status}` };
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      return { ok: false, reason: 'gemini-empty-response' };
    }
    return { ok: true, text };
  } catch (err) {
    return {
      ok: false,
      reason: `gemini-error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

coachRoutes.post('/', async (c) => {
  let rawBody: unknown = {};
  try {
    const text = await c.req.text();
    if (text.trim().length > 0) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = coachReportRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid coach report request', details: parsed.error.issues }, 400);
  }

  const latestSnapshot = await c.env.DB.prepare(
    `SELECT id, computed_at, games_count, profile_json, coach_report_json
     FROM player_profile_snapshots
     ORDER BY computed_at DESC
     LIMIT 1`,
  ).first<SnapshotDbRow>();

  if (!parsed.data.forceRefresh && latestSnapshot?.coach_report_json) {
    try {
      const cached = JSON.parse(latestSnapshot.coach_report_json) as CoachReport;
      return c.json(cached);
    } catch {
      // Fall through to regenerate
    }
  }

  let profile: PlayerProfile;
  let mistakes: MistakeEventRecord[];
  if (latestSnapshot?.profile_json && !parsed.data.forceRefresh) {
    try {
      profile = JSON.parse(latestSnapshot.profile_json) as PlayerProfile;
      mistakes = await loadMistakeEventsFromDb(c.env.DB, 100);
    } catch {
      const computed = await computePlayerProfileFromDb(c.env.DB);
      profile = computed.profile;
      mistakes = computed.mistakes;
    }
  } else {
    const computed = await computePlayerProfileFromDb(c.env.DB);
    profile = computed.profile;
    mistakes = computed.mistakes;
  }

  const evidenceById = new Map<string, EvidenceWithAllowedTokens>();
  for (const m of mistakes) {
    evidenceById.set(m.id, m);
  }

  let report: CoachReport | null = null;
  let fallbackReason: string | undefined;

  if (c.env.AI || c.env.GEMINI_API_KEY) {
    const prompt = buildAnonymizedCoachPrompt(profile, mistakes);
    const provider: 'workers-ai' | 'gemini' = c.env.AI ? 'workers-ai' : 'gemini';
    const llmResult = c.env.AI
      ? await callWorkersAi(c.env.AI, prompt)
      : await callGeminiApi(c.env.GEMINI_API_KEY!, prompt);

    if (!llmResult.ok) {
      fallbackReason = llmResult.reason;
    } else {
      try {
        const parsedJson = extractJsonFromLlmText(llmResult.text);
        const validation = validateCoachReport(parsedJson, evidenceById);
        if (validation.ok) {
          const usedTags = Array.from(new Set(validation.data.claims.map((cl) => cl.tagId)));
          const remediationTags: MistakeTagId[] = usedTags.length > 0 ? usedTags : ['unclassified'];
          report = {
            generatedAt: Date.now(),
            provider,
            claims: validation.data.claims,
            remediations: remediationTags.map((tagId) => getRemediationTemplate(tagId)),
          };
        } else {
          fallbackReason = `validation-layer-${validation.layer}: ${validation.error}`;
        }
      } catch (err) {
        fallbackReason = `json-parse-error: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  } else {
    fallbackReason = 'no-ai-provider-configured';
  }

  if (!report) {
    report = buildTemplateOnlyCoachReport(profile, mistakes, fallbackReason);
  }

  const reportJson = JSON.stringify(report);
  if (latestSnapshot) {
    await c.env.DB.prepare(
      `UPDATE player_profile_snapshots SET coach_report_json = ? WHERE id = ?`,
    )
      .bind(reportJson, latestSnapshot.id)
      .run();
  } else {
    const snapshotId = `snap_${Date.now()}`;
    await c.env.DB.prepare(
      `INSERT INTO player_profile_snapshots (id, computed_at, games_count, profile_json, coach_report_json, model_version)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        snapshotId,
        profile.computedAt,
        profile.gamesCount,
        JSON.stringify(profile),
        reportJson,
        'fh-v1',
      )
      .run();
  }

  return c.json(report);
});
