import { useEffect, useRef, useState } from 'react';
import { Check, Save } from 'lucide-react';
import type { AppSettings, BoardTheme, PieceTheme, ReviewStartMode } from '@shared/types';
import { ChessBoard } from '../components/ChessBoard';
import { useSettings } from '../hooks/useSettings';

export function SettingsPage() {
  const { settings, loaded, updateSettings, patchSettings } = useSettings();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const syncedOnLoadRef = useRef(false);

  useEffect(() => {
    if (loaded && !syncedOnLoadRef.current) {
      syncedOnLoadRef.current = true;
      setDraft(settings);
    }
  }, [loaded, settings]);

  useEffect(() => {
    setDraft((prev) =>
      prev.darkMode === settings.darkMode ? prev : { ...prev, darkMode: settings.darkMode },
    );
  }, [settings.darkMode]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateSettings(draft);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
          <p className="text-sm text-slate-400">
            Configure training limits, board appearance, and audio.
          </p>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          {savedToast ? <Check className="h-4 w-4" /> : <Save className="h-4 w-4" />}
          <span>{savedToast ? 'Saved' : saving ? 'Saving...' : 'Save Settings'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            Training & Spaced Repetition
          </h2>

          <label className="block space-y-1">
            <span className="text-sm font-medium">Daily review limit</span>
            <input
              type="number"
              min={1}
              max={500}
              value={draft.dailyReviewLimit}
              onChange={(e) =>
                setDraft({ ...draft, dailyReviewLimit: Math.max(1, Number(e.target.value) || 1) })
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-sm font-medium">New lines per day</span>
            <input
              type="number"
              min={1}
              max={100}
              value={draft.newLinesPerDay}
              onChange={(e) =>
                setDraft({ ...draft, newLinesPerDay: Math.max(1, Number(e.target.value) || 1) })
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100"
            />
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
              onChange={(e) => setDraft({ ...draft, autoPlayDelayMs: Number(e.target.value) })}
              className="w-full accent-emerald-500"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-sm font-medium">Review start position</span>
            <select
              value={draft.reviewStartMode}
              onChange={(e) =>
                setDraft({ ...draft, reviewStartMode: e.target.value as ReviewStartMode })
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100"
            >
              <option value="start">From start of line</option>
              <option value="near-due">Near due move (~3 moves before)</option>
            </select>
          </label>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-sm">Auto-play known prefix in Learn mode</span>
            <input
              type="checkbox"
              checked={draft.autoPlayKnownPrefix}
              onChange={(e) => setDraft({ ...draft, autoPlayKnownPrefix: e.target.checked })}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-sm">Rate fast answers (&le;2.5s) as Easy</span>
            <input
              type="checkbox"
              checked={draft.fastEasyEnabled}
              onChange={(e) => setDraft({ ...draft, fastEasyEnabled: e.target.checked })}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>
        </div>

        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            Board & Interface
          </h2>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-sm font-medium">Board theme</span>
              <select
                value={draft.boardTheme}
                onChange={(e) => {
                  const boardTheme = e.target.value as BoardTheme;
                  setDraft((prev) => ({ ...prev, boardTheme }));
                  void patchSettings({ boardTheme });
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100"
              >
                <option value="brown">Brown</option>
                <option value="blue">Blue</option>
                <option value="green">Green</option>
                <option value="slate">Slate</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-sm font-medium">Piece theme</span>
              <select
                value={draft.pieceTheme}
                onChange={(e) => {
                  const pieceTheme = e.target.value as PieceTheme;
                  setDraft((prev) => ({ ...prev, pieceTheme }));
                  void patchSettings({ pieceTheme });
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100"
              >
                <option value="cburnett">CBurnett</option>
                <option value="merida">Merida</option>
                <option value="alpha">Alpha</option>
              </select>
            </label>
          </div>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-sm">Move sounds</span>
            <input
              type="checkbox"
              checked={draft.soundEnabled}
              onChange={(e) => setDraft({ ...draft, soundEnabled: e.target.checked })}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-sm">Show board coordinates</span>
            <input
              type="checkbox"
              checked={draft.showCoordinates}
              onChange={(e) => {
                const showCoordinates = e.target.checked;
                setDraft((prev) => ({ ...prev, showCoordinates }));
                void patchSettings({ showCoordinates });
              }}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>

          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <span className="text-sm">Dark mode</span>
            <input
              type="checkbox"
              checked={draft.darkMode}
              onChange={(e) => {
                const darkMode = e.target.checked;
                setDraft((prev) => ({ ...prev, darkMode }));
                void patchSettings({ darkMode });
              }}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>

          <div className="pt-2">
            <p className="text-xs text-slate-400 mb-2">Live Board Preview</p>
            <div className="max-w-[220px] mx-auto">
              <ChessBoard
                fen="r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"
                interactive={false}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
