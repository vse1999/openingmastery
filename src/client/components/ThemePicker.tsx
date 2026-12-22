import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Moon, Palette, Sun } from 'lucide-react';
import {
  DESIGN_STYLES,
  getDesignStyleMeta,
  type DesignStyleMeta,
} from '@shared/designStyles';
import { getSiteThemeMeta, SITE_THEMES, type SiteThemeMeta } from '@shared/siteThemes';
import type { DesignStyle, SiteTheme } from '@shared/types';
import { useSettings } from '../hooks/useSettings';
import { Button } from './ui';

interface HeaderThemePickerProps {
  value: SiteTheme;
  onChange: (theme: SiteTheme) => void;
  designStyle?: DesignStyle;
  onDesignStyleChange?: (style: DesignStyle) => void;
  placement?: 'bottom' | 'top';
  compactTrigger?: boolean;
}

function ThemeSwatchDots({ swatches }: { swatches: SiteThemeMeta['swatches'] }) {
  return (
    <span className="inline-flex items-center -space-x-1 shrink-0" aria-hidden="true">
      <span
        className="h-3.5 w-3.5 rounded-full border"
        style={{ backgroundColor: swatches.canvas, borderColor: swatches.border }}
      />
      <span
        className="h-3.5 w-3.5 rounded-full border"
        style={{ backgroundColor: swatches.surface, borderColor: swatches.border }}
      />
      <span
        className="h-3.5 w-3.5 rounded-full border"
        style={{ backgroundColor: swatches.accent, borderColor: swatches.border }}
      />
    </span>
  );
}

/**
 * Miniature architectural wireframe preview of each Design Style,
 * dynamically tinted using the active color theme's --om-* tokens.
 */
export function DesignStyleWireframe({
  styleId,
  size = 'sm',
}: {
  styleId: DesignStyle;
  size?: 'sm' | 'lg';
}) {
  const heightClass = size === 'lg' ? 'h-24' : 'h-12';

  if (styleId === 'studio') {
    return (
      <div
        aria-hidden="true"
        className={`w-full ${heightClass} overflow-hidden rounded-[6px] border border-border bg-canvas p-1.5 flex flex-col gap-1.5`}
      >
        {/* Slim top bar with centered floating pill dock */}
        <div className="flex items-center justify-between gap-1 shrink-0">
          <span className="h-1.5 w-2.5 rounded-xs bg-accent" />
          <span className="flex items-center gap-0.5 rounded-full border border-border bg-surface px-1.5 py-0.5">
            <span className="h-1 w-3 rounded-full bg-accent" />
            <span className="h-1 w-2.5 rounded-full bg-fg-muted/45" />
            <span className="h-1 w-2.5 rounded-full bg-fg-muted/45" />
          </span>
          <span className="h-1.5 w-1.5 rounded-full bg-surface-control" />
        </div>
        {/* Bento tiles: hero 2x2 + stacked side tiles */}
        <div className="grid grid-cols-12 gap-1 flex-1 min-h-0">
          <div
            className="col-span-7 rounded-[5px] border p-1 flex flex-col justify-between"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--om-accent) 14%, var(--om-surface))',
              borderColor: 'color-mix(in srgb, var(--om-accent) 35%, var(--om-border))',
            }}
          >
            <span className="h-1 w-3/4 rounded-full bg-fg/80" />
            <span className="h-1.5 w-1/2 rounded-full bg-accent" />
          </div>
          <div className="col-span-5 flex flex-col gap-1 min-h-0">
            <div className="flex-1 rounded-[5px] border border-border bg-surface p-1">
              <span className="block h-1 w-2/3 rounded-full bg-fg-muted/60" />
            </div>
            <div className="flex-1 rounded-[5px] border border-border bg-surface p-1">
              <span className="block h-1 w-1/2 rounded-full bg-fg-muted/45" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (styleId === 'editorial') {
    return (
      <div
        aria-hidden="true"
        className={`w-full ${heightClass} overflow-hidden rounded-[2px] border border-border bg-canvas px-2 py-1.5 flex flex-col gap-1`}
      >
        {/* Masthead wordmark + underline nav */}
        <div className="flex flex-col items-center gap-0.5 pb-1 border-b border-border">
          <span className="h-1.5 w-10 bg-fg/85" />
          <div className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-accent" />
            <span className="h-0.5 w-3 bg-fg-muted/40" />
            <span className="h-0.5 w-3 bg-fg-muted/40" />
          </div>
        </div>
        {/* Asymmetric 8/4 editorial columns separated by hairlines */}
        <div className="grid grid-cols-12 gap-1.5 flex-1 min-h-0 pt-0.5">
          <div className="col-span-8 flex flex-col justify-between pr-1 border-r border-border">
            <div className="space-y-1">
              <span className="block h-1.5 w-4/5 bg-fg/85" />
              <span className="block h-0.5 w-full bg-fg-muted/45" />
            </div>
            <div className="flex items-center gap-1 border-t border-border pt-1">
              <span className="h-1 w-4 bg-fg/70" />
              <span className="flex-1 border-b border-dotted border-fg-muted/50" />
              <span className="h-1 w-2 bg-accent" />
            </div>
          </div>
          <div className="col-span-4 flex flex-col justify-between">
            <span className="block h-2.5 w-5 bg-fg/75" />
            <span className="block h-0.5 w-full bg-border" />
            <span className="block h-1 w-3/4 bg-fg-muted/50" />
          </div>
        </div>
      </div>
    );
  }

  if (styleId === 'console') {
    return (
      <div
        aria-hidden="true"
        className={`w-full ${heightClass} overflow-hidden rounded-[2px] border border-border bg-border flex`}
      >
        {/* Left icon rail */}
        <div className="w-2.5 shrink-0 bg-surface-subtle border-r border-border flex flex-col items-center py-1 gap-1">
          <span className="h-1.5 w-1.5 bg-accent" />
          <span className="h-1 w-1 bg-fg-muted/50" />
          <span className="h-1 w-1 bg-fg-muted/50" />
        </div>
        {/* Main IDE area + bottom status bar */}
        <div className="flex-1 flex flex-col gap-px bg-border min-w-0">
          <div className="h-2 bg-surface-subtle px-1 flex items-center justify-between">
            <span className="h-0.5 w-6 bg-fg-muted/70" />
            <span className="h-1 w-2 bg-accent/80" />
          </div>
          <div className="flex-1 grid grid-cols-12 gap-px min-h-0">
            <div className="col-span-7 bg-surface p-1 border-l-2 border-accent flex flex-col gap-0.5">
              <span className="h-1 w-3/4 bg-fg/75" />
              <span className="h-0.5 w-1/2 bg-fg-muted/50" />
            </div>
            <div className="col-span-5 bg-surface p-1 flex flex-col gap-0.5">
              <span className="h-0.5 w-full bg-fg-muted/60" />
              <span className="h-0.5 w-2/3 bg-fg-muted/40" />
            </div>
          </div>
          <div className="h-1.5 bg-surface-subtle px-1 flex items-center justify-between">
            <span className="h-0.5 w-4 bg-accent" />
            <span className="h-0.5 w-3 bg-fg-muted/50" />
          </div>
        </div>
      </div>
    );
  }

  // Arena: tournament broadcast bar + chamfered lower-third scoreboard
  return (
    <div
      aria-hidden="true"
      className={`w-full ${heightClass} overflow-hidden border border-border-strong bg-canvas flex flex-col`}
    >
      {/* Broadcast top bar with thick accent active bar */}
      <div className="h-2.5 bg-surface px-1.5 border-b border-border flex items-center justify-between">
        <span className="h-1 w-4 bg-fg/90" />
        <div className="flex items-center gap-1 h-full">
          <span className="h-full w-3.5 border-b-2 border-accent flex items-center justify-center">
            <span className="h-0.5 w-2.5 bg-accent" />
          </span>
          <span className="h-0.5 w-2.5 bg-fg-muted/50" />
        </div>
      </div>
      {/* Lower-third header + chamfered bands */}
      <div className="flex-1 p-1.5 flex flex-col gap-1 min-h-0">
        <div
          className="border-l-2 border-accent px-1.5 py-0.5 flex items-center justify-between"
          style={{
            background:
              'repeating-linear-gradient(-45deg, color-mix(in srgb, var(--om-fg) 8%, transparent) 0 1px, transparent 1px 4px), var(--om-surface)',
          }}
        >
          <span className="h-1.5 w-8 bg-fg/90" />
          <span className="h-1.5 w-3 bg-accent" />
        </div>
        <div className="grid grid-cols-2 gap-1 flex-1 min-h-0">
          <div
            className="bg-surface border-l-2 border-accent/70 p-1"
            style={{ clipPath: 'polygon(0 0, calc(100% - 4px) 0, 100% 4px, 100% 100%, 0 100%)' }}
          >
            <span className="block h-1 w-2/3 bg-fg/75" />
          </div>
          <div
            className="bg-surface border-l-2 border-border-strong p-1"
            style={{ clipPath: 'polygon(0 0, calc(100% - 4px) 0, 100% 4px, 100% 100%, 0 100%)' }}
          >
            <span className="block h-1 w-1/2 bg-fg-muted/60" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function HeaderThemePicker({
  value,
  onChange,
  designStyle: designStyleProp,
  onDesignStyleChange,
  placement = 'bottom',
  compactTrigger = false,
}: HeaderThemePickerProps) {
  const { settings, setDesignStyle } = useSettings();
  const activeStyle = designStyleProp ?? settings.designStyle;
  const handleStyleChange =
    onDesignStyleChange ?? ((style: DesignStyle) => void setDesignStyle(style).catch(() => {}));

  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const styleRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const themeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const popoverId = useId();

  const currentThemeMeta = getSiteThemeMeta(value);
  const currentStyleMeta = getDesignStyleMeta(activeStyle);
  const darkThemes = SITE_THEMES.filter((t) => t.isDark);
  const lightThemes = SITE_THEMES.filter((t) => !t.isDark);

  useEffect(() => {
    if (!open) return;
    const activeIdx = DESIGN_STYLES.findIndex((s) => s.id === activeStyle);
    const target = styleRefs.current[activeIdx >= 0 ? activeIdx : 0];
    requestAnimationFrame(() => target?.focus());
    // Intentionally only focus on open transition so clicking a style/theme keeps natural focus
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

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

  const handleStyleKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    const count = DESIGN_STYLES.length;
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
      const chosen = DESIGN_STYLES[idx];
      if (chosen) handleStyleChange(chosen.id);
      return;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const chosen = DESIGN_STYLES[nextIdx];
      if (chosen) {
        handleStyleChange(chosen.id);
        styleRefs.current[nextIdx]?.focus();
      }
    }
  };

  const handleThemeKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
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
        themeRefs.current[nextIdx]?.focus();
      }
    }
  };

  const renderStyleOption = (style: DesignStyleMeta, idx: number) => {
    const selected = activeStyle === style.id;
    return (
      <button
        key={style.id}
        ref={(el) => {
          styleRefs.current[idx] = el;
        }}
        type="button"
        role="radio"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        onClick={() => handleStyleChange(style.id)}
        onKeyDown={(e) => handleStyleKeyDown(idx, e)}
        className={`flex flex-col gap-1.5 rounded-control border p-1.5 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
          selected
            ? 'border-accent bg-accent/12 text-fg ring-1 ring-accent/40'
            : 'border-border bg-surface-subtle/60 text-fg hover:border-border-strong hover:bg-surface-control/70'
        }`}
      >
        <DesignStyleWireframe styleId={style.id} size="sm" />
        <div className="flex items-center justify-between gap-1 px-0.5">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold leading-tight truncate">{style.name}</div>
            <div className="text-[10px] text-fg-muted leading-tight truncate">{style.tagline}</div>
          </div>
          {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent-text" aria-hidden="true" />}
        </div>
      </button>
    );
  };

  const renderThemeOption = (theme: SiteThemeMeta, idx: number) => {
    const selected = value === theme.id;
    return (
      <button
        key={theme.id}
        ref={(el) => {
          themeRefs.current[idx] = el;
        }}
        type="button"
        role="radio"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        onClick={() => {
          onChange(theme.id);
          setOpen(false);
        }}
        onKeyDown={(e) => handleThemeKeyDown(idx, e)}
        className={`flex w-full min-h-[38px] items-center justify-between gap-2 rounded-control border px-2 py-1.5 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
          selected
            ? 'border-accent bg-accent/12 text-fg ring-1 ring-accent/40'
            : 'border-transparent text-fg hover:bg-surface-control'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <ThemeSwatchDots swatches={theme.swatches} />
          <div className="min-w-0">
            <div className="text-xs font-semibold leading-tight truncate">{theme.name}</div>
            <div className="text-[11px] text-fg-muted leading-tight truncate">
              {theme.description}
            </div>
          </div>
        </div>
        {selected ? (
          <Check className="h-3.5 w-3.5 shrink-0 text-accent-text" aria-hidden="true" />
        ) : theme.isDark ? (
          <Moon className="h-3 w-3 shrink-0 text-fg-muted/60" aria-hidden="true" />
        ) : (
          <Sun className="h-3 w-3 shrink-0 text-fg-muted/60" aria-hidden="true" />
        )}
      </button>
    );
  };

  const popoverPositionClass =
    placement === 'top' ? 'right-0 bottom-full mb-2' : 'right-0 top-full mt-2';

  return (
    <div ref={containerRef} className="relative">
      <Button
        ref={triggerRef}
        variant="ghost"
        size={compactTrigger ? 'xs' : 'icon'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`Appearance: ${currentStyleMeta.name} style, ${currentThemeMeta.name} theme. Change appearance`}
        title={`Appearance: ${currentStyleMeta.name} · ${currentThemeMeta.name}`}
        onClick={() => setOpen((prev) => !prev)}
        className={
          compactTrigger
            ? 'h-6 min-h-0 px-1.5 text-[11px] text-fg-muted hover:text-fg gap-1'
            : 'relative min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 text-fg-muted'
        }
      >
        <Palette className={compactTrigger ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" />
        {compactTrigger ? (
          <span className="om-mono uppercase tracking-wider text-[10px]">
            {currentStyleMeta.name} / {currentThemeMeta.name}
          </span>
        ) : (
          <span
            aria-hidden="true"
            className="absolute bottom-1.5 right-1.5 h-2 w-2 rounded-full bg-accent ring-2 ring-surface"
          />
        )}
      </Button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Appearance"
          className={`absolute ${popoverPositionClass} z-50 w-72 sm:w-80 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-panel border border-border-strong bg-surface p-2.5 shadow-3`}
        >
          {/* Section 1: Style */}
          <div className="px-1 pb-1.5 pt-0.5 flex items-center justify-between">
            <span className="om-eyebrow">Style</span>
            <span className="text-[11px] text-fg-muted">{currentStyleMeta.name}</span>
          </div>
          <div
            role="radiogroup"
            aria-label="Design style"
            className="grid grid-cols-2 gap-1.5"
          >
            {DESIGN_STYLES.map((style, i) => renderStyleOption(style, i))}
          </div>

          <div className="my-2.5 border-t border-border" role="separator" />

          {/* Section 2: Color Theme */}
          <div className="px-1 pb-1.5 flex items-center justify-between">
            <span className="om-eyebrow">Color</span>
            <span className="text-[11px] text-fg-muted">{currentThemeMeta.name}</span>
          </div>
          <div role="radiogroup" aria-label="Site theme" className="space-y-0.5">
            {darkThemes.map((theme, i) => renderThemeOption(theme, i))}
            <div className="my-1 border-t border-border" role="separator" />
            {lightThemes.map((theme, i) => renderThemeOption(theme, darkThemes.length + i))}
          </div>
        </div>
      )}
    </div>
  );
}

interface DesignStyleCardsProps {
  value: DesignStyle;
  onChange: (style: DesignStyle) => void;
}

export function DesignStyleCards({ value, onChange }: DesignStyleCardsProps) {
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    const count = DESIGN_STYLES.length;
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
      const chosen = DESIGN_STYLES[idx];
      if (chosen) onChange(chosen.id);
      return;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const chosen = DESIGN_STYLES[nextIdx];
      if (chosen) {
        onChange(chosen.id);
        cardRefs.current[nextIdx]?.focus();
      }
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label="Design style"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
    >
      {DESIGN_STYLES.map((style, idx) => {
        const selected = value === style.id;
        return (
          <button
            key={style.id}
            ref={(el) => {
              cardRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(style.id)}
            onKeyDown={(e) => handleKeyDown(idx, e)}
            className={`group flex min-h-[44px] flex-col rounded-panel border p-3 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
              selected
                ? 'border-accent bg-accent/10 ring-1 ring-accent/40'
                : 'border-border bg-surface-subtle/60 hover:border-border-strong hover:bg-surface-control/50'
            }`}
          >
            <DesignStyleWireframe styleId={style.id} size="lg" />

            <div className="mt-2.5 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-fg leading-snug">
                    {style.name}
                  </span>
                  <span className="text-[10px] font-medium uppercase tracking-wider text-fg-muted">
                    {style.tagline}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-fg-muted leading-snug">
                  {style.description}
                </p>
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
            className={`group flex min-h-[44px] flex-col rounded-panel border p-2.5 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
              selected
                ? 'border-accent bg-accent/10 ring-1 ring-accent/40'
                : 'border-border bg-surface-subtle hover:border-border-strong hover:bg-surface-control/60'
            }`}
          >
            {/* Mini UI Mock */}
            <div
              aria-hidden="true"
              className="w-full overflow-hidden rounded-inset border p-1.5 space-y-1.5"
              style={{ backgroundColor: swatches.canvas, borderColor: swatches.border }}
            >
              {/* Mini header strip */}
              <div
                className="flex items-center justify-between rounded-chip px-1.5 py-1 border"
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
                className="rounded-control border p-2 space-y-1.5"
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
                    className="h-3 w-8 rounded-chip"
                    style={{ backgroundColor: swatches.surfaceControl }}
                  />
                  <span
                    className="inline-flex h-3.5 items-center rounded-chip px-1.5 text-[7px] font-bold"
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
