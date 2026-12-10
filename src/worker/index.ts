import { Hono } from 'hono';
import type { Env } from './env';
import { accessAuthMiddleware } from './middleware/auth';
import { authRoutes } from './routes/auth';
import { healthRoutes } from './routes/health';
import { coursesRoutes } from './routes/courses';
import { trainingRoutes } from './routes/training';
import { puzzlesRoutes } from './routes/puzzles';
import { dashboardRoutes } from './routes/dashboard';
import { settingsRoutes } from './routes/settings';
import { explorerRoutes } from './routes/explorer';
import { scannerRoutes } from './routes/scanner';

const app = new Hono<{ Bindings: Env }>();

app.use('/api/*', accessAuthMiddleware);
app.route('/api/auth', authRoutes);
app.route('/api/health', healthRoutes);
app.route('/api/courses', coursesRoutes);
app.route('/api/training', trainingRoutes);
app.route('/api/puzzles', puzzlesRoutes);
app.route('/api/dashboard', dashboardRoutes);
app.route('/api/settings', settingsRoutes);
app.route('/api/explorer', explorerRoutes);
app.route('/api/scanner', scannerRoutes);

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api/')) {
    return c.json({ error: 'Not found' }, 404);
  }
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text('Not found', 404);
});

app.onError((err, c) => {
  console.error('Worker unhandled error:', err);
  return c.json({ error: err.message || 'Internal server error' }, 500);
});

export default app;
