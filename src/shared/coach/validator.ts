import type { z } from 'zod';
import { coachReportPayloadSchema } from '../validation';
import type { CoachClaim, CoachReport, MistakeEventRecord, MistakeTagId, PlayerProfile } from '../types';
import { getRemediationTemplate } from './templates';

export type EvidenceWithAllowedTokens = MistakeEventRecord & {
  allowedTokens?: string[];
};

export type CoachPayload = z.infer<typeof coachReportPayloadSchema>;

export type CoachValidationResult =
  | { ok: true; data: CoachPayload }
  | { ok: false; error: string; layer: 1 | 2 | 3 };

const SQUARE_COORD_RE = /\b[a-h][1-8]\b/g;
const SAN_TOKEN_RE =
  /\b(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;
const PIECE_MOVE_PHRASE_RE =
  /\b(?:knight|bishop|rook|queen|king|pawn)\s+(?:to|on|takes|captures)\b/gi;

function collectAllowedTokens(records: EvidenceWithAllowedTokens[]): Set<string> {
  const allowed = new Set<string>();
  for (const ev of records) {
    if (ev.playedUci) allowed.add(ev.playedUci);
    if (ev.bestUci) allowed.add(ev.bestUci);
    if (ev.fenKey) allowed.add(ev.fenKey);
    if (ev.pvUci) {
      for (const token of ev.pvUci) {
        if (token) allowed.add(token);
      }
    }
    if (ev.allowedTokens) {
      for (const token of ev.allowedTokens) {
        if (token) allowed.add(token);
      }
    }
  }
  return allowed;
}

function findUnverifiedTokens(summary: string, allowed: Set<string>): string[] {
  const unverified: string[] = [];
  const patterns = [SQUARE_COORD_RE, SAN_TOKEN_RE, PIECE_MOVE_PHRASE_RE];

  for (const pattern of patterns) {
    const matches = summary.match(pattern);
    if (!matches) continue;
    for (const token of matches) {
      if (!allowed.has(token)) {
        unverified.push(token);
      }
    }
  }
  return unverified;
}

/**
 * 3-Layer Coach Report Validator (A11 + F8):
 * - Layer 1: Zod `coachReportPayloadSchema`
 * - Layer 2: Every cited `evidenceId` exists in `evidenceById` AND `evidence.tagId === claim.tagId`
 * - Layer 3 (F8 Summary Lint): Rejects any summary containing square coordinates, SAN tokens,
 *   or piece-move phrases unless that exact token appears verbatim in at least one cited
 *   evidence record's allowed tokens/fields (`playedUci`, `bestUci`, `pvUci`, `fenKey`, `allowedTokens`).
 */
export function validateCoachReport(
  raw: unknown,
  evidenceById: Map<string, EvidenceWithAllowedTokens>,
): CoachValidationResult {
  const parsed = coachReportPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      layer: 1,
      error: `Schema validation failed: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    };
  }

  for (let idx = 0; idx < parsed.data.claims.length; idx++) {
    const claim = parsed.data.claims[idx];
    if (!claim) continue;

    const citedRecords: EvidenceWithAllowedTokens[] = [];
    for (const evId of claim.evidenceIds) {
      const record = evidenceById.get(evId);
      if (!record) {
        return {
          ok: false,
          layer: 2,
          error: `Claim ${idx} cites unknown evidenceId "${evId}"`,
        };
      }
      if (record.tagId !== claim.tagId) {
        return {
          ok: false,
          layer: 2,
          error: `Claim ${idx} tagId "${claim.tagId}" does not match evidence "${evId}" tagId "${record.tagId}"`,
        };
      }
      citedRecords.push(record);
    }

    const allowedTokens = collectAllowedTokens(citedRecords);
    const unverified = findUnverifiedTokens(claim.summary, allowedTokens);
    if (unverified.length > 0) {
      return {
        ok: false,
        layer: 3,
        error: `Claim ${idx} summary contains unverified chess token(s): ${unverified.join(', ')}`,
      };
    }
  }

  return { ok: true, data: parsed.data };
}

/**
 * Builds a deterministic template-only `CoachReport` when LLM generation is unavailable
 * or fails 3-layer validation.
 */
export function buildTemplateOnlyCoachReport(
  profile: PlayerProfile,
  evidence: MistakeEventRecord[],
  fallbackReason?: string,
): CoachReport {
  const evidenceByTag = new Map<MistakeTagId, MistakeEventRecord[]>();
  for (const ev of evidence) {
    const list = evidenceByTag.get(ev.tagId);
    if (list) {
      list.push(ev);
    } else {
      evidenceByTag.set(ev.tagId, [ev]);
    }
  }

  const claims: CoachClaim[] = [];
  const usedTags = new Set<MistakeTagId>();

  for (const weakness of profile.topWeaknesses) {
    if (weakness.autoDisabled) continue;
    const matching = evidenceByTag.get(weakness.tagId);
    if (!matching || matching.length === 0) continue;

    usedTags.add(weakness.tagId);
    const template = getRemediationTemplate(weakness.tagId);
    const severity: CoachClaim['severity'] =
      weakness.count >= 5 || weakness.avgWinPctDrop >= 20
        ? 'high'
        : weakness.count >= 2 || weakness.avgWinPctDrop >= 12
          ? 'medium'
          : 'low';

    claims.push({
      tagId: weakness.tagId,
      evidenceIds: matching.slice(0, 5).map((m) => m.id),
      severity,
      summary: `${template.title}: ${weakness.count} recorded mistake(s) with ${weakness.avgWinPctDrop.toFixed(1)}% average win-probability drop.`,
    });
  }

  if (claims.length === 0 && evidenceByTag.size > 0) {
    const sorted = [...evidenceByTag.entries()].sort((a, b) => b[1].length - a[1].length);
    for (const [tagId, matching] of sorted.slice(0, 5)) {
      if (matching.length === 0) continue;
      usedTags.add(tagId);
      const template = getRemediationTemplate(tagId);
      const avgDrop =
        matching.reduce((acc, m) => acc + m.winPctDrop, 0) / matching.length;
      const severity: CoachClaim['severity'] =
        matching.length >= 5 || avgDrop >= 20
          ? 'high'
          : matching.length >= 2 || avgDrop >= 12
            ? 'medium'
            : 'low';

      claims.push({
        tagId,
        evidenceIds: matching.slice(0, 5).map((m) => m.id),
        severity,
        summary: `${template.title}: ${matching.length} recorded mistake(s) with ${avgDrop.toFixed(1)}% average win-probability drop.`,
      });
    }
  }

  const remediationTags: MistakeTagId[] =
    claims.length > 0 ? [...usedTags] : ['unclassified'];

  return {
    generatedAt: Date.now(),
    provider: 'template-fallback',
    ...(fallbackReason ? { fallbackReason } : {}),
    claims,
    remediations: remediationTags.map((tagId) => getRemediationTemplate(tagId)),
  };
}
