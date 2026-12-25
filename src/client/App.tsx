import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthGate } from './components/AuthGate';
import { Layout } from './components/Layout';
import { SettingsProvider } from './hooks/useSettings';
import { DashboardPage } from './pages/DashboardPage';

const loadViewerPage = () => import('./pages/ViewerPage');
const loadLearnPage = () => import('./pages/LearnPage');
const loadReviewPage = () => import('./pages/ReviewPage');
const loadDrillPage = () => import('./pages/DrillPage');
const loadPuzzlesPage = () => import('./pages/PuzzlesPage');
const loadSettingsPage = () => import('./pages/SettingsPage');
const loadScannerPage = () => import('./pages/ScannerPage');
const loadInsightsPage = () => import('./pages/InsightsPage');

const ViewerPage = lazy(() => loadViewerPage().then((m) => ({ default: m.ViewerPage })));
const LearnPage = lazy(() => loadLearnPage().then((m) => ({ default: m.LearnPage })));
const ReviewPage = lazy(() => loadReviewPage().then((m) => ({ default: m.ReviewPage })));
const DrillPage = lazy(() => loadDrillPage().then((m) => ({ default: m.DrillPage })));
const PuzzlesPage = lazy(() => loadPuzzlesPage().then((m) => ({ default: m.PuzzlesPage })));
const SettingsPage = lazy(() => loadSettingsPage().then((m) => ({ default: m.SettingsPage })));
const ScannerPage = lazy(() => loadScannerPage().then((m) => ({ default: m.ScannerPage })));
const InsightsPage = lazy(() => loadInsightsPage().then((m) => ({ default: m.InsightsPage })));

export function App() {
  useEffect(() => {
    const prefetch = () => {
      void loadViewerPage();
      void loadLearnPage();
      void loadReviewPage();
      void loadDrillPage();
      void loadPuzzlesPage();
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(prefetch, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetch, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <AuthGate>
      <SettingsProvider>
        <BrowserRouter>
          <Layout>
            <Suspense
              fallback={<div className="py-16 text-center text-sm text-fg-muted">Loading...</div>}
            >
              <Routes>
                <Route path="/" element={<DashboardPage />} />
                <Route path="/viewer/:courseId" element={<ViewerPage />} />
                <Route path="/learn" element={<LearnPage />} />
                <Route path="/review" element={<ReviewPage />} />
                <Route path="/drill" element={<DrillPage />} />
                <Route path="/puzzles" element={<PuzzlesPage />} />
                <Route path="/scanner" element={<ScannerPage />} />
                <Route path="/insights" element={<InsightsPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </Layout>
        </BrowserRouter>
      </SettingsProvider>
    </AuthGate>
  );
}
