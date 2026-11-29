import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { BookOpen, Loader2, Lock } from 'lucide-react';
import { api } from '../api/client';

type AuthMode = 'bypass' | 'password' | 'access';

interface AuthContextValue {
  mode: AuthMode;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  mode: 'bypass',
  logout: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [checking, setChecking] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [mode, setMode] = useState<AuthMode>('bypass');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const checkStatus = useCallback(async () => {
    setChecking(true);
    setStatusError(null);
    try {
      const res = await api.getAuthStatus();
      setMode(res.mode);
      setAuthenticated(res.authenticated);
      if (!res.authenticated && res.error) {
        setStatusError(res.error);
      }
    } catch (err) {
      setAuthenticated(false);
      setStatusError(
        err instanceof Error ? err.message : 'Unable to verify authentication status',
      );
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.login(password);
      setPassword('');
      setAuthenticated(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect password');
    } finally {
      setSubmitting(false);
    }
  };

  const logout = useCallback(async () => {
    await api.logout();
    setAuthenticated(false);
  }, []);

  if (checking) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-emerald-500" />
      </div>
    );
  }

  if (mode === 'password' && !authenticated) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl space-y-5"
        >
          <div className="text-center space-y-2">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <BookOpen className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold tracking-tight">Opening Mastery</h1>
            <p className="text-xs text-slate-400">
              Enter your personal passphrase to unlock your courses.
            </p>
          </div>

          <div className="space-y-2">
            <label className="block">
              <span className="sr-only">Passphrase</span>
              <input
                type="password"
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Passphrase"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </label>

            {error && (
              <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting || !password.trim()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Lock className="h-4 w-4" />
            )}
            <span>{submitting ? 'Unlocking...' : 'Unlock'}</span>
          </button>

          <p className="text-center text-[11px] text-slate-500">
            Stays unlocked for 30 days on this browser.
          </p>
        </form>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl space-y-4 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
            <Lock className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-bold tracking-tight">Authentication Required</h1>
            <p className="text-xs text-slate-400">
              {mode === 'access'
                ? 'Sign in through Cloudflare Access or check your server Access configuration.'
                : 'Could not reach the authentication service.'}
            </p>
          </div>
          {statusError && (
            <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300 text-left">
              {statusError}
            </p>
          )}
          <button
            type="button"
            onClick={() => void checkStatus()}
            className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 transition"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return <AuthContext.Provider value={{ mode, logout }}>{children}</AuthContext.Provider>;
}
