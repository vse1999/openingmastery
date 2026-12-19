import type { MergedCourseTree } from '@shared/mergedTree';
import {
  deserializeMergedCourseTree,
  deserializeRepertoireMap,
  runBuildMergedCourse,
  runPrepareLearnCourse,
  runPreparePuzzlesCourse,
  runPrepareReviewCourse,
  runScanGamesRepertoire,
  type BuildMergedCourseInput,
  type BuildMergedCourseWireResult,
  type PreparedLearnCourse,
  type PreparedPuzzlesCourse,
  type PreparedReviewCourse,
  type PrepareLearnCourseInput,
  type PrepareLearnCourseWireResult,
  type PreparePuzzlesCourseInput,
  type PreparePuzzlesCourseWireResult,
  type PrepareReviewCourseInput,
  type PrepareReviewCourseWireResult,
  type ScanGamesRepertoireInput,
  type ScanGamesRepertoireResult,
  type TrainingWorkerRequest,
  type TrainingWorkerResponse,
} from './trainingTasks';

export type {
  BuildMergedCourseInput,
  PreparedLearnCourse,
  PreparedPuzzlesCourse,
  PreparedReviewCourse,
  PrepareLearnCourseInput,
  PreparePuzzlesCourseInput,
  PrepareReviewCourseInput,
  QueuedReviewItem,
  ScanGamesRepertoireInput,
  ScanGamesRepertoireResult,
} from './trainingTasks';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  fallback: () => unknown;
}

class TrainingWorkerClient {
  private worker: Worker | null = null;
  private workerBroken = false;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();

  private getWorker(): Worker | null {
    if (this.workerBroken || typeof Worker === 'undefined') {
      return null;
    }
    if (this.worker) return this.worker;

    try {
      const worker = new Worker(new URL('./training.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (ev: MessageEvent<TrainingWorkerResponse>) => {
        const msg = ev.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error));
        }
      };
      worker.onerror = () => {
        const pendingEntries = Array.from(this.pending.values());
        this.pending.clear();
        worker.terminate();
        this.worker = null;
        this.workerBroken = true;
        for (const entry of pendingEntries) {
          try {
            entry.resolve(entry.fallback());
          } catch (fallbackErr) {
            entry.reject(fallbackErr);
          }
        }
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  private invoke<TWire>(req: TrainingWorkerRequest, syncFallback: () => TWire): Promise<TWire> {
    const worker = this.getWorker();
    if (!worker) {
      return Promise.resolve(syncFallback());
    }
    return new Promise<TWire>((resolve, reject) => {
      this.pending.set(req.id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        fallback: syncFallback,
      });
      try {
        worker.postMessage(req);
      } catch {
        this.pending.delete(req.id);
        resolve(syncFallback());
      }
    });
  }

  async prepareLearnCourse(input: PrepareLearnCourseInput): Promise<PreparedLearnCourse> {
    const id = this.nextId++;
    const wire = await this.invoke<PrepareLearnCourseWireResult>(
      { id, type: 'prepareLearnCourse', payload: input },
      () => runPrepareLearnCourse(input),
    );
    return {
      chapterLines: new Map(wire.chapterLines),
      repertoireMap: deserializeRepertoireMap(wire.repertoireEntries),
    };
  }

  async prepareReviewCourse(input: PrepareReviewCourseInput): Promise<PreparedReviewCourse> {
    const id = this.nextId++;
    const wire = await this.invoke<PrepareReviewCourseWireResult>(
      { id, type: 'prepareReviewCourse', payload: input },
      () => runPrepareReviewCourse(input),
    );
    return {
      courseId: wire.courseId,
      items: wire.items,
      repertoireMap: deserializeRepertoireMap(wire.repertoireEntries),
    };
  }

  async preparePuzzlesCourse(input: PreparePuzzlesCourseInput): Promise<PreparedPuzzlesCourse> {
    const id = this.nextId++;
    const wire = await this.invoke<PreparePuzzlesCourseWireResult>(
      { id, type: 'preparePuzzlesCourse', payload: input },
      () => runPreparePuzzlesCourse(input),
    );
    return {
      courseId: wire.courseId,
      exercises: wire.exercises,
      findPool: wire.findPool,
    };
  }

  async scanGamesRepertoire(input: ScanGamesRepertoireInput): Promise<ScanGamesRepertoireResult> {
    const id = this.nextId++;
    return this.invoke<ScanGamesRepertoireResult>(
      { id, type: 'scanGamesRepertoire', payload: input },
      () => runScanGamesRepertoire(input),
    );
  }

  async buildMergedCourse(input: BuildMergedCourseInput): Promise<MergedCourseTree> {
    const id = this.nextId++;
    const wire = await this.invoke<BuildMergedCourseWireResult>(
      { id, type: 'buildMergedCourse', payload: input },
      () => runBuildMergedCourse(input),
    );
    return deserializeMergedCourseTree(wire);
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.workerBroken = false;
  }
}

export const trainingWorkerClient = new TrainingWorkerClient();
