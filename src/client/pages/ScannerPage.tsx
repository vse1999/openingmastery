import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { parseUci } from 'chessops/util';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cpu,
  Flag,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Swords,
} from 'lucide-react';
import {
  SYSTEM_MISTAKES_COURSE_ID,
  type ChapterData,
  type CourseIndex,
  type ImportedGameSummary,
  type LinkedAccount,
  type ParsedPlatformGame,
  type Platform,
  type RepertoireReport,
  type TimeClass,
} from '@shared/types';
import { api, type MistakeEventPayload } from '../api/client';
import { trainingOutbox } from '../api/outbox';
import {
  compressJsonToGzipBase64,
  fetchChessComGames,
  fetchLichessGames,
  type RateLimitInfo,
  type SyncProgressInfo,
} from '../api/platformSync';
import { createScannerCheckpointer } from '../api/scannerCheckpoints';
import { ChessBoard } from '../components/ChessBoard';
import { ExplorerPanel } from '../components/ExplorerPanel';
import { SyncStatusPill } from '../components/SyncStatusPill';
import { Button, buttonClasses, Card, FeedbackBanner } from '../components/ui';
import {
  getOptimalWorkerCount,
  runGameAnalysisPool,
  type GameAnalysisProgress,
} from '../workers/analysisPool';
import { trainingWorkerClient } from '../workers/trainingWorkerClient';

const TIME_CLASS_OPTIONS: ReadonlyArray<{ value: TimeClass; label: string }> = [
  { value: 'bullet', label: 'Bullet' },
  { value: 'blitz', label: 'Blitz' },
  { value: 'rapid', label: 'Rapid' },
  { value: 'classical', label: 'Classical' },
];

type Phase1Tab = 'lapses' | 'unstudied' | 'holes';
type AnalysisStatus = 'idle' | 'running' | 'paused' | 'done';

function formatPct(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—';
  return `${(rate * 100).toFixed(1)}%`;
}

function formatTagLabel(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function uciToSanFromFen(fen: string | null | undefined, uci: string | null | undefined): string {
  if (!uci) return '—';
  if (!fen) return uci;
  const setupRes = parseFen(fen);
  if (setupRes.isErr) return uci;
  const posRes = Chess.fromSetup(setupRes.value);
  if (posRes.isErr) return uci;
  const move = parseUci(uci);
  if (!move || !posRes.value.isLegal(move)) return uci;
  return makeSan(posRes.value, move);
}

function uciToSanFromFenKey(fenKey: string, uci: string | null | undefined): string {
  return uciToSanFromFen(`${fenKey} 0 1`, uci);
}

function formatDateShort(ms: number): string {
  if (!ms) return 'Never';
  return new Date(ms).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export function ScannerPage() {
  // Linked accounts & sync settings
  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);
  const [lichessUsername, setLichessUsername] = useState('');
  const [chesscomUsername, setChesscomUsername] = useState('');
  const [timeClasses, setTimeClasses] = useState<TimeClass[]>(['blitz', 'rapid']);
  const [fsrsCreditGoodEnabled, setFsrsCreditGoodEnabled] = useState(false);

  const [loadingInit, setLoadingInit] = useState(true);
  const [savingAccounts, setSavingAccounts] = useState(false);
  const [syncingGames, setSyncingGames] = useState(false);
  const [scanningRepertoire, setScanningRepertoire] = useState(false);

  const [syncProgress, setSyncProgress] = useState<SyncProgressInfo | null>(null);
  const [rateLimitCountdown, setRateLimitCountdown] = useState<{
    platform: Platform;
    secondsLeft: number;
    attempt: number;
  } | null>(null);

  const [banner, setBanner] = useState<{
    kind: 'info' | 'warn' | 'error' | 'success';
    text: string;
  } | null>(null);

  // Stored games & report
  const [gamesById, setGamesById] = useState<Map<string, ParsedPlatformGame>>(() => new Map());
  const [importedSummaries, setImportedSummaries] = useState<ImportedGameSummary[]>([]);
  const [report, setReport] = useState<RepertoireReport | null>(null);
  const [activeTab, setActiveTab] = useState<Phase1Tab>('lapses');
  const [selectedHoleIdx, setSelectedHoleIdx] = useState<number>(0);

  // Phase 2 engine analysis state
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>('idle');
  const [analysisTotal, setAnalysisTotal] = useState(0);
  const [analysisCompleted, setAnalysisCompleted] = useState(0);
  const [currentGameProgress, setCurrentGameProgress] = useState<GameAnalysisProgress | null>(null);
  const [liveMistakes, setLiveMistakes] = useState<MistakeEventPayload[]>([]);
  const [flaggedIds, setFlaggedIds] = useState<Set<string>>(() => new Set());
  const [flaggingId, setFlaggingId] = useState<string | null>(null);
  const [syncingMistakesCourse, setSyncingMistakesCourse] = useState(false);
  const [mistakesSynced, setMistakesSynced] = useState(false);

  const analysisAbortRef = useRef<AbortController | null>(null);

  // 429 backoff countdown timer
  useEffect(() => {
    if (!rateLimitCountdown || rateLimitCountdown.secondsLeft <= 0) return;
    const timer = setInterval(() => {
      setRateLimitCountdown((prev) => {
        if (!prev) return null;
        if (prev.secondsLeft <= 1) return null;
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [rateLimitCountdown]);

  // Abort analysis on unmount
  useEffect(() => {
    return () => {
      analysisAbortRef.current?.abort();
    };
  }, []);

  const loadInitialData = useCallback(async () => {
    setLoadingInit(true);
    try {
      const [acctRes, reportRes, gamesRes, mistakesRes] = await Promise.all([
        api.getScannerAccounts(),
        api.getRepertoireReport().catch(() => null),
        api.getScannerGames({ limit: 200 }).catch(() => ({ games: [] })),
        api.getScannerMistakes(100).catch(() => ({ mistakes: [] })),
      ]);

      setAccounts(acctRes.accounts);
      const lichess = acctRes.accounts.find((a) => a.platform === 'lichess');
      const chesscom = acctRes.accounts.find((a) => a.platform === 'chesscom');
      if (lichess) {
        setLichessUsername(lichess.username);
        if (lichess.timeClasses.length > 0) setTimeClasses(lichess.timeClasses);
        setFsrsCreditGoodEnabled(lichess.fsrsCreditGoodEnabled);
      }
      if (chesscom) {
        setChesscomUsername(chesscom.username);
        if (!lichess && chesscom.timeClasses.length > 0) setTimeClasses(chesscom.timeClasses);
        if (!lichess) setFsrsCreditGoodEnabled(chesscom.fsrsCreditGoodEnabled);
      }

      if (reportRes) setReport(reportRes);
      setImportedSummaries(gamesRes.games);
      if (mistakesRes.mistakes.length > 0) {
        setLiveMistakes(mistakesRes.mistakes);
        setFlaggedIds(
          new Set(mistakesRes.mistakes.filter((m) => m.userFlaggedWrong).map((m) => m.id)),
        );
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load scanner data',
      });
    } finally {
      setLoadingInit(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  const loadHydratedGames = useCallback(async (): Promise<{
    games: ParsedPlatformGame[];
    summaries: ImportedGameSummary[];
  }> => {
    const allSummaries: ImportedGameSummary[] = [];
    const PAGE_SIZE = 200;
    const MAX_PAGES = 10;
    for (let page = 0; page < MAX_PAGES; page++) {
      const offset = page * PAGE_SIZE;
      const res = await api.getScannerGames({ limit: PAGE_SIZE, offset });
      allSummaries.push(...res.games);
      if (res.games.length < PAGE_SIZE || (res.total !== undefined && allSummaries.length >= res.total)) {
        break;
      }
    }
    setImportedSummaries(allSummaries);

    const nextMap = new Map(gamesById);
    const missingKeys = new Set<string>();
    for (const s of allSummaries) {
      if (!nextMap.has(s.id) && s.r2PgnKey) {
        missingKeys.add(s.r2PgnKey);
      }
    }

    for (const key of missingKeys) {
      try {
        const bundle = await api.getScannerBundle<{ games?: ParsedPlatformGame[] }>(key);
        if (Array.isArray(bundle.games)) {
          for (const g of bundle.games) {
            nextMap.set(g.id, g);
          }
        }
      } catch {
        // Skip unreadable bundle
      }
    }

    setGamesById(nextMap);
    return {
      games: Array.from(nextMap.values()).sort((a, b) => b.endTime - a.endTime),
      summaries: allSummaries,
    };
  }, [gamesById]);

  const runRepertoireScan = useCallback(
    async (targetGames: ParsedPlatformGame[], creditGood: boolean) => {
      if (targetGames.length === 0) return;
      setScanningRepertoire(true);
      try {
        const { courses: courseSummaries } = await api.getCourses();
        const userSummaries = courseSummaries.filter((c) => c.id !== SYSTEM_MISTAKES_COURSE_ID);

        if (userSummaries.length === 0) {
          setBanner({
            kind: 'info',
            text: 'No user courses found to scan against. Import a course to track repertoire deviations.',
          });
          return;
        }

        const courseIndices: CourseIndex[] = [];
        const chaptersByCourse: Record<string, ChapterData[]> = {};
        const allCards = (await api.getReviewCards()).cards;

        for (const summary of userSummaries) {
          const idx = await api.getCourseIndex(summary.id);
          courseIndices.push(idx);
          chaptersByCourse[summary.id] = await api.loadAllCourseChapters(idx);
        }

        const result = await trainingWorkerClient.scanGamesRepertoire({
          courses: courseIndices,
          chaptersByCourse,
          cards: allCards,
          games: targetGames.map((g) => ({
            id: g.id,
            endTime: g.endTime,
            playerColor: g.playerColor,
            movesUci: g.movesUci,
          })),
          fsrsCreditGoodEnabled: creditGood,
        });

        const cardEventIds = new Set<string>();
        for (const update of result.cardUpdates) {
          cardEventIds.add(update.event.id);
          await trainingOutbox.enqueueGameEvidence({
            courseId: update.cardUpdate.courseId,
            card: update.cardUpdate,
            baseLastReview: update.baseLastReview,
            event: update.event,
          });
        }

        const nonCardEvents = result.events.filter((ev) => !cardEventIds.has(ev.id));
        const REPERTOIRE_EVENTS_BATCH_SIZE = 500;
        for (let i = 0; i < nonCardEvents.length; i += REPERTOIRE_EVENTS_BATCH_SIZE) {
          await api.recordRepertoireEvents(
            nonCardEvents.slice(i, i + REPERTOIRE_EVENTS_BATCH_SIZE),
          );
        }

        const updatedReport = await api.getRepertoireReport();
        setReport(updatedReport);
        setBanner({
          kind: 'success',
          text: `Scanned ${targetGames.length} games: ${result.events.length} repertoire events (${result.cardUpdates.length} FSRS updates queued).`,
        });
      } catch (err) {
        setBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Repertoire scan failed',
        });
      } finally {
        setScanningRepertoire(false);
      }
    },
    [],
  );

  const handleToggleTimeClass = (tc: TimeClass) => {
    setTimeClasses((prev) =>
      prev.includes(tc) ? prev.filter((item) => item !== tc) : [...prev, tc],
    );
  };

  const handleSaveAccounts = async () => {
    const li = lichessUsername.trim();
    const cc = chesscomUsername.trim();
    if (!li && !cc) {
      setBanner({ kind: 'warn', text: 'Enter at least one Lichess or Chess.com username.' });
      return;
    }

    setSavingAccounts(true);
    setBanner(null);
    try {
      const saved: LinkedAccount[] = [];
      if (li) {
        const res = await api.saveScannerAccount({
          platform: 'lichess',
          username: li,
          timeClasses,
          fsrsCreditGoodEnabled,
        });
        saved.push(res.account);
      }
      if (cc) {
        const res = await api.saveScannerAccount({
          platform: 'chesscom',
          username: cc,
          timeClasses,
          fsrsCreditGoodEnabled,
        });
        saved.push(res.account);
      }
      setAccounts((prev) => {
        const byPlatform = new Map<Platform, LinkedAccount>();
        for (const a of prev) byPlatform.set(a.platform, a);
        for (const a of saved) byPlatform.set(a.platform, a);
        return Array.from(byPlatform.values());
      });
      setBanner({ kind: 'success', text: 'Scanner account settings saved.' });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save accounts',
      });
    } finally {
      setSavingAccounts(false);
    }
  };

  const handleSyncGames = async () => {
    const li = lichessUsername.trim();
    const cc = chesscomUsername.trim();
    if (!li && !cc) {
      setBanner({ kind: 'warn', text: 'Enter a Lichess or Chess.com username first.' });
      return;
    }

    setSyncingGames(true);
    setSyncProgress(null);
    setRateLimitCountdown(null);
    setBanner(null);

    const onRateLimit = (info: RateLimitInfo) => {
      const backoffSec = info.retryAfterSec * 2 ** (info.attempt - 1);
      setRateLimitCountdown({
        platform: info.platform,
        secondsLeft: backoffSec,
        attempt: info.attempt,
      });
    };

    const uploadSyncedGames = async (params: {
      platform: Platform;
      username: string;
      games: ParsedPlatformGame[];
      lastSyncMs?: number | null;
      currentMonthEtag?: string | null;
    }) => {
      const SYNC_GAMES_BATCH_SIZE = 200;
      const { platform, username, games, lastSyncMs, currentMonthEtag } = params;
      setSyncProgress({ platform, fetched: games.length, stage: 'saving' });

      for (let i = 0; i < games.length; i += SYNC_GAMES_BATCH_SIZE) {
        const slice = games.slice(i, i + SYNC_GAMES_BATCH_SIZE);
        const isLastBatch = i + SYNC_GAMES_BATCH_SIZE >= games.length;
        const batchIdx = Math.floor(i / SYNC_GAMES_BATCH_SIZE);
        const bundleGzipBase64 = await compressJsonToGzipBase64({ games: slice });
        const bundleKey = `games/${platform}/${username.toLowerCase()}-${Date.now()}-${batchIdx}.json.gz`;
        await api.syncScannerGames({
          platform,
          username,
          bundleKey,
          bundleGzipBase64,
          lastSyncMs: isLastBatch ? lastSyncMs : undefined,
          currentMonthEtag: isLastBatch ? currentMonthEtag : undefined,
          games: slice,
        });
      }
    };

    try {
      const newlySyncedGames: ParsedPlatformGame[] = [];

      if (li) {
        const existingLi = accounts.find(
          (a) => a.platform === 'lichess' && a.username.toLowerCase() === li.toLowerCase(),
        );
        if (!existingLi) {
          await api.saveScannerAccount({
            platform: 'lichess',
            username: li,
            timeClasses,
            fsrsCreditGoodEnabled,
          });
        }
        const res = await fetchLichessGames({
          username: li,
          sinceMs: existingLi?.lastSyncMs ?? 0,
          overlapWindowMs: 2 * 3_600_000,
          knownGameIds: new Set(importedSummaries.map((g) => g.id)),
          timeClasses,
          onProgress: (info) => setSyncProgress(info),
          onRateLimit,
        });
        if (res.games.length > 0) {
          await uploadSyncedGames({
            platform: 'lichess',
            username: li,
            games: res.games,
            lastSyncMs: res.lastSyncMs,
          });
          newlySyncedGames.push(...res.games);
        }
      }

      if (cc) {
        const existingCc = accounts.find(
          (a) => a.platform === 'chesscom' && a.username.toLowerCase() === cc.toLowerCase(),
        );
        if (!existingCc) {
          await api.saveScannerAccount({
            platform: 'chesscom',
            username: cc,
            timeClasses,
            fsrsCreditGoodEnabled,
          });
        }
        const now = new Date();
        const currentMonthSuffix = `/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const currentMonthUrl = `https://api.chess.com/pub/player/${encodeURIComponent(cc)}/games${currentMonthSuffix}`;
        const cachedArchiveEtas: Record<string, string | null> = existingCc?.currentMonthEtag
          ? { [currentMonthUrl]: existingCc.currentMonthEtag }
          : {};

        const res = await fetchChessComGames({
          username: cc,
          sinceMs: existingCc?.lastSyncMs ?? 0,
          cachedArchiveEtas,
          timeClasses,
          onProgress: (info) => setSyncProgress(info),
          onRateLimit,
        });
        if (res.games.length > 0) {
          await uploadSyncedGames({
            platform: 'chesscom',
            username: cc,
            games: res.games,
            lastSyncMs: res.lastSyncMs,
            currentMonthEtag: res.currentMonthEtag,
          });
          newlySyncedGames.push(...res.games);
        }
      }

      setRateLimitCountdown(null);
      setSyncProgress(null);

      api
        .getScannerAccounts()
        .then((acctRes) => setAccounts(acctRes.accounts))
        .catch(() => {});

      if (newlySyncedGames.length > 0) {
        setGamesById((prev) => {
          const next = new Map(prev);
          for (const g of newlySyncedGames) next.set(g.id, g);
          return next;
        });
        const gamesRes = await api.getScannerGames({ limit: 200 }).catch(() => ({ games: [] }));
        setImportedSummaries(gamesRes.games);
        await runRepertoireScan(newlySyncedGames, fsrsCreditGoodEnabled);
      } else {
        setBanner({ kind: 'info', text: 'No new games found since your last sync.' });
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Game sync failed',
      });
    } finally {
      setSyncingGames(false);
    }
  };

  const handleRescanRepertoire = async () => {
    setBanner(null);
    const { games: allGames } = await loadHydratedGames();
    if (allGames.length === 0) {
      setBanner({ kind: 'info', text: 'Sync games first before running a repertoire scan.' });
      return;
    }
    await runRepertoireScan(allGames, fsrsCreditGoodEnabled);
  };

  const handleStartOrResumeAnalysis = async () => {
    setBanner(null);
    const { games: allGames, summaries } = await loadHydratedGames();
    if (allGames.length === 0) {
      setBanner({ kind: 'info', text: 'No synced games available for engine analysis.' });
      return;
    }

    const sortedNewestFirst = [...allGames].sort((a, b) => b.endTime - a.endTime);
    const serverAnalyzedIds = new Set(
      summaries.filter((s) => s.analysisStatus === 'analyzed').map((s) => s.id),
    );
    const controller = new AbortController();
    analysisAbortRef.current = controller;

    setAnalysisStatus('running');
    setAnalysisTotal(sortedNewestFirst.length);
    setAnalysisCompleted(0);
    setCurrentGameProgress(null);

    try {
      const checkpointer = createScannerCheckpointer();
      const completedIds = await checkpointer.getCompletedGameIds();
      const alreadyDoneCount = sortedNewestFirst.filter(
        (g) => completedIds.has(g.id) || serverAnalyzedIds.has(g.id),
      ).length;
      setAnalysisCompleted(alreadyDoneCount);

      const res = await runGameAnalysisPool({
        games: sortedNewestFirst,
        alreadyAnalyzedIds: serverAnalyzedIds,
        workerCount: getOptimalWorkerCount(),
        checkpointer,
        signal: controller.signal,
        onGameProgress: (progress) => {
          setCurrentGameProgress(progress);
        },
        onGameComplete: (checkpoint) => {
          setAnalysisCompleted((c) => Math.min(sortedNewestFirst.length, c + 1));
          if (checkpoint.mistakes.length > 0) {
            setLiveMistakes((prev) => {
              const seen = new Set(prev.map((m) => m.id));
              const added = checkpoint.mistakes.filter((m) => !seen.has(m.id));
              return [...added, ...prev].slice(0, 100);
            });
          }
        },
      });

      if (res.aborted) {
        setAnalysisStatus('paused');
      } else {
        setAnalysisStatus('done');
        if (res.mistakesCount > 0) {
          void api
            .syncMistakesCourse()
            .then(() => setMistakesSynced(true))
            .catch(() => {});
        }
        setBanner({
          kind: 'success',
          text: `Engine scan complete: ${res.analyzedCount} analyzed, ${res.skippedCount} resumed/skipped, ${res.mistakesCount} mistakes tagged.`,
        });
      }
    } catch (err) {
      if (isAbortError(err)) {
        setAnalysisStatus('paused');
      } else {
        setAnalysisStatus('paused');
        setBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Background engine scan failed',
        });
      }
    } finally {
      analysisAbortRef.current = null;
    }
  };

  const handlePauseAnalysis = () => {
    analysisAbortRef.current?.abort();
    setAnalysisStatus('paused');
  };

  const handleFlagMistake = async (mistakeId: string) => {
    if (flaggingId) return;
    setFlaggingId(mistakeId);
    try {
      await api.flagMistakeTag(mistakeId, true);
      setFlaggedIds((prev) => {
        const next = new Set(prev);
        next.add(mistakeId);
        return next;
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to flag mistake tag',
      });
    } finally {
      setFlaggingId(null);
    }
  };

  const handleSyncMistakesCourse = async () => {
    setSyncingMistakesCourse(true);
    try {
      const res = await api.syncMistakesCourse();
      setMistakesSynced(true);
      setBanner({
        kind: 'success',
        text: `Synced My Game Mistakes course (${res.chapterCount ?? 0} chapters).`,
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to sync My Game Mistakes course',
      });
    } finally {
      setSyncingMistakesCourse(false);
    }
  };

  const rankedHoles = useMemo(() => {
    if (!report) return [];
    return [...report.holes].sort((a, b) => b.count - a.count);
  }, [report]);

  const selectedHole = rankedHoles[selectedHoleIdx] ?? rankedHoles[0] ?? null;
  const selectedHoleFen = selectedHole ? `${selectedHole.fenKey} 0 1` : 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const emptyRepertoireSet = useMemo(() => new Set<string>(), []);

  const analysisPct =
    analysisTotal > 0 ? Math.min(100, Math.round((analysisCompleted / analysisTotal) * 100)) : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Game Scanner</h1>
          <p className="text-sm text-fg-muted">
            Sync Lichess &amp; Chess.com games, track repertoire deviations, and run background Stockfish analysis.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SyncStatusPill />
          <Link to="/insights" className={buttonClasses({ variant: 'outline', size: 'sm' })}>
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Player Insights
          </Link>
        </div>
      </div>

      {banner && (
        <FeedbackBanner kind={banner.kind} compact>
          {banner.text}
        </FeedbackBanner>
      )}

      {rateLimitCountdown && (
        <FeedbackBanner kind="warn" compact>
          Rate limited by {rateLimitCountdown.platform === 'lichess' ? 'Lichess' : 'Chess.com'} (attempt{' '}
          {rateLimitCountdown.attempt}). Retrying in {rateLimitCountdown.secondsLeft}s…
        </FeedbackBanner>
      )}

      {/* 1. Linked Accounts & Incremental Sync + 3. North-Star Card */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card padding="lg" className="lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-fg">Linked Accounts &amp; Sync</h2>
            <span className="text-xs text-fg-muted">
              {importedSummaries.length} imported games
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-fg-muted">Lichess Username</span>
              <input
                type="text"
                value={lichessUsername}
                onChange={(e) => setLichessUsername(e.target.value)}
                placeholder="e.g. DrNykterstein"
                disabled={loadingInit || syncingGames}
                className="w-full rounded-xl border border-border-strong bg-surface-subtle px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent/70"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-fg-muted">Chess.com Username</span>
              <input
                type="text"
                value={chesscomUsername}
                onChange={(e) => setChesscomUsername(e.target.value)}
                placeholder="e.g. MagnusCarlsen"
                disabled={loadingInit || syncingGames}
                className="w-full rounded-xl border border-border-strong bg-surface-subtle px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent/70"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-fg-muted">Time controls:</span>
              {TIME_CLASS_OPTIONS.map((tc) => {
                const checked = timeClasses.includes(tc.value);
                return (
                  <label
                    key={tc.value}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-xs text-fg cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleTimeClass(tc.value)}
                      className="accent-accent"
                    />
                    {tc.label}
                  </label>
                );
              })}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-fg cursor-pointer select-none">
              <input
                type="checkbox"
                checked={fsrsCreditGoodEnabled}
                onChange={(e) => setFsrsCreditGoodEnabled(e.target.checked)}
                className="accent-accent"
              />
              <span>Opt-in FSRS &ldquo;Good&rdquo; credit for verified online games</span>
            </label>
          </div>

          {syncProgress && (
            <div className="rounded-xl border border-border bg-surface-subtle px-3 py-2 text-xs text-fg-muted">
              {syncProgress.stage === 'saving' ? 'Saving' : 'Fetching'}{' '}
              {syncProgress.platform === 'lichess' ? 'Lichess' : 'Chess.com'} games:{' '}
              <span className="font-semibold text-fg">{syncProgress.fetched}</span> fetched
              {syncProgress.stage === 'saving' ? '…' : ''}
              {syncProgress.archiveUrl ? ` (${syncProgress.archiveUrl.split('/').slice(-2).join('/')})` : ''}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSaveAccounts}
              disabled={savingAccounts || loadingInit}
            >
              {savingAccounts ? 'Saving…' : 'Save Account'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSyncGames}
              disabled={syncingGames || scanningRepertoire || loadingInit}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncingGames ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {syncingGames ? 'Syncing Games…' : 'Sync Games'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRescanRepertoire}
              disabled={scanningRepertoire || syncingGames || loadingInit}
            >
              <RotateCcw
                className={`h-3.5 w-3.5 ${scanningRepertoire ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {scanningRepertoire ? 'Scanning…' : 'Re-scan Repertoire'}
            </Button>
          </div>
        </Card>

        {/* 3. North-Star Card (F6) */}
        <Card padding="lg" className="flex flex-col justify-between space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-fg">Repertoire Deviation</h2>
            <Activity className="h-4 w-4 text-accent-text" aria-hidden="true" />
          </div>

          <div className="space-y-3">
            <div>
              <div className="text-xs text-fg-muted">30-Day Rolling Deviation Rate</div>
              <div className="text-3xl font-bold text-fg">
                {formatPct(report?.deviationTrend.rolling30dRate)}
              </div>
              <div className="text-xs text-fg-muted">
                Across {report?.deviationTrend.totalGames ?? 0} tracked games
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-surface-subtle p-3 text-xs">
              <div>
                <div className="text-fg-muted">Pre-Drill Rate</div>
                <div className="text-base font-semibold text-fg">
                  {formatPct(report?.deviationTrend.preDrillRate)}
                </div>
              </div>
              <div>
                <div className="text-fg-muted">Post-Drill Rate</div>
                <div className="text-base font-semibold text-accent-text">
                  {formatPct(report?.deviationTrend.postDrillRate)}
                </div>
              </div>
            </div>
          </div>

          <div className="text-xs text-fg-muted">
            Lower deviation after drilling confirms your FSRS reviews are sticking in real games.
          </div>
        </Card>
      </div>

      {/* 4. Three Phase 1 Tabs */}
      <Card padding="lg" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div role="tablist" aria-label="Phase 1 Repertoire Findings" className="flex flex-wrap gap-1.5">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'lapses'}
              onClick={() => setActiveTab('lapses')}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                activeTab === 'lapses'
                  ? 'bg-accent text-accent-fg'
                  : 'bg-surface-subtle text-fg-muted hover:text-fg'
              }`}
            >
              Memory Lapses ({report?.lapses.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'unstudied'}
              onClick={() => setActiveTab('unstudied')}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                activeTab === 'unstudied'
                  ? 'bg-accent text-accent-fg'
                  : 'bg-surface-subtle text-fg-muted hover:text-fg'
              }`}
            >
              Unstudied Lines ({report?.unstudied.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'holes'}
              onClick={() => setActiveTab('holes')}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                activeTab === 'holes'
                  ? 'bg-accent text-accent-fg'
                  : 'bg-surface-subtle text-fg-muted hover:text-fg'
              }`}
            >
              Opponent Holes ({rankedHoles.length})
            </button>
          </div>
        </div>

        {activeTab === 'lapses' && (
          <div className="space-y-2">
            {(!report || report.lapses.length === 0) ? (
              <p className="py-6 text-center text-sm text-fg-muted">
                No memory lapses detected yet. Sync games and scan against your courses.
              </p>
            ) : (
              report.lapses.map((lapse, idx) => {
                const expectedSan = uciToSanFromFenKey(lapse.fenKey, lapse.expectedUci);
                const playedSan = uciToSanFromFenKey(lapse.fenKey, lapse.playedUci);
                const drillHref = `/review?courseId=${encodeURIComponent(lapse.courseId)}&chapterIdx=${lapse.chapterIdx ?? 0}&drill=1`;
                const viewerHref = `/viewer/${encodeURIComponent(lapse.courseId)}?chapterIdx=${lapse.chapterIdx ?? 0}`;

                return (
                  <div
                    key={`${lapse.fenKey}:${lapse.playedUci}:${idx}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-subtle p-3"
                  >
                    <div className="space-y-0.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-red-500/15 px-1.5 py-0.5 font-semibold text-danger-text">
                          {lapse.count}× lapse
                        </span>
                        <span className="font-medium text-fg">
                          Played <span className="font-mono text-danger-text">{playedSan}</span> · Expected{' '}
                          <span className="font-mono text-accent-text">{expectedSan}</span>
                        </span>
                      </div>
                      <div className="text-fg-muted">
                        Last seen {formatDateShort(lapse.lastSeen)} · Chapter {(lapse.chapterIdx ?? 0) + 1}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Link to={viewerHref} className={buttonClasses({ variant: 'ghost', size: 'xs' })}>
                        View
                      </Link>
                      <Link to={drillHref} className={buttonClasses({ variant: 'primary', size: 'xs' })}>
                        <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                        Drill Line
                      </Link>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'unstudied' && (
          <div className="space-y-2">
            {(!report || report.unstudied.length === 0) ? (
              <p className="py-6 text-center text-sm text-fg-muted">
                No unstudied repertoire lines encountered in your games yet.
              </p>
            ) : (
              report.unstudied.map((item, idx) => {
                const expectedSan = uciToSanFromFenKey(item.fenKey, item.expectedUci);
                const learnHref = `/learn?courseId=${encodeURIComponent(item.courseId)}&chapterIdx=${item.chapterIdx ?? 0}`;

                return (
                  <div
                    key={`${item.fenKey}:${idx}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-subtle p-3"
                  >
                    <div className="space-y-0.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-warn-text">
                          {item.count}× reached
                        </span>
                        <span className="font-medium text-fg">
                          Course move: <span className="font-mono text-accent-text">{expectedSan}</span>
                        </span>
                      </div>
                      <div className="text-fg-muted">
                        Last seen {formatDateShort(item.lastSeen)} · Chapter {(item.chapterIdx ?? 0) + 1}
                      </div>
                    </div>
                    <Link to={learnHref} className={buttonClasses({ variant: 'primary', size: 'xs' })}>
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      Study Line
                    </Link>
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'holes' && (
          rankedHoles.length === 0 ? (
            <p className="py-6 text-center text-sm text-fg-muted">
              No opponent holes found yet. Sync games and scan against your repertoire.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="space-y-2 lg:col-span-5">
                {rankedHoles.map((hole, idx) => {
                  const moveSan = uciToSanFromFenKey(hole.fenKey, hole.opponentMoveUci);
                  const isSelected = idx === selectedHoleIdx;
                  return (
                    <button
                      key={`${hole.fenKey}:${hole.opponentMoveUci}:${idx}`}
                      type="button"
                      onClick={() => setSelectedHoleIdx(idx)}
                      className={`w-full rounded-xl border p-3 text-left text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                        isSelected
                          ? 'border-accent bg-accent/10'
                          : 'border-border bg-surface-subtle hover:border-border-strong'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-fg">
                          Opponent played <span className="font-mono">{moveSan}</span>
                        </span>
                        <span className="rounded bg-surface-control px-1.5 py-0.5 font-medium text-fg-muted">
                          {hole.count}×
                        </span>
                      </div>
                      <div className="mt-1 text-fg-muted">
                        Last seen {formatDateShort(hole.lastSeen)}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
                <div className="space-y-2">
                  <div className="text-xs font-medium text-fg-muted">Position Preview</div>
                  <ChessBoard fen={selectedHoleFen} interactive={false} />
                </div>
                <div className="space-y-2">
                  <div className="text-xs font-medium text-fg-muted">Opening Explorer</div>
                  <ExplorerPanel
                    fen={selectedHoleFen}
                    repertoireChildUcis={emptyRepertoireSet}
                  />
                </div>
              </div>
            </div>
          )
        )}
      </Card>

      {/* 5. Phase 2 Background Engine Scanner Card */}
      <Card padding="lg" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-accent-text" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-fg">Phase 2 Engine Scanner</h2>
              <p className="text-xs text-fg-muted">
                Runs Stockfish in Web Workers (newest games first) to tag tactical &amp; positional mistakes.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {analysisStatus === 'running' ? (
              <Button variant="warn" size="sm" onClick={handlePauseAnalysis}>
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Pause Scan
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={handleStartOrResumeAnalysis}>
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {analysisStatus === 'paused' ? 'Resume Scan' : 'Start Engine Scan'}
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              onClick={handleSyncMistakesCourse}
              disabled={syncingMistakesCourse}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              {syncingMistakesCourse ? 'Syncing…' : 'Sync My Game Mistakes'}
            </Button>

            <Link
              to={`/puzzles?courseId=${encodeURIComponent(SYSTEM_MISTAKES_COURSE_ID)}`}
              className={buttonClasses({
                variant: mistakesSynced ? 'primary' : 'outline',
                size: 'sm',
              })}
            >
              Practice Mistakes
            </Link>
          </div>
        </div>

        {(analysisStatus !== 'idle' || analysisTotal > 0) && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-fg-muted">
              <span>
                Progress: <strong className="text-fg">{analysisCompleted}</strong> / {analysisTotal} games ({analysisPct}%)
              </span>
              {currentGameProgress && (
                <span className="truncate max-w-full">
                  Current: <span className="font-mono">{currentGameProgress.gameId}</span> ·{' '}
                  {currentGameProgress.phase} ({currentGameProgress.completedPlies}/
                  {currentGameProgress.totalPlies} plies)
                </span>
              )}
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full border border-border bg-surface-subtle">
              <div
                className="h-full bg-accent transition-all duration-300"
                style={{ width: `${analysisPct}%` }}
              />
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-xs font-medium text-fg-muted">
            Live Tagged Mistakes ({liveMistakes.length})
          </div>
          {liveMistakes.length === 0 ? (
            <p className="rounded-xl border border-border bg-surface-subtle py-5 text-center text-xs text-fg-muted">
              Start the engine scan to see tagged mistakes appear here in real time.
            </p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {liveMistakes.map((m) => {
                const isFlagged = flaggedIds.has(m.id) || Boolean(m.userFlaggedWrong);
                const playedSan = uciToSanFromFen(m.fen, m.playedUci);
                const bestSan = uciToSanFromFen(m.fen, m.bestUci);
                return (
                  <div
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-subtle p-3 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-warn-text">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {formatTagLabel(m.tagId)}
                        </span>
                        <span className="text-fg-muted capitalize">{m.phase}</span>
                        <span className="font-medium text-fg">
                          −{m.winPctDrop.toFixed(1)}% win prob
                        </span>
                      </div>
                      <div className="text-fg-muted">
                        Game <span className="font-mono inline-block max-w-[140px] sm:max-w-none truncate align-bottom">{m.gameId}</span> · Ply {m.ply} · Played{' '}
                        <span className="font-mono text-danger-text">{playedSan}</span> (best{' '}
                        <span className="font-mono text-accent-text">{bestSan}</span>)
                      </div>
                    </div>

                    <Button
                      variant={isFlagged ? 'ghost' : 'outline'}
                      size="xs"
                      disabled={isFlagged || flaggingId === m.id}
                      onClick={() => handleFlagMistake(m.id)}
                    >
                      <Flag className="h-3 w-3" aria-hidden="true" />
                      {isFlagged ? 'Flagged' : 'This tag is wrong'}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
