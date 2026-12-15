import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  getSiteThemeMeta,
  isDarkSiteTheme,
  normalizeAppSettings,
} from '@shared/siteThemes';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type DarkSiteTheme,
  type DesignStyle,
  type SiteTheme,
} from '@shared/types';
import { api } from '../api/client';
import { useAuth } from '../components/AuthGate';

const SETTINGS_CACHE_KEY = 'om_settings_v1';
const LAST_DARK_THEME_KEY = 'om_last_dark_theme';

interface SettingsContextValue {
  settings: AppSettings;
  loaded: boolean;
  updateSettings: (next: AppSettings) => Promise<void>;
  patchSettings: (partial: Partial<AppSettings>) => Promise<void>;
  setSiteTheme: (theme: SiteTheme) => Promise<void>;
  setDesignStyle: (style: DesignStyle) => Promise<void>;
  toggleDarkMode: () => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  updateSettings: async () => {},
  patchSettings: async () => {},
  setSiteTheme: async () => {},
  setDesignStyle: async () => {},
  toggleDarkMode: async () => {},
});

export function readLastDarkTheme(): DarkSiteTheme {
  try {
    const raw = localStorage.getItem(LAST_DARK_THEME_KEY);
    if (isDarkSiteTheme(raw)) return raw;
  } catch {
    // Ignore storage errors
  }
  return 'midnight';
}

export function writeLastDarkTheme(theme: DarkSiteTheme): void {
  try {
    localStorage.setItem(LAST_DARK_THEME_KEY, theme);
  } catch {
    // Ignore storage errors
  }
}

function readCachedSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_CACHE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return normalizeAppSettings(JSON.parse(raw) as Partial<AppSettings>);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function writeCachedSettings(next: AppSettings) {
  try {
    localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function applyTheme(siteTheme: SiteTheme) {
  const root = document.documentElement;
  const isDark = siteTheme !== 'light';
  if (isDark) {
    root.classList.add('dark');
    root.classList.remove('light');
  } else {
    root.classList.add('light');
    root.classList.remove('dark');
  }
  root.dataset.theme = siteTheme;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', getSiteThemeMeta(siteTheme).themeColor);
  }
}

export function applyDesignStyle(designStyle: DesignStyle) {
  document.documentElement.dataset.style = designStyle;
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { initialSettings } = useAuth();
  const [settings, setSettings] = useState<AppSettings>(() =>
    initialSettings ? normalizeAppSettings(initialSettings) : readCachedSettings(),
  );
  const [loaded, setLoaded] = useState(() => initialSettings !== null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const loadedRef = useRef(initialSettings !== null);
  const pendingPatchRef = useRef<Partial<AppSettings>>({});

  useEffect(() => {
    applyTheme(settingsRef.current.siteTheme);
    applyDesignStyle(settingsRef.current.designStyle);
    if (settingsRef.current.siteTheme !== 'light') {
      writeLastDarkTheme(settingsRef.current.siteTheme);
    }

    if (initialSettings) {
      const normalized = normalizeAppSettings(initialSettings);
      loadedRef.current = true;
      settingsRef.current = normalized;
      setSettings(normalized);
      applyTheme(normalized.siteTheme);
      applyDesignStyle(normalized.designStyle);
      if (normalized.siteTheme !== 'light') {
        writeLastDarkTheme(normalized.siteTheme);
      }
      writeCachedSettings(normalized);
      setLoaded(true);
      return;
    }

    api
      .getSettings()
      .then((res) => {
        const pending = pendingPatchRef.current;
        const hasPending = Object.keys(pending).length > 0;
        const base = normalizeAppSettings(res.settings);
        const merged = hasPending ? normalizeAppSettings({ ...base, ...pending }) : base;

        pendingPatchRef.current = {};
        loadedRef.current = true;
        settingsRef.current = merged;
        setSettings(merged);
        applyTheme(merged.siteTheme);
        applyDesignStyle(merged.designStyle);
        if (merged.siteTheme !== 'light') {
          writeLastDarkTheme(merged.siteTheme);
        }
        writeCachedSettings(merged);

        if (hasPending) {
          void api.patchSettings(pending).catch(() => {});
        }
      })
      .catch(() => {
        loadedRef.current = true;
      })
      .finally(() => setLoaded(true));
  }, [initialSettings]);

  const updateSettings = useCallback(async (next: AppSettings) => {
    const normalized = normalizeAppSettings(next);
    settingsRef.current = normalized;
    setSettings(normalized);
    applyTheme(normalized.siteTheme);
    applyDesignStyle(normalized.designStyle);
    if (normalized.siteTheme !== 'light') {
      writeLastDarkTheme(normalized.siteTheme);
    }
    writeCachedSettings(normalized);
    if (!loadedRef.current) {
      pendingPatchRef.current = { ...pendingPatchRef.current, ...normalized };
      return;
    }
    await api.saveSettings(normalized);
  }, []);

  const patchSettings = useCallback(async (partial: Partial<AppSettings>) => {
    const normalizedPatch: Partial<AppSettings> = { ...partial };
    if (partial.siteTheme !== undefined) {
      normalizedPatch.darkMode = partial.siteTheme !== 'light';
      if (partial.siteTheme === 'light' && settingsRef.current.siteTheme !== 'light') {
        writeLastDarkTheme(settingsRef.current.siteTheme);
      } else if (partial.siteTheme !== 'light') {
        writeLastDarkTheme(partial.siteTheme);
      }
    } else if (partial.darkMode !== undefined) {
      if (partial.darkMode === false) {
        if (settingsRef.current.siteTheme !== 'light') {
          writeLastDarkTheme(settingsRef.current.siteTheme);
        }
        normalizedPatch.siteTheme = 'light';
      } else {
        normalizedPatch.siteTheme =
          settingsRef.current.siteTheme !== 'light'
            ? settingsRef.current.siteTheme
            : readLastDarkTheme();
      }
    }

    const next = normalizeAppSettings({ ...settingsRef.current, ...normalizedPatch });
    settingsRef.current = next;
    setSettings(next);
    applyTheme(next.siteTheme);
    applyDesignStyle(next.designStyle);
    writeCachedSettings(next);
    if (!loadedRef.current) {
      pendingPatchRef.current = { ...pendingPatchRef.current, ...normalizedPatch };
      return;
    }
    await api.patchSettings(normalizedPatch);
  }, []);

  const setSiteTheme = useCallback(
    async (theme: SiteTheme) => {
      await patchSettings({ siteTheme: theme, darkMode: theme !== 'light' });
    },
    [patchSettings],
  );

  const setDesignStyle = useCallback(
    async (style: DesignStyle) => {
      await patchSettings({ designStyle: style });
    },
    [patchSettings],
  );

  const toggleDarkMode = useCallback(async () => {
    const current = settingsRef.current.siteTheme;
    if (current !== 'light') {
      writeLastDarkTheme(current);
      await patchSettings({ siteTheme: 'light', darkMode: false });
    } else {
      const lastDark = readLastDarkTheme();
      await patchSettings({ siteTheme: lastDark, darkMode: true });
    }
  }, [patchSettings]);

  const contextValue = useMemo(
    () => ({
      settings,
      loaded,
      updateSettings,
      patchSettings,
      setSiteTheme,
      setDesignStyle,
      toggleDarkMode,
    }),
    [settings, loaded, updateSettings, patchSettings, setSiteTheme, setDesignStyle, toggleDarkMode],
  );

  return (
    <SettingsContext.Provider value={contextValue}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  return useContext(SettingsContext);
}
