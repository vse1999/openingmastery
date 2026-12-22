import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthGate } from './components/AuthGate';
import { Layout } from './components/Layout';
import { SettingsProvider } from './hooks/useSettings';
import { DashboardPage } from './pages/DashboardPage';

const ViewerPage = lazy(() =>
  import('./pages/ViewerPage').then((m) => ({ default: m.ViewerPage })),
);
const LearnPage = lazy(() =>
  import('./pages/LearnPage').then((m) => ({ default: m.LearnPage })),
);
const ReviewPage = lazy(() =>
  import('./pages/ReviewPage').then((m) => ({ default: m.ReviewPage })),
);
const DrillPage = lazy(() =>
  import('./pages/DrillPage').then((m) => ({ default: m.DrillPage })),
);
const PuzzlesPage = lazy(() =>
  import('./pages/PuzzlesPage').then((m) => ({ default: m.PuzzlesPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const ScannerPage = lazy(() =>
  import('./pages/ScannerPage').then((m) => ({ default: m.ScannerPage })),
);
const InsightsPage = lazy(() =>
  import('./pages/InsightsPage').then((m) => ({ default: m.InsightsPage })),
);

export function App() {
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
