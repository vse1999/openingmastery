import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card as FsrsCard,
  type Grade,
} from 'ts-fsrs';
import type { CardRecord } from './types';

const schedulerCache = new Map<number, ReturnType<typeof fsrs>>();

function getScheduler(desiredRetention: number): ReturnType<typeof fsrs> {
  const clamped = Math.min(0.97, Math.max(0.75, desiredRetention));
  const key = Math.round(clamped * 100);
  let cached = schedulerCache.get(key);
  if (!cached) {
    cached = fsrs({ request_retention: key / 100 });
    schedulerCache.set(key, cached);
  }
  return cached;
}

export { Rating, State };

export interface AttemptOutcome {
  mistakes: number;
  usedHint: boolean;
  elapsedMs: number;
  fastEasyEnabled: boolean;
}

export function rateCardAttempt(outcome: AttemptOutcome): Grade {
  if (outcome.mistakes > 0) {
    return Rating.Again;
  }
  if (outcome.usedHint) {
    return Rating.Hard;
  }
  if (outcome.fastEasyEnabled && outcome.elapsedMs > 0 && outcome.elapsedMs <= 2500) {
    return Rating.Easy;
  }
  return Rating.Good;
}

export function toFsrsCard(record: CardRecord | null | undefined, now: Date): FsrsCard {
  if (!record) {
    return createEmptyCard(now);
  }
  return {
    due: new Date(record.due),
    stability: record.stability,
    difficulty: record.difficulty,
    elapsed_days: record.elapsedDays,
    scheduled_days: record.scheduledDays,
    reps: record.reps,
    lapses: record.lapses,
    state: record.state as State,
    last_review: record.lastReview ? new Date(record.lastReview) : undefined,
  };
}

export function scheduleCardReview(
  existing: CardRecord | null | undefined,
  meta: { id: string; courseId: string; fen: string; uci: string; san: string },
  grade: Grade,
  now: Date = new Date(),
  desiredRetention: number = 0.9,
): { updatedCard: CardRecord; rating: number } {
  const baseCard = toFsrsCard(existing, now);
  const result = getScheduler(desiredRetention).repeat(baseCard, now);
  const item = result[grade];

  const updatedCard: CardRecord = {
    id: meta.id,
    courseId: meta.courseId,
    fen: meta.fen,
    uci: meta.uci,
    san: meta.san,
    due: item.card.due.getTime(),
    stability: item.card.stability,
    difficulty: item.card.difficulty,
    elapsedDays: Math.max(0, Math.round(item.card.elapsed_days)),
    scheduledDays: Math.max(0, Math.round(item.card.scheduled_days)),
    reps: item.card.reps,
    lapses: item.card.lapses,
    state: item.card.state,
    lastReview: now.getTime(),
  };

  return { updatedCard, rating: grade };
}
