import { useEffect, useMemo, useState } from 'react';
import type { MergedCourseTree } from '@shared/mergedTree';
import type { ChapterData, CourseIndex } from '@shared/types';
import { api } from '../api/client';
import { trainingWorkerClient } from '../workers/trainingWorkerClient';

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
  const [mergedTree, setMergedTree] = useState<MergedCourseTree | null>(null);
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

  useEffect(() => {
    if (!enabled || !courseId || !loadedData || loadedData.courseId !== courseId) {
      setMergedTree(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    trainingWorkerClient
      .buildMergedCourse({
        courseId,
        chapters: loadedData.chapters,
        nodeEdits: loadedData.nodeEdits,
        chapterTitles,
      })
      .then((tree) => {
        if (cancelled) return;
        setMergedTree(tree);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to build merged tree');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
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
