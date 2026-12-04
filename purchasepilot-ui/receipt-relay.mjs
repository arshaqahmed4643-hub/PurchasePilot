import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const receiptLimit = 6 * 1024 * 1024;
const lifetime = 5 * 60_000;
const maxPairs = 128;
const maxPhotoBytes = 48 * 1024 * 1024;
const token = () => randomBytes(32).toString('base64url');
const assets = {
  '/scan': ['phone-scanner.html', 'text/html'],
  '/phone-scanner.js': ['phone-scanner.js', 'text/javascript'],
  '/phone-scanner.css': ['phone-scanner.css', 'text/css'],
  '/receipt-autocrop.js': ['receipt-autocrop.js', 'text/javascript'],
};

export function isReceiptJpeg(bytes) {
  return bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
    bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
}

export function createReceiptRelay({ now = Date.now } = {}) {
  const uploads = new Map();
  const claims = new Map();
  let occupiedBytes = 0;

  function remove(pair) {
    uploads.delete(pair.upload);
    claims.delete(pair.claim);
    if (pair.photo) occupiedBytes -= pair.photo.length;
    pair.photo = undefined;
  }
  function expire() {
    for (const pair of claims.values()) if (pair.expires <= now()) remove(pair);
  }
  const cleanup = setInterval(expire, 10_000);
  cleanup.unref();
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 1000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const reply = (code, data) => res.writeHead(code, { 'Content-Type': 'application/json' })
      .end(data === undefined ? undefined : JSON.stringify(data));
    try {
      expire();
      if (req.method === 'GET' && Object.hasOwn(assets, req.url)) {
        const [file, type] = assets[req.url];
        const bytes = await readFile(new URL('./dist/' + file, import.meta.url));
        return res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(bytes);
      }
      const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1];
      if (req.method === 'POST' && req.url === '/pairs') {
        if (req.headers.origin || req.headers['sec-fetch-site'] || req.headers['transfer-encoding'] ||
            Number(req.headers['content-length'] || 0) !== 0) return reply(403);
        if (claims.size >= maxPairs) return reply(429);
        const pair = { upload: token(), claim: token(), expires: now() + lifetime };
        uploads.set(pair.upload, pair);
        claims.set(pair.claim, pair);
        return reply(201, { upload: pair.upload, claim: pair.claim, expires: pair.expires });
      }
      if (req.url === '/claim' && ['GET', 'DELETE'].includes(req.method)) {
        const pair = claims.get(credential);
        if (!pair) return reply(410);
        if (req.method === 'DELETE') {
          remove(pair);
          return reply(204);
        }
        if (!pair.photo) return reply(202);
        return res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': pair.photo.length }).end(pair.photo);
      }
      if (req.method !== 'POST' || req.url !== '/upload') return reply(404);
      const pair = uploads.get(credential);
      if (!pair) return reply(410, { error: 'This link expired. Open a new QR code in PurchasePilot.' });
      if (pair.photo) return reply(200, { received: true });
      if (pair.receiving) return reply(409, { error: 'An upload is already in progress.' });
      if (req.headers['content-type'] !== 'image/jpeg') return reply(415, { error: 'Choose a receipt photo.' });
      const length = Number(req.headers['content-length']);
      if (!Number.isInteger(length) || length < 1 || length > receiptLimit) {
        return reply(413, { error: 'Choose a photo under 6 MB.' });
      }
      if (occupiedBytes + length > maxPhotoBytes) return reply(503, { error: 'The upload service is busy. Try again.' });
      occupiedBytes += length;
      pair.receiving = true;
      try {
        const photo = Buffer.alloc(length);
        let offset = 0;
        for await (const chunk of req) {
          if (offset + chunk.length > length) return reply(413);
          chunk.copy(photo, offset);
          offset += chunk.length;
        }
        if (offset !== length || !isReceiptJpeg(photo)) return reply(400, { error: 'Could not read this JPEG.' });
        if (uploads.get(credential) !== pair || pair.expires <= now()) {
          return reply(410, { error: 'This link expired. Open a new QR code in PurchasePilot.' });
        }
        pair.photo = photo;
        return reply(201, { received: true });
      } finally {
        pair.receiving = false;
        if (!pair.photo) occupiedBytes -= length;
      }
    } catch {
      if (!res.headersSent && !res.destroyed) reply(500, { error: 'The upload service could not finish this request.' });
    }
  });
  server.on('close', () => {
    clearInterval(cleanup);
    for (const pair of claims.values()) remove(pair);
  });
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  createReceiptRelay().listen(Number(process.env.PORT || 8080), '0.0.0.0');
}
