/**
 * db/client.mjs
 * Singleton SQLite client. Initialises the schema on first use.
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

let _db = null;

/**
 * Return the shared database instance, creating and initialising it on first call.
 * @param {string} [dbPath] - Override the path to the SQLite file.
 */
export function getDb(dbPath) {
  if (_db) return _db;

  const resolvedPath = dbPath ?? process.env.DB_PATH ?? './copilot.db';
  _db = new Database(resolvedPath);

  // WAL mode for better concurrent read performance
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');

  // Apply schema (idempotent — all CREATE TABLE use IF NOT EXISTS)
  const schema = readFileSync(join(__dirname, 'schema.sql'), 'utf8');
  _db.exec(schema);

  return _db;
}

/**
 * Close the database (useful in tests).
 */
export function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}
