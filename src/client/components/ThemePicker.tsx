import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Moon, Palette, Sun } from 'lucide-react';
import { getSiteThemeMeta, SITE_THEMES, type SiteThemeMeta } from '@shared/siteThemes';
import type { SiteTheme } from '@shared/types';
import { Button } from './ui';

interface HeaderThemePickerProps {
  value: SiteTheme;
  onChange: (theme: SiteTheme) => void;
}

function ThemeSwatchDots({ swatches }: { swatches: SiteThemeMeta['swatches'] }) {
  return (
    <span className="inline-flex items-center -space-x-1 shrink-0" aria-hidden="true">
      <span
        className="h-4 w-4 rounded-full border"
        style={{ backgroundColor: swatches.canvas, borderColor: swatches.border }}
      />
      <span
        className="h-4 w-4 rounded-full border"
        style={{ backgroundColor: swatches.surface, borderColor: swatches.border }}
      />
      <span
        className="h-4 w-4 rounded-full border"
        style={{ backgroundColor: swatches.accent, borderColor: swatches.border }}
      />
    </span>
  );
}

export function HeaderThemePicker({ value, onChange }: HeaderThemePickerProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const popoverId = useId();

  const currentMeta = getSiteThemeMeta(value);
  const darkThemes = SITE_THEMES.filter((t) => t.isDark);
  const lightThemes = SITE_THEMES.filter((t) => !t.isDark);

  useEffect(() => {
    if (!open) return;
    const activeIdx = SITE_THEMES.findIndex((t) => t.id === value);
    const target = optionRefs.current[activeIdx >= 0 ? activeIdx : 0];
    requestAnimationFrame(() => target?.focus());
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleOptionKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    const count = SITE_THEMES.length;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      nextIdx = (idx + 1) % count;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + count) % count;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = count - 1;
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const chosen = SITE_THEMES[idx];
      if (chosen) onChange(chosen.id);
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const chosen = SITE_THEMES[nextIdx];
      if (chosen) {
        onChange(chosen.id);
        optionRefs.current[nextIdx]?.focus();
      }
    }
  };

  const renderOption = (theme: SiteThemeMeta, idx: number) => {
    const selected = value === theme.id;
    return (
      <button
        key={theme.id}
        ref={(el) => {
          optionRefs.current[idx] = el;
        }}
        type="button"
        role="radio"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        onClick={() => {
          onChange(theme.id);
          setOpen(false);
        }}
        onKeyDown={(e) => handleOptionKeyDown(idx, e)}
        className={`flex w-full min-h-[44px] items-center justify-between gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
          selected
            ? 'border-accent bg-accent/12 text-fg ring-1 ring-accent/40'
            : 'border-transparent text-fg hover:bg-surface-control'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <ThemeSwatchDots swatches={theme.swatches} />
          <div className="min-w-0">
            <div className="text-xs font-semibold leading-tight truncate">{theme.name}</div>
            <div className="text-[11px] text-fg-muted leading-tight truncate">
              {theme.description}
            </div>
          </div>
        </div>
        {selected ? (
          <Check className="h-4 w-4 shrink-0 text-accent-text" aria-hidden="true" />
        ) : theme.isDark ? (
          <Moon className="h-3.5 w-3.5 shrink-0 text-fg-muted/60" aria-hidden="true" />
        ) : (
          <Sun className="h-3.5 w-3.5 shrink-0 text-fg-muted/60" aria-hidden="true" />
        )}
      </button>
    );
  };

  return (
    <div ref={containerRef} className="relative">
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`Site theme: ${currentMeta.name}. Choose site theme`}
        title={`Theme: ${currentMeta.name}`}
        onClick={() => setOpen((prev) => !prev)}
        className="relative min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 text-fg-muted"
      >
        <Palette className="h-4 w-4" aria-hidden="true" />
        <span
          aria-hidden="true"
          className="absolute bottom-1.5 right-1.5 h-2 w-2 rounded-full bg-accent ring-2 ring-surface"
        />
      </Button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Site theme picker"
          className="absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-border-strong bg-surface p-2 shadow-xl"
        >
          <div className="px-2 pb-1.5 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
            Site Theme
          </div>
          <div role="radiogroup" aria-label="Site theme" className="space-y-1">
            {darkThemes.map((theme, i) => renderOption(theme, i))}
            <div className="my-1.5 border-t border-border" role="separator" />
            {lightThemes.map((theme, i) => renderOption(theme, darkThemes.length + i))}
          </div>
        </div>
      )}
    </div>
  );
}

interface SiteThemeCardsProps {
  value: SiteTheme;
  onChange: (theme: SiteTheme) => void;
}

export function SiteThemeCards({ value, onChange }: SiteThemeCardsProps) {
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    const count = SITE_THEMES.length;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % count;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + count) % count;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = count - 1;
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const chosen = SITE_THEMES[idx];
      if (chosen) onChange(chosen.id);
      return;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const chosen = SITE_THEMES[nextIdx];
      if (chosen) {
        onChange(chosen.id);
        cardRefs.current[nextIdx]?.focus();
      }
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label="Site theme"
      className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"
    >
      {SITE_THEMES.map((theme, idx) => {
        const selected = value === theme.id;
        const { swatches } = theme;
        return (
          <button
            key={theme.id}
            ref={(el) => {
              cardRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(theme.id)}
            onKeyDown={(e) => handleKeyDown(idx, e)}
            className={`group flex min-h-[44px] flex-col rounded-2xl border p-2.5 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
              selected
                ? 'border-accent bg-accent/10 ring-1 ring-accent/40'
                : 'border-border bg-surface-subtle hover:border-border-strong hover:bg-surface-control/60'
            }`}
          >
            {/* Mini UI Mock */}
            <div
              aria-hidden="true"
              className="w-full overflow-hidden rounded-xl border p-1.5 space-y-1.5"
              style={{ backgroundColor: swatches.canvas, borderColor: swatches.border }}
            >
              {/* Mini header strip */}
              <div
                className="flex items-center justify-between rounded-md px-1.5 py-1 border"
                style={{ backgroundColor: swatches.surface, borderColor: swatches.border }}
              >
                <div className="flex items-center gap-1">
                  <span
                    className="h-2 w-2 rounded-xs"
                    style={{ backgroundColor: swatches.accent }}
                  />
                  <span
                    className="h-1 w-6 rounded-full"
                    style={{ backgroundColor: swatches.fg }}
                  />
                </div>
                <div className="flex items-center gap-1">
                  <span
                    className="h-1 w-3 rounded-full"
                    style={{ backgroundColor: swatches.fgMuted }}
                  />
                  <span
                    className="h-1 w-3 rounded-full"
                    style={{ backgroundColor: swatches.fgMuted }}
                  />
                </div>
              </div>

              {/* Mini content card */}
              <div
                className="rounded-lg border p-2 space-y-1.5"
                style={{ backgroundColor: swatches.surface, borderColor: swatches.border }}
              >
                <div
                  className="h-1.5 w-3/4 rounded-full"
                  style={{ backgroundColor: swatches.fg }}
                />
                <div
                  className="h-1 w-1/2 rounded-full"
                  style={{ backgroundColor: swatches.fgMuted }}
                />
                <div className="flex items-center justify-between pt-0.5">
                  <span
                    className="h-3 w-8 rounded-md"
                    style={{ backgroundColor: swatches.surfaceControl }}
                  />
                  <span
                    className="inline-flex h-3.5 items-center rounded-md px-1.5 text-[7px] font-bold"
                    style={{ backgroundColor: swatches.accent, color: swatches.accentFg }}
                  >
                    Play
                  </span>
                </div>
              </div>
            </div>

            {/* Label & Checkmark */}
            <div className="mt-2 flex items-start justify-between gap-1.5 px-0.5">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-fg leading-snug truncate">
                  {theme.name}
                </div>
                <div className="text-[11px] text-fg-muted leading-snug truncate">
                  {theme.description}
                </div>
              </div>
              {selected && (
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg">
                  <Check className="h-2.5 w-2.5" aria-hidden="true" />
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}
