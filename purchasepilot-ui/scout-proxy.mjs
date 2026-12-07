import config from './package.json' with { type: 'json' };
import { today } from './dist/model.js';

export function scoutServiceUrl() {
  if (process.env.OPENAI_API_KEY?.trim()) return null;
  const configured = process.env.PURCHASEPILOT_SCOUT_URL?.trim() || config.scoutServiceUrl;
  if (!configured) return null;
  const url = new URL(configured);
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.username || url.password || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
    throw new Error('Scout requires an HTTPS service URL.');
  }
  return url;
}

export async function forwardScoutRequest(baseUrl, path, contentType, body, signal) {
  try {
    const response = await fetch(new URL(path, baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': contentType, 'X-PurchasePilot-Date': today() },
      body,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(125000)]),
    });
    if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('Invalid Scout response');
    const result = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid Scout response');
    return { status: response.status, result };
  } catch {
    return { status: 502, result: { error: 'PurchasePilot could not reach Scout. Try again shortly.' } };
  }
}
