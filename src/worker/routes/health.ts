import { Hono } from 'hono';
import type { Env } from '../env';

export const healthRoutes = new Hono<{ Bindings: Env }>();

healthRoutes.get('/', (c) => {
  return c.json({
    ok: true,
    service: 'opening-mastery',
    timestamp: Date.now(),
  });
});
