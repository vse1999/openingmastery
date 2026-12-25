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
import { addMovesAtFen } from '@shared/repertoireEdit';
import {
  SYSTEM_MISTAKES_COURSE_ID,
  type ChapterData,
  type CourseIndex,
  type CourseSummary,
  type ImportedGameSummary,
  type LinkedAccount,
  type ParsedPlatformGame,
  type Platform,
  type PlyEvalRecord,
  type RepertoireReport,
  type TimeClass,
} from '@shared/types';
import { api, runPool, type MistakeEventPayload } from '../api/client';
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
import { GameReviewPanel } from '../components/GameReviewPanel';
import { SyncStatusPill } from '../components/SyncStatusPill';
import {
  Badge,
  BentoGrid,
  BentoItem,
  BoardFrame,
  Button,
  buttonClasses,
  DataList,
  DataRow,
  FeedbackBanner,
  PageHeader,
  Panel,
  Section,
  SegmentedControl,
  segmentedItemClasses,
  Stat,
  StatBand,
} from '../components/ui';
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
  const raw = new Date(ms).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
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
  const [totalImportedGames, setTotalImportedGames] = useState<number>(0);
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

  // Hole-to-repertoire state
  const [userCourses, setUserCourses] = useState<CourseSummary[]>([]);
  const [holeTargetCourseId, setHoleTargetCourseId] = useState('');
  const [holeTargetCourseIndex, setHoleTargetCourseIndex] = useState<CourseIndex | null>(null);
  const [holeTargetChapterIdx, setHoleTargetChapterIdx] = useState(0);
  const [holeReplyUci, setHoleReplyUci] = useState<string>('');
  const [addingHoleToRep, setAddingHoleToRep] = useState(false);
  const [holeAddedHref, setHoleAddedHref] = useState<string | null>(null);
  const [reviewingGame, setReviewingGame] = useState<{
    game: ImportedGameSummary;
    plies: PlyEvalRecord[];
  } | null>(null);
  const [loadingReviewGameId, setLoadingReviewGameId] = useState<string | null>(null);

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
      const [acctRes, reportRes, gamesRes, mistakesRes, coursesRes] = await Promise.all([
        api.getScannerAccounts(),
        api.getRepertoireReport().catch(() => null),
        api.getScannerGames({ limit: 200 }).catch(() => ({ games: [] })),
        api.getScannerMistakes(100).catch(() => ({ mistakes: [] })),
        api.getCourses().catch(() => ({ courses: [] })),
      ]);
      setUserCourses(coursesRes.courses);
      if (coursesRes.courses.length > 0) {
        setHoleTargetCourseId((prev) => prev || coursesRes.courses[0]!.id);
      }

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
      setTotalImportedGames((gamesRes as { games: ImportedGameSummary[]; total?: number }).total ?? gamesRes.games.length);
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
    setTotalImportedGames(allSummaries.length);

    const nextMap = new Map(gamesById);
    const missingKeys = new Set<string>();
    for (const s of allSummaries) {
      if (!nextMap.has(s.id) && s.r2PgnKey) {
        missingKeys.add(s.r2PgnKey);
      }
    }

    await runPool(Array.from(missingKeys), 4, async (key) => {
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
    });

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

        const courseIndices: CourseIndex[] = new Array(userSummaries.length);
        const chaptersByCourse: Record<string, ChapterData[]> = {};
        const [cardsRes] = await Promise.all([
          api.getReviewCards(),
          runPool(userSummaries, 4, async (summary, i) => {
            const idx = await api.getCourseIndex(summary.id);
            courseIndices[i] = idx;
            chaptersByCourse[summary.id] = await api.loadAllCourseChapters(idx);
          }),
        ]);
        const allCards = cardsRes.cards;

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

  const handleOpenGameReview = async (game: ImportedGameSummary) => {
    if (loadingReviewGameId) return;
    setLoadingReviewGameId(game.id);
    try {
      const checkpointer = createScannerCheckpointer();
      const cp = await checkpointer.store.getGameCheckpoint(game.id);
      if (cp && cp.plies.length > 0) {
        setReviewingGame({ game, plies: cp.plies });
        return;
      }
      if (game.r2AnalysisKey) {
        const bundle = await api.getScannerBundle<{
          games?: Array<{ gameId: string; plies?: PlyEvalRecord[] }>;
        }>(game.r2AnalysisKey);
        const match = bundle.games?.find((g) => g.gameId === game.id);
        if (match?.plies && match.plies.length > 0) {
          setReviewingGame({ game, plies: match.plies });
          return;
        }
      }
      setBanner({
        kind: 'info',
        text: 'No ply-by-ply analysis stored for this game yet — run Engine Scan first.',
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load game review',
      });
    } finally {
      setLoadingReviewGameId(null);
    }
  };

  const analyzedGames = useMemo(
    () => importedSummaries.filter((g) => g.analysisStatus === 'analyzed'),
    [importedSummaries],
  );
  const summaryById = useMemo(
    () => new Map(importedSummaries.map((g) => [g.id, g])),
    [importedSummaries],
  );

  const rankedHoles = useMemo(() => {
    if (!report) return [];
    return [...report.holes].sort((a, b) => b.count - a.count);
  }, [report]);

  const selectedHole = rankedHoles[selectedHoleIdx] ?? rankedHoles[0] ?? null;
  const selectedHoleFen = selectedHole ? `${selectedHole.fenKey} 0 1` : 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const emptyRepertoireSet = useMemo(() => new Set<string>(), []);

  useEffect(() => {
    if (analysisStatus !== 'running') return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [analysisStatus]);

  const analysisPct =
    analysisTotal > 0 ? Math.min(100, Math.round((analysisCompleted / analysisTotal) * 100)) : 0;

  return (
    <div className="om-enter space-y-8 style-editorial:space-y-10 style-console:space-y-4">
      <PageHeader
        title="Game Scanner"
        description="Sync Lichess & Chess.com games, track repertoire deviations, and run local in-tab Stockfish analysis."
        actions={
          <div className="flex items-center gap-2">
            <SyncStatusPill />
            <Link to="/insights" className={buttonClasses({ variant: 'outline', size: 'sm' })}>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Player Insights
            </Link>
          </div>
        }
      />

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

      {/* Stepped Workflow Container with decorative vertical step rail on desktop */}
      <div className="relative space-y-10 style-console:space-y-5 lg:pl-10">
        <div
          aria-hidden="true"
          className="hidden lg:block absolute left-3.5 top-4 bottom-4 w-px bg-border"
        />

        {/* STEP 01: Linked Accounts & Sync + Deviation North Star */}
        <div className="relative">
          <span
            aria-hidden="true"
            className="hidden lg:flex absolute -left-10 top-1 h-7 w-7 items-center justify-center rounded-full style-editorial:rounded-none style-console:rounded-chip style-arena:rounded-none border border-accent bg-surface text-[11px] font-bold text-accent-text om-mono"
          >
            01
          </span>

          <Section
            title="Linked Accounts & Sync"
            actions={
              <Badge tone="neutral" size="sm">
                {loadingInit
                  ? 'Loading games…'
                  : `${Math.max(totalImportedGames, importedSummaries.length)} imported games`}
              </Badge>
            }
          >
            <BentoGrid gap="md">
              <BentoItem span={{ base: 12, lg: 8 }}>
                <Panel emphasis="default" padding="lg" className="space-y-4 h-full">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block space-y-1 text-xs">
                      <span className="font-medium text-fg-muted">Lichess Username</span>
                      <input
                        type="text"
                        value={lichessUsername}
                        onChange={(e) => setLichessUsername(e.target.value)}
                        placeholder="e.g. DrNykterstein"
                        disabled={loadingInit || syncingGames}
                        className="w-full rounded-control border border-border-strong bg-surface-subtle px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent/70"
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
                        className="w-full rounded-control border border-border-strong bg-surface-subtle px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent/70"
                      />
                    </label>
                  </div>

                  {accounts.length > 0 && (
                    <DataList className="border-y border-border">
                      {accounts.map((acct) => (
                        <DataRow
                          key={acct.id}
                          leading={
                            <Badge tone="accent" size="xs">
                              {acct.platform === 'lichess' ? 'Lichess' : 'Chess.com'}
                            </Badge>
                          }
                          title={<span className="om-mono">{acct.username}</span>}
                          meta={
                            acct.lastSyncMs
                              ? `Synced ${formatDateShort(acct.lastSyncMs)}`
                              : 'Not synced yet'
                          }
                          className="py-2 px-2"
                        />
                      ))}
                    </DataList>
                  )}

                  <div className="flex flex-wrap items-center gap-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-fg-muted">Time controls:</span>
                      {TIME_CLASS_OPTIONS.map((tc) => {
                        const checked = timeClasses.includes(tc.value);
                        return (
                          <label
                            key={tc.value}
                            className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface-subtle px-2.5 py-1 text-xs text-fg cursor-pointer select-none"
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
                    <FeedbackBanner kind="info" compact>
                      {syncProgress.stage === 'saving' ? 'Saving' : 'Fetching'}{' '}
                      {syncProgress.platform === 'lichess' ? 'Lichess' : 'Chess.com'} games:{' '}
                      <span className="font-semibold text-fg">{syncProgress.fetched}</span> fetched
                      {syncProgress.stage === 'saving' ? '…' : ''}
                      {syncProgress.archiveUrl
                        ? ` (${syncProgress.archiveUrl.split('/').slice(-2).join('/')})`
                        : ''}
                    </FeedbackBanner>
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
                      disabled={syncingGames || scanningRepertoire || loadingInit || analysisStatus === 'running'}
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
                      disabled={scanningRepertoire || syncingGames || loadingInit || analysisStatus === 'running'}
                    >
                      <RotateCcw
                        className={`h-3.5 w-3.5 ${scanningRepertoire ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      {scanningRepertoire ? 'Scanning…' : 'Re-scan Repertoire'}
                    </Button>
                  </div>
                </Panel>
              </BentoItem>

              {/* North-Star Metric Marginalia */}
              <BentoItem span={{ base: 12, lg: 4 }}>
                <Panel
                  emphasis="hero"
                  padding="lg"
                  className="flex flex-col justify-between gap-4 h-full"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="om-eyebrow">Repertoire Deviation</span>
                    <Activity className="h-4 w-4 text-accent-text" aria-hidden="true" />
                  </div>

                  <div className="space-y-4">
                    <div>
                      <div className="text-xs text-fg-muted">30-Day Rolling Deviation Rate</div>
                      <div
                        data-slot="stat-value"
                        className="mt-1 text-3xl sm:text-4xl font-bold tabular-nums text-fg"
                      >
                        {formatPct(report?.deviationTrend.rolling30dRate)}
                      </div>
                      <div className="mt-0.5 text-xs text-fg-muted tabular-nums">
                        Across {report?.deviationTrend.totalGames ?? 0} tracked games
                      </div>
                    </div>

                    <StatBand columns={2} compact>
                      <Stat
                        label="Pre-Drill Rate"
                        value={formatPct(report?.deviationTrend.preDrillRate)}
                      />
                      <Stat
                        label="Post-Drill Rate"
                        value={formatPct(report?.deviationTrend.postDrillRate)}
                        tone="accent"
                      />
                    </StatBand>
                  </div>

                  <p className="text-xs text-fg-muted leading-relaxed">
                    Lower deviation after drilling confirms your FSRS reviews are sticking in real
                    games.
                  </p>
                </Panel>
              </BentoItem>
            </BentoGrid>
          </Section>
        </div>

        {/* STEP 02: Repertoire Deviation Findings */}
        <div className="relative">
          <span
            aria-hidden="true"
            className="hidden lg:flex absolute -left-10 top-1 h-7 w-7 items-center justify-center rounded-full style-editorial:rounded-none style-console:rounded-chip style-arena:rounded-none border border-border-strong bg-surface text-[11px] font-bold text-fg-muted om-mono"
          >
            02
          </span>

          <Section
            title="Repertoire Deviation"
            actions={
              <SegmentedControl role="tablist" aria-label="Phase 1 Repertoire Findings">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'lapses'}
                  onClick={() => setActiveTab('lapses')}
                  className={segmentedItemClasses(activeTab === 'lapses')}
                >
                  Memory Lapses ({report?.lapses.length ?? 0})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'unstudied'}
                  onClick={() => setActiveTab('unstudied')}
                  className={segmentedItemClasses(activeTab === 'unstudied')}
                >
                  Unstudied Lines ({report?.unstudied.length ?? 0})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'holes'}
                  onClick={() => setActiveTab('holes')}
                  className={segmentedItemClasses(activeTab === 'holes')}
                >
                  Opponent Holes ({rankedHoles.length})
                </button>
              </SegmentedControl>
            }
          >
            <Panel emphasis="default" padding="md" className="space-y-4">
              {activeTab === 'lapses' && (
                <div>
                  {!report || report.lapses.length === 0 ? (
                    <p className="py-8 text-center text-sm text-fg-muted">
                      No memory lapses detected yet. Sync games and scan against your courses.
                    </p>
                  ) : (
                    <DataList>
                      {report.lapses.map((lapse, idx) => {
                        const expectedSan = uciToSanFromFenKey(lapse.fenKey, lapse.expectedUci);
                        const playedSan = uciToSanFromFenKey(lapse.fenKey, lapse.playedUci);
                        const drillHref = `/drill?courseId=${encodeURIComponent(lapse.courseId)}&chapterIdx=${lapse.chapterIdx ?? 0}`;
                        const viewerHref = `/viewer/${encodeURIComponent(lapse.courseId)}?chapterIdx=${lapse.chapterIdx ?? 0}`;

                        return (
                          <DataRow
                            key={`${lapse.fenKey}:${lapse.playedUci}:${idx}`}
                            leading={
                              <Badge tone="danger" size="xs">
                                {lapse.count}× lapse
                              </Badge>
                            }
                            title={
                              <span>
                                Played <span className="om-mono text-danger-text">{playedSan}</span>{' '}
                                · Expected{' '}
                                <span className="om-mono text-accent-text">{expectedSan}</span>
                              </span>
                            }
                            subtitle={`Last seen ${formatDateShort(lapse.lastSeen)} · Chapter ${(lapse.chapterIdx ?? 0) + 1}`}
                            trailing={
                              <>
                                <Link
                                  to={viewerHref}
                                  className={buttonClasses({ variant: 'ghost', size: 'xs' })}
                                >
                                  View
                                </Link>
                                <Link
                                  to={drillHref}
                                  className={buttonClasses({ variant: 'primary', size: 'xs' })}
                                >
                                  <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                                  Drill Line
                                </Link>
                              </>
                            }
                          />
                        );
                      })}
                    </DataList>
                  )}
                </div>
              )}

              {activeTab === 'unstudied' && (
                <div>
                  {!report || report.unstudied.length === 0 ? (
                    <p className="py-8 text-center text-sm text-fg-muted">
                      No unstudied repertoire lines encountered in your games yet.
                    </p>
                  ) : (
                    <DataList>
                      {report.unstudied.map((item, idx) => {
                        const expectedSan = uciToSanFromFenKey(item.fenKey, item.expectedUci);
                        const learnHref = `/learn?courseId=${encodeURIComponent(item.courseId)}&chapterIdx=${item.chapterIdx ?? 0}`;

                        return (
                          <DataRow
                            key={`${item.fenKey}:${idx}`}
                            leading={
                              <Badge tone="warn" size="xs">
                                {item.count}× reached
                              </Badge>
                            }
                            title={
                              <span>
                                Course move:{' '}
                                <span className="om-mono text-accent-text">{expectedSan}</span>
                              </span>
                            }
                            subtitle={`Last seen ${formatDateShort(item.lastSeen)} · Chapter ${(item.chapterIdx ?? 0) + 1}`}
                            trailing={
                              <Link
                                to={learnHref}
                                className={buttonClasses({ variant: 'primary', size: 'xs' })}
                              >
                                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                                Study Line
                              </Link>
                            }
                          />
                        );
                      })}
                    </DataList>
                  )}
                </div>
              )}

              {activeTab === 'holes' &&
                (rankedHoles.length === 0 ? (
                  <p className="py-8 text-center text-sm text-fg-muted">
                    No opponent holes found yet. Sync games and scan against your repertoire.
                  </p>
                ) : (
                  <BentoGrid gap="md">
                    <BentoItem span={{ base: 12, lg: 5 }}>
                      <div className="divide-y divide-border border-y border-border max-h-[420px] overflow-y-auto">
                        {rankedHoles.map((hole, idx) => {
                          const moveSan = uciToSanFromFenKey(hole.fenKey, hole.opponentMoveUci);
                          const isSelected = idx === selectedHoleIdx;
                          return (
                            <button
                              key={`${hole.fenKey}:${hole.opponentMoveUci}:${idx}`}
                              type="button"
                              onClick={() => setSelectedHoleIdx(idx)}
                              className={`w-full px-3 py-2.5 text-left text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 ${
                                isSelected
                                  ? 'border-l-2 border-l-accent bg-accent/10'
                                  : 'hover:bg-surface-subtle'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-fg">
                                  Opponent played <span className="om-mono">{moveSan}</span>
                                </span>
                                <Badge tone={isSelected ? 'accent' : 'neutral'} size="xs">
                                  {hole.count}×
                                </Badge>
                              </div>
                              <div className="mt-1 text-fg-muted">
                                Last seen {formatDateShort(hole.lastSeen)}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </BentoItem>

                    <BentoItem span={{ base: 12, lg: 7 }}>
                      <div className="space-y-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
                          <div className="space-y-2">
                            <div className="om-eyebrow">Position Preview</div>
                            <BoardFrame>
                              <ChessBoard fen={selectedHoleFen} interactive={false} />
                            </BoardFrame>
                          </div>
                          <div className="space-y-2">
                            <div className="om-eyebrow">Opening Explorer (click move to queue reply)</div>
                            <ExplorerPanel
                              fen={selectedHoleFen}
                              repertoireChildUcis={emptyRepertoireSet}
                              onSelectUci={(uci) => setHoleReplyUci(uci)}
                            />
                          </div>
                        </div>

                        {selectedHole && userCourses.length > 0 && (
                          <div className="rounded-inset border border-border bg-surface-subtle/70 p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-fg">
                                Add Hole ({uciToSanFromFenKey(selectedHole.fenKey, selectedHole.opponentMoveUci)}
                                {holeReplyUci ? ` → ${uciToSanFromFenKey(selectedHole.fenKey, holeReplyUci)}` : ''}) to Repertoire
                              </span>
                              {holeAddedHref && (
                                <Link to={holeAddedHref} className="text-xs font-semibold text-accent-text hover:underline">
                                  Drill New Line →
                                </Link>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <select
                                aria-label="Target course"
                                value={holeTargetCourseId || selectedHole.courseId || userCourses[0]!.id}
                                onChange={(e) => {
                                  const cid = e.target.value;
                                  setHoleTargetCourseId(cid);
                                  setHoleTargetChapterIdx(0);
                                  void api.getCourseIndex(cid).then(setHoleTargetCourseIndex).catch(() => {});
                                }}
                                className="rounded-control border border-border-strong bg-surface-control px-2.5 py-1.5 text-xs text-fg"
                              >
                                {userCourses.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                              {holeTargetCourseIndex && (
                                <select
                                  aria-label="Target chapter"
                                  value={holeTargetChapterIdx}
                                  onChange={(e) => setHoleTargetChapterIdx(Number(e.target.value))}
                                  className="max-w-[200px] rounded-control border border-border-strong bg-surface-control px-2.5 py-1.5 text-xs text-fg"
                                >
                                  {holeTargetCourseIndex.chapters.map((ch) => (
                                    <option key={ch.idx} value={ch.idx}>
                                      {ch.idx + 1}. {ch.title}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <Button
                                variant="primary"
                                size="xs"
                                disabled={addingHoleToRep}
                                onClick={() => {
                                  const cid = holeTargetCourseId || selectedHole.courseId || userCourses[0]!.id;
                                  const chIdx = holeTargetCourseIndex
                                    ? holeTargetChapterIdx
                                    : (selectedHole.chapterIdx ?? 0);
                                  setAddingHoleToRep(true);
                                  setHoleAddedHref(null);
                                  void (async () => {
                                    try {
                                      const idx = await api.getCourseIndex(cid);
                                      const { chapter } = await api.loadSingleChapter(idx, chIdx);
                                      const seq = [selectedHole.opponentMoveUci];
                                      if (holeReplyUci && holeReplyUci !== selectedHole.opponentMoveUci) {
                                        seq.push(holeReplyUci);
                                      }
                                      const res = addMovesAtFen(chapter.root, selectedHole.fenKey, seq);
                                      if (!res) {
                                        setBanner({
                                          kind: 'warn',
                                          text: 'Position not found in the selected chapter. Try another chapter.',
                                        });
                                        return;
                                      }
                                      await api.saveChapterTree(cid, chIdx, {
                                        ...chapter,
                                        root: res.root,
                                      });
                                      setHoleReplyUci('');
                                      setHoleAddedHref(
                                        `/drill?courseId=${encodeURIComponent(cid)}&chapterIdx=${chIdx}&nodeId=${encodeURIComponent(res.lastNodeId)}`,
                                      );
                                      setBanner({
                                        kind: 'success',
                                        text: `Added ${res.addedCount} move(s) to ${idx.name} (Chapter ${chIdx + 1}).`,
                                      });
                                    } catch (err) {
                                      setBanner({
                                        kind: 'error',
                                        text: err instanceof Error ? err.message : 'Failed to add hole to repertoire',
                                      });
                                    } finally {
                                      setAddingHoleToRep(false);
                                    }
                                  })();
                                }}
                              >
                                {addingHoleToRep ? 'Adding…' : 'Add to Repertoire'}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    </BentoItem>
                  </BentoGrid>
                ))}
            </Panel>
          </Section>
        </div>

        {/* STEP 03: Phase 2 Background Engine Scanner */}
        <div className="relative">
          <span
            aria-hidden="true"
            className="hidden lg:flex absolute -left-10 top-1 h-7 w-7 items-center justify-center rounded-full style-editorial:rounded-none style-console:rounded-chip style-arena:rounded-none border border-border-strong bg-surface text-[11px] font-bold text-fg-muted om-mono"
          >
            03
          </span>

          <Section
            title="Phase 2 Engine Scanner"
            description="Runs Stockfish in Web Workers (newest games first) to tag tactical & positional mistakes."
            actions={
              <div className="flex flex-wrap items-center gap-2">
                {analysisStatus === 'running' ? (
                  <Button variant="warn" size="sm" onClick={handlePauseAnalysis}>
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                    Pause Scan
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleStartOrResumeAnalysis}
                    disabled={syncingGames || scanningRepertoire}
                  >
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
            }
          >
            <Panel emphasis="default" padding="lg" className="space-y-4">
              {analysisStatus === 'running' && (
                <FeedbackBanner kind="warn" compact>
                  Local Stockfish scan is running in this browser tab. Keep this tab open until it finishes or pause to continue later.
                </FeedbackBanner>
              )}
              {(analysisStatus !== 'idle' || analysisTotal > 0) && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-fg-muted tabular-nums style-console:om-mono">
                    <span className="inline-flex items-center gap-1.5">
                      <Cpu className="h-3.5 w-3.5 text-accent-text" aria-hidden="true" />
                      <span>
                        Progress: <strong className="text-fg">{analysisCompleted}</strong> /{' '}
                        {analysisTotal} games ({analysisPct}%)
                      </span>
                    </span>
                    {currentGameProgress && (
                      <span className="truncate max-w-full">
                        Current: <span className="om-mono">{currentGameProgress.gameId}</span> ·{' '}
                        {currentGameProgress.phase} ({currentGameProgress.completedPlies}/
                        {currentGameProgress.totalPlies} plies)
                      </span>
                    )}
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none bg-surface-control">
                    <div
                      className="h-full bg-accent transition-[width] duration-300"
                      style={{ width: `${analysisPct}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="om-eyebrow">Live Tagged Mistakes ({liveMistakes.length})</div>
                {liveMistakes.length === 0 ? (
                  <p className="py-6 text-center text-xs text-fg-muted border-t border-border">
                    Start the engine scan to see tagged mistakes appear here in real time.
                  </p>
                ) : (
                  <DataList className="max-h-80 overflow-y-auto">
                    {liveMistakes.map((m) => {
                      const isFlagged = flaggedIds.has(m.id) || Boolean(m.userFlaggedWrong);
                      const playedSan = uciToSanFromFen(m.fen, m.playedUci);
                      const bestSan = uciToSanFromFen(m.fen, m.bestUci);
                      const linkedGame = summaryById.get(m.gameId);
                      return (
                        <DataRow
                          key={m.id}
                          leading={
                            <Badge tone="warn" size="xs">
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              {formatTagLabel(m.tagId)}
                            </Badge>
                          }
                          title={
                            <span className="text-xs">
                              <span className="text-fg-muted capitalize mr-2">{m.phase}</span>
                              <span className="font-semibold text-fg tabular-nums">
                                −{m.winPctDrop.toFixed(1)}% win prob
                              </span>
                            </span>
                          }
                          subtitle={
                            <span>
                              Game{' '}
                              <span className="om-mono inline-block max-w-[140px] sm:max-w-none truncate align-bottom">
                                {m.gameId}
                              </span>{' '}
                              · Ply {m.ply} · Played{' '}
                              <span className="om-mono text-danger-text">{playedSan}</span> (best{' '}
                              <span className="om-mono text-accent-text">{bestSan}</span>)
                            </span>
                          }
                          trailing={
                            <div className="flex items-center gap-1.5">
                              {linkedGame && (
                                <Button
                                  variant="secondary"
                                  size="xs"
                                  disabled={loadingReviewGameId === linkedGame.id}
                                  onClick={() => void handleOpenGameReview(linkedGame)}
                                >
                                  Review Game
                                </Button>
                              )}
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
                          }
                        />
                      );
                    })}
                  </DataList>
                )}
              </div>

              {reviewingGame && (
                <GameReviewPanel
                  game={reviewingGame.game}
                  plies={reviewingGame.plies}
                  onClose={() => setReviewingGame(null)}
                />
              )}

              {analyzedGames.length > 0 && (
                <div className="space-y-2 pt-3 border-t border-border">
                  <div className="om-eyebrow">Reviewed Games ({analyzedGames.length})</div>
                  <DataList className="max-h-64 overflow-y-auto">
                    {analyzedGames.slice(0, 30).map((g) => (
                      <DataRow
                        key={g.id}
                        title={
                          <span className="text-xs font-medium text-fg">
                            {g.eco ?? 'Game'} · {g.playerColor === 'white' ? 'White' : 'Black'} (
                            {g.playerElo ?? '—'} vs {g.oppElo ?? '—'})
                          </span>
                        }
                        subtitle={`${g.platform} · ${g.timeClass} · ${formatDateShort(g.endTime)}`}
                        trailing={
                          <Button
                            variant="secondary"
                            size="xs"
                            disabled={loadingReviewGameId === g.id}
                            onClick={() => void handleOpenGameReview(g)}
                          >
                            {loadingReviewGameId === g.id ? 'Loading…' : 'Review Game'}
                          </Button>
                        }
                      />
                    ))}
                  </DataList>
                </div>
              )}
            </Panel>
          </Section>
        </div>
      </div>
    </div>
  );
}
