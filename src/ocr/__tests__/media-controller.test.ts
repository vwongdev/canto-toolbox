// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../capture.js', async (original) => ({
  ...(await original<typeof import('../capture.js')>()),
  captureFrame: vi.fn(),
}));

import { MediaOcrManager } from '../media-controller.js';
import { captureFrame } from '../capture.js';
import type { OcrClient } from '../ocr-client.js';
import type { OcrResult } from '../../shared/types.js';

const RESULT: OcrResult = {
  width: 1920,
  height: 1080,
  items: [{ text: '今天天气很好', box: { x: 40, y: 900, width: 600, height: 60 } }],
};

function client(): OcrClient & { readImage: ReturnType<typeof vi.fn> } {
  return {
    readImage: vi.fn().mockResolvedValue(RESULT),
    captureTab: vi.fn().mockResolvedValue('data:image/png;base64,SHOT'),
  };
}

function addVideo(paused = true): HTMLVideoElement {
  const video = document.createElement('video');
  Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true });
  Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true });
  Object.defineProperty(video, 'paused', { value: paused, writable: true, configurable: true });
  video.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 }) as DOMRect;
  document.body.appendChild(video);
  return video;
}

function addImage(src: string): HTMLImageElement {
  const image = document.createElement('img');
  image.src = src;
  image.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 640, height: 900, right: 640, bottom: 900 }) as DOMRect;
  document.body.appendChild(image);
  return image;
}

/** A read the test finishes when it chooses. */
function pendingRead(): (result: OcrResult) => void {
  let finish!: (result: OcrResult) => void;
  ocr.readImage.mockReturnValueOnce(new Promise<OcrResult>(resolve => { finish = resolve; }));
  return result => finish(result);
}

function hover(target: EventTarget): void {
  target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
}

function badge(): HTMLElement | null {
  return document.querySelector('.canto-ocr-badge');
}

/** Lets the read's promise chain settle. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

let manager: MediaOcrManager;
let ocr: ReturnType<typeof client>;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  vi.mocked(captureFrame).mockReset();
  vi.mocked(captureFrame).mockResolvedValue({ src: 'data:image/png;base64,FRAME', via: 'canvas' });
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));

  ocr = client();
  manager = new MediaOcrManager(document, ocr);
  manager.init();
});

afterEach(() => {
  manager.destroy();
  vi.unstubAllGlobals();
});

describe('the badge', () => {
  it('is offered on a paused video', () => {
    hover(addVideo(true));
    expect(badge()).not.toBeNull();
  });

  /**
   * Reading a frame the reader is still watching gives them a frame they have
   * already left, and the badge would fight the player's own controls.
   */
  it('is not offered while the video is playing', () => {
    hover(addVideo(false));
    expect(badge()).toBeNull();
  });

  /**
   * The way a reader actually reaches the frame they want read: space, `k` or
   * a click on the picture, none of which move the pointer off the video.
   */
  it('is offered when the video is paused under the cursor', () => {
    const video = addVideo(false);
    hover(video);
    expect(badge()).toBeNull();

    (video as { paused: boolean }).paused = true;
    video.dispatchEvent(new Event('pause'));

    expect(badge()).not.toBeNull();
  });

  it('is withdrawn when the video plays on under the cursor', () => {
    const video = addVideo(true);
    hover(video);

    (video as { paused: boolean }).paused = false;
    video.dispatchEvent(new Event('play'));

    expect(badge()).toBeNull();
  });

  it('is not offered on a video too small to hold readable text', () => {
    const video = addVideo(true);
    video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 40, height: 30 }) as DOMRect;

    hover(video);
    expect(badge()).toBeNull();
  });
});

describe('reading a frame', () => {
  it('captures the frame and lays its text over the video', async () => {
    const video = addVideo(true);
    hover(video);
    badge()!.click();
    await settle();

    expect(captureFrame).toHaveBeenCalledTimes(1);
    expect(ocr.readImage).toHaveBeenCalledWith('data:image/png;base64,FRAME');
    expect(document.querySelector('.canto-ocr-line')?.textContent).toBe('今天天气很好');
  });

  it('marks the badge failed when the frame cannot be read', async () => {
    vi.mocked(captureFrame).mockRejectedValue(new Error('no frame'));
    hover(addVideo(true));
    badge()!.click();
    await settle();

    expect(badge()?.dataset.state).toBe('failed');
    expect(document.querySelector('.canto-ocr-line')).toBeNull();
  });

  // The reader clicked and waited out a model load; the badge disappearing
  // said nothing about whether it had worked.
  it('says so when the frame holds no Chinese', async () => {
    ocr.readImage.mockResolvedValue({ ...RESULT, items: [] });
    hover(addVideo(true));
    badge()!.click();
    await settle();

    expect(badge()?.dataset.state).toBe('empty');
    expect(badge()?.getAttribute('title')).toBe('No Chinese text found here');
  });

  it('offers a failed read another try', async () => {
    vi.mocked(captureFrame).mockRejectedValueOnce(new Error('no frame'));
    hover(addVideo(true));

    badge()!.click();
    await settle();
    expect(badge()?.getAttribute('title')).toBe('Could not read this — click to try again');

    badge()!.click();
    await settle();

    expect(document.querySelector('.canto-ocr-line')?.textContent).toBe('今天天气很好');
  });
});

describe('following playback', () => {
  async function readVideo(): Promise<HTMLVideoElement> {
    const video = addVideo(true);
    hover(video);
    badge()!.click();
    await settle();
    return video;
  }

  /** Text read off one frame is wrong for every frame after it. */
  it('clears the overlay when the video plays on', async () => {
    const video = await readVideo();
    expect(document.querySelector('.canto-ocr-line')).not.toBeNull();

    video.dispatchEvent(new Event('play'));

    expect(document.querySelector('.canto-ocr-line')).toBeNull();
  });

  it('reads the new frame after a seek, without another click', async () => {
    const video = await readVideo();
    Object.defineProperty(video, 'currentTime', { value: 42, configurable: true });

    video.dispatchEvent(new Event('seeked'));
    await settle();

    expect(captureFrame).toHaveBeenCalledTimes(2);
    expect(document.querySelector('.canto-ocr-line')).not.toBeNull();
  });

  it('drops the old text and is offered again when the new frame cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const video = await readVideo();
    ocr.readImage.mockRejectedValueOnce(new Error('asleep'));

    Object.defineProperty(video, 'currentTime', { value: 42, configurable: true });
    video.dispatchEvent(new Event('seeked'));
    await settle();

    expect(document.querySelector('.canto-ocr-overlay')).toBeNull();
    expect(badge()).not.toBeNull();
  });

  it('ignores a frame sought past while it was being read', async () => {
    const video = await readVideo();
    const finish = pendingRead();
    Object.defineProperty(video, 'currentTime', { value: 42, configurable: true });
    video.dispatchEvent(new Event('seeked'));
    await settle();

    Object.defineProperty(video, 'currentTime', { value: 43, configurable: true });
    finish({ ...RESULT, items: [{ ...RESULT.items[0]!, text: '过时' }] });
    await settle();

    expect(document.querySelector('.canto-ocr-overlay')!.textContent).not.toContain('过时');
  });

  it('does not read the same frame twice', async () => {
    const video = await readVideo();

    // currentTime has not moved since the read.
    video.dispatchEvent(new Event('pause'));
    await settle();

    expect(captureFrame).toHaveBeenCalledTimes(1);
  });

  it('stops listening once the overlay is gone', async () => {
    const video = await readVideo();
    video.dispatchEvent(new Event('play'));

    Object.defineProperty(video, 'currentTime', { value: 99, configurable: true });
    video.dispatchEvent(new Event('seeked'));
    await settle();

    expect(captureFrame).toHaveBeenCalledTimes(1);
  });
});

describe('a picture that changes', () => {
  it('drops its text and is offered again once the page gives it a new image', async () => {
    const image = addImage('https://example.com/page-1.png');
    hover(image);
    badge()!.click();
    await settle();
    expect(document.querySelector('.canto-ocr-line')).not.toBeNull();

    image.src = 'https://example.com/page-2.png';
    image.dispatchEvent(new Event('load'));

    expect(document.querySelector('.canto-ocr-line')).toBeNull();
    expect(badge()).not.toBeNull();
  });

  it('keeps its text when the same image loads again', async () => {
    const image = addImage('https://example.com/page-1.png');
    hover(image);
    badge()!.click();
    await settle();

    image.dispatchEvent(new Event('load'));

    expect(document.querySelector('.canto-ocr-line')).not.toBeNull();
  });

  it('is not given the text of the image it held when the read began', async () => {
    const finish = pendingRead();
    const image = addImage('https://example.com/page-1.png');
    hover(image);
    badge()!.click();
    await settle();

    image.src = 'https://example.com/page-2.png';
    finish(RESULT);
    await settle();

    expect(document.querySelector('.canto-ocr-line')).toBeNull();
    expect(badge()?.dataset.state).toBe('idle');
  });

  it('gets no text when a video played on during the read', async () => {
    const finish = pendingRead();
    const video = addVideo(true);
    hover(video);
    badge()!.click();
    await settle();

    (video as { paused: boolean }).paused = false;
    video.dispatchEvent(new Event('play'));
    finish(RESULT);
    await settle();

    expect(document.querySelector('.canto-ocr-line')).toBeNull();
  });
});

describe('moving on during a read', () => {
  it('leaves the badge of the picture moved to alone', async () => {
    const finish = pendingRead();
    hover(addImage('https://example.com/a.png'));
    badge()!.click();
    await settle();

    hover(addImage('https://example.com/b.png'));
    finish({ ...RESULT, items: [] });
    await settle();

    expect(badge()?.dataset.state).toBe('idle');
  });

  it('does not read a picture again while it is still being read', async () => {
    const finish = pendingRead();
    const image = addImage('https://example.com/a.png');
    hover(image);
    badge()!.click();
    await settle();

    hover(document.body);
    hover(image);
    expect(badge()?.dataset.state).toBe('reading');
    badge()!.click();
    finish(RESULT);
    await settle();

    expect(ocr.readImage).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.canto-ocr-line')).toHaveLength(1);
  });
});
