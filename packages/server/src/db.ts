// The SQLite schema and typed row access. One file per game, WAL journal, exclusive locking (one
// server process per game file: a second one fails with "database is locked" instead of becoming a
// second writer).
//
// - meta:        schema version, game id, config (with the seed: never served), deadlines;
// - seats:       seat, name, kind, SHA-256 of the token;
// - decisions:   every decision ever opened, with its owner, deadline and, once resolved, the
//                stored resolution (choice and by) that is echoed to its owner (R-PROTO-2);
// - resolutions: the ordered resolution log, the replay source; a decision id appears at most once;
// - events:      the event log with its global seq (internal: each seat is served its own
//                sequence); `audience` is null for public events, else the one seat that may see it.

import { chmodSync, existsSync } from "node:fs";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";

export const SCHEMA_VERSION = "1";

const SCHEMA = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
CREATE TABLE seats (
  seat INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'agent')),
  token_hash BLOB NOT NULL UNIQUE
) STRICT;
CREATE TABLE decisions (
  id INTEGER PRIMARY KEY,
  owner INTEGER NOT NULL REFERENCES seats (seat),
  kind TEXT NOT NULL,
  opened_seq INTEGER NOT NULL,
  deadline_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
  choice_json TEXT,
  resolved_by TEXT CHECK (resolved_by IN ('player', 'timeout')),
  resolved_at INTEGER,
  CHECK ((status = 'open') = (choice_json IS NULL AND resolved_by IS NULL AND resolved_at IS NULL))
) STRICT;
CREATE TABLE resolutions (
  n INTEGER PRIMARY KEY,
  decision_id INTEGER NOT NULL UNIQUE REFERENCES decisions (id),
  choice_json TEXT NOT NULL,
  resolved_by TEXT NOT NULL CHECK (resolved_by IN ('player', 'timeout')),
  at INTEGER NOT NULL
) STRICT;
CREATE TABLE events (
  seq INTEGER PRIMARY KEY,
  resolution INTEGER NOT NULL REFERENCES resolutions (n),
  at INTEGER NOT NULL,
  audience INTEGER,
  json TEXT NOT NULL
) STRICT;
`;

export type Durability = "full" | "normal";

export function openDatabase(path: string, durability: Durability): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec(`PRAGMA synchronous = ${durability === "full" ? "FULL" : "NORMAL"}`);
    db.exec("PRAGMA foreign_keys = ON");
    // Takes the exclusive lock now, so a second server on the same file fails at open.
    db.exec("BEGIN IMMEDIATE; COMMIT");
  } catch (error) {
    db.close();
    throw error;
  }
  restrictMode(path);
  return db;
}

/**
 * The database holds the seed (which reveals every scoring card): owner-only permissions on the
 * file and its WAL / shared-memory files. Best effort (no-op where modes do not apply); the data
 * directory itself should be 0700 (the launcher creates it so).
 */
export function restrictMode(path: string): void {
  if (path === ":memory:") return;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      if (existsSync(`${path}${suffix}`)) chmodSync(`${path}${suffix}`, 0o600);
    } catch {
      // platforms without POSIX modes
    }
  }
}

export function createSchema(db: DatabaseSync): void {
  db.exec(SCHEMA);
}

/**
 * COMMIT itself failed. Whether the transaction reached the disk is then unknown (an I/O error
 * may come after the write), so the caller must treat its memory as out of step with the file.
 */
export class CommitError extends Error {
  constructor(override readonly cause: unknown) {
    super("COMMIT failed");
    this.name = "CommitError";
  }
}

/**
 * Runs `body` in one IMMEDIATE transaction: committed if it returns, rolled back if it throws.
 * A failure of COMMIT itself is a CommitError. `beforeCommit` is a testing hook run in place of a
 * failing COMMIT: throwing from it is reported exactly like a COMMIT error.
 */
export function transaction<T>(db: DatabaseSync, body: () => T, beforeCommit?: () => void): T {
  db.exec("BEGIN IMMEDIATE");
  let result: T;
  try {
    result = body();
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  try {
    beforeCommit?.();
    db.exec("COMMIT");
  } catch (error) {
    try {
      if (db.isTransaction) db.exec("ROLLBACK");
    } catch {
      // the handle may be unusable; the caller treats the instance as broken
    }
    throw new CommitError(error);
  }
  return result;
}

export type Row = Record<string, SQLOutputValue>;
export type Params = SQLInputValue[];

export function int(row: Row, key: string): number {
  const v = row[key];
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw corrupt(key);
  return v;
}

export function intOrNull(row: Row, key: string): number | null {
  return row[key] === null ? null : int(row, key);
}

export function text(row: Row, key: string): string {
  const v = row[key];
  if (typeof v !== "string") throw corrupt(key);
  return v;
}

export function textOrNull(row: Row, key: string): string | null {
  return row[key] === null ? null : text(row, key);
}

export function blob(row: Row, key: string): Buffer {
  const v = row[key];
  if (!(v instanceof Uint8Array)) throw corrupt(key);
  return Buffer.from(v);
}

function corrupt(key: string): Error {
  return new Error(`corrupt game database: unexpected value in column ${key}`);
}
