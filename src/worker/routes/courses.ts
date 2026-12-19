import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { chapters, courses, lineProgress, nodeEdits } from '../db/schema';
import {
  CHAPTER_CHUNK_SIZE,
  MAX_PGN_BYTES,
  type ChapterData,
  type CourseBundleResponse,
  type CourseColor,
  type CourseIndex,
  type CourseKind,
} from '@shared/types';
import {
  createCourseSchema,
  nodeEditSchema,
  reimportCourseSchema,
  saveChapterTreeSchema,
  updateChapterSchema,
  updateCourseSchema,
} from '@shared/validation';
import { recomputeChapterMetrics } from '@shared/repertoireEdit';

export const coursesRoutes = new Hono<{ Bindings: Env }>();

function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

const MAX_UPLOAD_JSON_BYTES = MAX_PGN_BYTES * 4;

async function courseExists(d1: D1Database, courseId: string): Promise<boolean> {
  const row = await d1.prepare('SELECT id FROM courses WHERE id = ?').bind(courseId).first();
  return Boolean(row);
}

function isWhitespaceByte(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
}

function hasJsonBookends(buf: ArrayBuffer, openByte: number, closeByte: number): boolean {
  const bytes = new Uint8Array(buf);
  let start = 0;
  while (start < bytes.length && isWhitespaceByte(bytes[start]!)) {
    start++;
  }
  let end = bytes.length - 1;
  while (end >= start && isWhitespaceByte(bytes[end]!)) {
    end--;
  }
  if (start > end) return false;
  return bytes[start] === openByte && bytes[end] === closeByte;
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

async function deleteStaleChunks(
  bucket: R2Bucket,
  courseId: string,
  chunkCount: number,
): Promise<void> {
  if (typeof bucket.list !== 'function' || typeof bucket.delete !== 'function') return;
  const prefix = `courses/${courseId}/chunks/`;
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor });
    const staleKeys: string[] = [];
    for (const obj of listed.objects) {
      const match = /\/chunks\/(\d+)\.json$/.exec(obj.key);
      if (match) {
        const idx = Number(match[1]);
        if (idx >= chunkCount) {
          staleKeys.push(obj.key);
        }
      }
    }
    if (staleKeys.length > 0) {
      await bucket.delete(staleKeys);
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

interface CourseListRow {
  id: string;
  name: string;
  color: string;
  kind?: string;
  chapterCount: number;
  lineCount: number;
  contentVersion?: number | null;
  puzzleFirstMoveAuto?: number | boolean | null;
  treatAsExercises?: number | boolean | null;
  tagsJson?: string | null;
  lichessStudyId?: string | null;
  createdAt: number;
  updatedAt: number;
}

interface CourseCountRow {
  courseId: string;
  count: number;
}

interface CourseAccuracyRow {
  courseId: string;
  total: number;
  correct: number | null;
}

coursesRoutes.get('/import-lichess-study', async (c) => {
  const raw = (c.req.query('url') ?? '').trim();
  const match = /lichess\.org\/study\/([a-zA-Z0-9]{8})/.exec(raw) ?? /^([a-zA-Z0-9]{8})$/.exec(raw);
  if (!match?.[1]) {
    return c.json({ error: 'Invalid Lichess Study URL or 8-character ID' }, 400);
  }
  const studyId = match[1];
  const headers: Record<string, string> = {
    Accept: 'application/x-chess-pgn, text/plain',
    'User-Agent': 'OpeningMastery/1.0',
  };
  if (c.env.LICHESS_TOKEN) {
    headers.Authorization = `Bearer ${c.env.LICHESS_TOKEN}`;
  }

  try {
    const res = await fetch(
      `https://lichess.org/api/study/${studyId}.pgn?comments=true&variations=true&clocks=false&orientation=true`,
      { headers, signal: AbortSignal.timeout(15000) },
    );
    if (!res.ok) {
      return c.json(
        { error: `Lichess Study fetch failed (${res.status}). Ensure the study is public or unlisted.` },
        res.status === 404 ? 404 : 502,
      );
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_PGN_BYTES) {
      return c.json({ error: 'Lichess Study exceeds 8 MB limit' }, 413);
    }
    const pgn = new TextDecoder('utf-8').decode(buf);
    const eventMatch = /^\[Event\s+"([^"]+)"\]/m.exec(pgn);
    const suggestedName = eventMatch?.[1]?.split(':')[0]?.trim() || `Lichess Study ${studyId}`;
    return c.json({ studyId, pgn, suggestedName });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch Lichess Study' },
      502,
    );
  }
});

coursesRoutes.get('/', async (c) => {
  const now = Date.now();
  const includeSystem = c.req.query('includeSystem') === '1';
  const whereClause = includeSystem ? '' : `WHERE kind = 'user'`;

  const [coursesRes, learnedRes, dueRes, accRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT id, name, color, kind, chapter_count AS chapterCount, line_count AS lineCount, content_version AS contentVersion, puzzle_first_move_auto AS puzzleFirstMoveAuto, treat_as_exercises AS treatAsExercises, tags_json AS tagsJson, lichess_study_id AS lichessStudyId, created_at AS createdAt, updated_at AS updatedAt
       FROM courses
       ${whereClause}
       ORDER BY updated_at DESC`,
    ),
    c.env.DB.prepare(`SELECT course_id AS courseId, count(*) AS count FROM line_progress WHERE learned_at > 0 AND suspended = 0 GROUP BY course_id`),
    c.env.DB.prepare(`SELECT course_id AS courseId, count(*) AS count FROM cards WHERE due <= ? GROUP BY course_id`).bind(now),
    c.env.DB.prepare(
      `SELECT course_id AS courseId, total_reviews AS total, correct_reviews AS correct
       FROM course_stats`,
    ),
  ]);

  const courseRows = (coursesRes?.results ?? []) as CourseListRow[];
  if (courseRows.length === 0) {
    return c.json({ courses: [] });
  }

  const learnedCounts = (learnedRes?.results ?? []) as CourseCountRow[];
  const dueCounts = (dueRes?.results ?? []) as CourseCountRow[];
  const accuracyRows = (accRes?.results ?? []) as CourseAccuracyRow[];

  const learnedMap = new Map(learnedCounts.map((r) => [r.courseId, Number(r.count)]));
  const dueMap = new Map(dueCounts.map((r) => [r.courseId, Number(r.count)]));
  const accMap = new Map(
    accuracyRows.map((r) => [
      r.courseId,
      Number(r.total) > 0 ? Math.round((Number(r.correct ?? 0) / Number(r.total)) * 100) : null,
    ]),
  );

  return c.json({
    courses: courseRows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color as CourseColor,
      kind: (row.kind ?? 'user') as CourseKind,
      chapterCount: row.chapterCount,
      lineCount: row.lineCount,
      learnedLines: learnedMap.get(row.id) ?? 0,
      dueToday: dueMap.get(row.id) ?? 0,
      accuracy: accMap.get(row.id) ?? null,
      contentVersion: Number(row.contentVersion ?? 1),
      puzzleFirstMoveAuto: Boolean(row.puzzleFirstMoveAuto),
      treatAsExercises: Boolean(row.treatAsExercises),
      tags: parseTagsJson(row.tagsJson),
      lichessStudyId: row.lichessStudyId ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  });
});

coursesRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createCourseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid course payload', details: parsed.error.flatten() }, 400);
  }

  const { courseIndex } = parsed.data;
  const totalLines = courseIndex.chapters.reduce((acc, ch) => acc + ch.lineCount, 0);
  const now = Date.now();

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO courses (id, name, color, chapter_count, line_count, tags_json, lichess_study_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      courseIndex.id,
      courseIndex.name,
      courseIndex.color,
      courseIndex.chapters.length,
      totalLines,
      JSON.stringify(courseIndex.tags ?? []),
      courseIndex.lichessStudyId ?? null,
      now,
      now,
    ),
    ...buildChapterInsertStatements(c.env.DB, courseIndex.id, courseIndex.chapters),
  ];

  // Insert into D1 before writing R2 index.json so duplicate IDs fail cleanly
  try {
    for (let i = 0; i < stmts.length; i += 50) {
      await c.env.DB.batch(stmts.slice(i, i + 50));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE') || msg.includes('PRIMARY KEY') || msg.includes('constraint')) {
      return c.json({ error: 'Course ID already exists' }, 409);
    }
    throw err;
  }

  const storedIndex: CourseIndex = {
    ...courseIndex,
    contentVersion: 1,
  };

  await c.env.BUCKET.put(`courses/${courseIndex.id}/index.json`, JSON.stringify(storedIndex), {
    httpMetadata: { contentType: 'application/json' },
  });

  return c.json(
    {
      course: {
        id: courseIndex.id,
        name: courseIndex.name,
        color: courseIndex.color,
        chapterCount: courseIndex.chapters.length,
        lineCount: totalLines,
        contentVersion: 1,
        createdAt: now,
        updatedAt: now,
      },
    },
    201,
  );
});

coursesRoutes.put('/:id/source', async (c) => {
  const courseId = c.req.param('id');
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }
  const contentLength = Number(c.req.header('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_PGN_BYTES) {
    return c.json({ error: 'PGN file exceeds 8 MB limit' }, 413);
  }
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_PGN_BYTES) {
    return c.json({ error: 'PGN file exceeds 8 MB limit' }, 413);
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

  const contentLength = Number(c.req.header('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_JSON_BYTES) {
    return c.json({ error: 'Chapter payload exceeds size limit' }, 413);
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD_JSON_BYTES) {
    return c.json({ error: 'Chapter payload exceeds size limit' }, 413);
  }

  // O(1) JSON object check ('{' ... '}') without parsing multi-MB payloads
  if (!hasJsonBookends(buf, 0x7b, 0x7d)) {
    return c.json({ error: 'Invalid chapter JSON object' }, 400);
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

  const contentLength = Number(c.req.header('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_JSON_BYTES) {
    return c.json({ error: 'Chunk payload exceeds size limit' }, 413);
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD_JSON_BYTES) {
    return c.json({ error: 'Chunk payload exceeds size limit' }, 413);
  }

  // O(1) JSON array check ('[' ... ']') without parsing multi-MB payloads
  if (!hasJsonBookends(buf, 0x5b, 0x5d)) {
    return c.json({ error: 'Invalid chunk JSON array' }, 400);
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

  const hasVersion = Boolean(c.req.query('v'));
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': hasVersion
      ? 'private, max-age=31536000, immutable'
      : 'private, max-age=300',
  };
  if (obj.httpEtag) {
    headers.ETag = obj.httpEtag;
    const ifNoneMatch = c.req.header('If-None-Match');
    if (ifNoneMatch && ifNoneMatch === obj.httpEtag) {
      return new Response(null, { status: 304, headers });
    }
  }

  return new Response(obj.body, { headers });
});

coursesRoutes.get('/:id/node-edits', async (c) => {
  const courseId = c.req.param('id');
  const chapterIdxParam = c.req.query('chapterIdx');
  const hasChapterIdx = chapterIdxParam !== undefined && chapterIdxParam !== '';
  let chapterIdx = -1;
  if (hasChapterIdx) {
    chapterIdx = Number(chapterIdxParam);
    if (!Number.isInteger(chapterIdx) || chapterIdx < 0) {
      return c.json({ error: 'Invalid chapterIdx' }, 400);
    }
  }

  const db = getDb(c.env.DB);
  const edits = hasChapterIdx
    ? await db
        .select()
        .from(nodeEdits)
        .where(and(eq(nodeEdits.courseId, courseId), eq(nodeEdits.chapterIdx, chapterIdx)))
    : await db.select().from(nodeEdits).where(eq(nodeEdits.courseId, courseId));

  const nodeEditsMap: Record<string, string> = {};
  for (const edit of edits) {
    nodeEditsMap[edit.nodeId] = edit.comment;
  }

  return c.json({ nodeEdits: nodeEditsMap });
});

coursesRoutes.post('/:id/reimport', async (c) => {
  const courseId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = reimportCourseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid reimport payload', details: parsed.error.flatten() }, 400);
  }

  const db = getDb(c.env.DB);
  const [existing, existingChapters] = await Promise.all([
    db.select().from(courses).where(eq(courses.id, courseId)).get(),
    db
      .select({ idx: chapters.idx, colorOverride: chapters.colorOverride })
      .from(chapters)
      .where(eq(chapters.courseId, courseId)),
  ]);
  if (!existing) {
    return c.json({ error: 'Course not found' }, 404);
  }
  if (existing.kind === 'system') {
    return c.json({ error: 'Cannot modify system course' }, 403);
  }

  // Preserve user colorOverride by chapter idx
  const nextContentVersion = Number(existing.contentVersion ?? 1) + 1;
  const overrideByIdx = new Map(existingChapters.map((ch) => [ch.idx, ch.colorOverride]));
  const courseIndex: CourseIndex = {
    ...parsed.data.courseIndex,
    id: courseId,
    contentVersion: nextContentVersion,
    chapters: parsed.data.courseIndex.chapters.map((ch) => {
      const savedOverride = overrideByIdx.get(ch.idx);
      if (savedOverride !== undefined && savedOverride !== null) {
        return { ...ch, colorOverride: savedOverride as CourseColor };
      }
      return ch;
    }),
  };

  const totalLines = courseIndex.chapters.reduce((acc, ch) => acc + ch.lineCount, 0);
  const now = Date.now();

  const chunkCleanup =
    parsed.data.chunkCount !== undefined
      ? deleteStaleChunks(c.env.BUCKET, courseId, parsed.data.chunkCount)
      : deleteR2Prefix(c.env.BUCKET, `courses/${courseId}/chunks/`);

  await Promise.all([
    chunkCleanup,
    deleteR2Prefix(c.env.BUCKET, `courses/${courseId}/chapters/`),
  ]);

  await c.env.BUCKET.put(`courses/${courseId}/index.json`, JSON.stringify(courseIndex), {
    httpMetadata: { contentType: 'application/json' },
  });

  // Replace chapters metadata while preserving cards, matching line_progress, review_log, node_edits
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE courses SET name = ?, color = ?, chapter_count = ?, line_count = ?, content_version = content_version + 1, updated_at = ? WHERE id = ?`,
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

    const staleIds = existingProgress.filter((row) => !validSet.has(row.lineId)).map((row) => row.id);
    for (let i = 0; i < staleIds.length; i += 50) {
      const batchIds = staleIds.slice(i, i + 50);
      const placeholders = batchIds.map(() => '?').join(', ');
      stmts.push(
        c.env.DB.prepare(`DELETE FROM line_progress WHERE id IN (${placeholders})`).bind(...batchIds),
      );
    }
  }

  for (let i = 0; i < stmts.length; i += 50) {
    await c.env.DB.batch(stmts.slice(i, i + 50));
  }

  return c.json({ ok: true, contentVersion: nextContentVersion });
});

coursesRoutes.patch('/:id', async (c) => {
  const courseId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateCourseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid update payload' }, 400);
  }

  const db = getDb(c.env.DB);
  const existing = await db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!existing) {
    return c.json({ error: 'Course not found' }, 404);
  }
  if (existing.kind === 'system') {
    return c.json({ error: 'Cannot modify system course' }, 403);
  }

  await db
    .update(courses)
    .set({
      name: parsed.data.name ?? existing.name,
      color: parsed.data.color ?? existing.color,
      puzzleFirstMoveAuto:
        parsed.data.puzzleFirstMoveAuto ?? existing.puzzleFirstMoveAuto,
      treatAsExercises:
        parsed.data.treatAsExercises ?? existing.treatAsExercises,
      tagsJson:
        parsed.data.tags !== undefined
          ? JSON.stringify(parsed.data.tags)
          : existing.tagsJson,
      lichessStudyId:
        parsed.data.lichessStudyId !== undefined
          ? parsed.data.lichessStudyId
          : existing.lichessStudyId,
      updatedAt: Date.now(),
    })
    .where(eq(courses.id, courseId));

  return c.json({ ok: true });
});

coursesRoutes.delete('/:id', async (c) => {
  const courseId = c.req.param('id');
  const db = getDb(c.env.DB);
  const existing = await db
    .select({ id: courses.id, kind: courses.kind })
    .from(courses)
    .where(eq(courses.id, courseId))
    .get();
  if (!existing) {
    return c.json({ error: 'Course not found' }, 404);
  }
  if (existing.kind === 'system') {
    return c.json({ error: 'Cannot modify system course' }, 403);
  }

  await db.delete(courses).where(eq(courses.id, courseId));

  // Clean up R2 objects under courses/{courseId}/
  await deleteR2Prefix(c.env.BUCKET, `courses/${courseId}/`);

  return c.json({ ok: true });
});

interface CourseIndexRow {
  id: string;
  name: string;
  color: string;
  contentVersion?: number | null;
  puzzleFirstMoveAuto?: number | boolean | null;
  treatAsExercises?: number | boolean | null;
  tagsJson?: string | null;
  lichessStudyId?: string | null;
}

interface ChapterMetaRow {
  idx: number;
  title: string;
  colorOverride: string | null;
  exerciseOverride?: number | boolean | null;
  firstMoveAutoOverride?: number | boolean | null;
}

interface NodeEditRow {
  nodeId: string;
  comment: string;
}

coursesRoutes.get('/:id/index', async (c) => {
  const courseId = c.req.param('id');
  const chapterIdxParam = c.req.query('chapterIdx');
  const hasChapterIdx = chapterIdxParam !== undefined && chapterIdxParam !== '';
  let requestedChapterIdx = -1;
  if (hasChapterIdx) {
    requestedChapterIdx = Number(chapterIdxParam);
    if (!Number.isInteger(requestedChapterIdx) || requestedChapterIdx < 0) {
      return c.json({ error: 'Invalid chapterIdx' }, 400);
    }
  }

  const chunkIdx = hasChapterIdx ? Math.floor(requestedChapterIdx / CHAPTER_CHUNK_SIZE) : 0;

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `SELECT id, name, color, content_version AS contentVersion, puzzle_first_move_auto AS puzzleFirstMoveAuto, treat_as_exercises AS treatAsExercises, tags_json AS tagsJson, lichess_study_id AS lichessStudyId FROM courses WHERE id = ?`,
    ).bind(courseId),
    c.env.DB.prepare(
      `SELECT idx, title, color_override AS colorOverride, exercise_override AS exerciseOverride, first_move_auto_override AS firstMoveAutoOverride FROM chapters WHERE course_id = ?`,
    ).bind(courseId),
  ];
  if (hasChapterIdx) {
    stmts.push(
      c.env.DB.prepare(
        `SELECT node_id AS nodeId, comment FROM node_edits WHERE course_id = ?`,
      ).bind(courseId),
    );
  }

  const [batchResults, indexObj, chunkObj] = await Promise.all([
    c.env.DB.batch(stmts),
    c.env.BUCKET.get(`courses/${courseId}/index.json`),
    hasChapterIdx ? c.env.BUCKET.get(`courses/${courseId}/chunks/${chunkIdx}.json`) : Promise.resolve(null),
  ]);

  const courseRow = (batchResults[0]?.results?.[0] ?? undefined) as CourseIndexRow | undefined;
  if (!courseRow) {
    return c.json({ error: 'Course not found' }, 404);
  }

  if (!indexObj) {
    return c.json({ error: 'Course index not found in storage' }, 404);
  }

  const indexData = (await indexObj.json()) as CourseIndex;
  const chapterRows = (batchResults[1]?.results ?? []) as ChapterMetaRow[];
  const rowMap = new Map(chapterRows.map((r) => [r.idx, r]));

  indexData.name = courseRow.name;
  indexData.color = courseRow.color as CourseColor;
  indexData.contentVersion = Number(courseRow.contentVersion ?? indexData.contentVersion ?? 1);
  indexData.puzzleFirstMoveAuto = Boolean(courseRow.puzzleFirstMoveAuto);
  indexData.treatAsExercises = Boolean(courseRow.treatAsExercises);
  indexData.tags = parseTagsJson(courseRow.tagsJson);
  indexData.lichessStudyId = courseRow.lichessStudyId ?? indexData.lichessStudyId ?? null;
  indexData.chapters = indexData.chapters.map((ch) => {
    const row = rowMap.get(ch.idx);
    if (!row) return ch;
    const exerciseOverride =
      row.exerciseOverride === null || row.exerciseOverride === undefined
        ? null
        : Boolean(row.exerciseOverride);
    const firstMoveAutoOverride =
      row.firstMoveAutoOverride === null || row.firstMoveAutoOverride === undefined
        ? null
        : Boolean(row.firstMoveAutoOverride);
    return {
      ...ch,
      title: row.title,
      colorOverride: (row.colorOverride as CourseColor | null) ?? null,
      exerciseOverride,
      firstMoveAutoOverride,
    };
  });

  if (!hasChapterIdx) {
    return c.json(indexData);
  }

  const chunk = chunkObj ? ((await chunkObj.json()) as ChapterData[]) : null;
  const editRows = (batchResults[2]?.results ?? []) as NodeEditRow[];
  const nodeEditsMap: Record<string, string> = {};
  for (const edit of editRows) {
    nodeEditsMap[edit.nodeId] = edit.comment;
  }

  const bundle: CourseBundleResponse = {
    index: indexData,
    chunk,
    chunkIdx,
    nodeEdits: nodeEditsMap,
  };
  return c.json(bundle);
});

coursesRoutes.get('/:id/chapters/:idx', async (c) => {
  const courseId = c.req.param('id');
  const idx = Number(c.req.param('idx'));
  if (!Number.isInteger(idx) || idx < 0) {
    return c.json({ error: 'Invalid chapter index' }, 400);
  }

  const chunkIdx = Math.floor(idx / CHAPTER_CHUNK_SIZE);
  const db = getDb(c.env.DB);

  const [chunkObj, edits] = await Promise.all([
    c.env.BUCKET.get(`courses/${courseId}/chunks/${chunkIdx}.json`),
    db
      .select()
      .from(nodeEdits)
      .where(and(eq(nodeEdits.courseId, courseId), eq(nodeEdits.chapterIdx, idx))),
  ]);

  let chapterData: ChapterData | null = null;
  if (chunkObj) {
    const list = (await chunkObj.json()) as ChapterData[];
    chapterData = list.find((ch) => ch.idx === idx) ?? null;
  }
  if (!chapterData) {
    const obj = await c.env.BUCKET.get(`courses/${courseId}/chapters/${idx}.json`);
    if (obj) {
      chapterData = (await obj.json()) as ChapterData;
    }
  }

  if (!chapterData) {
    return c.json({ error: 'Chapter not found' }, 404);
  }

  const nodeEditsMap: Record<string, string> = {};
  for (const edit of edits) {
    nodeEditsMap[edit.nodeId] = edit.comment;
  }

  return c.json({ chapter: chapterData, nodeEdits: nodeEditsMap });
});

coursesRoutes.patch('/:id/chapters/:idx', async (c) => {
  const courseId = c.req.param('id');
  const idx = Number(c.req.param('idx'));
  if (!Number.isInteger(idx) || idx < 0) {
    return c.json({ error: 'Invalid chapter index' }, 400);
  }

  const body = await c.req.json().catch(() => null);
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
      exerciseOverride:
        parsed.data.exerciseOverride !== undefined
          ? parsed.data.exerciseOverride
          : existing.exerciseOverride,
      firstMoveAutoOverride:
        parsed.data.firstMoveAutoOverride !== undefined
          ? parsed.data.firstMoveAutoOverride
          : existing.firstMoveAutoOverride,
    })
    .where(eq(chapters.id, existing.id));

  return c.json({ ok: true });
});

coursesRoutes.put('/:id/chapters/:idx/tree', async (c) => {
  const courseId = c.req.param('id');
  const idx = Number(c.req.param('idx'));
  if (!Number.isInteger(idx) || idx < 0) {
    return c.json({ error: 'Invalid chapter index' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = saveChapterTreeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid chapter tree payload', details: parsed.error.flatten() }, 400);
  }

  const db = getDb(c.env.DB);
  const existing = await db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!existing) {
    return c.json({ error: 'Course not found' }, 404);
  }
  if (existing.kind === 'system') {
    return c.json({ error: 'Cannot modify system course' }, 403);
  }

  const indexObj = await c.env.BUCKET.get(`courses/${courseId}/index.json`);
  if (!indexObj) {
    return c.json({ error: 'Course index not found' }, 404);
  }
  const indexData = (await indexObj.json()) as CourseIndex;
  const chunkSize = indexData.chunkSize ?? CHAPTER_CHUNK_SIZE;
  const chunkIdx = Math.floor(idx / chunkSize);

  if (!parsed.data.chapter.root) {
    return c.json({ error: 'Chapter root is required' }, 400);
  }
  const metrics = recomputeChapterMetrics(parsed.data.chapter.root);
  const updatedChapter: ChapterData = {
    ...(parsed.data.chapter as ChapterData),
    idx,
    lineCount: metrics.lineCount,
  };

  const chunkObj = await c.env.BUCKET.get(`courses/${courseId}/chunks/${chunkIdx}.json`);
  if (chunkObj) {
    const chunkList = (await chunkObj.json()) as ChapterData[];
    const pos = chunkList.findIndex((ch) => ch.idx === idx);
    if (pos >= 0) {
      chunkList[pos] = updatedChapter;
    } else {
      chunkList.push(updatedChapter);
      chunkList.sort((a, b) => a.idx - b.idx);
    }
    await c.env.BUCKET.put(`courses/${courseId}/chunks/${chunkIdx}.json`, JSON.stringify(chunkList), {
      httpMetadata: { contentType: 'application/json' },
    });
  } else {
    await c.env.BUCKET.put(`courses/${courseId}/chapters/${idx}.json`, JSON.stringify(updatedChapter), {
      httpMetadata: { contentType: 'application/json' },
    });
  }

  const nextVersion = Number(existing.contentVersion ?? 1) + 1;
  indexData.contentVersion = nextVersion;
  indexData.chapters = indexData.chapters.map((ch) =>
    ch.idx === idx
      ? {
          ...ch,
          lineCount: metrics.lineCount,
          moveCount: metrics.moveCount,
          avgDepth: metrics.avgDepth,
        }
      : ch,
  );
  const totalLines = indexData.chapters.reduce((sum, ch) => sum + ch.lineCount, 0);
  const now = Date.now();
  indexData.updatedAt = now;

  await c.env.BUCKET.put(`courses/${courseId}/index.json`, JSON.stringify(indexData), {
    httpMetadata: { contentType: 'application/json' },
  });

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE chapters SET line_count = ? WHERE course_id = ? AND idx = ?`,
    ).bind(metrics.lineCount, courseId, idx),
    c.env.DB.prepare(
      `UPDATE courses SET line_count = ?, content_version = ?, updated_at = ? WHERE id = ?`,
    ).bind(totalLines, nextVersion, now, courseId),
  ]);

  return c.json({
    ok: true,
    contentVersion: nextVersion,
    lineCount: totalLines,
    chapterLineCount: metrics.lineCount,
  });
});

coursesRoutes.put('/:id/node-edits/:nodeId', async (c) => {
  const courseId = c.req.param('id');
  const nodeId = c.req.param('nodeId');
  const body = await c.req.json().catch(() => null);
  const parsed = nodeEditSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid node edit payload' }, 400);
  }

  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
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
