const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..', '..');
const DB_PATH = process.env.DXSBB_DB || path.join(ROOT, 'data', 'dxsbb.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

function openDb(dbPath = DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 15000;');
  return db;
}

function applySchema(db) {
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
}

function listTables(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
}

function init() {
  const db = openDb();
  applySchema(db);
  const tables = listTables(db);
  const hasFts = tables.includes('articles_fts');
  const counts = {};
  for (const t of ['channels', 'module_dict', 'columns']) {
    counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  }
  db.close();
  console.log(`DB file : ${DB_PATH}`);
  console.log(`tables  : ${tables.length} -> ${tables.join(', ')}`);
  console.log(`FTS5    : ${hasFts ? 'articles_fts OK' : 'MISSING'}`);
  console.log(`seed    : channels=${counts.channels}, module_dict=${counts.module_dict}, columns=${counts.columns}`);
}

if (require.main === module) init();

module.exports = { openDb, applySchema, listTables, DB_PATH, SCHEMA_PATH };
