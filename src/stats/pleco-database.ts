import initSqlJs, { type Database } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';

/** Opens a SQLite file in memory. Kept apart so tests can open one without Vite's asset URL. */
export async function openDatabase(bytes: Uint8Array): Promise<Database> {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  return new SQL.Database(bytes);
}
