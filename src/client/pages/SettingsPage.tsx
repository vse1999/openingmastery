import { useEffect, useRef, useState } from 'react';
import { Check, Save } from 'lucide-react';
import type {
  AppSettings,
  BoardTheme,
  DesignStyle,
  PieceTheme,
  ReviewStartMode,
  SiteTheme,
} from '@shared/types';
import { ChessBoard } from '../components/ChessBoard';
import { DesignStyleCards, SiteThemeCards } from '../components/ThemePicker';
import {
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
    updateSettings,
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

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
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

  const showSavedToast = () => {
    dirtyRef.current = false;
    setSavedToast(true);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setSavedToast(false), 2000);
  };

  const handlePatch = async (patch: Partial<AppSettings>) => {
    setError(null);
    try {
      await patchSettings(patch);
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update setting');
    }
  };

  const handleDesignStyleChange = async (designStyle: DesignStyle) => {
    setError(null);
    dirtyRef.current = true;
    setDraft((prev) => ({ ...prev, designStyle }));
    try {
      await setDesignStyle(designStyle);
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update design style');
    }
  };

  const handleSiteThemeChange = async (siteTheme: SiteTheme) => {
    setError(null);
    dirtyRef.current = true;
    setDraft((prev) => ({ ...prev, siteTheme, darkMode: siteTheme !== 'light' }));
    try {
      await setSiteTheme(siteTheme);
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update site theme');
    }
  };

  const handleToggleDarkMode = async () => {
    setError(null);
    dirtyRef.current = true;
    try {
      await toggleDarkMode();
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle dark mode');
    }
  };

  const handleSave = async () => {
    const dailyReviewLimit = clampInt(dailyReviewLimitInput, 1, 500, draft.dailyReviewLimit);
    const newLinesPerDay = clampInt(newLinesPerDayInput, 1, 100, draft.newLinesPerDay);
    const nextDraft: AppSettings = { ...draft, dailyReviewLimit, newLinesPerDay };
    setDraft(nextDraft);
    setDailyReviewLimitInput(String(dailyReviewLimit));
    setNewLinesPerDayInput(String(newLinesPerDay));
    setSaving(true);
    setError(null);
    try {
      await updateSettings(nextDraft);
      showSavedToast();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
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
          <Button
            variant="primary"
            size="md"
            disabled={saving}
            onClick={() => void handleSave()}
            className="shrink-0 whitespace-nowrap"
          >
            {savedToast ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Save className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{savedToast ? 'Saved' : saving ? 'Saving...' : 'Save Settings'}</span>
          </Button>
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
                      setDailyReviewLimitInput(e.target.value);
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
                        clamped !== settings.dailyReviewLimit
                      ) {
                        setDraft((prev) => ({ ...prev, dailyReviewLimit: clamped }));
                        void handlePatch({ dailyReviewLimit: clamped });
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
                      setNewLinesPerDayInput(e.target.value);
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
                        clamped !== settings.newLinesPerDay
                      ) {
                        setDraft((prev) => ({ ...prev, newLinesPerDay: clamped }));
                        void handlePatch({ newLinesPerDay: clamped });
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
              </Panel>
            </Section>
          </div>
        </BentoItem>
      </BentoGrid>
    </div>
  );
}
