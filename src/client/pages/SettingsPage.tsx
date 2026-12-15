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
import { Button, Card, FeedbackBanner, Select } from '../components/ui';
import { useSettings } from '../hooks/useSettings';

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || raw.trim() === '') return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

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
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
          <p className="text-sm text-fg-muted">
            Changes save automatically. Configure training limits, board appearance, and audio.
          </p>
        </div>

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
      </div>

      {error && <FeedbackBanner kind="error">{error}</FeedbackBanner>}

      <Card padding="md" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            Design Style
          </h2>
          <span className="text-xs text-fg-muted">
            Switch layout architecture, surfaces, and typography independently of color theme
          </span>
        </div>
        <DesignStyleCards
          value={settings.designStyle}
          onChange={(style) => void handleDesignStyleChange(style)}
        />
      </Card>

      <Card padding="md" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            Site Theme
          </h2>
          <span className="text-xs text-fg-muted">
            Choose a dark palette or switch to Light mode
          </span>
        </div>
        <SiteThemeCards
          value={settings.siteTheme}
          onChange={(theme) => void handleSiteThemeChange(theme)}
        />
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card padding="md" className="space-y-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            Training & Spaced Repetition
          </h2>

          <label className="block space-y-1">
            <span className="text-sm font-medium">Daily review limit</span>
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
                const clamped = clampInt(dailyReviewLimitInput, 1, 500, draft.dailyReviewLimit);
                setDailyReviewLimitInput(String(clamped));
                if (clamped !== draft.dailyReviewLimit || clamped !== settings.dailyReviewLimit) {
                  setDraft((prev) => ({ ...prev, dailyReviewLimit: clamped }));
                  void handlePatch({ dailyReviewLimit: clamped });
                }
              }}
              className="w-full rounded-xl border border-border-strong bg-surface-control px-3 py-2 text-sm text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            />
            <span className="block text-xs text-fg-muted">
              Maximum due lines queued per Review session (1–500).
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-sm font-medium">New lines per day</span>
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
                const clamped = clampInt(newLinesPerDayInput, 1, 100, draft.newLinesPerDay);
                setNewLinesPerDayInput(String(clamped));
                if (clamped !== draft.newLinesPerDay || clamped !== settings.newLinesPerDay) {
                  setDraft((prev) => ({ ...prev, newLinesPerDay: clamped }));
                  void handlePatch({ newLinesPerDay: clamped });
                }
              }}
              className="w-full rounded-xl border border-border-strong bg-surface-control px-3 py-2 text-sm text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            />
            <span className="block text-xs text-fg-muted">
              Number of unlearned lines queued per Learn session (1–100).
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-sm font-medium">
              Opponent auto-play delay: {draft.autoPlayDelayMs} ms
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
              className="w-full rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            />
          </label>

          <div className="space-y-1">
            <Select
              label="Review start position"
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
            <span className="block text-xs text-fg-muted">
              Start each review from move 1 or jump ~3 moves before the first due move.
            </span>
          </div>

          <label className="flex items-start justify-between gap-3 py-1 cursor-pointer">
            <span className="space-y-0.5">
              <span className="block text-sm">Auto-play known prefix in Learn mode</span>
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

          <label className="flex items-start justify-between gap-3 py-1 cursor-pointer">
            <span className="space-y-0.5">
              <span className="block text-sm">Rate fast answers (&le;2.5s) as Easy</span>
              <span className="block text-xs text-fg-muted">
                Automatically schedule quick, mistake-free recalls with a longer Easy interval.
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
        </Card>

        <Card padding="md" className="space-y-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            Board & Interface
          </h2>

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Board theme"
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

            <Select
              label="Piece theme"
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

          <label className="flex items-center justify-between gap-3 rounded-xl px-2 py-2 hover:bg-surface-subtle transition-colors cursor-pointer">
            <span className="text-sm">Move sounds</span>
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

          <label className="flex items-center justify-between gap-3 rounded-xl px-2 py-2 hover:bg-surface-subtle transition-colors cursor-pointer">
            <span className="text-sm">Show board coordinates</span>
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

          <label className="flex items-center justify-between gap-3 rounded-xl px-2 py-2 hover:bg-surface-subtle transition-colors cursor-pointer">
            <span className="text-sm">Dark mode</span>
            <input
              type="checkbox"
              checked={draft.darkMode}
              onChange={() => void handleToggleDarkMode()}
              className="h-4 w-4 rounded accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            />
          </label>

          <div className="rounded-2xl border border-border bg-surface-subtle p-4">
            <p className="text-xs font-medium text-fg-muted mb-3 text-center">Live Board Preview</p>
            <div className="max-w-[220px] mx-auto">
              <ChessBoard
                fen="r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"
                interactive={false}
              />
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
