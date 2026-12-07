import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const paths = new Set(['/api/assistant', '/api/assistant/transcribe']);
const dayMilliseconds = 24 * 60 * 60 * 1000;

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

export function createScoutGateway(handleApi, { dailyLimit = 100, concurrency = 3, now = Date.now } = {}) {
  let day = -1;
  let used = 0;
  let active = 0;
  return createServer({ requestTimeout: 30000, headersTimeout: 10000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && req.url === '/health') {
      return reply(res, 200, { ok: true });
    }
    if (!paths.has(req.url)) return reply(res, 404, { error: 'Not found.' });
    if (req.method !== 'POST') return reply(res, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
    if (req.headers.origin) return reply(res, 403, { error: 'Open Scout from the PurchasePilot app.' });

    const currentTime = now();
    const currentDay = Math.floor(currentTime / dayMilliseconds);
    if (currentDay !== day) {
      day = currentDay;
      used = 0;
    }
    if (used >= dailyLimit) {
      const retryAfter = Math.ceil(((day + 1) * dayMilliseconds - currentTime) / 1000);
      return reply(res, 429, { error: 'Scout reached its daily usage limit. Try again tomorrow.' },
        { 'Retry-After': String(retryAfter) });
    }
    if (active >= concurrency) {
      return reply(res, 429, { error: 'Scout is busy. Try again in a few seconds.' }, { 'Retry-After': '5' });
    }

    used += 1;
    active += 1;
    void handleApi(req, res, null, req.url, undefined, { allowScoutProxy: false })
      .catch(() => {
        if (!res.headersSent && !res.destroyed) reply(res, 500, { error: 'Scout could not finish this request.' });
        else if (!res.writableEnded) res.destroy();
      })
      .finally(() => { active -= 1; });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dailyLimit = Number(process.env.PURCHASEPILOT_SCOUT_DAILY_LIMIT || 100);
  if (!process.env.OPENAI_API_KEY?.trim()) throw new Error('Set the Scout gateway OPENAI_API_KEY before starting it.');
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1) {
    throw new Error('PURCHASEPILOT_SCOUT_DAILY_LIMIT must be a positive integer.');
  }
  const { handleApi } = await import('./api.mjs');
  createScoutGateway(handleApi, { dailyLimit }).listen(Number(process.env.PORT || 8080), '0.0.0.0');
}
