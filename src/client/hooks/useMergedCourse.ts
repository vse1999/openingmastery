import { useEffect, useMemo, useState } from 'react';
import { buildMergedCourseTree, type MergedCourseTree } from '@shared/mergedTree';
import type { ChapterData, CourseIndex } from '@shared/types';
import { api } from '../api/client';

export interface UseMergedCourseResult {
  mergedTree: MergedCourseTree | null;
  allNodeEdits: Record<string, string>;
  loading: boolean;
  error: string | null;
  updateNodeEditLocal: (nodeId: string, comment: string) => void;
}

export function useMergedCourse(
  courseId: string | undefined,
  courseIndex: CourseIndex | null,
  enabled: boolean,
): UseMergedCourseResult {
  const [loadedData, setLoadedData] = useState<{
    courseId: string;
    chapters: ChapterData[];
    nodeEdits: Record<string, string>;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !courseId || !courseIndex) return;
    if (loadedData?.courseId === courseId) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([api.loadAllCourseChapters(courseIndex), api.getNodeEdits(courseId)])
      .then(([chapters, editsRes]) => {
        if (cancelled) return;
        setLoadedData({
          courseId,
          chapters,
          nodeEdits: editsRes.nodeEdits,
        });
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load all chapters');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, courseId, courseIndex, loadedData?.courseId]);

  const chapterTitles = useMemo(() => {
    const titles: Record<number, string> = {};
    if (!courseIndex) return titles;
    for (const ch of courseIndex.chapters) {
      titles[ch.idx] = ch.title;
    }
    return titles;
  }, [courseIndex]);

  const mergedTree = useMemo(() => {
    if (!enabled || !courseId || !loadedData || loadedData.courseId !== courseId) {
      return null;
    }
    return buildMergedCourseTree(
      courseId,
      loadedData.chapters,
      loadedData.nodeEdits,
      chapterTitles,
    );
  }, [enabled, courseId, loadedData, chapterTitles]);

  const updateNodeEditLocal = (nodeId: string, comment: string) => {
    setLoadedData((prev) =>
      prev
        ? {
            ...prev,
            nodeEdits: {
              ...prev.nodeEdits,
              [nodeId]: comment,
            },
          }
        : prev,
    );
  };

  return {
    mergedTree,
    allNodeEdits: loadedData && loadedData.courseId === courseId ? loadedData.nodeEdits : {},
    loading,
    error,
    updateNodeEditLocal,
  };
}
