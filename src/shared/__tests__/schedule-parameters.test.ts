import { describe, it, expect } from 'vitest';
import { WEIGHT_COUNT, normaliseScheduleParameters } from '../schedule-parameters.js';

describe('normaliseScheduleParameters', () => {
  const stored = {
    w: Array.from({ length: WEIGHT_COUNT }, (_, i) => i / 10),
    fittedAt: 1,
    reviews: 500,
    logLossBefore: 0.35,
    logLossAfter: 0.32,
  };

  it('keeps a whole record', () => {
    expect(normaliseScheduleParameters(stored)).toEqual(stored);
  });

  it('rejects weights of another FSRS version', () => {
    expect(normaliseScheduleParameters({ ...stored, w: stored.w.slice(0, 19) })).toBeUndefined();
  });
});
