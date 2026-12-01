import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openStorage(directory) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'purchases.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS purchase_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      records TEXT NOT NULL,
      revision INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO purchase_state VALUES (1, '[]', 0);
    CREATE TABLE IF NOT EXISTS receipt_images (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS policy_documents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coverage (
      id TEXT PRIMARY KEY,
      details TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      content BLOB NOT NULL
    );
  `);
  const readPurchases = db.prepare('SELECT records, revision FROM purchase_state WHERE id = 1');
  const writePurchases = db.prepare('UPDATE purchase_state SET records = ?, revision = revision + 1 WHERE id = 1');
  const allImages = db.prepare('SELECT id, name, type, createdAt FROM receipt_images ORDER BY createdAt DESC, rowid DESC');
  const insertImage = db.prepare('INSERT INTO receipt_images VALUES (?, ?, ?, ?, ?)');
  const getImage = db.prepare('SELECT type, content FROM receipt_images WHERE id = ?');
  const allPolicies = db.prepare('SELECT id, name FROM policy_documents ORDER BY rowid DESC');
  const insertPolicy = db.prepare('INSERT INTO policy_documents (id, name, content) VALUES (?, ?, ?)');
  const getPolicy = db.prepare('SELECT name, content FROM policy_documents WHERE id = ?');
  const listCoverage = db.prepare('SELECT id, details, name FROM coverage ORDER BY rowid DESC');
  const insertCoverage = db.prepare('INSERT INTO coverage VALUES (?, ?, ?, ?, ?)');
  const updateCoverage = db.prepare('UPDATE coverage SET details = ? WHERE id = ? RETURNING id, name');
  const getCoverageFile = db.prepare('SELECT name, type, content FROM coverage WHERE id = ?');

  const etag = revision => `"${revision}"`;
  return {
    getPurchases() {
      const { records, revision } = readPurchases.get();
      return { records, etag: etag(revision) };
    },
    savePurchases(records, ifMatch) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const { revision } = readPurchases.get();
        const current = etag(revision);
        if (ifMatch && ifMatch !== '*' && !ifMatch.split(',').map(value => value.trim()).includes(current)) {
          db.exec('ROLLBACK');
          return { conflict: true, etag: current };
        }
        writePurchases.run(records);
        db.exec('COMMIT');
        return { etag: etag(revision + 1) };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    listImages() {
      return allImages.all();
    },
    addImage(name, type, content) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      insertImage.run(id, name, type, createdAt, content);
      return { id, name, type, createdAt };
    },
    getImage(id) {
      return getImage.get(id);
    },
    listPolicyDocuments() {
      return allPolicies.all();
    },
    addPolicyDocument(name, content) {
      const id = randomUUID();
      insertPolicy.run(id, name, content);
      return { id, name };
    },
    getPolicyDocument(id) {
      return getPolicy.get(id);
    },
    listCoverage() {
      return listCoverage.all().map(({ id, details, name }) => ({ ...JSON.parse(details), id, name }));
    },
    addCoverage(details, name, type, content) {
      const id = randomUUID();
      insertCoverage.run(id, JSON.stringify(details), name, type, content);
      return { ...details, id, name };
    },
    updateCoverage(id, details) {
      const saved = updateCoverage.get(JSON.stringify(details), id);
      if (saved) return { ...details, ...saved };
    },
    getCoverageFile(id) {
      return getCoverageFile.get(id);
    },
    close() {
      db.close();
    }
  };
}
