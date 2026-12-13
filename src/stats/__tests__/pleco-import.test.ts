import { describe, it, expect } from 'vitest';
import initSqlJs from 'sql.js';
import type { DefinitionResult } from '../../shared/types.js';
import {
  PlecoImportError, inScript, moveToScript, plecoProgress, plecoStatistics, readPlecoCards, type PlecoCard,
} from '../pleco-import.js';
import { plecoBackup } from './pleco-fixture.js';

const DAY = 86_400_000;
const SEPT_7 = 1_788_783_615;

function card(overrides: Partial<PlecoCard> = {}): PlecoCard {
  return {
    headword: '白天',
    alternate: '白天',
    grades: '666',
    firstReviewed: SEPT_7 * 1000,
    lastReviewed: SEPT_7 * 1000 + 20 * DAY,
    ...overrides,
  };
}

describe('readPlecoCards', () => {
  it('reads reviewed cards without Pleco syllable marks', async () => {
    const db = await plecoBackup([
      { hw: '爱', althw: '愛', history: '56', first: SEPT_7, last: SEPT_7 + 86_400 },
      { hw: '白@天', althw: '白@天', history: '6', first: SEPT_7, last: SEPT_7 },
      { hw: '八', althw: '八' },
    ]);

    expect(readPlecoCards(db)).toEqual([
      { headword: '爱', alternate: '愛', grades: '56', firstReviewed: SEPT_7 * 1000, lastReviewed: (SEPT_7 + 86_400) * 1000 },
      { headword: '白天', alternate: '白天', grades: '6', firstReviewed: SEPT_7 * 1000, lastReviewed: SEPT_7 * 1000 },
    ]);
  });

  it('rejects a database that is not a Pleco backup', async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run('CREATE TABLE notes (id INTEGER)');

    expect(() => readPlecoCards(db)).toThrow(PlecoImportError);
  });
});

describe('plecoProgress', () => {
  it('replays every review, ending at the last review time', () => {
    const progress = plecoProgress(card({ grades: '1566' }))!;

    expect(progress.reviews).toBe(4);
    expect(progress.correct).toBe(3);
    expect(progress.lastRating).toBe('good');
    expect(progress.lastReviewed).toBe(card().lastReviewed);
    expect(progress.srs!.due).toBeGreaterThan(card().lastReviewed);
  });

  it('leaves a card last failed in Pleco due sooner than one last passed', () => {
    const failed = plecoProgress(card({ grades: '6661' }))!;
    const passed = plecoProgress(card({ grades: '6666' }))!;

    expect(failed.srs!.lapses).toBe(1);
    expect(failed.srs!.due).toBeLessThan(passed.srs!.due);
  });

  it('schedules by the reader\'s desired retention', () => {
    const relaxed = plecoProgress(card({ grades: '6666' }), { retention: 0.8 })!;
    const strict = plecoProgress(card({ grades: '6666' }), { retention: 0.95 })!;

    expect(strict.srs!.due).toBeLessThan(relaxed.srs!.due);
  });
});

describe('plecoStatistics', () => {
  it('pins a new word into the deck', () => {
    const imported = plecoStatistics([card()], {});

    expect(imported['白天']).toMatchObject({ count: 0, pinned: true, firstSeen: card().firstReviewed });
    expect(imported['白天']!.statusAt).toBeUndefined();
  });

  it('files a word under the form the record already holds', () => {
    const imported = plecoStatistics(
      [card({ headword: '爱', alternate: '愛' })],
      { 愛: { count: 4, firstSeen: 1, lastSeen: 2 } },
      5,
    );

    expect(Object.keys(imported)).toEqual(['愛']);
    expect(imported['愛']).toMatchObject({ pinned: true, statusAt: 5 });
  });

  it('leaves a word the reader retired out of the deck', () => {
    const imported = plecoStatistics([card()], { 白天: { count: 1, firstSeen: 1, lastSeen: 2, suppressed: true, statusAt: 3 } });

    expect(imported['白天']!.pinned).toBeUndefined();
    expect(imported['白天']!.statusAt).toBeUndefined();
  });

  it('keeps the more recently reviewed of two cards for one word', () => {
    const later = card({ grades: '6', lastReviewed: card().lastReviewed + DAY });
    const imported = plecoStatistics([later, card()], {});

    expect(imported['白天']!.flashcard!.reviews).toBe(1);
  });
});

describe('inScript', () => {
  const love = card({ headword: '爱', alternate: '愛' });
  const lookup = async (): Promise<DefinitionResult> => ({
    word: '爱',
    mandarin: { entries: [{ traditional: '愛', simplified: '爱' } as DefinitionResult['mandarin']['entries'][number]] },
    cantonese: { entries: [] },
  });

  it('leads with the traditional form when the reader chose traditional', async () => {
    const [scripted] = await inScript([love], 'traditional', lookup);
    expect(scripted).toMatchObject({ headword: '愛', alternate: '爱', placed: true });
  });

  it('keeps Pleco order for the script it already leads with', async () => {
    expect(await inScript([love], 'simplified', lookup)).toEqual([{ ...love, placed: true }]);
  });

  it('keeps Pleco order for a card the dictionary cannot place', async () => {
    expect(await inScript([love], 'traditional', async () => undefined)).toEqual([love]);
  });
});

describe('moveToScript', () => {
  const unplaced = card({ headword: '愛', alternate: '爱' });
  const placed: PlecoCard = { ...unplaced, placed: true };
  const stat = { count: 3, firstSeen: 1, lastSeen: 2 };

  it('moves a word held in the other script', () => {
    expect(moveToScript({ 爱: stat }, [placed])).toEqual({ 愛: stat });
  });

  it('leaves a word held in both forms', () => {
    const both = { 爱: stat, 愛: { ...stat, count: 1 } };
    expect(moveToScript(both, [placed])).toEqual(both);
  });

  it('leaves a word the dictionary did not place', () => {
    expect(moveToScript({ 爱: stat }, [unplaced])).toEqual({ 爱: stat });
  });
});
