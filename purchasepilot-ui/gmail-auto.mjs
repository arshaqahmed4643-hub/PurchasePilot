import { createHash, randomBytes } from 'node:crypto';
import { ApiError, bodyBytes, json } from './api.mjs';
import { emailLimit, gmailReceiptId, importGmailReceipt } from './gmail-import.mjs';
import { classifyReceiptEmail } from './receipt-candidate.mjs';
import { gmailAutoGuideUrl } from './gmail-config.mjs';

export const gmailAutoCallback = '/gmail/auto/callback';
const scope = 'https://www.googleapis.com/auth/gmail.readonly';
const gmailApi = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const oauthToken = 'https://oauth2.googleapis.com/token';
const overlap = 7 * 24 * 60 * 60 * 1000;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('base64url');

function desktopClient(value) {
  if (typeof value?.client_id !== 'string' || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(value.client_id) ||
      typeof value.client_secret !== 'string' || !/^[\w-]{8,256}$/.test(value.client_secret)) return;
  return { client_id: value.client_id, client_secret: value.client_secret };
}

async function boundedJson(response, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new ApiError(413, 'A Gmail message was too large to import.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function setupGmailAuto({ deviceStorage, openAuthorization, request = fetch, env = process.env } = {}) {
  const available = Boolean(deviceStorage && openAuthorization);
  const preset = desktopClient({ client_id: env.PURCHASEPILOT_GMAIL_CLIENT_ID, client_secret: env.PURCHASEPILOT_GMAIL_CLIENT_SECRET });
  const authorizations = new Map();
  const access = new WeakMap();
  const syncs = new WeakMap();
  const pages = new WeakMap();
  const changing = new WeakSet();
  const feedback = new WeakMap();
  const expireAuthorizations = () => {
    for (const [state, attempt] of authorizations) if (attempt.expires <= Date.now()) authorizations.delete(state);
  };

  async function saved(storage) {
    const encrypted = storage.getGmailAutoConnection();
    if (!encrypted) return;
    try { return JSON.parse(await deviceStorage.decrypt(Buffer.from(encrypted))); }
    catch { throw new ApiError(409, 'This Gmail connection could not be unlocked. Disconnect it and connect again.'); }
  }

  async function save(storage, connection) {
    storage.saveGmailAutoConnection(await deviceStorage.encrypt(JSON.stringify(connection)));
  }

  async function stateFor(storage) {
    expireAuthorizations();
    let connection;
    let error;
    try { connection = await saved(storage); }
    catch (failure) { error = failure.message; }
    return {
      available, needsClient: !preset, connected: Boolean(storage.getGmailAutoConnection()), guideUrl: gmailAutoGuideUrl,
      enabled: Boolean(connection?.enabled), email: connection?.email, lastSync: connection?.lastSync,
      since: connection?.since,
      connecting: [...authorizations.values()].some(attempt => attempt.storage === storage) || changing.has(storage),
      error: feedback.get(storage) || error,
    };
  }

  async function tokens(client, fields) {
    const response = await request(oauthToken, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ ...client, ...fields }),
    });
    const result = await boundedJson(response, 32_768);
    if (result.error === 'invalid_grant' && fields.grant_type === 'refresh_token') {
      throw new ApiError(401, 'Google access expired or was revoked. Reconnect Gmail to continue.');
    }
    if (!response.ok || typeof result.access_token !== 'string') {
      throw new ApiError(502, 'Google could not authorize Gmail access. Check the OAuth configuration and try again.');
    }
    return result;
  }

  async function google(path, token, maxBytes = 128 * 1024) {
    const response = await request(gmailApi + path, {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 && path.startsWith('messages/')) return null;
      if (response.status === 401) throw new ApiError(401, 'Google access expired or was revoked. Reconnect Gmail to continue.');
      if (response.status === 400) throw new ApiError(400, 'Google rejected the Gmail search. Check that the Gmail API is enabled.');
      throw new ApiError(502, 'Gmail could not be reached. PurchasePilot will retry.');
    }
    return boundedJson(response, maxBytes);
  }

  function cacheToken(storage, token) {
    access.set(storage, { token: token.access_token, until: Date.now() + Math.max(0, (Number(token.expires_in) || 0) - 60) * 1000 });
  }

  async function connect(req, storage, remainsSignedIn, port) {
    expireAuthorizations();
    if (!available) throw new ApiError(503, 'Automatic Gmail import is available in the desktop app.');
    if (storage.getGmailAutoConnection()) throw new ApiError(409, 'Disconnect your current Gmail account first.');
    const input = await readInput(req);
    if (!remainsSignedIn()) throw new ApiError(409, 'Sign in to PurchasePilot again.');
    if (changing.has(storage) || storage.getGmailAutoConnection()) throw new ApiError(409, 'Gmail is busy. Try again in a moment.');
    const client = preset || desktopClient(input?.installed);
    if (!client) throw new ApiError(400, 'Choose the OAuth client JSON for a Google Desktop app.');
    for (const [key, attempt] of authorizations) if (attempt.storage === storage) authorizations.delete(key);
    const verifier = random();
    const state = random();
    const redirect = 'http://127.0.0.1:' + port + gmailAutoCallback;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope,
      access_type: 'offline', prompt: 'consent', state,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    authorizations.set(state, { storage, client, verifier, redirect, remainsSignedIn, expires: Date.now() + 10 * 60_000 });
    feedback.delete(storage);
    try { await openAuthorization(url.href); }
    catch {
      authorizations.delete(state);
      throw new ApiError(502, 'Could not open your browser to connect Gmail.');
    }
  }

  async function callback(req, res, url) {
    const reply = (status, message) => {
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message);
    };
    expireAuthorizations();
    const state = url.searchParams.get('state');
    const attempt = authorizations.get(state);
    if (req.method !== 'GET' || !attempt) return reply(400, 'This Gmail connection request expired. Start again in PurchasePilot.');
    authorizations.delete(state);
    const { storage, remainsSignedIn } = attempt;
    if (!remainsSignedIn() || changing.has(storage) || storage.getGmailAutoConnection()) {
      return reply(409, 'Return to PurchasePilot and start the Gmail connection again.');
    }
    changing.add(storage);
    try {
      const code = url.searchParams.get('code');
      if (!code || code.length > 2048) throw new ApiError(400, 'Google access was not granted.');
      const token = await tokens(attempt.client, {
        grant_type: 'authorization_code', code, redirect_uri: attempt.redirect, code_verifier: attempt.verifier,
      });
      if (!token.refresh_token || !token.scope?.split(/\s+/).includes(scope)) {
        throw new ApiError(400, 'Google did not grant offline, read-only Gmail access. Connect again and approve access.');
      }
      const profile = await google('profile', token.access_token);
      if (typeof profile.emailAddress !== 'string') throw new ApiError(502, 'Could not identify the Google account.');
      const connection = { client: attempt.client, refresh: token.refresh_token, email: profile.emailAddress, since: Date.now(), enabled: true };
      const encrypted = await deviceStorage.encrypt(JSON.stringify(connection));
      if (!remainsSignedIn()) throw new ApiError(401, 'Sign in to PurchasePilot and connect Gmail again.');
      storage.saveGmailAutoConnection(encrypted);
      cacheToken(storage, token);
      feedback.delete(storage);
      reply(200, 'Gmail is connected. You can close this tab and return to PurchasePilot.');
    } catch (error) {
      feedback.set(storage, error instanceof ApiError ? error.message : 'Could not connect Gmail. Try again from PurchasePilot.');
      reply(400, 'Gmail could not be connected. Return to PurchasePilot for details.');
    } finally {
      changing.delete(storage);
    }
  }

  async function sync(storage, remainsSignedIn) {
    const connection = await saved(storage);
    const result = { enabled: Boolean(connection?.enabled), reviewIds: [], purchases: 0, possibleDuplicates: 0 };
    if (!connection?.enabled) return result;
    let token = access.get(storage);
    if (!(token?.until > Date.now())) {
      const updated = await tokens(connection.client, { grant_type: 'refresh_token', refresh_token: connection.refresh });
      if (updated.refresh_token) {
        connection.refresh = updated.refresh_token;
        if (remainsSignedIn()) await save(storage, connection);
      }
      cacheToken(storage, updated);
      token = access.get(storage);
    }
    const pass = pages.get(storage) || { through: Date.now() };
    const start = Math.max(connection.since, (connection.lastSync || 0) - overlap);
    const params = new URLSearchParams({
      q: 'category:purchases after:' + Math.floor(start / 1000) + ' before:' + (Math.ceil(pass.through / 1000) + 1),
      maxResults: '8',
    });
    if (pass.pageToken) params.set('pageToken', pass.pageToken);
    let list;
    try { list = await google('messages?' + params, token.token); }
    catch (error) {
      if (pass.pageToken && error.status === 400) pages.delete(storage);
      throw error;
    }
    if (list.messages !== undefined && !Array.isArray(list.messages)) throw new ApiError(502, 'Gmail returned an invalid receipt list.');
    for (const { id } of list.messages || []) {
      if (!remainsSignedIn()) return result;
      if (typeof id !== 'string' || !/^[a-f\d]{1,64}$/i.test(id)) continue;
      const key = sha256(connection.email.toLowerCase() + '\n' + id);
      if (storage.hasGmailAutoProcessed(key)) continue;
      let message;
      try { message = await google('messages/' + id + '?format=raw', token.token, Math.ceil(emailLimit * 4 / 3) + 4096); }
      catch (error) {
        if (error.status !== 413) {
          if (!result.purchases && !result.reviewIds.length) throw error;
          return { ...result, error: 'Gmail stopped responding during this check. PurchasePilot will retry.' };
        }
      }
      if (!remainsSignedIn()) return result;
      // The search operates in seconds. Gmail's arrival time in milliseconds is the final cutoff.
      if (Number(message?.internalDate) > connection.since && typeof message.raw === 'string') {
        const bytes = Buffer.from(message.raw, 'base64url');
        if (bytes.length <= emailLimit) {
          const candidate = await classifyReceiptEmail(bytes);
          if (!remainsSignedIn()) return result;
          if (candidate.action !== 'skip') {
            const reference = candidate.reference;
            const orderKey = reference?.sender && sha256(JSON.stringify([
              'order', connection.email.toLowerCase(), reference.sender.toLowerCase(),
              reference.number, candidate.fields.amount,
            ]));
            if (orderKey && storage.hasGmailAutoProcessed(orderKey)) {
              storage.recordGmailAutoProcessed(key);
              continue;
            }
            const receiptId = gmailReceiptId(sha256(bytes));
            const outcome = importGmailReceipt(storage, { id: receiptId, name: 'Gmail receipt.eml', bytes, fields: candidate.fields },
              candidate.action === 'save');
            if (outcome === 'purchase') result.purchases++;
            if (outcome === 'possible-duplicate') result.possibleDuplicates++;
            if (outcome === 'receipt' || outcome === 'possible-duplicate') result.reviewIds.push(receiptId);
            if (orderKey && outcome === 'purchase') storage.recordGmailAutoProcessed(orderKey);
          }
        }
      }
      storage.recordGmailAutoProcessed(key);
    }
    if (list.nextPageToken) {
      pages.set(storage, { through: pass.through, pageToken: list.nextPageToken });
      result.more = true;
    } else {
      pages.delete(storage);
      if (remainsSignedIn()) await save(storage, { ...connection, lastSync: pass.through });
      result.lastSync = pass.through;
    }
    return result;
  }

  return {
    callback,
    async handle(req, res, path, storage, remainsSignedIn, port) {
      try {
        if (path === '/api/gmail/auto/sync' && req.method === 'POST') {
          if (changing.has(storage)) return json(res, 200, { enabled: true, purchases: 0, reviewIds: [] });
          if (!syncs.has(storage)) syncs.set(storage, sync(storage, remainsSignedIn).finally(() => syncs.delete(storage)));
          try { return json(res, 200, await syncs.get(storage)); }
          catch (error) {
            if (error.status === 401 && remainsSignedIn()) {
              access.delete(storage);
              const connection = await saved(storage);
              if (connection) await save(storage, { ...connection, enabled: false });
              feedback.set(storage, error.message);
              return json(res, 200, { enabled: false, error: error.message, purchases: 0, reviewIds: [] });
            }
            throw error;
          }
        }
        if (path !== '/api/gmail/auto' || !['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) {
          return json(res, 405, { error: 'Method not allowed.' });
        }
        if (req.method === 'GET') return json(res, 200, await stateFor(storage));
        if (changing.has(storage) || syncs.has(storage)) throw new ApiError(409, 'Gmail is busy. Try again in a moment.');
        if (req.method === 'POST') {
          await connect(req, storage, remainsSignedIn, port);
        } else {
          changing.add(storage);
          try {
            if (req.method === 'PATCH') {
              const input = await readInput(req);
              const connection = await saved(storage);
              if (!connection || typeof input?.enabled !== 'boolean') throw new ApiError(400, 'Connect Gmail first.');
              if (!remainsSignedIn()) throw new ApiError(409, 'Sign in to PurchasePilot again.');
              if (input.enabled && !connection.enabled) {
                connection.since = Date.now();
                delete connection.lastSync;
              }
              await save(storage, { ...connection, enabled: input.enabled });
              pages.delete(storage);
              feedback.delete(storage);
            } else {
              const connection = await saved(storage).catch(() => undefined);
              if (!remainsSignedIn()) throw new ApiError(409, 'Sign in to PurchasePilot again.');
              storage.clearGmailAutoConnection();
              access.delete(storage);
              pages.delete(storage);
              feedback.delete(storage);
              for (const [key, attempt] of authorizations) if (attempt.storage === storage) authorizations.delete(key);
              if (connection?.refresh) {
                const response = await request('https://oauth2.googleapis.com/revoke', {
                  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
                  body: new URLSearchParams({ token: connection.refresh }),
                }).catch(() => null);
                await response?.body?.cancel().catch(() => {});
                if (response?.status !== 200 && response?.status !== 400) {
                  feedback.set(storage, 'Disconnected on this device. Manage the remaining grant in your Google Account.');
                }
              }
            }
          } finally {
            changing.delete(storage);
          }
        }
        return json(res, 200, await stateFor(storage));
      } catch (error) {
        return json(res, error instanceof ApiError && error.status !== 401 ? error.status : 502, {
          error: error instanceof ApiError ? error.message : 'Could not update Gmail automatic import. Try again.',
        });
      }
    },
  };
}

async function readInput(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new ApiError(415, 'Send configuration as JSON.');
  const bytes = await bodyBytes(req, 8_192);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new ApiError(400, 'Could not read the Google OAuth configuration.'); }
}
