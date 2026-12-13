import initSqlJs, { type Database } from 'sql.js';

export interface FixtureCard {
  hw: string;
  althw: string;
  /** Absent for a card never reviewed, which Pleco gives no score row. */
  history?: string;
  first?: number;
  last?: number;
}

/** A Pleco flashcard backup with the tables and columns the importer reads. */
export async function plecoBackup(cards: FixtureCard[]): Promise<Database> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run(`
    CREATE TABLE pleco_flash_cards (id INTEGER PRIMARY KEY AUTOINCREMENT, lang INTEGER, hw TEXT, althw TEXT, pron TEXT, defn TEXT);
    CREATE TABLE pleco_flash_scorefiles (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, sort INTEGER);
    CREATE TABLE pleco_flash_scores_1 (card INTEGER PRIMARY KEY, score INTEGER, history TEXT, reviewed INTEGER,
      firstreviewedtime INTEGER, lastreviewedtime INTEGER);
    INSERT INTO pleco_flash_scorefiles (name, sort) VALUES ('Default', 1);
  `);
  cards.forEach((card, index) => {
    db.run('INSERT INTO pleco_flash_cards (id, lang, hw, althw, pron, defn) VALUES (?, 4096, ?, ?, \'\', \'\')',
      [index + 1, card.hw, card.althw]);
    if (card.history !== undefined) {
      db.run('INSERT INTO pleco_flash_scores_1 VALUES (?, 0, ?, ?, ?, ?)',
        [index + 1, card.history, card.history.length, card.first ?? 0, card.last ?? 0]);
    }
  });
  return db;
}
