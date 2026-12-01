import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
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
const cookieName = 'pp_session';
const cookieOptions = 'Path=/; HttpOnly; SameSite=Strict';
const anonymousSalt = randomBytes(16);
const anonymousHash = randomBytes(64);
const mfaLifetime = 5 * 60 * 1000;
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

export function openAccounts(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'accounts.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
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
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(accounts)').all().map(column => column.name));
    for (const column of ['first_name', 'last_name', 'email']) {
      if (!columns.has(column)) db.exec('ALTER TABLE accounts ADD COLUMN ' + column + ' TEXT');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts(email); COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  const find = db.prepare('SELECT id, username, salt, password_hash FROM accounts WHERE username = ? OR email = ?');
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
  const challenges = new Map();
  const enrollments = new Map();
  const stores = new Map();
  let activePasswordChecks = 0;

  function clearExpiredSessions() {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expires <= now) sessions.delete(token);
    }
  }

  function remember(map, token, data) {
    for (const [id, item] of map) {
      if (item.expires <= Date.now()) map.delete(id);
    }
    if (map.size >= 128) map.delete(map.keys().next().value);
    map.set(token, { ...data, expires: Date.now() + mfaLifetime });
    const expires = map.get(token).expires;
    setTimeout(() => {
      if (map.get(token)?.expires === expires) map.delete(token);
    }, mfaLifetime).unref();
  }

  function revokeOtherSignIns(req, account) {
    for (const [token, session] of sessions) {
      if (session.id === account.id && token !== sessionToken(req)) sessions.delete(token);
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

  function verifyMfa(account, key, code, disable = false) {
    const config = readMfa.get(account.id);
    if (!config) throw new ApiError(409, 'Two-step verification changed. Start again.');
    const now = Date.now();
    if (config.reset_at > now && config.failures >= mfaAttemptLimit) {
      throw new ApiError(429, 'Too many code attempts. Wait five minutes and try again.');
    }
    const value = typeof code === 'string' ? code : '';
    const digest = recoveryDigest(value);
    const recovery = JSON.parse(config.recovery);
    const index = digest ? recovery.indexOf(digest) : -1;
    const step = digest ? undefined : matchingStep(decryptSecret(config.secret, key, account.id), value, now);
    if (index < 0 && (step === undefined || step <= config.last_step)) {
      failMfa.run(now, now, now + mfaLifetime, account.id, config.secret);
      throw new ApiError(403, 'That code is invalid or already used. Try a fresh code.');
    }
    if (index >= 0) recovery.splice(index, 1);
    const previous = [account.id, config.secret, config.last_step, config.recovery];
    const result = disable ? removeMfa.run(...previous) :
      useMfa.run(step ?? config.last_step, JSON.stringify(recovery), ...previous);
    if (!result.changes) throw new ApiError(409, 'The verification state changed. Use a fresh code.');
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
    if (current(req) !== session) throw new ApiError(401, 'Sign in to continue.');
    if (!key) throw new ApiError(403, 'The password is incorrect.');
    const token = sessionToken(req);
    if (path === '/api/account/mfa/disable') {
      verifyMfa(account, key, data.code, true);
      enrollments.delete(token);
      revokeOtherSignIns(req, account);
      json(res, 200, { enabled: false });
      return;
    }
    if (readMfa.get(account.id)) throw new ApiError(409, 'Two-step verification is already on.');
    if (path === '/api/account/mfa/setup') {
      const secret = randomBytes(20);
      const details = await authenticatorSetup(account, secret);
      if (current(req) !== session) throw new ApiError(401, 'Sign in to continue.');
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
    json(res, 200, { enabled: true, recoveryCodes: codes });
  }

  function current(req) {
    const token = sessionToken(req);
    const session = sessions.get(token);
    if (session && session.expires > Date.now()) return session;
    if (session) sessions.delete(token);
  }

  function storageFor(account) {
    if (!stores.has(account.id)) {
      const directory = account.id === 1 ? dataDir : join(dataDir, 'users', String(account.id));
      stores.set(account.id, openStorage(directory));
    }
    return stores.get(account.id);
  }

  function startSession(req, res, account) {
    clearExpiredSessions();
    sessions.delete(sessionToken(req));
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { id: account.id, username: account.username, expires: Date.now() + sessionLifetime });
    json(res, 200, { username: account.username }, { 'Set-Cookie': `${cookieName}=${token}; ${cookieOptions}` });
  }

  async function auth(req, res, path) {
    if (req.method === 'GET' && path === '/api/account/status') {
      const registered = !!hasAccounts.get();
      json(res, 200, { registered, hasLegacyData: !registered && existsSync(join(dataDir, 'purchases.sqlite')) });
      return;
    }
    if (req.method === 'GET' && path === '/api/account/session') {
      const account = current(req);
      if (!account) json(res, 401, { error: 'Sign in to continue.' });
      else json(res, 200, { username: account.username, email: profile.get(account.id).email,
        importLegacy: account.id === 1, mfaEnabled: Boolean(readMfa.get(account.id)) });
      return;
    }
    if (req.method === 'POST' && path === '/api/account/logout') {
      const expected = req.headers['x-purchasepilot-account'];
      if (expected && expected !== current(req)?.username) {
        json(res, 401, { error: 'Sign in to continue.' });
        return;
      }
      enrollments.delete(sessionToken(req));
      sessions.delete(sessionToken(req));
      json(res, 200, {}, { 'Set-Cookie': `${cookieName}=; Max-Age=0; ${cookieOptions}` });
      return;
    }
    const management = ['/api/account/mfa/setup', '/api/account/mfa/enable', '/api/account/mfa/disable'].includes(path);
    if (req.method !== 'POST' || (!management &&
        !['/api/account/login', '/api/account/register', '/api/account/email', '/api/account/mfa/verify'].includes(path))) {
      json(res, 404, { error: 'Not found.' });
      return;
    }

    try {
      const data = await readAccountForm(req);
      if (path === '/api/account/mfa/verify') {
        const challenge = challenges.get(data.challenge);
        if (!challenge || challenge.expires <= Date.now()) throw new ApiError(410, 'The sign-in step expired. Sign in again.');
        verifyMfa(challenge.account, challenge.key, data.code);
        challenges.delete(data.challenge);
        startSession(req, res, challenge.account);
        return;
      }
      if (path === '/api/account/email') {
        const account = current(req);
        if (!account || req.headers['x-purchasepilot-account'] !== account.username) {
          throw new ApiError(401, 'Sign in to continue.');
        }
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
          startSession(req, res, { id: Number(result.lastInsertRowid), username });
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
          startSession(req, res, account);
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
    storageFor,
    close() {
      sessions.clear();
      challenges.clear();
      enrollments.clear();
      for (const store of stores.values()) store.close();
      db.close();
    },
  };
}
