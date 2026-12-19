import {
  runBuildMergedCourse,
  runPrepareLearnCourse,
  runPreparePuzzlesCourse,
  runPrepareReviewCourse,
  runScanGamesRepertoire,
  type TrainingWorkerRequest,
  type TrainingWorkerResponse,
} from './trainingTasks';

self.onmessage = (ev: MessageEvent<TrainingWorkerRequest>) => {
  const req = ev.data;
  try {
    switch (req.type) {
      case 'prepareLearnCourse': {
        const result = runPrepareLearnCourse(req.payload);
        self.postMessage({
          id: req.id,
          type: 'prepareLearnCourse',
          ok: true,
          result,
        } satisfies TrainingWorkerResponse);
        break;
      }
      case 'prepareReviewCourse': {
        const result = runPrepareReviewCourse(req.payload);
        self.postMessage({
          id: req.id,
          type: 'prepareReviewCourse',
          ok: true,
          result,
        } satisfies TrainingWorkerResponse);
        break;
      }
      case 'preparePuzzlesCourse': {
        const result = runPreparePuzzlesCourse(req.payload);
        self.postMessage({
          id: req.id,
          type: 'preparePuzzlesCourse',
          ok: true,
          result,
        } satisfies TrainingWorkerResponse);
        break;
      }
      case 'scanGamesRepertoire': {
        const result = runScanGamesRepertoire(req.payload);
        self.postMessage({
          id: req.id,
          type: 'scanGamesRepertoire',
          ok: true,
          result,
        } satisfies TrainingWorkerResponse);
        break;
      }
      case 'buildMergedCourse': {
        const result = runBuildMergedCourse(req.payload);
        self.postMessage({
          id: req.id,
          type: 'buildMergedCourse',
          ok: true,
          result,
        } satisfies TrainingWorkerResponse);
        break;
      }
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Training worker failed';
    self.postMessage({
      id: req.id,
      ok: false,
      error,
    } satisfies TrainingWorkerResponse);
  }
};
