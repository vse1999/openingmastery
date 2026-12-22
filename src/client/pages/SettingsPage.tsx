import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Download, Loader2 } from 'lucide-react';
import type {
  AppSettings,
  BoardTheme,
  DesignStyle,
  PieceTheme,
  ReviewStartMode,
  SiteTheme,
} from '@shared/types';
import { api } from '../api/client';
import { ChessBoard } from '../components/ChessBoard';
import { DesignStyleCards, SiteThemeCards } from '../components/ThemePicker';
import {
  Badge,
  BentoGrid,
  BentoItem,
  BoardFrame,
  Button,
  Divider,
  FeedbackBanner,
  PageHeader,
  Panel,
  Section,
  Select,
} from '../components/ui';
import { useSettings } from '../hooks/useSettings';

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || raw.trim() === '') return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

const SECTION_ANCHORS = [
  { id: 'design-style', label: 'Design Style', index: '01' },
  { id: 'site-theme', label: 'Site Theme', index: '02' },
  { id: 'board-interface', label: 'Board & Interface', index: '03' },
  { id: 'training', label: 'Training & Spaced Repetition', index: '04' },
];

export function SettingsPage() {
  const {
    settings,
    loaded,
    patchSettings,
    setSiteTheme,
    setDesignStyle,
    toggleDarkMode,
  } = useSettings();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [dailyReviewLimitInput, setDailyReviewLimitInput] = useState(
    String(settings.dailyReviewLimit),
  );
  const [newLinesPerDayInput, setNewLinesPerDayInput] = useState(String(settings.newLinesPerDay));
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const syncedOnLoadRef = useRef(false);
  const dirtyRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const limitSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLimitPatchRef = useRef<{ dailyReviewLimit?: number; newLinesPerDay?: number }>({});
  const patchSettingsRef = useRef(patchSettings);
  patchSettingsRef.current = patchSettings;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (limitSaveTimerRef.current) {
        clearTimeout(limitSaveTimerRef.current);
        limitSaveTimerRef.current = null;
        const pending = pendingLimitPatchRef.current;
        if (Object.keys(pending).length > 0) {
          pendingLimitPatchRef.current = {};
          void patchSettingsRef.current(pending).catch(() => {});
        }
      }
    };
  }, []);

  useEffect(() => {
    if (loaded && !syncedOnLoadRef.current) {
      syncedOnLoadRef.current = true;
      if (!dirtyRef.current) {
        setDraft(settings);
        setDailyReviewLimitInput(String(settings.dailyReviewLimit));
        setNewLinesPerDayInput(String(settings.newLinesPerDay));
      }
    }
  }, [loaded, settings]);

  useEffect(() => {
    setDraft((prev) =>
      prev.darkMode === settings.darkMode &&
      prev.siteTheme === settings.siteTheme &&
      prev.designStyle === settings.designStyle
        ? prev
        : {
            ...prev,
            darkMode: settings.darkMode,
            siteTheme: settings.siteTheme,
            designStyle: settings.designStyle,
          },
    );
  }, [settings.darkMode, settings.siteTheme, settings.designStyle]);

  const showSavedToast = useCallback(() => {
    dirtyRef.current = false;
    setSavedToast(true);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setSavedToast(false), 2000);
  }, []);

  const handlePatch = useCallback(
    async (patch: Partial<AppSettings>) => {
      setError(null);
      setSaving(true);
      try {
        await patchSettings(patch);
        showSavedToast();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to update setting');
      } finally {
        setSaving(false);
      }
    },
    [patchSettings, showSavedToast],
  );

  const scheduleLimitPatch = useCallback(
    (patch: { dailyReviewLimit?: number; newLinesPerDay?: number }) => {
      pendingLimitPatchRef.current = { ...pendingLimitPatchRef.current, ...patch };
      if (limitSaveTimerRef.current) clearTimeout(limitSaveTimerRef.current);
      limitSaveTimerRef.current = setTimeout(() => {
        limitSaveTimerRef.current = null;
        const next = pendingLimitPatchRef.current;
        pendingLimitPatchRef.current = {};
        if (Object.keys(next).length > 0) {
          setDraft((prev) => ({ ...prev, ...next }));
          void handlePatch(next);
        }
      }, 450);
    },
    [handlePatch],
  );

  const flushLimitPatch = useCallback(
    (patch: { dailyReviewLimit?: number; newLinesPerDay?: number }) => {
      if (limitSaveTimerRef.current) {
        clearTimeout(limitSaveTimerRef.current);
        limitSaveTimerRef.current = null;
      }
      const next = { ...pendingLimitPatchRef.current, ...patch };
      pendingLimitPatchRef.current = {};
      if (Object.keys(next).length > 0) {
        setDraft((prev) => ({ ...prev, ...next }));
        void handlePatch(next);
      }
    },
    [handlePatch],
  );

  const handleDesignStyleChange = async (designStyle: DesignStyle) => {
    setError(null);
    dirtyRef.current = true;
    setSaving(true);
    setDraft((prev) => ({ ...prev, designStyle }));
    try {
      await setDesignStyle(designStyle);
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update design style');
    } finally {
      setSaving(false);
    }
  };

  const handleSiteThemeChange = async (siteTheme: SiteTheme) => {
    setError(null);
    dirtyRef.current = true;
    setSaving(true);
    setDraft((prev) => ({ ...prev, siteTheme, darkMode: siteTheme !== 'light' }));
    try {
      await setSiteTheme(siteTheme);
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update site theme');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleDarkMode = async () => {
    setError(null);
    dirtyRef.current = true;
    setSaving(true);
    try {
      await toggleDarkMode();
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle dark mode');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="om-enter space-y-6 style-editorial:space-y-10 style-console:space-y-4">
      <PageHeader
        title="Settings"
        description="Changes save automatically. Configure training limits, board appearance, and audio."
        actions={
          <Badge
            tone={savedToast ? 'accent' : 'neutral'}
            size="sm"
            className="shrink-0 whitespace-nowrap py-1.5 px-3 gap-1.5"
            aria-live="polite"
          >
            {saving ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Saving…</span>
              </>
            ) : savedToast ? (
              <>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Saved</span>
              </>
            ) : (
              <span>All changes saved</span>
            )}
          </Badge>
        }
      />

      {error && <FeedbackBanner kind="error">{error}</FeedbackBanner>}

      <BentoGrid gap="lg">
        {/* Sticky Left Section Index (desktop layout aid) */}
        <BentoItem span={{ base: 12, lg: 3 }} className="hidden lg:block">
          <nav
            aria-label="Settings sections"
            className="sticky top-[calc(var(--om-shell-top-h)+1.5rem)] space-y-1"
          >
            <div className="om-eyebrow px-2.5 pb-2">Sections</div>
            {SECTION_ANCHORS.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                className="flex items-center gap-2.5 rounded-control px-2.5 py-2 text-xs font-medium text-fg-muted hover:bg-surface-control/60 hover:text-fg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <span aria-hidden="true" className="om-mono text-[10px] text-fg-muted/70">
                  {item.index}
                </span>
                <span className="truncate">{item.label}</span>
              </a>
            ))}
          </nav>
        </BentoItem>

        {/* Right Column: Grouped Sections */}
        <BentoItem span={{ base: 12, lg: 9 }}>
          <div className="space-y-10 style-editorial:space-y-12 style-console:space-y-5">
            {/* 01 Design Style */}
            <Section
              id="design-style"
              index="01"
              title="Design Style"
              description="Switch layout architecture, surfaces, and typography independently of color theme"
            >
              <Panel emphasis="hero" padding="md">
                <DesignStyleCards
                  value={settings.designStyle}
                  onChange={(style) => void handleDesignStyleChange(style)}
                />
              </Panel>
            </Section>

            {/* 02 Site Theme */}
            <Section
              id="site-theme"
              index="02"
              title="Site Theme"
              description="Choose a dark palette or switch to Light mode"
            >
              <Panel emphasis="default" padding="md">
                <SiteThemeCards
                  value={settings.siteTheme}
                  onChange={(theme) => void handleSiteThemeChange(theme)}
                />
              </Panel>
            </Section>

            {/* 03 Board & Interface */}
            <Section id="board-interface" index="03" title="Board & Interface">
              <BentoGrid gap="md">
                <BentoItem span={{ base: 12, md: 7 }}>
                  <Panel emphasis="default" padding="none" className="divide-y divide-border">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3.5 style-editorial:px-0">
                      <span className="text-sm font-medium text-fg">Board theme</span>
                      <div className="w-full sm:w-44">
                        <Select
                          aria-label="Board theme"
                          value={draft.boardTheme}
                          onChange={(e) => {
                            const boardTheme = e.target.value as BoardTheme;
                            dirtyRef.current = true;
                            setDraft((prev) => ({ ...prev, boardTheme }));
                            void handlePatch({ boardTheme });
                          }}
                        >
                          <option value="brown">Brown</option>
                          <option value="blue">Blue</option>
                          <option value="green">Green</option>
                          <option value="slate">Slate</option>
                        </Select>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3.5 style-editorial:px-0">
                      <span className="text-sm font-medium text-fg">Piece theme</span>
                      <div className="w-full sm:w-44">
                        <Select
                          aria-label="Piece theme"
                          value={draft.pieceTheme}
                          onChange={(e) => {
                            const pieceTheme = e.target.value as PieceTheme;
                            dirtyRef.current = true;
                            setDraft((prev) => ({ ...prev, pieceTheme }));
                            void handlePatch({ pieceTheme });
                          }}
                        >
                          <option value="cburnett">CBurnett</option>
                          <option value="merida">Merida</option>
                          <option value="alpha">Alpha</option>
                          <option value="neo">Neo</option>
                        </Select>
                      </div>
                    </div>

                    <label className="flex items-center justify-between gap-4 px-4 py-3.5 style-editorial:px-0 hover:bg-surface-subtle/60 transition-colors cursor-pointer">
                      <span className="text-sm font-medium text-fg">Move sounds</span>
                      <input
                        type="checkbox"
                        checked={draft.soundEnabled}
                        onChange={(e) => {
                          const soundEnabled = e.target.checked;
                          dirtyRef.current = true;
                          setDraft((prev) => ({ ...prev, soundEnabled }));
                          void handlePatch({ soundEnabled });
                        }}
                        className="h-4 w-4 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 px-4 py-3.5 style-editorial:px-0 hover:bg-surface-subtle/60 transition-colors cursor-pointer">
                      <span className="text-sm font-medium text-fg">Show board coordinates</span>
                      <input
                        type="checkbox"
                        checked={draft.showCoordinates}
                        onChange={(e) => {
                          const showCoordinates = e.target.checked;
                          dirtyRef.current = true;
                          setDraft((prev) => ({ ...prev, showCoordinates }));
                          void handlePatch({ showCoordinates });
                        }}
                        className="h-4 w-4 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 px-4 py-3.5 style-editorial:px-0 hover:bg-surface-subtle/60 transition-colors cursor-pointer">
                      <span className="text-sm font-medium text-fg">Haptic feedback (mobile)</span>
                      <input
                        type="checkbox"
                        checked={draft.hapticsEnabled}
                        onChange={(e) => {
                          const hapticsEnabled = e.target.checked;
                          dirtyRef.current = true;
                          setDraft((prev) => ({ ...prev, hapticsEnabled }));
                          void handlePatch({ hapticsEnabled });
                        }}
                        className="h-4 w-4 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 px-4 py-3.5 style-editorial:px-0 hover:bg-surface-subtle/60 transition-colors cursor-pointer">
                      <span className="text-sm font-medium text-fg">Dark mode</span>
                      <input
                        type="checkbox"
                        checked={draft.darkMode}
                        onChange={() => void handleToggleDarkMode()}
                        className="h-4 w-4 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                      />
                    </label>
                  </Panel>
                </BentoItem>

                <BentoItem span={{ base: 12, md: 5 }}>
                  <div className="flex flex-col items-center justify-center h-full">
                    <div className="w-full max-w-[240px]">
                      <BoardFrame caption="Live Board Preview">
                        <ChessBoard
                          fen="r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"
                          interactive={false}
                        />
                      </BoardFrame>
                    </div>
                  </div>
                </BentoItem>
              </BentoGrid>
            </Section>

            <Divider className="style-editorial:hidden" />

            {/* 04 Training & Spaced Repetition */}
            <Section id="training" index="04" title="Training & Spaced Repetition">
              <Panel emphasis="default" padding="none" className="divide-y divide-border">
                <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <span className="space-y-0.5 min-w-0">
                    <span className="block text-sm font-medium text-fg">Daily review limit</span>
                    <span className="block text-xs text-fg-muted">
                      Maximum due lines queued per Review session (1–500).
                    </span>
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={dailyReviewLimitInput}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      const val = e.target.value;
                      setDailyReviewLimitInput(val);
                      if (val.trim() !== '') {
                        const clamped = clampInt(val, 1, 500, draft.dailyReviewLimit);
                        scheduleLimitPatch({ dailyReviewLimit: clamped });
                      }
                    }}
                    onBlur={() => {
                      const clamped = clampInt(
                        dailyReviewLimitInput,
                        1,
                        500,
                        draft.dailyReviewLimit,
                      );
                      setDailyReviewLimitInput(String(clamped));
                      if (
                        clamped !== draft.dailyReviewLimit ||
                        clamped !== settings.dailyReviewLimit ||
                        pendingLimitPatchRef.current.dailyReviewLimit !== undefined
                      ) {
                        flushLimitPatch({ dailyReviewLimit: clamped });
                      }
                    }}
                    className="w-full sm:w-28 rounded-control border border-border-strong bg-surface-control px-3 py-1.5 text-sm tabular-nums style-console:om-mono text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  />
                </label>

                <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <span className="space-y-0.5 min-w-0">
                    <span className="block text-sm font-medium text-fg">New lines per day</span>
                    <span className="block text-xs text-fg-muted">
                      Number of unlearned lines queued per Learn session (1–100).
                    </span>
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={newLinesPerDayInput}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      const val = e.target.value;
                      setNewLinesPerDayInput(val);
                      if (val.trim() !== '') {
                        const clamped = clampInt(val, 1, 100, draft.newLinesPerDay);
                        scheduleLimitPatch({ newLinesPerDay: clamped });
                      }
                    }}
                    onBlur={() => {
                      const clamped = clampInt(
                        newLinesPerDayInput,
                        1,
                        100,
                        draft.newLinesPerDay,
                      );
                      setNewLinesPerDayInput(String(clamped));
                      if (
                        clamped !== draft.newLinesPerDay ||
                        clamped !== settings.newLinesPerDay ||
                        pendingLimitPatchRef.current.newLinesPerDay !== undefined
                      ) {
                        flushLimitPatch({ newLinesPerDay: clamped });
                      }
                    }}
                    className="w-full sm:w-28 rounded-control border border-border-strong bg-surface-control px-3 py-1.5 text-sm tabular-nums style-console:om-mono text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  />
                </label>

                <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <span className="space-y-0.5 min-w-0">
                    <span className="block text-sm font-medium text-fg">
                      Opponent auto-play delay:{' '}
                      <span className="tabular-nums style-console:om-mono text-accent-text">
                        {draft.autoPlayDelayMs} ms
                      </span>
                    </span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1500}
                    step={50}
                    value={draft.autoPlayDelayMs}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      setDraft({ ...draft, autoPlayDelayMs: Number(e.target.value) });
                    }}
                    onPointerUp={() => {
                      void handlePatch({ autoPlayDelayMs: draft.autoPlayDelayMs });
                    }}
                    onKeyUp={() => {
                      void handlePatch({ autoPlayDelayMs: draft.autoPlayDelayMs });
                    }}
                    className="w-full sm:w-52 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  />
                </label>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-sm font-medium text-fg">Review start position</div>
                    <div className="text-xs text-fg-muted">
                      Start each review from move 1 or jump ~3 moves before the first due move.
                    </div>
                  </div>
                  <div className="w-full sm:w-64 shrink-0">
                    <Select
                      aria-label="Review start position"
                      value={draft.reviewStartMode}
                      onChange={(e) => {
                        const reviewStartMode = e.target.value as ReviewStartMode;
                        dirtyRef.current = true;
                        setDraft((prev) => ({ ...prev, reviewStartMode }));
                        void handlePatch({ reviewStartMode });
                      }}
                    >
                      <option value="start">From start of line</option>
                      <option value="near-due">Near due move (~3 moves before)</option>
                    </Select>
                  </div>
                </div>

                <label className="flex items-start justify-between gap-4 px-4 py-3.5 style-editorial:px-0 hover:bg-surface-subtle/60 transition-colors cursor-pointer">
                  <span className="space-y-0.5 min-w-0">
                    <span className="block text-sm font-medium text-fg">
                      Auto-play known prefix in Learn mode
                    </span>
                    <span className="block text-xs text-fg-muted">
                      Fast-forward through opening moves you already have FSRS cards for.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.autoPlayKnownPrefix}
                    onChange={(e) => {
                      const autoPlayKnownPrefix = e.target.checked;
                      dirtyRef.current = true;
                      setDraft((prev) => ({ ...prev, autoPlayKnownPrefix }));
                      void handlePatch({ autoPlayKnownPrefix });
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  />
                </label>

                    <label className="flex items-start justify-between gap-4 px-4 py-3.5 style-editorial:px-0 hover:bg-surface-subtle/60 transition-colors cursor-pointer">
                  <span className="space-y-0.5 min-w-0">
                    <span className="block text-sm font-medium text-fg">
                      Rate fast answers (&le;2.5s) as Easy
                    </span>
                    <span className="block text-xs text-fg-muted">
                      Automatically schedule quick, mistake-free recalls with a longer Easy
                      interval.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.fastEasyEnabled}
                    onChange={(e) => {
                      const fastEasyEnabled = e.target.checked;
                      dirtyRef.current = true;
                      setDraft((prev) => ({ ...prev, fastEasyEnabled }));
                      void handlePatch({ fastEasyEnabled });
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  />
                </label>

                <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <span className="space-y-0.5 min-w-0">
                    <span className="block text-sm font-medium text-fg">
                      FSRS desired retention:{' '}
                      <span className="tabular-nums style-console:om-mono text-accent-text">
                        {Math.round(draft.desiredRetention * 100)}%
                      </span>
                    </span>
                    <span className="block text-xs text-fg-muted">
                      Higher retention schedules reviews more often (75%–97%).
                    </span>
                  </span>
                  <input
                    type="range"
                    min={0.75}
                    max={0.97}
                    step={0.01}
                    value={draft.desiredRetention}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      setDraft((prev) => ({ ...prev, desiredRetention: Number(e.target.value) }));
                    }}
                    onPointerUp={() => {
                      void handlePatch({ desiredRetention: draft.desiredRetention });
                    }}
                    onKeyUp={() => {
                      void handlePatch({ desiredRetention: draft.desiredRetention });
                    }}
                    className="w-full sm:w-52 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  />
                </label>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-sm font-medium text-fg">Default Learn depth cap</div>
                    <div className="text-xs text-fg-muted">
                      Limit new Learn lines to a maximum number of moves.
                    </div>
                  </div>
                  <div className="w-full sm:w-48 shrink-0">
                    <Select
                      aria-label="Default Learn depth cap"
                      value={String(draft.learnMaxDepth)}
                      onChange={(e) => {
                        const learnMaxDepth = Number(e.target.value);
                        dirtyRef.current = true;
                        setDraft((prev) => ({ ...prev, learnMaxDepth }));
                        void handlePatch({ learnMaxDepth });
                      }}
                    >
                      <option value="0">Full line</option>
                      <option value="5">5 moves</option>
                      <option value="8">8 moves</option>
                      <option value="10">10 moves</option>
                      <option value="12">12 moves</option>
                    </Select>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-sm font-medium text-fg">Default Sparring Elo</div>
                    <div className="text-xs text-fg-muted">
                      Lichess Explorer rating priors active (Maia-2 ONNX hook ready)
                    </div>
                  </div>
                  <div className="w-full sm:w-48 shrink-0">
                    <Select
                      aria-label="Default Sparring Elo"
                      value={String(draft.sparringRatingBucket)}
                      onChange={(e) => {
                        const sparringRatingBucket = Number(e.target.value);
                        dirtyRef.current = true;
                        setDraft((prev) => ({ ...prev, sparringRatingBucket }));
                        void handlePatch({ sparringRatingBucket });
                      }}
                    >
                      <option value="1200">1200</option>
                      <option value="1400">1400</option>
                      <option value="1600">1600</option>
                      <option value="1800">1800</option>
                      <option value="2000">2000</option>
                      <option value="2200">2200+</option>
                    </Select>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 style-editorial:px-0">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-sm font-medium text-fg">Database backup</div>
                    <div className="text-xs text-fg-muted">
                      Export all courses, FSRS cards, progress, and settings as JSON.
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      void api.exportFullBackup().then((data) => {
                        const blob = new Blob([JSON.stringify(data, null, 2)], {
                          type: 'application/json',
                        });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `opening-mastery-backup-${new Date().toISOString().slice(0, 10)}.json`;
                        a.click();
                        URL.revokeObjectURL(url);
                      });
                    }}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>Download Full Backup (.json)</span>
                  </Button>
                </div>
              </Panel>
            </Section>
          </div>
        </BentoItem>
      </BentoGrid>
    </div>
  );
}
