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
import {
  Badge,
  type BadgeTone,
  BentoGrid,
  BentoItem,
  Button,
  buttonClasses,
  DataList,
  DataRow,
  FeedbackBanner,
  PageHeader,
  Panel,
  Section,
  Select,
  Skeleton,
  Stat,
  StatBand,
} from '../components/ui';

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
  { label: string; tone: BadgeTone }
> = {
  outperforming: { label: 'Outperforming', tone: 'accent' },
  underperforming: { label: 'Underperforming', tone: 'danger' },
  on_rating: { label: 'On Rating', tone: 'neutral' },
};

const STYLE_BADGES: Record<
  StyleCategoryStat['status'],
  { label: string; tone: BadgeTone; barColor: string }
> = {
  strength: { label: 'Strength', tone: 'accent', barColor: 'bg-success-text' },
  weakness: { label: 'Weakness', tone: 'danger', barColor: 'bg-danger-text' },
  neutral: { label: 'Neutral', tone: 'neutral', barColor: 'bg-fg-muted' },
};

const SEVERITY_BADGES: Record<CoachClaim['severity'], { label: string; tone: BadgeTone }> = {
  high: { label: 'High', tone: 'danger' },
  medium: { label: 'Medium', tone: 'warn' },
  low: { label: 'Low', tone: 'info' },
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

const IDENTIFIER_LABELS: Record<string, string> = {
  iqp: 'IQP',
  kid_chain: 'KID Chain',
  french_chain: 'French Chain',
  carlsbad: 'Carlsbad',
  hanging_pawns: 'Hanging Pawns',
  slav: 'Slav',
  maroczy: 'Maroczy Bind',
  open_sicilian: 'Open Sicilian',
  symmetrical: 'Symmetrical',
  benoni: 'Benoni',
  mate_in_le_3: 'Mate in ≤3',
  uncastled_king_open_center_after_10: 'Uncastled King (Open Center)',
  hanging_piece: 'Hanging Piece',
  back_rank_mate: 'Back-Rank Mate',
  discovered_attack: 'Discovered Attack',
  trapped_piece: 'Trapped Piece',
  isolated_pawn_created: 'Isolated Pawn Created',
  doubled_pawns_created: 'Doubled Pawns Created',
  passed_pawn_allowed: 'Passed Pawn Allowed',
  king_shelter_degradation: 'King Shelter Degradation',
  mobility_collapse: 'Mobility Collapse',
  pawn_structure_damage: 'Pawn Structure Damage',
  outpost_conceded: 'Outpost Conceded',
  open_file_conceded: 'Open File Conceded',
};

function formatIdentifier(raw: string): string {
  const mapped = IDENTIFIER_LABELS[raw];
  if (mapped) return mapped;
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
    <div className="px-4 py-3 style-editorial:px-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-fg">
            {formatIdentifier(stat.category)}
          </span>
          <Badge tone="neutral" size="xs">
            {FAMILY_LABELS[stat.family]}
          </Badge>
          <Badge tone={styleMeta.tone} size="xs">
            {styleMeta.label}
          </Badge>
        </div>
        <div className="flex items-center gap-3 text-xs tabular-nums style-console:om-mono text-fg-secondary">
          <span>
            Delta:{' '}
            <strong className="text-fg">
              {formatSignedPct(stat.relativeDelta)}
            </strong>
          </span>
          <span>({formatSignedElo(stat.eloEquivalent)})</span>
          <span className="text-fg-muted">
            {stat.games} {stat.games === 1 ? 'game' : 'games'}
          </span>
        </div>
      </div>

      {/* Horizontal CI bar centered at personal baseline 0 */}
      <div className="mt-2.5">
        <div
          className="relative h-4 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none bg-surface-control"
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
            className={`absolute top-1.5 h-1 rounded-full opacity-75 ${styleMeta.barColor}`}
            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          />
          {/* Point estimate */}
          <div
            aria-hidden="true"
            className={`absolute top-0.5 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-surface ${styleMeta.barColor}`}
            style={{ left: `${pointPct}%` }}
          />
        </div>
        <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums style-console:om-mono text-fg-muted">
          <span>
            CI: [{formatSignedPct(stat.ciLow)}, {formatSignedPct(stat.ciHigh)}]
          </span>
          <span>Baseline 0</span>
        </div>
      </div>
    </div>
  );
}

function InsightsSkeleton() {
  return (
    <div className="flex w-full flex-col gap-6 style-console:gap-3">
      <div className="flex items-center justify-between">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-9 w-32" />
      </div>
      <Skeleton className="h-28 w-full rounded-panel" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Skeleton className="h-56 lg:col-span-8 rounded-panel" />
        <Skeleton className="h-56 lg:col-span-4 rounded-panel" />
      </div>
      <Skeleton className="h-48 w-full rounded-panel" />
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
    <div className="om-enter flex w-full flex-col gap-8 style-editorial:gap-12 style-console:gap-4">
      {/* Analyst Report PageHeader */}
      <PageHeader
        title="Player Insights"
        description={`${profile.analyzedGamesCount} analyzed of ${profile.gamesCount} games`}
        actions={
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
            <Button size="sm" variant="outline" onClick={() => void loadInsights()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        }
      />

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
          Sync your Lichess or Chess.com games and run the Phase 2 Engine Scanner to unlock your
          personal style profile, weakness clusters, and AI coaching report.
        </FeedbackBanner>
      )}

      {/* Headline Key Metrics StatBand + Overall Trend */}
      <Panel emphasis="hero" padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 style-editorial:px-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <TrendIcon className="h-4 w-4 shrink-0 text-accent-text" aria-hidden="true" />
            <h2 className="om-display text-sm sm:text-base text-fg">Overall Rating Trend</h2>
            <Badge tone={trendBadge.tone} size="sm">
              {trendBadge.label}
            </Badge>
          </div>
          <span className="text-xs text-fg-muted tabular-nums style-console:om-mono">
            95% Credible Interval: [{formatSignedPct(profile.overallTrend.ciLow)},{' '}
            {formatSignedPct(profile.overallTrend.ciHigh)}]
          </span>
        </div>

        <StatBand
          columns={4}
          className="style-studio:border-0 style-studio:bg-transparent style-studio:shadow-none style-editorial:border-t-0 style-arena:border-0 style-arena:bg-transparent"
        >
          <Stat
            label="Pooled Residual"
            value={formatSignedPct(profile.overallTrend.pooledResidual)}
          />
          <Stat
            label="Elo Delta"
            value={formatSignedElo(profile.overallTrend.eloDelta)}
            tone={
              profile.overallTrend.status === 'outperforming'
                ? 'accent'
                : profile.overallTrend.status === 'underperforming'
                  ? 'danger'
                  : 'default'
            }
          />
          <Stat
            label="Advantage Capitalization"
            value={formatRate(profile.conversion.advantageCapitalization.rate)}
            hint={`${profile.conversion.advantageCapitalization.wins}/${profile.conversion.advantageCapitalization.games} (≥ +5)`}
          />
          <Stat
            label="Resourcefulness"
            value={formatRate(profile.conversion.resourcefulness.rate)}
            hint={`${profile.conversion.resourcefulness.saved}/${profile.conversion.resourcefulness.games} (≤ −5)`}
          />
        </StatBand>
      </Panel>

      {/* 01 Relative Style Profile (8/4 Main + Marginalia) */}
      <Section
        index="01"
        title="Relative Style Profile"
        description="Fay–Herriot empirical Bayes shrinkage with Morris (1983) 95% credible intervals relative to your personal baseline (0)."
        actions={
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
        }
      >
        <BentoGrid gap="md">
          <BentoItem span={{ base: 12, lg: 8 }}>
            <Panel emphasis="default" padding="none" className="divide-y divide-border">
              {filteredCategories.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-fg-muted">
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
            </Panel>
          </BentoItem>

          <BentoItem span={{ base: 12, lg: 4 }}>
            <Panel emphasis="flat" padding="md" className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-fg">
                <BarChart3 className="h-4 w-4 text-accent-text" aria-hidden="true" />
                <span>Conversion &amp; Baseline Notes</span>
              </div>
              <p className="text-xs text-fg-muted leading-relaxed">
                Pooled win-probability residual across all analyzed games, separate from your
                relative style profile.
              </p>
              <div className="divide-y divide-border border-t border-border text-xs">
                <div className="flex items-center justify-between py-2">
                  <span className="text-fg-muted">Advantage Capitalization (Eval &ge; +5)</span>
                  <span className="font-semibold tabular-nums text-fg">
                    {profile.conversion.advantageCapitalization.wins} wins /{' '}
                    {profile.conversion.advantageCapitalization.games}{' '}
                    {profile.conversion.advantageCapitalization.games === 1 ? 'game' : 'games'}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-fg-muted">Resourcefulness (Eval &le; -5)</span>
                  <span className="font-semibold tabular-nums text-fg">
                    {profile.conversion.resourcefulness.saved} saved /{' '}
                    {profile.conversion.resourcefulness.games}{' '}
                    {profile.conversion.resourcefulness.games === 1 ? 'game' : 'games'}
                  </span>
                </div>
              </div>
            </Panel>
          </BentoItem>
        </BentoGrid>
      </Section>

      {/* 02 Weakness Clusters & Tag Quality (8/4 Main + Marginalia) */}
      <Section
        index="02"
        title="Weakness Clusters & Tag Quality"
        description="Recurring mistake patterns, staggered training recurrence, and live tag precision."
        actions={
          <Button
            variant="primary"
            size="sm"
            disabled={syncingMistakes}
            onClick={() => void handleOpenMistakePuzzles()}
          >
            Train My Game Mistakes
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        }
      >
        {flagFeedback ? (
          <FeedbackBanner kind="info" compact>
            {flagFeedback}
          </FeedbackBanner>
        ) : null}

        <BentoGrid gap="md">
          {/* Main 8 cols: Ranked Top Weaknesses */}
          <BentoItem span={{ base: 12, lg: 8 }}>
            <Panel emphasis="default" padding="none">
              <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 style-editorial:px-0">
                <ShieldAlert className="h-4 w-4 text-warn-text" aria-hidden="true" />
                <h3 className="om-eyebrow">Top Weaknesses</h3>
              </div>
              {profile.topWeaknesses.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-fg-muted">
                  No weakness clusters recorded yet.
                </p>
              ) : (
                <DataList className="style-console:border-0">
                  {profile.topWeaknesses.map((w, rankIdx) => {
                    const severityTone: BadgeTone =
                      w.avgWinPctDrop >= 25 ? 'danger' : w.avgWinPctDrop >= 15 ? 'warn' : 'info';
                    return (
                      <DataRow
                        key={w.tagId}
                        leading={
                          <span
                            aria-hidden="true"
                            className="om-mono text-xs font-semibold text-fg-muted w-5 text-right inline-block"
                          >
                            {String(rankIdx + 1).padStart(2, '0')}
                          </span>
                        }
                        title={
                          <span className="flex flex-wrap items-center gap-2">
                            <span>{formatIdentifier(w.tagId)}</span>
                            <Badge tone={severityTone} size="xs">
                              -{w.avgWinPctDrop.toFixed(1)}% avg
                            </Badge>
                            {w.autoDisabled ? (
                              <Badge tone="warn" size="xs">
                                Auto-disabled
                              </Badge>
                            ) : null}
                          </span>
                        }
                        subtitle={
                          <span className="tabular-nums">
                            {w.count} mistakes &middot; Avg Win% drop:{' '}
                            <strong className="text-danger-text">
                              -{w.avgWinPctDrop.toFixed(1)}%
                            </strong>
                          </span>
                        }
                        trailing={
                          w.recentSampleIds.length > 0 ? (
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
                          ) : undefined
                        }
                      />
                    );
                  })}
                </DataList>
              )}
            </Panel>
          </BentoItem>

          {/* Marginalia 4 cols: Recurrence & Precision Telemetry */}
          <BentoItem span={{ base: 12, lg: 4 }}>
            <div className="space-y-4">
              <Panel emphasis="flat" padding="md" className="space-y-2.5">
                <h3 className="om-eyebrow">
                  Staggered Tag Recurrence (Trained vs. Untrained)
                </h3>
                {profile.tagRecurrence.length === 0 ? (
                  <p className="text-xs text-fg-muted">No recurrence telemetry available yet.</p>
                ) : (
                  <div className="divide-y divide-border text-xs">
                    {profile.tagRecurrence.map((rec) => (
                      <div
                        key={rec.tagId}
                        className="flex items-center justify-between gap-2 py-2"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-medium text-fg truncate">
                            {formatIdentifier(rec.tagId)}
                          </span>
                          <Badge tone={rec.trained ? 'accent' : 'neutral'} size="xs">
                            {rec.trained ? 'Trained' : 'Not yet trained'}
                          </Badge>
                        </div>
                        <div className="tabular-nums style-console:om-mono text-fg-secondary shrink-0">
                          <strong className="text-fg">
                            {rec.mistakesPer100Eligible.toFixed(1)}
                          </strong>{' '}
                          / 100 ({rec.mistakeCount}/{rec.eligiblePositions})
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>

              <Panel emphasis="flat" padding="md" className="space-y-2.5">
                <h3 className="om-eyebrow">Tag Precision Observability</h3>
                {profile.tagPrecision.length === 0 ? (
                  <p className="text-xs text-fg-muted">
                    No tag precision telemetry recorded yet.
                  </p>
                ) : (
                  <div className="divide-y divide-border text-xs">
                    {profile.tagPrecision.map((prec) => {
                      const precisionPct = prec.livePrecision * 100;
                      const isLowPrecision = prec.autoDisabled || precisionPct < 70;
                      return (
                        <div
                          key={prec.tagId}
                          className="flex items-center justify-between gap-2 py-2"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-medium text-fg truncate">
                              {formatIdentifier(prec.tagId)}
                            </span>
                            {isLowPrecision ? (
                              <Badge tone="warn" size="xs">
                                autoDisabled (&lt; 70%)
                              </Badge>
                            ) : null}
                          </div>
                          <div className="tabular-nums style-console:om-mono text-fg-secondary shrink-0">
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
              </Panel>
            </div>
          </BentoItem>
        </BentoGrid>
      </Section>

      {/* 03 Choice-Node Opening Recommendations */}
      <Section
        index="03"
        title="Choice-Node Opening Recommendations"
        description="Matched to your style profile and daily SRS study capacity."
        actions={
          typeof recData?.theoryCapacity === 'number' ? (
            <Badge tone="neutral" size="sm">
              Theory Capacity: {(recData.theoryCapacity * 100).toFixed(0)}%
            </Badge>
          ) : undefined
        }
      >
        {isBaselinePending ? (
          <FeedbackBanner kind="warn" compact>
            <span>
              <strong>Preregistered Baseline:</strong> Phase 0.5b population validation is pending.
              Recommendations reflect baseline priors until validated.
            </span>
          </FeedbackBanner>
        ) : null}

        <Panel emphasis="default" padding="md" className="space-y-5">
          {reviewSwitchNodes.length > 0 ? (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 om-eyebrow text-warn-text">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Review / Consider Switching</span>
              </div>
              <DataList>
                {reviewSwitchNodes.map((rec) => (
                  <DataRow
                    key={rec.node.id}
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{rec.node.name}</span>
                        <Badge tone="neutral" size="xs">
                          {rec.node.color} &middot; {rec.node.eco}
                        </Badge>
                        <Badge tone="warn" size="xs">
                          Review / Consider Switching
                        </Badge>
                      </span>
                    }
                    subtitle={
                      <span className="block space-y-1">
                        <span className="block text-fg-secondary">{rec.reason}</span>
                        <span className="block om-mono text-[11px] text-fg-muted break-words">
                          Branch: {rec.node.branchKey} &middot; {rec.node.movesSan}
                        </span>
                      </span>
                    }
                    meta={`Match ${(rec.matchScore * 100).toFixed(0)}% · Theory fit ${(rec.theoryFit * 100).toFixed(0)}%`}
                  />
                ))}
              </DataList>
            </div>
          ) : null}

          <div className="space-y-2.5">
            <div className="flex items-center gap-1.5 om-eyebrow">
              <Compass className="h-3.5 w-3.5 text-accent-text" aria-hidden="true" />
              <span>Recommended Choice Nodes</span>
            </div>
            {recommendedNodes.length === 0 ? (
              <p className="text-sm text-fg-muted py-4">
                No choice-node recommendations available yet. Analyze more games to unlock opening
                matches.
              </p>
            ) : (
              <DataList>
                {recommendedNodes.map((rec) => (
                  <DataRow
                    key={rec.node.id}
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{rec.node.name}</span>
                        <Badge tone="neutral" size="xs">
                          {rec.node.color} &middot; {rec.node.eco}
                        </Badge>
                        <Badge tone="accent" size="xs">
                          Recommended
                        </Badge>
                      </span>
                    }
                    subtitle={
                      <span className="block space-y-1">
                        <span className="block text-fg-secondary">{rec.reason}</span>
                        <span className="block om-mono text-[11px] text-fg-muted break-words">
                          {rec.node.branchKey}: {rec.node.movesSan}
                        </span>
                      </span>
                    }
                    meta={`Match ${(rec.matchScore * 100).toFixed(0)}% · Fit ${(rec.theoryFit * 100).toFixed(0)}%`}
                    tocLeader
                  />
                ))}
              </DataList>
            )}
          </div>
        </Panel>
      </Section>

      {/* 04 AI Coaching Report (Editorial reading measure <= 68ch, 1.6 line-height) */}
      <Section
        index="04"
        title="AI Coaching Report"
        description="Evidence-grounded claims and curated remediation checklists."
        actions={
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
        }
      >
        {coachError ? (
          <FeedbackBanner kind="error" compact>
            {coachError}
          </FeedbackBanner>
        ) : null}

        <Panel emphasis="default" padding="lg">
          {!coachReport ? (
            <div className="flex flex-col items-center justify-center py-8 text-center space-y-2">
              <Sparkles className="h-6 w-6 text-accent-text" aria-hidden="true" />
              <p className="max-w-[56ch] text-sm text-fg-muted leading-relaxed">
                Click &ldquo;Generate / Refresh Coach Report&rdquo; to synthesize claims and
                training remediations from your analyzed games.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Provider & Fallback Transparency */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-fg-muted">Provider:</span>
                  <Badge tone="neutral" size="sm">
                    {PROVIDER_LABELS[coachReport.provider]}
                  </Badge>
                </div>
                <span className="text-fg-muted tabular-nums style-console:om-mono">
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
              <div className="space-y-3">
                <h3 className="om-eyebrow">Coaching Claims</h3>
                {coachReport.claims.length === 0 ? (
                  <p className="text-sm text-fg-muted">No coaching claims generated.</p>
                ) : (
                  <DataList>
                    {coachReport.claims.map((claim, idx) => {
                      const sev = SEVERITY_BADGES[claim.severity];
                      return (
                        <DataRow
                          key={`${claim.tagId}-${idx}`}
                          leading={
                            <Badge tone={sev.tone} size="xs">
                              {sev.label}
                            </Badge>
                          }
                          title={formatIdentifier(claim.tagId)}
                          subtitle={
                            <span className="block max-w-[68ch] text-sm leading-[1.6] text-fg-secondary pt-1">
                              {claim.summary}
                            </span>
                          }
                          meta={`${claim.evidenceIds.length} evidence ${claim.evidenceIds.length === 1 ? 'sample' : 'samples'}`}
                        />
                      );
                    })}
                  </DataList>
                )}
              </div>

              {/* Curated Remediations */}
              <div className="space-y-3 pt-2 border-t border-border">
                <h3 className="om-eyebrow">Curated Remediations</h3>
                {coachReport.remediations.length === 0 ? (
                  <p className="text-sm text-fg-muted">No remediations available.</p>
                ) : (
                  <div className="divide-y divide-border">
                    {coachReport.remediations.map((rem, idx) => (
                      <article key={`${rem.tagId}-${idx}`} className="py-4 first:pt-1 last:pb-0">
                        <div className="flex items-center gap-2">
                          <BookOpen
                            className="h-4 w-4 shrink-0 text-accent-text"
                            aria-hidden="true"
                          />
                          <h4 className="om-display text-base text-fg">{rem.title}</h4>
                        </div>
                        <p className="mt-1.5 max-w-[68ch] text-sm leading-[1.6] text-fg-secondary">
                          {rem.lesson}
                        </p>
                        {rem.checklist.length > 0 ? (
                          <ul className="mt-3 max-w-[68ch] space-y-1.5">
                            {rem.checklist.map((item, cIdx) => (
                              <li
                                key={cIdx}
                                className="flex items-start gap-2 text-xs leading-relaxed text-fg"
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
                      </article>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </Panel>
      </Section>
    </div>
  );
}
