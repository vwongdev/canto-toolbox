import init, { Fsrs, initThreadPool, wbg_rayon_start_worker, type InitInput } from 'fsrs-browser';
import type { TrainingSet } from '../shared/types.js';

/** What wasm-bindgen-rayon sends each thread of the pool it starts. */
interface ThreadInit {
  type: 'wasm_bindgen_worker_init';
  init: { module_or_path: InitInput; memory: WebAssembly.Memory };
  receiver: number;
}

/**
 * The pool's threads are started from this same script: Vite bundles
 * wasm-bindgen-rayon's helper, which spawns workers from its own address, into
 * this worker and rewrites that address to `self.location.href`. So a thread
 * arrives here, and does what the helper would have.
 */
async function startThread({ init: shared, receiver }: ThreadInit): Promise<void> {
  await init(shared);
  self.postMessage({ type: 'wasm_bindgen_worker_ready' });
  wbg_rayon_start_worker(receiver);
}

/**
 * Runs fsrs-rs's optimiser. A worker of its own because the training blocks
 * on its rayon threads, which a document's main thread may not do, and
 * because terminating it hands every thread and the WebAssembly memory back.
 */
self.onmessage = async ({ data }: MessageEvent<TrainingSet | ThreadInit>) => {
  if ('type' in data && data.type === 'wasm_bindgen_worker_init') {
    await startThread(data);
    return;
  }
  if (!('ratings' in data)) return;

  try {
    await init();
    await initThreadPool(Math.max(1, navigator.hardwareConcurrency - 1));
    const fsrs = new Fsrs();
    const weights = fsrs.computeParameters(
      Uint32Array.from(data.ratings),
      Uint32Array.from(data.deltaTs),
      Uint32Array.from(data.lengths),
      undefined,
      true,
    );
    fsrs.free();
    self.postMessage({ weights: Array.from(weights) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
