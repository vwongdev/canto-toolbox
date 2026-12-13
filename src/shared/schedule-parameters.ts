/**
 * FSRS weights fitted to the reader's own reviews, in place of the defaults
 * FSRS was fitted with on mostly Western-language Anki decks. A character
 * learner's forgetting curve, with its lookalikes, may well differ.
 *
 * Kept in `chrome.storage.sync` under its own key, beside the settings rather
 * than in them: the reader does not edit them, and a review on any device has
 * to be scheduled by the same weights. The fit itself needs the review
 * history, which is local, so it runs on whichever device the reader asks it
 * to and the result follows them.
 */
export const SCHEDULE_PARAMETERS_KEY = 'scheduleParameters';

/** FSRS-6 has 21 weights; ts-fsrs and fsrs-browser both speak FSRS-6. */
export const WEIGHT_COUNT = 21;

export interface ScheduleParameters {
  w: number[];
  fittedAt: number;
  /** The reviews the weights were fitted to. */
  reviews: number;
  /** Log loss of the reader's reviews under the weights replaced, and under these. */
  logLossBefore: number;
  logLossAfter: number;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A stored record is trusted only whole: half a set of weights schedules nothing sensibly. */
export function normaliseScheduleParameters(stored: unknown): ScheduleParameters | undefined {
  if (typeof stored !== 'object' || stored === null) return undefined;
  const { w, fittedAt, reviews, logLossBefore, logLossAfter } = stored as Record<string, unknown>;
  if (!Array.isArray(w) || w.length !== WEIGHT_COUNT || !w.every(isFiniteNumber)) return undefined;
  if (![fittedAt, reviews, logLossBefore, logLossAfter].every(isFiniteNumber)) return undefined;
  return {
    w: w as number[],
    fittedAt: fittedAt as number,
    reviews: reviews as number,
    logLossBefore: logLossBefore as number,
    logLossAfter: logLossAfter as number,
  };
}

export async function loadScheduleParameters(
  area: chrome.storage.StorageArea = chrome.storage.sync,
): Promise<ScheduleParameters | undefined> {
  try {
    return normaliseScheduleParameters((await area.get([SCHEDULE_PARAMETERS_KEY]))[SCHEDULE_PARAMETERS_KEY]);
  } catch (error) {
    console.warn('[Schedule] Failed to read fitted parameters:', error);
    return undefined;
  }
}

export async function saveScheduleParameters(
  parameters: ScheduleParameters,
  area: chrome.storage.StorageArea = chrome.storage.sync,
): Promise<void> {
  await area.set({ [SCHEDULE_PARAMETERS_KEY]: parameters });
}

export async function clearScheduleParameters(
  area: chrome.storage.StorageArea = chrome.storage.sync,
): Promise<void> {
  await area.remove(SCHEDULE_PARAMETERS_KEY);
}

/** As `watchSettings`: the stored value now, then each change from any document. */
export function watchScheduleParameters(
  listener: (parameters: ScheduleParameters | undefined) => void,
): () => void {
  let changed = false;

  const onChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'sync' || !(SCHEDULE_PARAMETERS_KEY in changes)) return;
    changed = true;
    listener(normaliseScheduleParameters(changes[SCHEDULE_PARAMETERS_KEY]?.newValue));
  };

  chrome.storage.onChanged.addListener(onChanged);

  void loadScheduleParameters().then(parameters => {
    if (!changed) listener(parameters);
  });

  return () => chrome.storage.onChanged.removeListener(onChanged);
}
