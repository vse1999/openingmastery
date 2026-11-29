import { Hono } from 'hono';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { cards, chapters, courses, lineProgress, nodeEdits, reviewLog } from '../db/schema';
import { MAX_PGN_BYTES } from '@shared/pgn';
import { CHAPTER_CHUNK_SIZE, type ChapterData, type CourseIndex } from '@shared/types';
import {
  createCourseSchema,
  nodeEditSchema,
  reimportCourseSchema,
  updateChapterSchema,
  updateCourseSchema,
} from '@shared/validation';

export const coursesRoutes = new Hono<{ Bindings: Env }>();

const MAX_UPLOAD_JSON_BYTES = MAX_PGN_BYTES * 2;

async function courseExists(d1: D1Database, courseId: string): Promise<boolean> {
  const row = await d1.prepare('SELECT id FROM courses WHERE id = ?').bind(courseId).first();
  return Boolean(row);
}

async function deleteR2Prefix(bucket: R2Bucket, prefix: string): Promise<void> {
  if (typeof bucket.list !== 'function' || typeof bucket.delete !== 'function') return;
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor });
    if (listed.objects.length > 0) {
      await bucket.delete(listed.objects.map((o) => o.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

function buildChapterInsertStatements(
  d1: D1Database,
  courseId: string,
  chapterList: CourseIndex['chapters'],
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  const ROWS_PER_STMT = 10; // 10 rows * 8 params = 80 params (under D1's 100-param limit)
  for (let i = 0; i < chapterList.length; i += ROWS_PER_STMT) {
    const slice = chapterList.slice(i, i + ROWS_PER_STMT);
    const placeholders = slice.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const bindings: Array<string | number | null> = [];
    for (const ch of slice) {
      bindings.push(
        ch.id,
        courseId,
        ch.idx,
        ch.title,
        ch.detectedColor,
        ch.colorOverride,
        ch.lineCount,
        ch.isExercise ? 1 : 0,
      );
    }
    stmts.push(
      d1
        .prepare(
          `INSERT INTO chapters (id, course_id, idx, title, detected_color, color_override, line_count, is_exercise) VALUES ${placeholders}`,
        )
        .bind(...bindings),
    );
  }
  return stmts;
}

coursesRoutes.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const now = Date.now();

  const courseRows = await db.select().from(courses).orderBy(desc(courses.updatedAt));
  if (courseRows.length === 0) {
    return c.json({ courses: [] });
  }

  const learnedCounts = await db
    .select({
      courseId: lineProgress.courseId,
      count: sql<number>`count(*)`,
    })
    .from(lineProgress)
    .groupBy(lineProgress.courseId);

  const dueCounts = await db
    .select({
      courseId: cards.courseId,
      count: sql<number>`count(*)`,
    })
    .from(cards)
    .where(lte(cards.due, now))
    .groupBy(cards.courseId);

  const accuracyRows = await db
    .select({
      courseId: reviewLog.courseId,
      total: sql<number>`count(*)`,
      correct: sql<number>`sum(case when ${reviewLog.rating} >= 3 then 1 else 0 end)`,
    })
    .from(reviewLog)
    .groupBy(reviewLog.courseId);

  const learnedMap = new Map(learnedCounts.map((r) => [r.courseId, Number(r.count)]));
  const dueMap = new Map(dueCounts.map((r) => [r.courseId, Number(r.count)]));
  const accMap = new Map(
    accuracyRows.map((r) => [
      r.courseId,
      Number(r.total) > 0 ? Math.round((Number(r.correct) / Number(r.total)) * 100) : null,
    ]),
  );

  return c.json({
    courses: courseRows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color,
      chapterCount: row.chapterCount,
      lineCount: row.lineCount,
      learnedLines: learnedMap.get(row.id) ?? 0,
      dueToday: dueMap.get(row.id) ?? 0,
      accuracy: accMap.get(row.id) ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  });
});

coursesRoutes.post('/', async (c) => {
  const body = await c.req.json();
  const parsed = createCourseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid course payload', details: parsed.error.flatten() }, 400);
  }

  const { courseIndex } = parsed.data;
  const db = getDb(c.env.DB);
  const totalLines = courseIndex.chapters.reduce((acc, ch) => acc + ch.lineCount, 0);
  const now = Date.now();

  await c.env.BUCKET.put(`courses/${courseIndex.id}/index.json`, JSON.stringify(courseIndex), {
    httpMetadata: { contentType: 'application/json' },
  });

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO courses (id, name, color, chapter_count, line_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      courseIndex.id,
      courseIndex.name,
      courseIndex.color,
      courseIndex.chapters.length,
      totalLines,
      now,
      now,
    ),
    ...buildChapterInsertStatements(c.env.DB, courseIndex.id, courseIndex.chapters),
  ];

  // Batch in chunks of 50 statements
  for (let i = 0; i < stmts.length; i += 50) {
    await c.env.DB.batch(stmts.slice(i, i + 50));
  }

  // Verify course exists
  const created = await db.select().from(courses).where(eq(courses.id, courseIndex.id)).get();
  return c.json({ course: created }, 201);
});

coursesRoutes.put('/:id/source', async (c) => {
  const courseId = c.req.param('id');
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_PGN_BYTES) {
    return c.json({ error: 'PGN file exceeds 5 MB limit' }, 413);
  }

  await c.env.BUCKET.put(`courses/${courseId}/source.pgn`, buf, {
    httpMetadata: { contentType: 'text/plain; charset=utf-8' },
  });
  return c.json({ ok: true, bytes: buf.byteLength });
});

coursesRoutes.put('/:id/chapters/:idx', async (c) => {
  const courseId = c.req.param('id');
  const idx = Number(c.req.param('idx'));
  if (!Number.isInteger(idx) || idx < 0) {
    return c.json({ error: 'Invalid chapter index' }, 400);
  }
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD_JSON_BYTES) {
    return c.json({ error: 'Chapter payload exceeds size limit' }, 413);
  }

  try {
    const parsed = JSON.parse(new TextDecoder().decode(buf)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return c.json({ error: 'Invalid chapter JSON object' }, 400);
    }
  } catch {
    return c.json({ error: 'Invalid chapter JSON' }, 400);
  }

  await c.env.BUCKET.put(`courses/${courseId}/chapters/${idx}.json`, buf, {
    httpMetadata: { contentType: 'application/json' },
  });
  return c.json({ ok: true });
});

coursesRoutes.put('/:id/chunks/:chunkIdx', async (c) => {
  const courseId = c.req.param('id');
  const chunkIdx = Number(c.req.param('chunkIdx'));
  if (!Number.isInteger(chunkIdx) || chunkIdx < 0) {
    return c.json({ error: 'Invalid chunk index' }, 400);
  }
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD_JSON_BYTES) {
    return c.json({ error: 'Chunk payload exceeds size limit' }, 413);
  }

  try {
    const parsed = JSON.parse(new TextDecoder().decode(buf)) as unknown;
    if (!Array.isArray(parsed)) {
      return c.json({ error: 'Invalid chunk JSON array' }, 400);
    }
  } catch {
    return c.json({ error: 'Invalid chunk JSON' }, 400);
  }

  await c.env.BUCKET.put(`courses/${courseId}/chunks/${chunkIdx}.json`, buf, {
    httpMetadata: { contentType: 'application/json' },
  });
  return c.json({ ok: true });
});

coursesRoutes.get('/:id/chunks/:chunkIdx', async (c) => {
  const courseId = c.req.param('id');
  const chunkIdx = Number(c.req.param('chunkIdx'));
  if (!Number.isInteger(chunkIdx) || chunkIdx < 0) {
    return c.json({ error: 'Invalid chunk index' }, 400);
  }

  const obj = await c.env.BUCKET.get(`courses/${courseId}/chunks/${chunkIdx}.json`);
  if (!obj) {
    return c.json({ error: 'Chunk not found' }, 404);
  }

  return new Response(obj.body, {
    headers: { 'Content-Type': 'application/json' },
  });
});

coursesRoutes.get('/:id/node-edits', async (c) => {
  const courseId = c.req.param('id');
  const chapterIdxParam = c.req.query('chapterIdx');
  const db = getDb(c.env.DB);

  const edits =
    chapterIdxParam !== undefined && Number.isInteger(Number(chapterIdxParam))
      ? await db
          .select()
          .from(nodeEdits)
          .where(
            and(eq(nodeEdits.courseId, courseId), eq(nodeEdits.chapterIdx, Number(chapterIdxParam))),
          )
      : await db.select().from(nodeEdits).where(eq(nodeEdits.courseId, courseId));

  const nodeEditsMap: Record<string, string> = {};
  for (const edit of edits) {
    nodeEditsMap[edit.nodeId] = edit.comment;
  }

  return c.json({ nodeEdits: nodeEditsMap });
});

coursesRoutes.post('/:id/reimport', async (c) => {
  const courseId = c.req.param('id');
  const body = await c.req.json();
  const parsed = reimportCourseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid reimport payload', details: parsed.error.flatten() }, 400);
  }

  const courseIndex = { ...parsed.data.courseIndex, id: courseId };
  const db = getDb(c.env.DB);
  const existing = await db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!existing) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const totalLines = courseIndex.chapters.reduce((acc, ch) => acc + ch.lineCount, 0);
  const now = Date.now();

  await Promise.all([
    deleteR2Prefix(c.env.BUCKET, `courses/${courseId}/chunks/`),
    deleteR2Prefix(c.env.BUCKET, `courses/${courseId}/chapters/`),
  ]);

  await c.env.BUCKET.put(`courses/${courseId}/index.json`, JSON.stringify(courseIndex), {
    httpMetadata: { contentType: 'application/json' },
  });

  // Replace chapters metadata while preserving cards, matching line_progress, review_log, node_edits
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE courses SET name = ?, color = ?, chapter_count = ?, line_count = ?, updated_at = ? WHERE id = ?`,
    ).bind(
      courseIndex.name,
      courseIndex.color,
      courseIndex.chapters.length,
      totalLines,
      now,
      courseId,
    ),
    c.env.DB.prepare(`DELETE FROM chapters WHERE course_id = ?`).bind(courseId),
    ...buildChapterInsertStatements(c.env.DB, courseId, courseIndex.chapters),
  ];

  if (parsed.data.validLineIds !== undefined) {
    const validSet = new Set(parsed.data.validLineIds);
    const existingProgress = await db
      .select({ id: lineProgress.id, lineId: lineProgress.lineId })
      .from(lineProgress)
      .where(eq(lineProgress.courseId, courseId));

    for (const row of existingProgress) {
      if (!validSet.has(row.lineId)) {
        stmts.push(c.env.DB.prepare(`DELETE FROM line_progress WHERE id = ?`).bind(row.id));
      }
    }
  }

  for (let i = 0; i < stmts.length; i += 50) {
    await c.env.DB.batch(stmts.slice(i, i + 50));
  }

  return c.json({ ok: true });
});

coursesRoutes.patch('/:id', async (c) => {
  const courseId = c.req.param('id');
  const body = await c.req.json();
  const parsed = updateCourseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid update payload' }, 400);
  }

  const db = getDb(c.env.DB);
  const existing = await db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!existing) {
    return c.json({ error: 'Course not found' }, 404);
  }

  await db
    .update(courses)
    .set({
      name: parsed.data.name ?? existing.name,
      color: parsed.data.color ?? existing.color,
      updatedAt: Date.now(),
    })
    .where(eq(courses.id, courseId));

  return c.json({ ok: true });
});

coursesRoutes.delete('/:id', async (c) => {
  const courseId = c.req.param('id');
  const db = getDb(c.env.DB);
  await db.delete(courses).where(eq(courses.id, courseId));

  // Clean up R2 objects under courses/{courseId}/
  let cursor: string | undefined;
  do {
    const listed = await c.env.BUCKET.list({ prefix: `courses/${courseId}/`, cursor });
    if (listed.objects.length > 0) {
      await c.env.BUCKET.delete(listed.objects.map((o) => o.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return c.json({ ok: true });
});

coursesRoutes.get('/:id/index', async (c) => {
  const courseId = c.req.param('id');
  const db = getDb(c.env.DB);

  const courseRow = await db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!courseRow) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const obj = await c.env.BUCKET.get(`courses/${courseId}/index.json`);
  if (!obj) {
    return c.json({ error: 'Course index not found in storage' }, 404);
  }

  const indexData = (await obj.json()) as CourseIndex;
  const chapterRows = await db
    .select()
    .from(chapters)
    .where(eq(chapters.courseId, courseId));
  const rowMap = new Map(chapterRows.map((r) => [r.idx, r]));

  indexData.name = courseRow.name;
  indexData.color = courseRow.color as CourseIndex['color'];
  indexData.chapters = indexData.chapters.map((ch) => {
    const row = rowMap.get(ch.idx);
    if (!row) return ch;
    return {
      ...ch,
      title: row.title,
      colorOverride: (row.colorOverride as CourseIndex['color'] | null) ?? null,
    };
  });

  return c.json(indexData);
});

coursesRoutes.get('/:id/chapters/:idx', async (c) => {
  const courseId = c.req.param('id');
  const idx = Number(c.req.param('idx'));
  if (!Number.isInteger(idx) || idx < 0) {
    return c.json({ error: 'Invalid chapter index' }, 400);
  }

  let chapterData: ChapterData | null = null;
  const obj = await c.env.BUCKET.get(`courses/${courseId}/chapters/${idx}.json`);
  if (obj) {
    chapterData = (await obj.json()) as ChapterData;
  } else {
    const idxObj = await c.env.BUCKET.get(`courses/${courseId}/index.json`);
    const courseIdx = idxObj ? ((await idxObj.json()) as CourseIndex) : null;
    const chunkSize = courseIdx?.chunkSize ?? CHAPTER_CHUNK_SIZE;
    const chunkIdx = Math.floor(idx / chunkSize);
    const chunkObj = await c.env.BUCKET.get(`courses/${courseId}/chunks/${chunkIdx}.json`);
    if (chunkObj) {
      const list = (await chunkObj.json()) as ChapterData[];
      chapterData = list.find((ch) => ch.idx === idx) ?? null;
    }
  }

  if (!chapterData) {
    return c.json({ error: 'Chapter not found' }, 404);
  }

  const db = getDb(c.env.DB);
  const edits = await db
    .select()
    .from(nodeEdits)
    .where(and(eq(nodeEdits.courseId, courseId), eq(nodeEdits.chapterIdx, idx)));

  const nodeEditsMap: Record<string, string> = {};
  for (const edit of edits) {
    nodeEditsMap[edit.nodeId] = edit.comment;
  }

  return c.json({ chapter: chapterData, nodeEdits: nodeEditsMap });
});

coursesRoutes.patch('/:id/chapters/:idx', async (c) => {
  const courseId = c.req.param('id');
  const idx = Number(c.req.param('idx'));
  const body = await c.req.json();
  const parsed = updateChapterSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid chapter update' }, 400);
  }

  const db = getDb(c.env.DB);
  const existing = await db
    .select()
    .from(chapters)
    .where(and(eq(chapters.courseId, courseId), eq(chapters.idx, idx)))
    .get();
  if (!existing) {
    return c.json({ error: 'Chapter not found' }, 404);
  }

  await db
    .update(chapters)
    .set({
      title: parsed.data.title ?? existing.title,
      colorOverride:
        parsed.data.colorOverride !== undefined
          ? parsed.data.colorOverride
          : existing.colorOverride,
    })
    .where(eq(chapters.id, existing.id));

  return c.json({ ok: true });
});

coursesRoutes.put('/:id/node-edits/:nodeId', async (c) => {
  const courseId = c.req.param('id');
  const nodeId = c.req.param('nodeId');
  const body = await c.req.json();
  const parsed = nodeEditSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid node edit payload' }, 400);
  }

  const now = Date.now();
  const id = `${courseId}:${nodeId}`;
  await c.env.DB.prepare(
    `INSERT INTO node_edits (id, course_id, chapter_idx, node_id, comment, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(course_id, node_id) DO UPDATE SET comment = excluded.comment, updated_at = excluded.updated_at`,
  )
    .bind(id, courseId, parsed.data.chapterIdx, nodeId, parsed.data.comment, now)
    .run();

  return c.json({ ok: true });
});
