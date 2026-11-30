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
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types';
import { api } from '../api/client';
import { useAuth } from '../components/AuthGate';

const SETTINGS_CACHE_KEY = 'om_settings_v1';

interface SettingsContextValue {
  settings: AppSettings;
  loaded: boolean;
  updateSettings: (next: AppSettings) => Promise<void>;
  patchSettings: (partial: Partial<AppSettings>) => Promise<void>;
  toggleDarkMode: () => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  updateSettings: async () => {},
  patchSettings: async () => {},
  toggleDarkMode: async () => {},
});

function readCachedSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_CACHE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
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

function applyThemeClass(darkMode: boolean) {
  const root = document.documentElement;
  if (darkMode) {
    root.classList.add('dark');
    root.classList.remove('light');
  } else {
    root.classList.add('light');
    root.classList.remove('dark');
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { initialSettings } = useAuth();
  const [settings, setSettings] = useState<AppSettings>(
    () => initialSettings ?? readCachedSettings(),
  );
  const [loaded, setLoaded] = useState(() => initialSettings !== null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const loadedRef = useRef(initialSettings !== null);
  const pendingPatchRef = useRef<Partial<AppSettings>>({});

  useEffect(() => {
    applyThemeClass(settingsRef.current.darkMode);
    if (initialSettings) {
      loadedRef.current = true;
      settingsRef.current = initialSettings;
      setSettings(initialSettings);
      applyThemeClass(initialSettings.darkMode);
      writeCachedSettings(initialSettings);
      setLoaded(true);
      return;
    }

    api
      .getSettings()
      .then((res) => {
        const pending = pendingPatchRef.current;
        const hasPending = Object.keys(pending).length > 0;
        const merged: AppSettings = hasPending
          ? { ...res.settings, ...pending }
          : res.settings;

        pendingPatchRef.current = {};
        loadedRef.current = true;
        settingsRef.current = merged;
        setSettings(merged);
        applyThemeClass(merged.darkMode);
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
    settingsRef.current = next;
    setSettings(next);
    applyThemeClass(next.darkMode);
    writeCachedSettings(next);
    if (!loadedRef.current) {
      pendingPatchRef.current = { ...pendingPatchRef.current, ...next };
      return;
    }
    await api.saveSettings(next);
  }, []);

  const patchSettings = useCallback(async (partial: Partial<AppSettings>) => {
    const next = { ...settingsRef.current, ...partial };
    settingsRef.current = next;
    setSettings(next);
    applyThemeClass(next.darkMode);
    writeCachedSettings(next);
    if (!loadedRef.current) {
      pendingPatchRef.current = { ...pendingPatchRef.current, ...partial };
      return;
    }
    await api.patchSettings(partial);
  }, []);

  const toggleDarkMode = useCallback(async () => {
    await patchSettings({ darkMode: !settingsRef.current.darkMode });
  }, [patchSettings]);

  const contextValue = useMemo(
    () => ({ settings, loaded, updateSettings, patchSettings, toggleDarkMode }),
    [settings, loaded, updateSettings, patchSettings, toggleDarkMode],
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
