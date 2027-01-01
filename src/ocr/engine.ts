import * as ort from 'onnxruntime-web';
import { PaddleOcrService } from 'ppu-paddle-ocr/web';
import type { OcrItem, OcrResult } from '../shared/types.js';

/**
 * Recognised text shorter than this is noise — a speck of dust or a logo edge
 * that the detector boxed and the recogniser guessed at. Dropping it keeps the
 * overlay from scattering unhoverable slivers over the image.
 */
const MIN_CONFIDENCE = 0.5;

function assetUrl(path: string): string {
  return chrome.runtime.getURL(`ocr/${path}`);
}

/**
 * Everything the engine needs is packaged with the extension, so nothing is
 * fetched from a CDN at runtime — the extension stays as network-silent as the
 * dictionaries it already ships.
 *
 * This has to overwrite rather than fill in: ppu-paddle-ocr points `wasmPaths`
 * at jsDelivr from its own module body, which runs when it is imported, before
 * anything here does.
 */
function configureRuntime(): void {
  ort.env.wasm.wasmPaths = assetUrl('ort/');
  // Extension pages are cross-origin isolated (see the manifest), so
  // SharedArrayBuffer is there for a thread pool. Half the cores leaves the
  // rest to the page being read.
  ort.env.wasm.numThreads = Math.min(4, Math.max(1, navigator.hardwareConcurrency >> 1));
  // Inference in a worker of its own: on the offscreen document's thread it
  // held up every dictionary lookup until the image was read.
  ort.env.wasm.proxy = true;
  ort.env.logLevel = 'error';
}

let service: Promise<PaddleOcrService> | null = null;

/**
 * The loaded engine, started on the first call and shared by every later one.
 * Loading costs several megabytes of model, so the offscreen document holds it
 * warm rather than paying that per image.
 */
function engine(): Promise<PaddleOcrService> {
  if (!service) {
    configureRuntime();
    const started = new PaddleOcrService({
      model: {
        detection: assetUrl('models/PP-OCRv6_tiny_det.ort'),
        recognition: assetUrl('models/PP-OCRv6_tiny_rec.ort'),
        charactersDictionary: assetUrl('models/ppocrv6_tiny_dict.txt'),
      },
      session: { executionProviders: ['wasm'] },
    });

    service = started.initialize().then(() => started).catch((error: unknown) => {
      // A failed load must not poison every later attempt.
      service = null;
      throw error;
    });
  }

  return service;
}

async function decode(image: Blob): Promise<OffscreenCanvas> {
  const bitmap = await createImageBitmap(image);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  // The engine reads the pixels back, which is slow from a canvas on the GPU.
  canvas.getContext('2d', { willReadFrequently: true })!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

export async function recognise(src: string): Promise<OcrResult> {
  const response = await fetch(src);
  if (!response.ok) {
    throw new Error(`Could not read the image (${response.status})`);
  }

  const canvas = await decode(await response.blob());
  const { width, height } = canvas;

  const ocr = await engine();
  // The library's cache keys a canvas on a few thousand sampled bytes, which
  // two frames differing only in their subtitle can share.
  const recognised = await ocr.recognize(canvas, { flatten: true, noCache: true });

  const items: OcrItem[] = recognised.results
    .filter((result) => result.confidence >= MIN_CONFIDENCE && result.text.trim().length > 0)
    .map((result) => ({ text: result.text, box: result.box }));

  return { width, height, items };
}
