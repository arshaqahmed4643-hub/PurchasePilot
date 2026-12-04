import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { ApiError, bodyBytes, json } from './api.mjs';
import { openStorage } from './storage.mjs';
import { authenticatorSetup, decryptSecret, encryptSecret, matchingStep, recoveryCodes, recoveryDigest } from './mfa.mjs';

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const sessionLifetime = 12 * 60 * 60 * 1000;
// Chromium caps persistent cookies at 400 days. Renew on the next app launch.
const rememberedSeconds = 400 * 24 * 60 * 60;
const tokenDigest = token => createHash('sha256').update(token).digest('hex');
const cookieName = 'pp_session';
const cookieOptions = 'Path=/; HttpOnly; SameSite=Strict';
const rememberedCookie = token => `${cookieName}=${token}; ${cookieOptions}; Max-Age=${rememberedSeconds}`;
const anonymousSalt = randomBytes(16);
const anonymousHash = randomBytes(64);
const mfaLifetime = 5 * 60 * 1000;
const sensitiveLifetime = 10 * 60 * 1000;
const libraryLifetime = 60 * 60 * 1000;
const cardViewLifetime = 60 * 60 * 1000;
const mfaAttemptLimit = 5;

function sessionToken(req) {
  return /(?:^|;\s*)pp_session=([a-f\d]{64})(?=;|$)/u.exec(req.headers.cookie || '')?.[1];
}

async function readAccountForm(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'Send credentials as JSON.');
  }
  const body = await bodyBytes(req, 4096);
  let data;
  try {
    data = JSON.parse(body.toString('utf8'));
  } catch {
    throw new ApiError(400, 'Invalid credentials.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400, 'Invalid account details.');
  return data;
}

const usernamePattern = /^[a-z0-9][a-z0-9_.-]{2,31}$/u;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function normalized(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function checkedEmail(value) {
  const email = normalized(value);
  if (email.length > 254 || !emailPattern.test(email)) throw new ApiError(400, 'Enter a valid email address.');
  return email;
}

function credentials(data, registering) {
  if (typeof data.password !== 'string') throw new ApiError(400, 'Enter your password.');
  if (data.password.length < 8 || data.password.length > 128) {
    throw new ApiError(400, 'Use a password with 8–128 characters.');
  }
  if (!registering) {
    const identifier = normalized(data.identifier ?? data.username);
    if (!(usernamePattern.test(identifier) || (identifier.length <= 254 && emailPattern.test(identifier)))) {
      throw new ApiError(400, 'Enter your username or email address.');
    }
    return { identifier, password: data.password };
  }
  const username = normalized(data.username);
  if (!usernamePattern.test(username)) {
    throw new ApiError(400, 'Use 3–32 letters, numbers, periods, underscores, or hyphens. Start with a letter or number.');
  }
  const firstName = typeof data.firstName === 'string' ? data.firstName.trim() : '';
  const lastName = typeof data.lastName === 'string' ? data.lastName.trim() : '';
  if (!firstName || !lastName || firstName.length > 80 || lastName.length > 80) {
    throw new ApiError(400, 'Enter your first and last name (up to 80 characters each).');
  }
  const email = checkedEmail(data.email);
  if (data.password !== data.passwordConfirmation) throw new ApiError(400, 'The passwords must match.');
  return { username, password: data.password, firstName, lastName, email };
}

export function openAccounts(dataDir, deviceStorage) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'accounts.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS remembered_sessions (
      digest TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL,
      expires INTEGER NOT NULL,
      device_secret BLOB
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      salt BLOB NOT NULL,
      password_hash BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_mfa (
      account_id INTEGER PRIMARY KEY,
      secret BLOB NOT NULL,
      recovery TEXT NOT NULL,
      last_step INTEGER NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0,
      reset_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS gmail_demo_owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      account_id INTEGER NOT NULL
    );
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(accounts)').all().map(column => column.name));
    for (const column of ['first_name', 'last_name', 'email']) {
      if (!columns.has(column)) db.exec('ALTER TABLE accounts ADD COLUMN ' + column + ' TEXT');
    }
    if (!db.prepare('PRAGMA table_info(remembered_sessions)').all().some(column => column.name === 'device_secret')) {
      db.exec('ALTER TABLE remembered_sessions ADD COLUMN device_secret BLOB');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts(email); COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  const find = db.prepare('SELECT id, username, salt, password_hash FROM accounts WHERE username = ? OR email = ?');
  const readGmailDemoOwner = db.prepare('SELECT account_id FROM gmail_demo_owner WHERE id = 1');
  const setGmailDemoOwner = db.prepare('INSERT OR IGNORE INTO gmail_demo_owner (id, account_id) VALUES (1, ?)');
  const profile = db.prepare('SELECT email FROM accounts WHERE id = ?');
  const emailOwner = db.prepare('SELECT id FROM accounts WHERE email = ?');
  const linkEmail = db.prepare('UPDATE accounts SET email = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM accounts WHERE email = ? AND id <> ?)');
  const add = db.prepare('INSERT INTO accounts (username, salt, password_hash, first_name, last_name, email) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const hasAccounts = db.prepare('SELECT 1 FROM accounts LIMIT 1');
  const accountById = db.prepare('SELECT id, username, salt, password_hash FROM accounts WHERE id = ?');
  const readMfa = db.prepare('SELECT * FROM account_mfa WHERE account_id = ?');
  const addMfa = db.prepare('INSERT INTO account_mfa (account_id, secret, recovery, last_step) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const useMfa = db.prepare('UPDATE account_mfa SET last_step = ?, recovery = ?, failures = 0, reset_at = 0 WHERE account_id = ? AND secret = ? AND last_step = ? AND recovery = ?');
  const removeMfa = db.prepare('DELETE FROM account_mfa WHERE account_id = ? AND secret = ? AND last_step = ? AND recovery = ?');
  const failMfa = db.prepare('UPDATE account_mfa SET failures = CASE WHEN reset_at <= ? THEN 1 ELSE failures + 1 END, reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END WHERE account_id = ? AND secret = ?');
  const sessions = new Map();
  const sessionSecrets = new Map();
  const challenges = new Map();
  const enrollments = new Map();
  const freshVerifications = new Map();
  const cardVerifications = new Map();
  const stores = new Map();
  let activePasswordChecks = 0;

  function clearExpiredSessions() {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expires <= now) {
        sessions.delete(token);
        sessionSecrets.delete(tokenDigest(token));
      }
    }
  }

  function remember(map, token, data, lifetime = mfaLifetime) {
    for (const [id, item] of map) {
      if (item.expires <= Date.now()) map.delete(id);
    }
    if (map.size >= 128) map.delete(map.keys().next().value);
    map.set(token, { ...data, expires: Date.now() + lifetime });
    const expires = map.get(token).expires;
    setTimeout(() => {
      if (map.get(token)?.expires === expires) map.delete(token);
    }, lifetime).unref();
  }

  function revokeOtherSignIns(req, account) {
    for (const session of db.prepare('DELETE FROM remembered_sessions WHERE account_id = ? RETURNING digest').all(account.id)) {
      sessionSecrets.delete(session.digest);
    }
    for (const [token, verification] of freshVerifications) {
      if (verification.accountId === account.id) freshVerifications.delete(token);
    }
    for (const [token, verification] of cardVerifications) {
      if (verification.accountId === account.id) cardVerifications.delete(token);
    }
    for (const [token, session] of sessions) {
      if (session.id === account.id) {
        sessionSecrets.delete(tokenDigest(token));
        if (token !== sessionToken(req)) sessions.delete(token);
      }
    }
    for (const [token, challenge] of challenges) {
      if (challenge.account.id === account.id) challenges.delete(token);
    }
  }

  async function passwordKey(password, account) {
    // The first 64 bytes are the existing verifier. The remaining bytes are
    // derived from the password for secret encryption and are never persisted.
    const derived = await deriveKey(password, account?.salt || anonymousSalt, 96, scryptOptions);
    if (timingSafeEqual(derived.subarray(0, 64), account?.password_hash || anonymousHash) && account) {
      return derived.subarray(64);
    }
  }

  function verifyMfa(account, secretFor, code, { disable = false, allowRecovery = true } = {}) {
    const config = readMfa.get(account.id);
    if (!config) throw new ApiError(409, 'Two-step verification changed. Start again.');
    const now = Date.now();
    if (config.reset_at > now && config.failures >= mfaAttemptLimit) {
      throw new ApiError(429, 'Too many code attempts. Wait five minutes and try again.');
    }
    const value = typeof code === 'string' ? code : '';
    const digest = allowRecovery ? recoveryDigest(value) : undefined;
    const recovery = JSON.parse(config.recovery);
    const index = digest ? recovery.indexOf(digest) : -1;
    const step = digest ? undefined : matchingStep(secretFor(config), value, now);
    if (index < 0 && (step === undefined || step <= config.last_step)) {
      failMfa.run(now, now, now + mfaLifetime, account.id, config.secret);
      throw new ApiError(403, 'That code is invalid or already used. Try a fresh code.');
    }
    if (index >= 0) recovery.splice(index, 1);
    const previous = [account.id, config.secret, config.last_step, config.recovery];
    const result = disable ? removeMfa.run(...previous) :
      useMfa.run(step ?? config.last_step, JSON.stringify(recovery), ...previous);
    if (!result.changes) throw new ApiError(409, 'The verification state changed. Use a fresh code.');
    return config;
  }

  async function manageMfa(req, res, path, data) {
    const session = current(req);
    if (!session || req.headers['x-purchasepilot-account'] !== session.username) {
      throw new ApiError(401, 'Sign in to continue.');
    }
    if (typeof data.password !== 'string' || data.password.length < 8 || data.password.length > 128) {
      throw new ApiError(403, 'Enter your current password.');
    }
    const account = accountById.get(session.id);
    const key = await passwordKey(data.password, account);
    if (current(req)?.id !== session.id) throw new ApiError(401, 'Sign in to continue.');
    if (!key) throw new ApiError(403, 'The password is incorrect.');
    const token = sessionToken(req);
    const remembered = !sessions.has(token);
    if (path === '/api/account/mfa/disable') {
      verifyMfa(account, config => decryptSecret(config.secret, key, account.id), data.code, { disable: true });
      enrollments.delete(token);
      revokeOtherSignIns(req, account);
      await startSession(req, res, account, { remembered, details: { enabled: false } });
      return;
    }
    if (readMfa.get(account.id)) throw new ApiError(409, 'Two-step verification is already on.');
    if (path === '/api/account/mfa/setup') {
      const secret = randomBytes(20);
      const details = await authenticatorSetup(account, secret);
      if (current(req)?.id !== session.id) throw new ApiError(401, 'Sign in to continue.');
      remember(enrollments, token, { secret, attempts: 0 });
      json(res, 200, details);
      return;
    }
    const enrollment = enrollments.get(token);
    if (!enrollment || enrollment.expires <= Date.now() || enrollment.attempts >= mfaAttemptLimit) {
      enrollments.delete(token);
      throw new ApiError(410, 'Setup expired. Start setup again.');
    }
    enrollment.attempts++;
    const step = matchingStep(enrollment.secret, data.code);
    if (step === undefined) throw new ApiError(403, 'Enter a fresh six-digit code from your authenticator.');
    const codes = recoveryCodes();
    const secret = encryptSecret(enrollment.secret, key, account.id);
    if (!addMfa.run(account.id, secret, JSON.stringify(codes.map(recoveryDigest)), step).changes) {
      throw new ApiError(409, 'Two-step verification is already on.');
    }
    enrollments.delete(token);
    revokeOtherSignIns(req, account);
    await startSession(req, res, account, {
      remembered,
      mfa: { secret: enrollment.secret, configSecret: secret },
      details: { enabled: true, recoveryCodes: codes },
    });
  }

  function current(req) {
    const token = sessionToken(req);
    const session = sessions.get(token);
    if (session && session.expires > Date.now()) return session;
    if (session) {
      sessions.delete(token);
      sessionSecrets.delete(tokenDigest(token));
    }
    if (token) return db.prepare(`SELECT a.id, a.username, r.device_secret FROM remembered_sessions r
      JOIN accounts a ON a.id = r.account_id WHERE digest = ? AND expires > ?`).get(tokenDigest(token), Date.now());
  }

  function storageFor(account) {
    if (!stores.has(account.id)) {
      const directory = account.id === 1 ? dataDir : join(dataDir, 'users', String(account.id));
      stores.set(account.id, openStorage(directory));
    }
    return stores.get(account.id);
  }

  function forgetSession(req) {
    const token = sessionToken(req);
    sessions.delete(token);
    if (token) sessionSecrets.delete(tokenDigest(token));
    freshVerifications.delete(token);
    cardVerifications.delete(token);
    if (token) db.prepare('DELETE FROM remembered_sessions WHERE digest = ?').run(tokenDigest(token));
  }

  async function startSession(req, res, account, { remembered = false, mfa, details } = {}) {
    clearExpiredSessions();
    const token = randomBytes(32).toString('hex');
    const digest = tokenDigest(token);
    let protectedSecret = null;
    if (remembered && mfa && deviceStorage) {
      try {
        protectedSecret = await deviceStorage.encrypt(digest + ':' + account.id + ':' + mfa.secret.toString('hex'));
      } catch {
        // The current process can still verify codes if OS storage is unavailable.
      }
    }
    if (mfa) {
      const config = readMfa.get(account.id);
      if (!config || !Buffer.from(config.secret).equals(mfa.configSecret)) {
        throw new ApiError(409, 'Two-step verification changed. Sign in again.');
      }
    }
    forgetSession(req);
    if (mfa) {
      if (!protectedSecret) sessionSecrets.set(digest, mfa.secret);
      grantVerification(token, account.id);
    }
    if (remembered) {
      for (const expired of db.prepare('DELETE FROM remembered_sessions WHERE expires <= ? RETURNING digest').all(Date.now())) {
        sessionSecrets.delete(expired.digest);
      }
      db.prepare('INSERT INTO remembered_sessions (digest, account_id, expires, device_secret) VALUES (?, ?, ?, ?)')
        .run(digest, account.id, Date.now() + rememberedSeconds * 1000, protectedSecret);
    } else {
      sessions.set(token, { id: account.id, username: account.username, expires: Date.now() + sessionLifetime });
    }
    const cookie = remembered ? rememberedCookie(token) : `${cookieName}=${token}; ${cookieOptions}`;
    json(res, 200, { username: account.username, ...details }, { 'Set-Cookie': cookie });
  }

  async function stepUpSecret(req, account) {
    const token = sessionToken(req);
    const digest = tokenDigest(token);
    if (sessionSecrets.has(digest)) return sessionSecrets.get(digest);
    if (account.device_secret && deviceStorage) {
      try {
        const value = await deviceStorage.decrypt(Buffer.from(account.device_secret));
        const prefix = digest + ':' + account.id + ':';
        const hex = value.slice(prefix.length);
        if (value.startsWith(prefix) && /^[a-f\d]{40}$/u.test(hex)) return Buffer.from(hex, 'hex');
      } catch {
        // A full sign-in can renew a device secret that cannot be opened.
      }
    }
  }

  function grantVerification(token, accountId) {
    const previous = freshVerifications.get(token);
    const libraryOpen = previous?.accountId === accountId && previous.expires > Date.now() && previous.libraryOpen;
    remember(freshVerifications, token, {
      accountId, libraryOpen, sensitiveUntil: Date.now() + sensitiveLifetime,
    }, libraryLifetime);
  }

  function cardAccessUntil(req, account) {
    const verification = cardVerifications.get(sessionToken(req));
    return verification?.accountId === account.id && verification.expires > Date.now() && hasMfa(account)
      ? verification.expires : 0;
  }

  function sensitiveAccess(req, account, scope = 'sensitive') {
    if (scope === 'cards') return cardAccessUntil(req, account) > 0;
    if (!hasMfa(account)) return true;
    const verification = freshVerifications.get(sessionToken(req));
    return verification?.accountId === account.id &&
      (scope === 'library' ? verification.expires : verification.sensitiveUntil) > Date.now();
  }

  function hasMfa(account) {
    return Boolean(readMfa.get(account.id));
  }

  async function auth(req, res, path) {
    if (req.method === 'GET' && path === '/api/account/sensitive-access') {
      const account = current(req);
      if (!account) json(res, 401, { error: 'Sign in to continue.' });
      else {
        const scope = new URL(req.url, 'http://localhost').searchParams.get('scope');
        if (scope === 'cards' && !hasMfa(account)) {
          return json(res, 200, { allowed: false, needsPassword: false, setupRequired: true });
        }
        const allowed = sensitiveAccess(req, account, scope);
        json(res, 200, { allowed, needsPassword: !allowed && !await stepUpSecret(req, account) });
      }
      return;
    }
    if (req.method === 'GET' && path === '/api/account/status') {
      const registered = !!hasAccounts.get();
      json(res, 200, { registered, hasLegacyData: !registered && existsSync(join(dataDir, 'purchases.sqlite')) });
      return;
    }
    if (req.method === 'GET' && path === '/api/account/session') {
      const account = current(req);
      if (!account) {
        json(res, 401, { error: 'Sign in to continue.' });
        return;
      }
      const headers = {};
      const token = sessionToken(req);
      if (!sessions.has(token)) {
        db.prepare('UPDATE remembered_sessions SET expires = ? WHERE digest = ?')
          .run(Date.now() + rememberedSeconds * 1000, tokenDigest(token));
        headers['Set-Cookie'] = rememberedCookie(token);
      }
      const mfaEnabled = hasMfa(account);
      json(res, 200, { username: account.username, email: mfaEnabled ? null : profile.get(account.id).email,
        importLegacy: account.id === 1, mfaEnabled }, headers);
      return;
    }
    if (req.method === 'GET' && path === '/api/account/email') {
      const account = current(req);
      if (!account) json(res, 401, { error: 'Sign in to continue.' });
      else if (!sensitiveAccess(req, account)) json(res, 403, { error: 'Verify your identity to view your email.' });
      else json(res, 200, profile.get(account.id));
      return;
    }
    if (req.method === 'POST' && path === '/api/account/logout') {
      const expected = req.headers['x-purchasepilot-account'];
      if (expected && expected !== current(req)?.username) {
        json(res, 401, { error: 'Sign in to continue.' });
        return;
      }
      enrollments.delete(sessionToken(req));
      forgetSession(req);
      json(res, 200, {}, { 'Set-Cookie': `${cookieName}=; Max-Age=0; ${cookieOptions}` });
      return;
    }
    const management = ['/api/account/mfa/setup', '/api/account/mfa/enable', '/api/account/mfa/disable'].includes(path);
    if (req.method !== 'POST' || (!management &&
        !['/api/account/login', '/api/account/register', '/api/account/email', '/api/account/mfa/verify', '/api/account/sensitive-access', '/api/account/library-activity'].includes(path))) {
      json(res, 404, { error: 'Not found.' });
      return;
    }

    try {
      const data = await readAccountForm(req);
      if (path === '/api/account/library-activity') {
        const account = current(req);
        if (!account || req.headers['x-purchasepilot-account'] !== account.username) {
          throw new ApiError(401, 'Sign in to continue.');
        }
        const token = sessionToken(req);
        const verification = freshVerifications.get(token);
        const browsing = verification?.libraryOpen === true;
        if (!['open', 'active', 'close'].includes(data.action)) throw new ApiError(400, 'Invalid library action.');
        if (hasMfa(account)) {
          if (!sensitiveAccess(req, account, 'library') || (data.action === 'active' && !browsing)) {
            throw new ApiError(403, 'Verify your identity to open the Receipt Library.');
          }
          if (data.action !== 'close' || browsing) {
            const libraryOpen = data.action !== 'close';
            remember(freshVerifications, token, { ...verification, libraryOpen }, libraryLifetime);
          }
        }
        json(res, 200, {});
        return;
      }
      if (path === '/api/account/mfa/verify') {
        const challenge = challenges.get(data.challenge);
        if (!challenge || challenge.expires <= Date.now()) throw new ApiError(410, 'The sign-in step expired. Sign in again.');
        const secretFor = config => decryptSecret(config.secret, challenge.key, challenge.account.id);
        const config = verifyMfa(challenge.account, secretFor, data.code);
        challenges.delete(data.challenge);
        await startSession(req, res, challenge.account, {
          remembered: data.remember === true,
          mfa: { secret: secretFor(config), configSecret: Buffer.from(config.secret) },
        });
        return;
      }
      if (path === '/api/account/sensitive-access') {
        const account = current(req);
        if (!account || req.headers['x-purchasepilot-account'] !== account.username) {
          throw new ApiError(401, 'Sign in to continue.');
        }
        if (!hasMfa(account)) {
          if (data.scope === 'cards') throw new ApiError(403, 'Set up an authenticator to view saved cards.');
          json(res, 200, { allowed: true });
          return;
        }
        const configSecret = Buffer.from(readMfa.get(account.id).secret);
        const token = sessionToken(req);
        const digest = tokenDigest(token);
        let secret = await stepUpSecret(req, account);
        const restoring = !secret;
        if (restoring) {
          if (typeof data.password !== 'string' || data.password.length < 8 || data.password.length > 128) {
            json(res, 409, { needsPassword: true, error: 'Enter your password once to restore code-only verification on this device.' });
            return;
          }
          if (activePasswordChecks >= 2) throw new ApiError(429, 'Please wait a moment and try again.');
          activePasswordChecks++;
          try {
            const key = await passwordKey(data.password, accountById.get(account.id));
            if (!key) throw new ApiError(403, 'The password is incorrect.');
            secret = decryptSecret(configSecret, key, account.id);
          } finally {
            activePasswordChecks--;
          }
        }
        if (current(req)?.id !== account.id) throw new ApiError(401, 'Sign in to continue.');
        verifyMfa(account, config => {
          if (!configSecret.equals(config.secret)) throw new ApiError(409, 'Two-step verification changed. Sign in again.');
          return secret;
        }, data.code, { allowRecovery: false });
        if (restoring) {
          let encrypted;
          if (deviceStorage && !sessions.has(token)) {
            try {
              encrypted = await deviceStorage.encrypt(digest + ':' + account.id + ':' + secret.toString('hex'));
            } catch {
              // Verification remains available in this process if the OS store is unavailable.
            }
          }
          if (current(req)?.id !== account.id) throw new ApiError(401, 'Sign in to continue.');
          const config = readMfa.get(account.id);
          if (!config || !configSecret.equals(config.secret)) throw new ApiError(409, 'Two-step verification changed. Try again.');
          if (encrypted) {
            db.prepare('UPDATE remembered_sessions SET device_secret = ? WHERE digest = ? AND account_id = ?')
              .run(encrypted, digest, account.id);
          } else sessionSecrets.set(digest, secret);
        }
        if (data.scope === 'cards') {
          remember(cardVerifications, token, { accountId: account.id }, cardViewLifetime);
        } else {
          grantVerification(token, account.id);
        }
        json(res, 200, { allowed: true });
        return;
      }
      if (path === '/api/account/email') {
        const account = current(req);
        if (!account || req.headers['x-purchasepilot-account'] !== account.username) {
          throw new ApiError(401, 'Sign in to continue.');
        }
        if (!sensitiveAccess(req, account)) throw new ApiError(403, 'Verify your identity to change your email.');
        const email = checkedEmail(data.email);
        if (!linkEmail.run(email, account.id, email, account.id).changes) {
          throw new ApiError(409, 'That email address is already in use.');
        }
        json(res, 200, { email });
        return;
      }
      const registering = path === '/api/account/register';
      if (activePasswordChecks >= 2) throw new ApiError(429, 'Please wait a moment and try again.');
      activePasswordChecks++;
      try {
        if (management) {
          await manageMfa(req, res, path, data);
          return;
        }
        const { username, identifier, password, firstName, lastName, email } = credentials(data, registering);
        if (registering) {
          if (!hasAccounts.get() && existsSync(join(dataDir, 'purchases.sqlite')) &&
              req.headers['x-confirm-legacy'] !== 'yes') {
            throw new ApiError(409, 'Confirm that the first account should keep this device’s existing data.');
          }
          const salt = randomBytes(16);
          const hash = await deriveKey(password, salt, 64, scryptOptions);
          const result = add.run(username, salt, hash, firstName, lastName, email);
          if (!result.changes) throw new ApiError(409, emailOwner.get(email) ?
            'That email address is already in use.' : 'That username is already in use.');
          await startSession(req, res, { id: Number(result.lastInsertRowid), username }, { remembered: data.remember === true });
        } else {
          const account = find.get(identifier, identifier);
          const key = await passwordKey(password, account);
          if (!key) {
            throw new ApiError(401, 'The username, email address, or password is incorrect.');
          }
          if (readMfa.get(account.id)) {
            const challenge = randomBytes(32).toString('hex');
            remember(challenges, challenge, { account: { id: account.id, username: account.username }, key });
            json(res, 200, { challenge });
            return;
          }
          await startSession(req, res, account, { remembered: data.remember === true });
        }
      } finally {
        activePasswordChecks--;
      }
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
      json(res, error.status || 500, { error: error.status ? error.message : 'Could not complete the account request.' });
    }
  }

  return {
    auth,
    current,
    sensitiveAccess,
    cardAccessUntil,
    hasMfa,
    storageFor,
    gmailDemoOwner() { return readGmailDemoOwner.get()?.account_id; },
    enableGmailDemo(account) {
      setGmailDemoOwner.run(account.id);
      return readGmailDemoOwner.get().account_id === account.id;
    },
    close() {
      sessions.clear();
      challenges.clear();
      enrollments.clear();
      for (const store of stores.values()) store.close();
      db.close();
    },
  };
}
