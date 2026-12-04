import { randomBytes } from 'node:crypto';
import { ApiError, bodyBytes, json } from './api.mjs';
import { gmailConnectorUrl, gmailInstallUrl } from './gmail-config.mjs';
import { createGmailImport, validGmailToken } from './gmail-import.mjs';

function connectorUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.href === url.origin + '/gmail/receipts') return url;
  } catch {}
}

export function setupGmailConnection(deviceStorage, env = process.env, request = fetch) {
  const relay = connectorUrl(env.PURCHASEPILOT_GMAIL_SERVICE_URL || gmailConnectorUrl);
  const available = Boolean(relay && deviceStorage);
  const importGmail = createGmailImport(env, request);
  const changing = new Set();
  const syncs = new Map();
  const pending = new WeakMap();
  const state = (storage) => ({
    available, connected: Boolean(storage.getGmailConnection()),
    installUrl: available && gmailInstallUrl.startsWith('https://workspace.google.com/marketplace/') ? gmailInstallUrl : '',
  });

  async function savedConnection(storage) {
    const encrypted = storage.getGmailConnection();
    if (!encrypted) return;
    try {
      const data = JSON.parse(await deviceStorage.decrypt(Buffer.from(encrypted)));
      const url = connectorUrl(data.url);
      if (url && validGmailToken(data.token)) return { url, token: data.token };
    } catch {}
    throw new ApiError(409, 'This Gmail connection could not be unlocked. Disconnect it and pair again.');
  }

  async function change(req, storage) {
    if (changing.has(storage) || syncs.has(storage)) {
      throw new ApiError(409, 'Gmail is syncing. Try again in a moment.');
    }
    changing.add(storage);
    try {
      if (req.method === 'DELETE') {
        let connection;
        try { connection = await savedConnection(storage); }
        catch (error) { if (error.status !== 409) throw error; }
        if (connection) {
          const result = await request(new URL('/gmail/connections', connection.url), {
            method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(10_000),
            headers: { Authorization: 'Bearer ' + connection.token },
          });
          if (result.status !== 204 && result.status !== 401) {
            await result.body?.cancel();
            throw new ApiError(502, 'Could not disconnect Gmail. Try again.');
          }
        }
        storage.clearGmailConnection();
        pending.delete(storage);
        return;
      }
      if (!available) throw new ApiError(503, 'Gmail pairing is unavailable in this build.');
      if (storage.getGmailConnection()) throw new ApiError(409, 'Disconnect the existing Gmail connection first.');
      let input;
      try { input = JSON.parse((await bodyBytes(req, 1024)).toString('utf8')); }
      catch (error) { throw new ApiError(error.status || 400, 'Enter the pairing code from Gmail.'); }
      const code = typeof input?.code === 'string' ? input.code.trim() : '';
      if (!/^[A-Za-z0-9_-]{22}$/.test(code)) throw new ApiError(400, 'Enter the pairing code from Gmail.');
      const previous = pending.get(storage);
      const token = previous?.code === code ? previous.token : randomBytes(32).toString('base64url');
      pending.set(storage, { code, token });
      const encrypted = await deviceStorage.encrypt(JSON.stringify({ url: relay.href, token }));
      const result = await request(new URL('/gmail/connections/claim', relay), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, token }),
      });
      if (result.status !== 204) {
        await result.body?.cancel();
        throw new ApiError(result.status === 409 ? 409 : 502, result.status === 409
          ? 'That code has expired or already been used. Get a new code in Gmail.'
          : 'Could not reach the Gmail connector. Try again.');
      }
      storage.saveGmailConnection(encrypted);
      pending.delete(storage);
    } finally {
      changing.delete(storage);
    }
  }

  return {
    async handle(req, res, path, account, storage) {
      if (path === '/api/gmail/import') {
        if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
        if (changing.has(storage)) return json(res, 200, { enabled: true, imported: 0 });
        if (!syncs.has(storage)) {
          syncs.set(storage, (async () => {
            const connection = await savedConnection(storage);
            const result = await importGmail(account.username, () => storage, connection);
            if (result.disconnected) storage.clearGmailConnection();
            return result;
          })().finally(() => syncs.delete(storage)));
        }
        try {
          return json(res, 200, await syncs.get(storage));
        } catch (error) {
          return json(res, error.status || 502, { error: 'Gmail could not sync.' });
        }
      }
      if (req.method === 'GET') return json(res, 200, state(storage));
      if (!['POST', 'DELETE'].includes(req.method)) return json(res, 405, { error: 'Method not allowed.' });
      try {
        await change(req, storage);
        return json(res, 200, state(storage));
      } catch (error) {
        return json(res, error.status || 502, { error: error.status ? error.message : 'Could not update the Gmail connection. Try again.' });
      }
    },
  };
}
