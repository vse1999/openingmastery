import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Loader2, Lock } from 'lucide-react';
import type { AppSettings, DashboardStats } from '@shared/types';
import { api, ApiError } from '../api/client';
import { BrandMark } from './Layout';
import { Button, FeedbackBanner, Panel } from './ui';

type AuthMode = 'bypass' | 'password' | 'access';

const LAST_AUTH_CACHE_KEY = 'om_last_authed_v1';

function readLastAuthedMode(): AuthMode | null {
  try {
    const raw = localStorage.getItem(LAST_AUTH_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { mode?: AuthMode };
    if (parsed.mode === 'bypass' || parsed.mode === 'password' || parsed.mode === 'access') {
      return parsed.mode;
    }
    return null;
  } catch {
    return null;
  }
}

function writeLastAuthedMode(mode: AuthMode): void {
  try {
    localStorage.setItem(LAST_AUTH_CACHE_KEY, JSON.stringify({ mode, ts: Date.now() }));
  } catch {
    // ignore storage errors
  }
}

function clearLastAuthedMode(): void {
  try {
    localStorage.removeItem(LAST_AUTH_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
}

interface AuthContextValue {
  mode: AuthMode;
  initialSettings: AppSettings | null;
  initialDashboard: DashboardStats | null;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  mode: 'bypass',
  initialSettings: null,
  initialDashboard: null,
  logout: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [initialCache] = useState(() => {
    const cachedMode = readLastAuthedMode();
    const cachedDash = api.getCachedDashboard();
    if (cachedMode && cachedDash) {
      return { mode: cachedMode, dash: cachedDash };
    }
    return null;
  });

  const [checking, setChecking] = useState(() => initialCache === null);
  const [authenticated, setAuthenticated] = useState(() => initialCache !== null);
  const [mode, setMode] = useState<AuthMode>(() => initialCache?.mode ?? 'bypass');
  const [initialSettings, setInitialSettings] = useState<AppSettings | null>(null);
  const [initialDashboard, setInitialDashboard] = useState<DashboardStats | null>(
    () => initialCache?.dash ?? null,
  );
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const isFirstCheckRef = useRef(true);
  const hasOptimisticAuthRef = useRef(initialCache !== null);

  const checkStatus = useCallback(async () => {
    const isFirstCheck = isFirstCheckRef.current;
    isFirstCheckRef.current = false;
    if (!hasOptimisticAuthRef.current) {
      setChecking(true);
    }
    setStatusError(null);
    try {
      const res = await api.getBootstrap(!isFirstCheck);
      setMode(res.mode);
      setAuthenticated(res.authenticated);
      setInitialSettings(res.settings ?? null);
      setInitialDashboard(res.dashboard ?? null);
      if (res.authenticated) {
        hasOptimisticAuthRef.current = true;
        writeLastAuthedMode(res.mode);
      } else {
        hasOptimisticAuthRef.current = false;
        clearLastAuthedMode();
        api.clearClientCaches();
      }
      if (res.dashboard) {
        api.setCachedDashboard(res.dashboard);
      }
      if (!res.authenticated && res.error) {
        setStatusError(res.error);
      }
    } catch (err) {
      const cachedMode = readLastAuthedMode();
      const cachedDash = api.getCachedDashboard();
      if (!(err instanceof ApiError) && cachedMode && cachedDash) {
        setMode(cachedMode);
        setAuthenticated(true);
        setInitialSettings(null);
        setInitialDashboard(cachedDash);
        setStatusError(null);
      } else {
        hasOptimisticAuthRef.current = false;
        setAuthenticated(false);
        setInitialSettings(null);
        setInitialDashboard(null);
        setStatusError(
          err instanceof Error ? err.message : 'Unable to verify authentication status',
        );
      }
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  useEffect(() => {
    const onOnline = () => {
      void checkStatus();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [checkStatus]);

  useEffect(() => {
    return api.onUnauthorized(() => {
      clearLastAuthedMode();
      api.clearClientCaches();
      setAuthenticated(false);
      setInitialSettings(null);
      setInitialDashboard(null);
    });
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.login(password);
      setPassword('');
      const res = await api.getBootstrap(true);
      setMode(res.mode);
      setAuthenticated(res.authenticated);
      setInitialSettings(res.settings ?? null);
      setInitialDashboard(res.dashboard ?? null);
      if (res.authenticated) {
        writeLastAuthedMode(res.mode);
      }
      if (res.dashboard) {
        api.setCachedDashboard(res.dashboard);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect password');
    } finally {
      setSubmitting(false);
    }
  };

  const logout = useCallback(async () => {
    await api.logout();
    clearLastAuthedMode();
    api.clearClientCaches();
    setAuthenticated(false);
    setInitialSettings(null);
    setInitialDashboard(null);
  }, []);

  const authValue = useMemo(
    () => ({ mode, initialSettings, initialDashboard, logout }),
    [mode, initialSettings, initialDashboard, logout],
  );

  if (checking) {
    return (
      <div className="min-h-screen bg-canvas text-fg-secondary flex items-center justify-center">
        <Loader2
          className="h-6 w-6 animate-spin text-accent-text"
          aria-label="Checking authentication"
        />
      </div>
    );
  }

  if (mode === 'password' && !authenticated) {
    return (
      <div className="min-h-screen bg-canvas text-fg flex items-center justify-center p-4">
        <Panel
          as="form"
          emphasis="hero"
          padding="lg"
          onSubmit={(e: FormEvent) => void handleSubmit(e)}
          className="om-enter w-full max-w-sm space-y-6 shadow-3 style-editorial:border style-editorial:border-border-strong style-editorial:bg-surface style-editorial:p-7"
        >
          <div className="flex flex-col items-center text-center space-y-3">
            <BrandMark size="lg" />
            <div className="space-y-1">
              <h1 className="om-display text-2xl text-fg style-editorial:text-3xl style-arena:text-3xl">
                Opening Mastery
              </h1>
              <p className="text-xs text-fg-muted">
                Enter your personal passphrase to unlock your courses.
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            <label className="block">
              <span className="sr-only">Passphrase</span>
              <input
                type="password"
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Passphrase"
                className="w-full rounded-control border border-border-strong bg-canvas px-3.5 py-2.5 text-sm text-fg placeholder:text-fg-muted focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              />
            </label>

            {(error || statusError) && (
              <FeedbackBanner kind="error" compact>
                {error || statusError}
              </FeedbackBanner>
            )}
          </div>

          <Button
            type="submit"
            variant="primary"
            size="md"
            fullWidth
            disabled={submitting || !password.trim()}
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Lock className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{submitting ? 'Unlocking...' : 'Unlock'}</span>
          </Button>

          <p className="text-center text-xs text-fg-muted">
            Stays unlocked for 30 days on this browser.
          </p>
        </Panel>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen bg-canvas text-fg flex items-center justify-center p-4">
        <Panel
          emphasis="default"
          padding="lg"
          className="om-enter w-full max-w-sm shadow-3 space-y-4 text-center style-editorial:border style-editorial:border-border-strong style-editorial:bg-surface style-editorial:p-6"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-inset bg-[color-mix(in_srgb,var(--om-warn-text)_14%,transparent)] text-warn-text">
            <Lock className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="om-display text-lg text-fg">Authentication Required</h1>
            <p className="text-xs text-fg-muted">
              {mode === 'access'
                ? 'Sign in through Cloudflare Access or check your server Access configuration.'
                : 'Could not reach the authentication service.'}
            </p>
          </div>
          {statusError && (
            <FeedbackBanner kind="error" compact className="text-left">
              {statusError}
            </FeedbackBanner>
          )}
          <Button
            variant="primary"
            size="md"
            fullWidth
            onClick={() => void checkStatus()}
          >
            Retry
          </Button>
        </Panel>
      </div>
    );
  }

  return (
    <AuthContext.Provider value={authValue}>
      {children}
    </AuthContext.Provider>
  );
}
