import http from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { handleApi, json } from './api.mjs';
import { openAccounts } from './accounts.mjs';

const root = resolve(fileURLToPath(new URL('./dist/', import.meta.url)));
const modules = fileURLToPath(new URL('./node_modules/', import.meta.url));
const defaultDataDirectory = join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'PurchasePilot');
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip'
};
const ocrAssets = {
  'tesseract.min.js': 'tesseract.js/dist/tesseract.min.js',
  'worker.min.js': 'tesseract.js/dist/worker.min.js',
  'eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'
};

function staticFile(pathname) {
  if (pathname.startsWith('/ocr/')) {
    const name = pathname.slice('/ocr/'.length);
    if (Object.hasOwn(ocrAssets, name)) return join(modules, ocrAssets[name]);
    if (/^tesseract-core(?:-relaxedsimd|-simd)?(?:-lstm)?\.wasm(?:\.js)?$/u.test(name)) {
      return join(modules, 'tesseract.js-core', name);
    }
    return null;
  }
  const target = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  return target.startsWith(root + sep) ? target : null;
}

export async function startServer({ port = Number(process.env.PORT || 4173), dataDir = process.env.PURCHASEPILOT_DATA_DIR || defaultDataDirectory, deviceStorage } = {}) {
  const accounts = openAccounts(dataDir, deviceStorage);
  const server = http.createServer(async (req, res) => {
    const host = req.headers.host;
    const activePort = server.address().port;
    const hosts = [`127.0.0.1:${activePort}`, `localhost:${activePort}`];
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!hosts.includes(host) || req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    try {
      const pathname = decodeURIComponent(new URL(req.url, `http://${host}`).pathname);
      if (pathname.startsWith('/api/account/')) {
        await accounts.auth(req, res, pathname);
        return;
      }
      const account = accounts.current(req);
      if (pathname.startsWith('/api/')) {
        const expected = req.headers['x-purchasepilot-account'];
        if (!account || (expected && expected !== account.username)) {
          json(res, 401, { error: 'Sign in to continue.' });
          return;
        }
        const libraryRead = req.method === 'GET' && (pathname === '/api/receipts' ||
          /^\/api\/receipts\/[^/]+\/(?:image|email)$/.test(pathname));
        const libraryDelete = req.method === 'DELETE' && /^\/api\/receipts\/[^/]+\/unlinked$/.test(pathname);
        const sensitive = pathname === '/api/purchases/export' || pathname.startsWith('/api/purchases/private/') ||
          /^\/api\/(?:policy-documents\/[^/]+\/pdf|coverage\/[^/]+\/file)$/.test(pathname);
        const verified = () => accounts.sensitiveAccess(req, account);
        const libraryVerified = () => accounts.sensitiveAccess(req, account, 'library');
        if ((sensitive && !verified()) || ((libraryRead || libraryDelete) && !libraryVerified())) {
          json(res, 403, { error: 'Verify your identity to access this information.' });
          return;
        }
        await handleApi(req, res, accounts.storageFor(account), pathname, { summaries: accounts.hasMfa(account), verified, libraryVerified });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
        return;
      }
      if ((pathname === '/' || pathname === '/index.html') && !account) {
        res.writeHead(302, { Location: '/login' }).end();
        return;
      }
      const isLogin = pathname === '/login' || pathname === '/login.html';
      if (isLogin && account) {
        res.writeHead(302, { Location: '/' }).end();
        return;
      }
      const target = staticFile(isLogin ? '/login.html' : pathname);
      if (!target) {
        res.writeHead(404).end('Not found');
        return;
      }
      const body = await readFile(target);
      res.writeHead(200, { 'Content-Type': mime[extname(target)] || 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  try {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    accounts.close();
    throw error;
  }
  server.once('close', () => accounts.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = await startServer();
  console.log(`PurchasePilot is ready at http://127.0.0.1:${server.address().port}`);
}
