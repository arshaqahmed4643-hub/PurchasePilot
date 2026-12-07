import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { emailReceiptFields, json } from './api.mjs';
import { parseEmail } from './email.mjs';
import { refundEvent } from './refunds.mjs';
import { emailLimit, gmailReceiptId, gmailReceiptName, importGmailReceipt } from './gmail-import.mjs';

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

async function readCompleteEmail(path, expected) {
  const handle = await open(path, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || !sameFile(before, expected)) return;
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    if (!sameFile(before, await handle.stat())) return;
    return bytes;
  } finally {
    await handle.close();
  }
}

export function createLocalEmailImport(dataDir, openFolder, gmailDemo) {
  const observations = new WeakMap();
  const scans = new WeakMap();
  async function checkedFolder(baseDir, parts, create = false) {
    const base = await realpath(baseDir);
    const folder = join(base, ...parts);
    if (create) {
      let path = base;
      for (const part of parts) {
        path = join(path, part);
        await mkdir(path).catch(error => { if (error.code !== 'EEXIST') throw error; });
        if (!(await lstat(path)).isDirectory() || dirname(await realpath(path)) !== dirname(path)) throw new Error('Invalid import folder.');
      }
    }
    if (await realpath(folder) !== folder) throw new Error('Invalid import folder.');
    return folder;
  }

  async function scanFolder(base, parts, storage, state, seen, current, fromGmailShortcut = false) {
    let folder;
    try { folder = await checkedFolder(base, parts); }
    catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.eml$/i.test(entry.name)) continue;
      const path = join(folder, entry.name);
      const info = await lstat(path).catch(() => null);
      if (!info?.isFile() || !info.size) continue;
      const previous = seen.get(path);
      const snapshot = { info };
      current.set(path, snapshot);
      if (info.size > emailLimit) {
        state.unreadable++;
        continue;
      }
      if (!previous || !sameFile(previous.info, info) || Date.now() - info.mtimeMs < 1200) {
        state.pending++;
        continue;
      }
      if (previous.result) {
        snapshot.result = previous.result;
        if (snapshot.result === 'invalid') state.unreadable++;
        continue;
      }
      let bytes;
      try {
        if (await realpath(path) !== path) continue;
        bytes = await readCompleteEmail(path, info);
      } catch (error) {
        if (['ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) continue;
        throw error;
      }
      if (!bytes) {
        state.pending++;
        continue;
      }
      const id = gmailReceiptId(createHash('sha256').update(bytes).digest('hex'));
      const downloadId = createHash('sha256').update(JSON.stringify([id, path, info.ctimeMs, info.mtimeMs])).digest('hex');
      if (storage.hasEmailDownload(downloadId)) {
        snapshot.result = 'saved';
        continue;
      }
      let name, fields, refund;
      try {
        name = gmailReceiptName(encodeURIComponent(entry.name));
        const mail = await parseEmail(bytes);
        refund = refundEvent(mail, bytes);
        if (!refund) fields = await emailReceiptFields(bytes, mail);
      } catch {
        snapshot.result = 'invalid';
        state.unreadable++;
        continue;
      }
      // A new shortcut download may restore a deleted receipt. Previously scanned files
      // still stop at hasEmailDownload above, even after restarting PurchasePilot.
      const result = importGmailReceipt(storage, { id, name, bytes, fields, refund }, fromGmailShortcut,
        { allowReimport: fromGmailShortcut });
      const newDownload = storage.recordEmailDownload(downloadId);
      if (result === 'duplicate' && newDownload) {
        const firstSaved = storage.getImageCreatedAt(id);
        // A download from before the first import may still be in the folder after an upgrade.
        if (!firstSaved || Math.max(info.ctimeMs, info.mtimeMs) > Date.parse(firstSaved)) {
          state.duplicates = (state.duplicates || 0) + 1;
        }
      }
      if (result === 'refund') state.refunds = (state.refunds || 0) + 1;
      if (result === 'purchase') state.purchases++;
      if (result === 'possible-duplicate') state.possibleDuplicates = (state.possibleDuplicates || 0) + 1;
      if (result === 'receipt' || result === 'possible-duplicate') {
        state.imported++;
        (state.reviewIds ??= []).push(id);
      }
      snapshot.result = 'saved';
    }
  }

  async function scan(account, storage) {
    const state = { available: true, imported: 0, purchases: 0, unreadable: 0, pending: 0 };
    const seen = observations.get(storage) || new Map();
    const current = new Map();
    await scanFolder(dataDir, ['Email Imports', String(account.id)], storage, state, seen, current);
    if (gmailDemo) {
      const owner = gmailDemo.owner();
      state.gmailShortcut = owner === account.id ? 'enabled' : owner ? 'unavailable' : 'setup';
      if (state.gmailShortcut === 'enabled') {
        await scanFolder(gmailDemo.downloads, ['PurchasePilot Gmail Imports'], storage, state, seen, current, true);
      }
    }
    observations.set(storage, current);
    return state;
  }

  return async (req, res, path, account, storage) => {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
    if (!openFolder) return json(res, 200, { available: false });
    try {
      if (path === '/api/email-import/folder') {
        const folder = await checkedFolder(dataDir, ['Email Imports', String(account.id)], true);
        if (await openFolder(folder)) return json(res, 500, { error: 'Could not open the import folder.' });
        return json(res, 200, { path: folder });
      }
      if (path === '/api/email-import/gmail-shortcut') {
        if (!gmailDemo) return json(res, 404, { error: 'The browser shortcut is unavailable.' });
        if (!gmailDemo.enable(account)) return json(res, 409, { error: 'The Gmail shortcut is linked to another PurchasePilot account.' });
        if (await openFolder(gmailDemo.extension)) return json(res, 500, { error: 'Could not open the extension folder.' });
        return json(res, 200, { path: gmailDemo.extension });
      }
      if (!scans.has(storage)) scans.set(storage, scan(account, storage).finally(() => scans.delete(storage)));
      return json(res, 200, await scans.get(storage));
    } catch {
      return json(res, 500, { error: 'The email import folder could not be read.' });
    }
  };
}
