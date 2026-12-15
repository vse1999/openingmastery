import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Compass,
  Flag,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type {
  CoachClaim,
  CoachReport,
  OpeningFeatureGraph,
  OpeningRecommendation,
  PlayerProfile,
  StyleCategoryStat,
  TagPrecisionStat,
} from '@shared/types';
import { api } from '../api/client';
import { Button, buttonClasses, Card, FeedbackBanner, Select, Skeleton } from '../components/ui';

type FamilyFilter = 'all' | StyleCategoryStat['family'];

interface OpeningRecommendationsResponse {
  recommendations: OpeningRecommendation[];
  theoryCapacity?: number;
  graphVersion?: string;
  studyStatus?: OpeningFeatureGraph['studyStatus'];
  validated?: boolean;
}

const FAMILY_OPTIONS: Array<{ value: FamilyFilter; label: string }> = [
  { value: 'all', label: 'All Families' },
  { value: 'color', label: 'Color' },
  { value: 'pawn_structure', label: 'Pawn Structure' },
  { value: 'phase', label: 'Game Phase' },
  { value: 'choice_node', label: 'Choice Node' },
];

const FAMILY_LABELS: Record<StyleCategoryStat['family'], string> = {
  color: 'Color',
  pawn_structure: 'Pawn Structure',
  phase: 'Phase',
  choice_node: 'Choice Node',
};

const TREND_BADGES: Record<
  PlayerProfile['overallTrend']['status'],
  { label: string; className: string }
> = {
  outperforming: {
    label: 'Outperforming',
    className: 'border-emerald-500/35 bg-emerald-500/15 text-success-text',
  },
  underperforming: {
    label: 'Underperforming',
    className: 'border-red-500/35 bg-red-500/15 text-danger-text',
  },
  on_rating: {
    label: 'On Rating',
    className: 'border-border bg-surface-control text-fg-secondary',
  },
};

const STYLE_BADGES: Record<
  StyleCategoryStat['status'],
  { label: string; className: string; barColor: string }
> = {
  strength: {
    label: 'Strength',
    className: 'border-emerald-500/35 bg-emerald-500/15 text-success-text',
    barColor: 'bg-emerald-500',
  },
  weakness: {
    label: 'Weakness',
    className: 'border-red-500/35 bg-red-500/15 text-danger-text',
    barColor: 'bg-red-500',
  },
  neutral: {
    label: 'Neutral',
    className: 'border-border bg-surface-control text-fg-muted',
    barColor: 'bg-fg-muted',
  },
};

const SEVERITY_BADGES: Record<
  CoachClaim['severity'],
  { label: string; className: string }
> = {
  high: {
    label: 'High',
    className: 'border-red-500/35 bg-red-500/15 text-danger-text',
  },
  medium: {
    label: 'Medium',
    className: 'border-amber-500/35 bg-amber-500/15 text-warn-text',
  },
  low: {
    label: 'Low',
    className: 'border-sky-500/35 bg-sky-500/15 text-info-text',
  },
};

const PROVIDER_LABELS: Record<CoachReport['provider'], string> = {
  'workers-ai': 'Workers AI',
  gemini: 'Gemini',
  'template-fallback': 'Template Fallback',
};

function formatSignedPct(value: number, decimals = 1): string {
  const pct = value * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(decimals)}%`;
}

function formatSignedElo(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded} Elo`;
}

function formatRate(rate: number | null): string {
  if (rate === null) return '—';
  return `${(rate * 100).toFixed(1)}%`;
}

function formatIdentifier(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function StyleIntervalBar({
  stat,
  maxAbs,
}: {
  stat: StyleCategoryStat;
  maxAbs: number;
}) {
  const styleMeta = STYLE_BADGES[stat.status];
  const toPercent = (v: number) =>
    Math.max(0, Math.min(100, 50 + (v / maxAbs) * 50));

  const leftPct = toPercent(Math.min(stat.ciLow, stat.ciHigh));
  const rightPct = toPercent(Math.max(stat.ciLow, stat.ciHigh));
  const pointPct = Math.max(2.5, Math.min(97.5, toPercent(stat.relativeDelta)));
  const widthPct = Math.max(1.5, rightPct - leftPct);

  return (
    <div className="rounded-xl border border-border bg-surface-control/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-fg">
            {formatIdentifier(stat.category)}
          </span>
          <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[11px] text-fg-muted">
            {FAMILY_LABELS[stat.family]}
          </span>
          <span
            className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${styleMeta.className}`}
          >
            {styleMeta.label}
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs tabular-nums text-fg-secondary">
          <span>
            Delta:{' '}
            <strong className="text-fg">
              {formatSignedPct(stat.relativeDelta)}
            </strong>
          </span>
          <span>({formatSignedElo(stat.eloEquivalent)})</span>
          <span className="text-fg-muted">{stat.games} games</span>
        </div>
      </div>

      {/* Horizontal CI bar centered at personal baseline 0 */}
      <div className="mt-2.5">
        <div
          className="relative h-4 w-full overflow-hidden rounded-full bg-surface-control"
          aria-label={`Credible interval ${formatSignedPct(stat.ciLow)} to ${formatSignedPct(stat.ciHigh)}`}
        >
          {/* Baseline 0 marker */}
          <div
            aria-hidden="true"
            className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-fg-muted/60"
          />
          {/* Credible interval range */}
          <div
            aria-hidden="true"
            className={`absolute top-1.5 h-1 rounded-full opacity-70 ${styleMeta.barColor}`}
            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          />
          {/* Point estimate */}
          <div
            aria-hidden="true"
            className={`absolute top-0.5 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-surface ${styleMeta.barColor}`}
            style={{ left: `${pointPct}%` }}
          />
        </div>
        <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-fg-muted">
          <span>CI: [{formatSignedPct(stat.ciLow)}, {formatSignedPct(stat.ciHigh)}]</span>
          <span>Baseline 0</span>
        </div>
      </div>
    </div>
  );
}

function InsightsSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex items-center justify-between">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-9 w-32 rounded-xl" />
      </div>
      <Skeleton className="h-32 w-full rounded-2xl" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Skeleton className="h-36 rounded-2xl" />
        <Skeleton className="h-36 rounded-2xl" />
      </div>
      <Skeleton className="h-64 w-full rounded-2xl" />
    </div>
  );
}

export function InsightsPage() {
  const navigate = useNavigate();
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [recData, setRecData] = useState<OpeningRecommendationsResponse | null>(null);
  const [coachReport, setCoachReport] = useState<CoachReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncingMistakes, setSyncingMistakes] = useState(false);

  const [familyFilter, setFamilyFilter] = useState<FamilyFilter>('all');
  const [flaggedSamples, setFlaggedSamples] = useState<Record<string, boolean>>({});
  const [flaggingId, setFlaggingId] = useState<string | null>(null);
  const [flagFeedback, setFlagFeedback] = useState<string | null>(null);

  const [coachLoading, setCoachLoading] = useState(false);
  const [coachError, setCoachError] = useState<string | null>(null);

  const loadInsights = useCallback(async () => {
    try {
      setError(null);
      const res = await api.getScannerInsights();
      setProfile(res.profile);
      setRecData({
        recommendations: res.recommendations,
        theoryCapacity: res.theoryCapacity,
        graphVersion: res.graphVersion,
        studyStatus: res.studyStatus,
        validated: res.validated,
      });
      if (res.coachReport) {
        setCoachReport(res.coachReport);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load player insights');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleOpenMistakePuzzles = useCallback(async () => {
    if (syncingMistakes) return;
    setSyncingMistakes(true);
    try {
      if (profile && profile.topWeaknesses.length > 0) {
        await api.syncMistakesCourse().catch(() => {});
      }
      navigate('/puzzles?courseId=sys:my-game-mistakes');
    } finally {
      setSyncingMistakes(false);
    }
  }, [syncingMistakes, profile, navigate]);

  useEffect(() => {
    void loadInsights();
  }, [loadInsights]);

  const handleFlagSample = useCallback(async (sampleId: string) => {
    try {
      setFlaggingId(sampleId);
      setFlagFeedback(null);
      const updatedStat: TagPrecisionStat = await api.flagMistakeTag(sampleId, true);
      setFlaggedSamples((prev) => ({ ...prev, [sampleId]: true }));
      setProfile((prev) => {
        if (!prev) return prev;
        const nextPrecision = prev.tagPrecision.some((t) => t.tagId === updatedStat.tagId)
          ? prev.tagPrecision.map((t) => (t.tagId === updatedStat.tagId ? updatedStat : t))
          : [...prev.tagPrecision, updatedStat];
        const nextWeaknesses = prev.topWeaknesses.map((w) =>
          w.tagId === updatedStat.tagId ? { ...w, autoDisabled: updatedStat.autoDisabled } : w,
        );
        return {
          ...prev,
          tagPrecision: nextPrecision,
          topWeaknesses: nextWeaknesses,
        };
      });
      setFlagFeedback(`Flagged sample for "${formatIdentifier(updatedStat.tagId)}".`);
    } catch (err) {
      setFlagFeedback(
        err instanceof Error ? err.message : 'Failed to flag mistake tag',
      );
    } finally {
      setFlaggingId(null);
    }
  }, []);

  const handleGenerateCoachReport = useCallback(async () => {
    try {
      setCoachLoading(true);
      setCoachError(null);
      const report = await api.generateCoachReport({ forceRefresh: true });
      setCoachReport(report);
    } catch (err) {
      setCoachError(
        err instanceof Error ? err.message : 'Failed to generate coaching report',
      );
    } finally {
      setCoachLoading(false);
    }
  }, []);

  const filteredCategories = useMemo(() => {
    if (!profile) return [];
    if (familyFilter === 'all') return profile.categories;
    return profile.categories.filter((c) => c.family === familyFilter);
  }, [profile, familyFilter]);

  const maxAbsInterval = useMemo(() => {
    if (filteredCategories.length === 0) return 0.1;
    let maxVal = 0.05;
    for (const c of filteredCategories) {
      maxVal = Math.max(
        maxVal,
        Math.abs(c.ciLow),
        Math.abs(c.ciHigh),
        Math.abs(c.relativeDelta),
      );
    }
    return maxVal * 1.1;
  }, [filteredCategories]);

  const recommendations = useMemo(() => recData?.recommendations ?? [], [recData]);
  const recommendedNodes = useMemo(
    () => recommendations.filter((r) => r.status === 'recommended'),
    [recommendations],
  );
  const reviewSwitchNodes = useMemo(
    () => recommendations.filter((r) => r.status === 'review_switch'),
    [recommendations],
  );

  const studyStatus =
    recData?.studyStatus ??
    (recData?.validated === true ? 'validated' : 'preregistered-baseline');
  const isBaselinePending =
    studyStatus === 'preregistered-baseline' || recData?.validated === false;

  if (loading) {
    return <InsightsSkeleton />;
  }

  if (error || !profile) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 py-4">
        <FeedbackBanner
          kind="error"
          action={
            <Button size="sm" variant="secondary" onClick={() => void loadInsights()}>
              Retry
            </Button>
          }
        >
          {error ?? 'Unable to load insights profile.'}
        </FeedbackBanner>
      </div>
    );
  }

  const trendBadge = TREND_BADGES[profile.overallTrend.status];
  const TrendIcon =
    profile.overallTrend.status === 'underperforming' ? TrendingDown : TrendingUp;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">
            Player Insights
          </h1>
          <p className="mt-0.5 text-sm text-fg-muted">
            {profile.analyzedGamesCount} analyzed of {profile.gamesCount} games
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={syncingMistakes}
            onClick={() => void handleOpenMistakePuzzles()}
          >
            Practice My Mistakes
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void loadInsights()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Empty analyzed-games guidance */}
      {profile.analyzedGamesCount === 0 && (
        <FeedbackBanner
          kind="info"
          action={
            <Link to="/scanner" className={buttonClasses({ variant: 'primary', size: 'xs' })}>
              Sync &amp; Analyze Games
            </Link>
          }
        >
          Sync your Lichess or Chess.com games and run the Phase 2 Engine Scanner to unlock your personal style profile, weakness clusters, and AI coaching report.
        </FeedbackBanner>
      )}

      {/* 1. Overall Rating Trend Headline Card (F3) */}
      <Card padding="lg" className="border-border-strong">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-control text-accent-text">
              <TrendIcon className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-fg">
                  Overall Rating Trend
                </h2>
                <span
                  className={`rounded-md border px-2 py-0.5 text-xs font-medium ${trendBadge.className}`}
                >
                  {trendBadge.label}
                </span>
              </div>
              <p className="mt-1 text-xs text-fg-muted">
                Pooled win-probability residual across all analyzed games, separate from
                your relative style profile.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-baseline gap-6 tabular-nums">
            <div>
              <div className="text-xs text-fg-muted">Pooled Residual</div>
              <div className="text-2xl font-semibold text-fg">
                {formatSignedPct(profile.overallTrend.pooledResidual)}
              </div>
            </div>
            <div>
              <div className="text-xs text-fg-muted">Elo Delta</div>
              <div className="text-2xl font-semibold text-fg">
                {formatSignedElo(profile.overallTrend.eloDelta)}
              </div>
            </div>
            <div>
              <div className="text-xs text-fg-muted">95% Credible Interval</div>
              <div className="text-sm font-medium text-fg-secondary">
                [{formatSignedPct(profile.overallTrend.ciLow)},{' '}
                {formatSignedPct(profile.overallTrend.ciHigh)}]
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* 3. Conversion Metrics */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card padding="md">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">
              Advantage Capitalization
            </h2>
            <span className="rounded-md border border-border bg-surface-control px-2 py-0.5 text-xs text-fg-muted">
              Eval &ge; +5
            </span>
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-4 tabular-nums">
            <div className="text-3xl font-semibold text-fg">
              {formatRate(profile.conversion.advantageCapitalization.rate)}
            </div>
            <div className="text-sm text-fg-secondary">
              {profile.conversion.advantageCapitalization.wins} wins /{' '}
              {profile.conversion.advantageCapitalization.games} games
            </div>
          </div>
        </Card>

        <Card padding="md">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">Resourcefulness</h2>
            <span className="rounded-md border border-border bg-surface-control px-2 py-0.5 text-xs text-fg-muted">
              Eval &le; -5
            </span>
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-4 tabular-nums">
            <div className="text-3xl font-semibold text-fg">
              {formatRate(profile.conversion.resourcefulness.rate)}
            </div>
            <div className="text-sm text-fg-secondary">
              {profile.conversion.resourcefulness.saved} saved /{' '}
              {profile.conversion.resourcefulness.games} games
            </div>
          </div>
        </Card>
      </div>

      {/* 2. Relative Style Profile (Fay-Herriot + Morris 1983 CIs) */}
      <Card padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-accent-text" aria-hidden="true" />
              <h2 className="text-base font-semibold text-fg">
                Relative Style Profile
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-fg-muted">
              Fay–Herriot empirical Bayes shrinkage with Morris (1983) 95% credible
              intervals relative to your personal baseline (0).
            </p>
          </div>
          <Select
            aria-label="Filter style profile by family"
            wrapperClassName="w-48"
            value={familyFilter}
            onChange={(e) => setFamilyFilter(e.target.value as FamilyFilter)}
          >
            {FAMILY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>

        <div className="mt-4 flex flex-col gap-3">
          {filteredCategories.length === 0 ? (
            <p className="rounded-xl border border-border bg-surface-control/30 px-4 py-6 text-center text-sm text-fg-muted">
              No style categories available for this filter yet.
            </p>
          ) : (
            filteredCategories.map((stat) => (
              <StyleIntervalBar
                key={`${stat.family}:${stat.category}`}
                stat={stat}
                maxAbs={maxAbsInterval}
              />
            ))
          )}
        </div>
      </Card>

      {/* 4. Weakness Clusters & Tag Quality (F6 + Live Precision) */}
      <Card padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-warn-text" aria-hidden="true" />
              <h2 className="text-base font-semibold text-fg">
                Weakness Clusters &amp; Tag Quality
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-fg-muted">
              Recurring mistake patterns, staggered training recurrence, and live tag
              precision.
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            disabled={syncingMistakes}
            onClick={() => void handleOpenMistakePuzzles()}
          >
            Train My Game Mistakes
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>

        {flagFeedback ? (
          <FeedbackBanner kind="info" compact className="mt-3">
            {flagFeedback}
          </FeedbackBanner>
        ) : null}

        {/* Top Weaknesses */}
        <div className="mt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Top Weaknesses
          </h3>
          {profile.topWeaknesses.length === 0 ? (
            <p className="mt-2 text-sm text-fg-muted">
              No weakness clusters recorded yet.
            </p>
          ) : (
            <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2">
              {profile.topWeaknesses.map((w) => (
                <div
                  key={w.tagId}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface-control/40 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-fg">
                          {formatIdentifier(w.tagId)}
                        </span>
                        {w.autoDisabled ? (
                          <span className="rounded-md border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-warn-text">
                            Auto-disabled
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 text-xs tabular-nums text-fg-secondary">
                        {w.count} mistakes &middot; Avg Win% drop:{' '}
                        <strong className="text-danger-text">
                          -{w.avgWinPctDrop.toFixed(1)}%
                        </strong>
                      </div>
                    </div>
                  </div>

                  {w.recentSampleIds.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {w.recentSampleIds.slice(0, 3).map((sampleId, idx) => {
                        const isFlagged = Boolean(flaggedSamples[sampleId]);
                        return (
                          <Button
                            key={sampleId}
                            size="xs"
                            variant={isFlagged ? 'ghost' : 'warn'}
                            disabled={isFlagged || flaggingId === sampleId}
                            onClick={() => void handleFlagSample(sampleId)}
                          >
                            <Flag className="h-3 w-3" aria-hidden="true" />
                            {isFlagged
                              ? `Flagged #${idx + 1}`
                              : w.recentSampleIds.length === 1
                                ? 'This tag is wrong'
                                : `This tag is wrong (#${idx + 1})`}
                          </Button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* North-Star Staggered Tag Recurrence & Live Precision */}
        <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Staggered Tag Recurrence (F6) */}
          <div className="rounded-xl border border-border bg-surface-control/30 p-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              Staggered Tag Recurrence (Trained vs. Untrained)
            </h3>
            {profile.tagRecurrence.length === 0 ? (
              <p className="mt-2 text-xs text-fg-muted">
                No recurrence telemetry available yet.
              </p>
            ) : (
              <div className="mt-2.5 flex flex-col gap-2">
                {profile.tagRecurrence.map((rec) => (
                  <div
                    key={rec.tagId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-fg">
                        {formatIdentifier(rec.tagId)}
                      </span>
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                          rec.trained
                            ? 'border-accent/35 bg-accent/15 text-accent-text'
                            : 'border-border bg-surface-control text-fg-muted'
                        }`}
                      >
                        {rec.trained ? 'Trained' : 'Not yet trained'}
                      </span>
                    </div>
                    <div className="tabular-nums text-fg-secondary">
                      <strong className="text-fg">
                        {rec.mistakesPer100Eligible.toFixed(1)}
                      </strong>{' '}
                      / 100 eligible ({rec.mistakeCount}/{rec.eligiblePositions})
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Tag Precision Observability */}
          <div className="rounded-xl border border-border bg-surface-control/30 p-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              Tag Precision Observability
            </h3>
            {profile.tagPrecision.length === 0 ? (
              <p className="mt-2 text-xs text-fg-muted">
                No tag precision telemetry recorded yet.
              </p>
            ) : (
              <div className="mt-2.5 flex flex-col gap-2">
                {profile.tagPrecision.map((prec) => {
                  const precisionPct = prec.livePrecision * 100;
                  const isLowPrecision = prec.autoDisabled || precisionPct < 70;
                  return (
                    <div
                      key={prec.tagId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-fg">
                          {formatIdentifier(prec.tagId)}
                        </span>
                        {isLowPrecision ? (
                          <span className="rounded-md border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-warn-text">
                            autoDisabled (&lt; 70%)
                          </span>
                        ) : null}
                      </div>
                      <div className="tabular-nums text-fg-secondary">
                        <strong
                          className={
                            isLowPrecision ? 'text-warn-text' : 'text-accent-text'
                          }
                        >
                          {precisionPct.toFixed(0)}%
                        </strong>{' '}
                        ({prec.flaggedWrong}/{prec.totalShown} flagged)
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* 5. Choice-Node Opening Recommendations */}
      <Card padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 text-accent-text" aria-hidden="true" />
              <h2 className="text-base font-semibold text-fg">
                Choice-Node Opening Recommendations
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-fg-muted">
              Matched to your style profile and daily SRS study capacity.
            </p>
          </div>
          {typeof recData?.theoryCapacity === 'number' ? (
            <div className="rounded-xl border border-border bg-surface-control px-3 py-1.5 text-xs tabular-nums">
              <span className="text-fg-muted">Theory Capacity: </span>
              <strong className="text-fg">
                {(recData.theoryCapacity * 100).toFixed(0)}%
              </strong>
            </div>
          ) : null}
        </div>

        {isBaselinePending ? (
          <FeedbackBanner kind="warn" compact className="mt-3">
            <span>
              <strong>Preregistered Baseline:</strong> Phase 0.5b population validation is
              pending. Recommendations reflect baseline priors until validated.
            </span>
          </FeedbackBanner>
        ) : null}

        {reviewSwitchNodes.length > 0 ? (
          <div className="mt-4 flex flex-col gap-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-warn-text">
              Review / Consider Switching
            </h3>
            {reviewSwitchNodes.map((rec) => (
              <div
                key={rec.node.id}
                className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangle
                      className="h-4 w-4 shrink-0 text-warn-text"
                      aria-hidden="true"
                    />
                    <span className="text-sm font-semibold text-fg">
                      {rec.node.name}
                    </span>
                    <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[11px] uppercase text-fg-muted">
                      {rec.node.color} &middot; {rec.node.eco}
                    </span>
                    <span className="rounded-md border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-warn-text">
                      Review / Consider Switching
                    </span>
                  </div>
                  <div className="text-xs tabular-nums text-fg-secondary">
                    Match {(rec.matchScore * 100).toFixed(0)}% &middot; Theory fit{' '}
                    {(rec.theoryFit * 100).toFixed(0)}%
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-fg-secondary">{rec.reason}</p>
                <p className="mt-1 font-mono text-[11px] text-fg-muted break-words">
                  Branch: {rec.node.branchKey} &middot; {rec.node.movesSan}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        <div className="mt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Recommended Choice Nodes
          </h3>
          {recommendedNodes.length === 0 ? (
            <p className="mt-2 text-sm text-fg-muted">
              No choice-node recommendations available yet. Analyze more games to unlock
              opening matches.
            </p>
          ) : (
            <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2">
              {recommendedNodes.map((rec) => (
                <div
                  key={rec.node.id}
                  className="rounded-xl border border-border bg-surface-control/40 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-fg">
                        {rec.node.name}
                      </span>
                      <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[11px] uppercase text-fg-muted">
                        {rec.node.color} &middot; {rec.node.eco}
                      </span>
                    </div>
                    <span className="rounded-md border border-accent/35 bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent-text">
                      Recommended
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-fg-secondary">{rec.reason}</p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-muted">
                    <span className="font-mono min-w-0 break-words">
                      {rec.node.branchKey}: {rec.node.movesSan}
                    </span>
                    <span className="tabular-nums">
                      Match {(rec.matchScore * 100).toFixed(0)}% &middot; Fit{' '}
                      {(rec.theoryFit * 100).toFixed(0)}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* 6. AI Coaching Report (A11 + F8) */}
      <Card padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-accent-text" aria-hidden="true" />
              <h2 className="text-base font-semibold text-fg">
                AI Coaching Report
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-fg-muted">
              Evidence-grounded claims and curated remediation checklists.
            </p>
          </div>
          <Button
            size="sm"
            variant="primary"
            disabled={coachLoading}
            onClick={() => void handleGenerateCoachReport()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${coachLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {coachLoading ? 'Generating...' : 'Generate / Refresh Coach Report'}
          </Button>
        </div>

        {coachError ? (
          <FeedbackBanner kind="error" compact className="mt-3">
            {coachError}
          </FeedbackBanner>
        ) : null}

        {!coachReport ? (
          <p className="mt-4 rounded-xl border border-border bg-surface-control/30 px-4 py-6 text-center text-sm text-fg-muted">
            Click &ldquo;Generate / Refresh Coach Report&rdquo; to synthesize claims and
            training remediations from your analyzed games.
          </p>
        ) : (
          <div className="mt-4 flex flex-col gap-5">
            {/* Provider & Fallback Transparency */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-control/40 px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-fg-muted">Provider:</span>
                <span className="rounded-md border border-border bg-surface px-2 py-0.5 font-medium text-fg">
                  {PROVIDER_LABELS[coachReport.provider]}
                </span>
              </div>
              <span className="text-fg-muted">
                Generated {new Date(coachReport.generatedAt).toLocaleString()}
              </span>
            </div>

            {coachReport.provider === 'template-fallback' ? (
              <FeedbackBanner kind="warn" compact>
                <span>
                  <strong>Template Fallback Active:</strong>{' '}
                  {coachReport.fallbackReason ??
                    'LLM coaching provider unavailable; showing deterministic template guidance.'}
                </span>
              </FeedbackBanner>
            ) : null}

            {/* Evidence-grounded claims */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                Coaching Claims
              </h3>
              {coachReport.claims.length === 0 ? (
                <p className="mt-2 text-sm text-fg-muted">
                  No coaching claims generated.
                </p>
              ) : (
                <div className="mt-2 flex flex-col gap-2.5">
                  {coachReport.claims.map((claim, idx) => {
                    const sev = SEVERITY_BADGES[claim.severity];
                    return (
                      <div
                        key={`${claim.tagId}-${idx}`}
                        className="rounded-xl border border-border bg-surface-control/40 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${sev.className}`}
                            >
                              {sev.label}
                            </span>
                            <span className="text-sm font-medium text-fg">
                              {formatIdentifier(claim.tagId)}
                            </span>
                          </div>
                          <span className="text-xs tabular-nums text-fg-muted">
                            {claim.evidenceIds.length} evidence{' '}
                            {claim.evidenceIds.length === 1 ? 'sample' : 'samples'}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm text-fg-secondary">
                          {claim.summary}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Curated Remediations */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                Curated Remediations
              </h3>
              {coachReport.remediations.length === 0 ? (
                <p className="mt-2 text-sm text-fg-muted">
                  No remediations available.
                </p>
              ) : (
                <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {coachReport.remediations.map((rem, idx) => (
                    <div
                      key={`${rem.tagId}-${idx}`}
                      className="rounded-xl border border-border bg-surface-control/40 p-3"
                    >
                      <div className="flex items-center gap-2">
                        <BookOpen
                          className="h-4 w-4 shrink-0 text-accent-text"
                          aria-hidden="true"
                        />
                        <h4 className="text-sm font-semibold text-fg">
                          {rem.title}
                        </h4>
                      </div>
                      <p className="mt-1.5 text-xs text-fg-secondary">
                        {rem.lesson}
                      </p>
                      {rem.checklist.length > 0 ? (
                        <ul className="mt-2.5 flex flex-col gap-1.5">
                          {rem.checklist.map((item, cIdx) => (
                            <li
                              key={cIdx}
                              className="flex items-start gap-1.5 text-xs text-fg"
                            >
                              <CheckCircle2
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-text"
                                aria-hidden="true"
                              />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
