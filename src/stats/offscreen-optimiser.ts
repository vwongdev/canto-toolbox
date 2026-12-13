import { registerHandlers } from '../shared/message-router.js';
import type { TrainingSet } from '../shared/types.js';

/**
 * Hosted by the offscreen document: the service worker cannot start a Web
 * Worker, and the fit needs one (see `fsrs-train-worker.ts`). A fresh worker
 * per fit, since a fit is rare and its memory is worth returning.
 */
function train(set: TrainingSet): Promise<number[]> {
  const worker = new Worker(new URL('./fsrs-train-worker.ts', import.meta.url), { type: 'module' });

  return new Promise<number[]>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<{ weights?: number[]; error?: string }>) => {
      if (data.weights) resolve(data.weights);
      else reject(new Error(data.error ?? 'Training returned no weights'));
    };
    worker.onerror = (event) => reject(new Error(event.message || 'Training worker failed'));
    worker.postMessage(set);
  }).finally(() => worker.terminate());
}

export function register(): void {
  registerHandlers({
    fsrs_train: async (msg) => {
      const weights = await train({ ratings: msg.ratings, deltaTs: msg.deltaTs, lengths: msg.lengths });
      return { success: true, type: 'fsrs_train', weights };
    },
  });
}
