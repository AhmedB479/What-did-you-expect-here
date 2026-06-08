'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

/**
 * JSON-file storage adapter.
 *
 * Entries are appended as newline-delimited JSON (one object per line) rather
 * than rewriting a JSON array on every write — the PRD calls for append-only
 * writes that don't load the whole file into memory, which a single top-level
 * JSON array can't support without a read-modify-write cycle. `list()` parses
 * the lines back into the `Entry[]` the adapter interface promises, so callers
 * see a normal array regardless of the on-disk format.
 */
function fileStorage(filePath = './wdye-responses.json') {
  const resolved = path.resolve(filePath);

  async function ensureDir() {
    await fsp.mkdir(path.dirname(resolved), { recursive: true });
  }

  async function save(entry) {
    await ensureDir();
    await fsp.appendFile(resolved, JSON.stringify(entry) + '\n', 'utf8');
  }

  async function list() {
    let raw;
    try {
      raw = await fsp.readFile(resolved, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }

    const entries = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        entries.push(JSON.parse(trimmed));
      } catch {
        // Skip malformed lines (e.g. a partial write from a crash mid-append).
      }
    }
    return entries;
  }

  async function clear() {
    try {
      await fsp.unlink(resolved);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  return { save, list, clear };
}

module.exports = fileStorage;
