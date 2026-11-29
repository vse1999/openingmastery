import { Hono } from 'hono';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { settings } from '../db/schema';
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types';
import { settingsSchema } from '@shared/validation';

export const settingsRoutes = new Hono<{ Bindings: Env }>();

settingsRoutes.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const rows = await db.select().from(settings);
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };

  for (const row of rows) {
    try {
      merged[row.key] = JSON.parse(row.value);
    } catch {
      // Ignore malformed entry
    }
  }

  const validated = settingsSchema.safeParse(merged);
  return c.json({
    settings: validated.success ? validated.data : DEFAULT_SETTINGS,
  });
});

settingsRoutes.put('/', async (c) => {
  const body = await c.req.json();
  const parsed = settingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid settings payload', details: parsed.error.flatten() }, 400);
  }

  const now = Date.now();
  const data: AppSettings = parsed.data;
  const stmts = (Object.entries(data) as [keyof AppSettings, AppSettings[keyof AppSettings]][]).map(
    ([key, value]) =>
      c.env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).bind(key, JSON.stringify(value), now),
  );

  await c.env.DB.batch(stmts);
  return c.json({ settings: data });
});
