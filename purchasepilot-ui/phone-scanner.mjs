import QRCode from 'qrcode';
import { json } from './api.mjs';
import { isReceiptJpeg, receiptLimit } from './receipt-relay.mjs';
import metadata from './package.json' with { type: 'json' };

const endpoint = '/api/receipt-phone';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function createPhoneScanner(accounts, {
  address = process.env.PURCHASEPILOT_RECEIPT_RELAY || metadata.receiptRelayUrl,
  request = fetch,
} = {}) {
  const origin = address && URL.parse(address);
  const enabled = origin?.protocol === 'https:' && origin.href === origin.origin + '/';
  const pairs = new Map();
  function active(pair) {
    return pair && pairs.get(pair.account.id) === pair && pair.expires > Date.now() &&
      accounts.current(pair.session)?.id === pair.account.id;
  }
  function relay(path, method, token) {
    return request(new URL(path, origin), {
      method, headers: token ? { Authorization: 'Bearer ' + token } : {},
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
  }
  async function discard(pair) {
    if (pair && pairs.get(pair.account.id) === pair) pairs.delete(pair.account.id);
    if (pair?.claim) await relay('/claim', 'DELETE', pair.claim).catch(() => {});
  }
  async function check(pair) {
    if (pair.saved) return { pending: false, saved: true };
    const response = await relay('/claim', 'GET', pair.claim);
    if (response.status === 410 || !active(pair)) {
      await response.body?.cancel();
      return { pending: false, saved: false };
    }
    if (response.status === 202) return { pending: true, saved: false };
    const length = Number(response.headers.get('content-length'));
    if (response.status !== 200 || response.headers.get('content-type') !== 'image/jpeg' ||
        !Number.isInteger(length) || length < 1 || length > receiptLimit || !response.body) {
      await response.body?.cancel();
      throw new Error('Invalid response from receipt relay.');
    }
    const bytes = Buffer.alloc(length);
    let offset = 0;
    for await (const chunk of response.body) {
      if (offset + chunk.length > length) throw new Error('Invalid receipt size.');
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (!active(pair)) return { pending: false, saved: false };
    if (offset !== length || !isReceiptJpeg(bytes)) throw new Error('Invalid receipt image.');
    accounts.storageFor(pair.account).addImage('Phone receipt.jpg', 'image/jpeg', bytes);
    pair.saved = true;
    void relay('/claim', 'DELETE', pair.claim).catch(() => {});
    return { pending: false, saved: true };
  }

  return async function handlePhoneScanner(req, res, account, path) {
    if (path !== endpoint) return false;
    if (!enabled) {
      json(res, 503, { error: 'Phone scanning is unavailable until this build is connected to the hosted upload service.' });
      return true;
    }
    for (const pair of pairs.values()) if (!active(pair)) void discard(pair);
    const current = pairs.get(account.id);
    try {
      if (req.method === 'POST') {
        void discard(current);
        const pair = { account, session: { headers: { cookie: req.headers.cookie } }, expires: Date.now() + 5 * 60_000 };
        pairs.set(account.id, pair);
        try {
          const response = await relay('/pairs', 'POST');
          if (response.status !== 201) {
            await response.body?.cancel();
            throw new Error('Could not create pair.');
          }
          const { upload, claim, expires } = await response.json();
          if (typeof upload !== 'string' || typeof claim !== 'string' ||
              !tokenPattern.test(upload) || !tokenPattern.test(claim) || !Number.isSafeInteger(expires)) {
            throw new Error('Invalid pair.');
          }
          pair.claim = claim;
          pair.expires = Math.min(pair.expires, expires);
          const link = new URL('/scan', origin);
          link.hash = upload;
          const qr = await QRCode.toDataURL(link.href, { width: 256 });
          if (!active(pair)) {
            await discard(pair);
            json(res, 410, { error: 'This phone scan was canceled.' });
          } else json(res, 201, { qr, expires: pair.expires });
        } catch (error) {
          await discard(pair);
          throw error;
        }
      } else if (req.method === 'GET') {
        if (!current?.claim) json(res, 200, { pending: Boolean(current), saved: false });
        else {
          current.checking ??= check(current).finally(() => { current.checking = undefined; });
          json(res, 200, await current.checking);
        }
      } else if (req.method === 'DELETE') {
        void discard(current);
        json(res, 200, {});
      } else json(res, 405, { error: 'Method not allowed.' });
    } catch {
      json(res, 503, { error: 'Could not reach the phone scanning service. Try again.' });
    }
    return true;
  };
}
